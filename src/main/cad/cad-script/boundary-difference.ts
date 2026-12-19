type Kernel = Record<string, any>

// Only cancel original faces that OCCT itself carried through the Boolean
// unchanged. Also compare the full oriented trimmed BRep after STEP readback.
// Copy the face on its own to remove the adjacent face's extra pcurves.
// The coarse key only indexes candidates. Check every numeric field again
// at STEP roundoff scale, including poles, knots, trimming curves and vertices.
function signature(face: Kernel) {
  const copy = face.clone().translate([0, 0, 0])
  try {
    // OCCT invalidates the transient Checked flag during a Boolean.
    copy.wrapped.Checked(false)
    const raw: string = copy.serialize()
    if (!raw.includes('CASCADE Topology V3') || raw.length > 2000000)
      throw Error('unsupported BRep')
    const values: number[] = []
    const key = raw.replace(/-?\d+(?:\.\d*)?(?:e[+-]?\d+)?/gi, (token) => {
      const x = Number(token)
      if (!Number.isFinite(x)) throw Error('invalid BRep')
      values.push(x)
      return String(Math.round(x * 1e8))
    })
    return { key, values }
  } finally {
    copy.delete()
  }
}

function changedFaces(before: Kernel, after: Kernel, model: Kernel) {
  const original: Kernel[] = before.faces
  const result: Kernel[] = after.faces
  if (original.length < 24 || Math.max(original.length, result.length) > 1000) return null
  const carried = new Map<number, Kernel>()
  for (const face of model.faces) carried.set(face.hashCode, face)
  // Cap temporary strings even on solids with many high-order spline faces.
  let budget = 8 * 1024 * 1024
  const indexed = new Map<string, { face: Kernel; values: number[] }>()
  for (const face of result) {
    const { key, values } = signature(face)
    budget -= key.length + values.length * 8
    if (budget < 0 || indexed.has(key)) return null
    indexed.set(key, { face, values })
  }
  const left: Kernel[] = []
  for (const face of original) {
    if (carried.get(face.hashCode)?.isEqual(face)) {
      const { key, values } = signature(face)
      const match = indexed.get(key)
      if (
        match &&
        match.face.orientation === face.orientation &&
        values.length === match.values.length &&
        values.every((x, i) => Math.abs(x - match.values[i]) <= 1e-11)
      ) {
        indexed.delete(key)
        continue
      }
    }
    left.push(face)
    if (left.length > 20) return null
  }
  if (!left.length || !indexed.size || indexed.size > 32) return null
  return [left, [...indexed.values()].map((x) => x.face)]
}

// Boundary(before - after) = boundary(before) - boundary(after).
// Split the remaining faces together. Cancel only equal oriented fragments
// from opposite inputs. Require a single connected, closed, valid shell;
// a second island, mixed signs or ambiguous history needs the full solid test.
export function boundaryDifference(r: Kernel, before: Kernel, after: Kernel, model: Kernel) {
  const groups = changedFaces(before, after, model)
  if (!groups) return null
  const oc = r.getOC()
  const [keep, cleanup] = r.localGC()
  try {
    const args = keep(new oc.NCollection_List_TopoDS_Shape())
    for (const group of groups) for (const face of group) args.Append(face.wrapped)
    const op = keep(new oc.BRepAlgoAPI_BuilderAlgo())
    op.SetArguments(args)
    op.SetNonDestructive(true)
    op.Build()
    if (!op.IsDone() || op.HasErrors()) return null
    const faces: Kernel[] = keep(r.cast(op.Shape())).faces.map(keep)
    if (!faces.length || faces.length > 128) return null
    const mask = faces.map(() => 0)
    const oriented: Kernel[] = []
    for (const [i, group] of groups.entries())
      for (const input of group) {
        if (op.IsDeleted(input.wrapped)) return null
        const mark = (face: Kernel) => {
          const k = faces.findIndex((part) => part.isSame(face))
          if (k < 0 || mask[k] & (1 << i) || (mask[k] && !oriented[k].isEqual(face))) return false
          oriented[k] = face
          mask[k] |= 1 << i
          return true
        }
        const history = keep(op.Modified(input.wrapped))
        if (history.IsEmpty() && !mark(input)) return null
        while (!history.IsEmpty()) {
          if (!mark(keep(r.cast(history.First())))) return null
          history.RemoveFirst()
        }
      }
    if (mask.includes(0) || !mask.includes(3)) return null
    const boundary = oriented.flatMap((f, i) =>
      mask[i] === 3 ? [] : [mask[i] === 1 ? f : keep(f.flipOrientation())],
    )
    if (!boundary.length) return null
    const edges: Kernel[][] = boundary.map((f) => f.edges.map(keep))
    const reached = new Set([0])
    for (const i of reached)
      for (const [j, row] of edges.entries())
        if (!reached.has(j) && row.some((e) => edges[i].some((a) => a.isSame(e)))) reached.add(j)
    if (reached.size !== boundary.length) return null
    const shell = keep(new oc.TopoDS_Shell())
    const builder = keep(new oc.TopoDS_Builder())
    builder.MakeShell(shell)
    for (const f of boundary) builder.Add(shell, f.wrapped)
    if (!oc.BRep_Tool.IsClosed(shell)) return null
    const maker = keep(new oc.BRepBuilderAPI_MakeSolid(shell))
    const solid = keep(r.cast(maker.Solid()))
    if (!keep(new oc.BRepCheck_Analyzer(solid.wrapped, true, false)).IsValid()) return null
    const signed = r.measureVolume(solid)
    if (!Number.isFinite(signed) || Math.abs(signed) < 1e-6) return null
    return signed > 0
      ? { removed: solid.clone(), added: r.makeCompound([]) }
      : { added: r.cast(solid.wrapped.Reversed()), removed: r.makeCompound([]) }
  } finally {
    cleanup()
  }
}
