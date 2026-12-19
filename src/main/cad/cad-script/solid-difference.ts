import { boundaryDifference } from './boundary-difference'
type Kernel = Record<string, any>

// General Fuse builds one exact partition for both directed differences.
// Classify by OCCT's membership history, never by nearby points, volumes,
// or face IDs (the latter are not stable across STEP exports).
export function partitionSolids(r: Kernel, before: Kernel, after: Kernel) {
  const oc = r.getOC()
  const [keep, cleanup] = r.localGC()
  try {
    const args = keep(new oc.NCollection_List_TopoDS_Shape())
    const inputs = [before, after].map((shape) => {
      const solids = shape.solids
      if (solids.length !== 1) throw Error('需要单实体')
      const solid = keep(solids[0])
      if (shape.faces.length !== solid.faces.length) throw Error('需要纯实体')
      args.Append(solid.wrapped)
      return solid
    })
    const builder = keep(new oc.BRepAlgoAPI_BuilderAlgo())
    builder.SetArguments(args)
    builder.SetNonDestructive(true)
    builder.SetUseOBB(true)
    builder.Build()
    if (!builder.IsDone() || builder.HasErrors()) return null
    const partition = keep(r.cast(builder.Shape()))
    if (!keep(new oc.BRepCheck_Analyzer(partition.wrapped, true, false)).IsValid()) return null
    const parts: Kernel[] = partition.solids.map(keep)
    if (!parts.length || parts.length > 256) return null
    const masks = parts.map(() => 0)
    for (const [index, input] of inputs.entries()) {
      if (builder.IsDeleted(input.wrapped)) return null
      const history = keep(builder.Modified(input.wrapped))
      const mark = (solid: Kernel) => {
        const i = parts.findIndex((p) => p.wrapped.IsSame(solid))
        if (i < 0 || masks[i] & (1 << index)) return false
        masks[i] |= 1 << index
        return true
      }
      if (history.IsEmpty() && !mark(input.wrapped)) return null
      while (!history.IsEmpty()) {
        if (!mark(keep(history.First()))) return null
        history.RemoveFirst()
      }
    }
    if (masks.includes(0) || !masks.includes(3)) return null
    const only = (which: number) =>
      r.makeCompound(parts.filter((_, i) => masks[i] === which).map((p) => p.clone()))
    return { removed: only(1), added: only(2) }
  } finally {
    cleanup()
  }
}

export function solidDifference(
  r: Kernel,
  before: Kernel,
  after: Kernel,
  model: Kernel,
  between?: () => void,
) {
  let delta
  try {
    delta = boundaryDifference(r, before, after, model)
  } catch {
    // Noncanonical STEP or a complex change: compare the entire solids.
  }
  if (delta) {
    between?.()
    return delta
  }
  let split
  try {
    split = partitionSolids(r, before, after)
  } catch {
    // Missing or ambiguous provenance must fall back to full directional cuts.
  }
  const added = split?.added ?? after.cut(before)
  between?.()
  const removed = split?.removed ?? before.cut(after)
  return { added, removed }
}
