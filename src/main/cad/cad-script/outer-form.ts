import { common, cut, extend } from './shape-operations'
import { enclosure } from './shape-bounds'
import type { FormCurves, FormFrame, OuterForm, FormReport } from '../../../shared/cad/outer-form'
import type { Triple } from '../../../shared/cad/speaker-fit'
import type { CadScriptMeasurements } from '../../../shared/cad/cad-script'
import type { FormProgress } from './form-phases'
import { solidDifference } from './solid-difference'
import { locateFace, outward } from './speaker-geometry'

type Kernel = Record<string, any>
const cross = (a: Triple, b: Triple): Triple => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const dot = (a: Triple, b: Triple) => a.reduce((s, x, i) => s + x * b[i], 0)
const unit = (v: Triple) => v.map((x) => x / Math.hypot(...v)) as Triple
function world(f: FormFrame, [x, y, z]: Triple) {
  return f.center.map((v, i) => v + x * f.along[i] + y * f.across[i] + z * f.normal[i]) as Triple
}
function volume(r: Kernel, shape: Kernel) {
  const v = Math.abs(r.measureVolume(shape))
  if (!Number.isFinite(v)) throw Error('外形体积校验失败')
  return v
}
function block(r: Kernel, f: FormFrame, spec: OuterForm, low: number, high: number) {
  const plane = new r.Plane(world(f, [0, 0, low]), f.along, f.normal)
  return r
    .drawRectangle(spec.length, spec.width)
    .sketchOnPlane(plane)
    .extrude(high - low)
}

// Convert five exact samples to two cubics meeting with a common derivative.
// At half span, a cubic evaluates to (a+3b+3c+d)/8.
function skinRow([a, b, c, d, e]: number[]) {
  const slope = (d - b) / 3
  return [
    a,
    (8 * b - a - 4 * c) / 3 + slope,
    c - slope,
    c,
    c + slope,
    (8 * d - e - 4 * c) / 3 - slope,
    e,
  ]
}
function local(f: FormFrame, point: Triple): Triple {
  const delta = point.map((v, i) => v - f.center[i]) as Triple
  return [dot(delta, f.along), dot(delta, f.across), dot(delta, f.normal)]
}

// One kernel intersection for the whole parallel grid. Reclassifying every
// trimmed face for every ray is expensive on a complete glasses frame.
function gridSections(r: Kernel, shape: Kernel, f: FormFrame, points: Triple[]) {
  const [lo, hi] = enclosure(r, shape)
  const span = Math.hypot(...hi.map((v: number, i: number) => v - lo[i])) + 10
  const rays = points.map(([x, y]) => r.makeLine(world(f, [x, y, -span]), world(f, [x, y, span])))
  const result = points.map(() => [] as [number, number][])
  const lines = common(r, shape, r.makeCompound(rays), false)
  for (const edge of lines.edges) {
    const a = local(f, edge.startPoint.toTuple())
    const b = local(f, edge.endPoint.toTuple())
    const matches = points
      .map(([x, y], i) =>
        Math.hypot(a[0] - x, a[1] - y) < 1e-5 && Math.hypot(b[0] - x, b[1] - y) < 1e-5 ? i : -1,
      )
      .filter((i) => i >= 0)
    if (matches.length !== 1) throw Error('外壁截面重合，请稍微调整选区')
    result[matches[0]].push([round(Math.min(a[2], b[2])), round(Math.max(a[2], b[2]))])
  }
  return result.map((row) => row.sort((a, b) => a[0] - b[0]))
}

// Follow only shared topological edges inside this footprint. Two visually
// coincident shells, a pocket rim or a sharp fold must never become one skin.
function outerPatch(r: Kernel, base: Kernel, anchor: Kernel, f: FormFrame, spec: OuterForm) {
  const band = block(r, f, spec, Math.min(...f.skin.flat()) - 0.12, 0.12)
  const faces: Kernel[] = base.faces
  const start = faces.find((face) => face.isSame(anchor))
  if (!start) throw Error('未找到选中的外壁面，请重新点选')
  const selected = new Set<Kernel>([start])
  const visited: Kernel[] = []
  const probes: Triple[] = []
  let owners: Map<number, { edge: Kernel; face: Kernel }[]> | undefined
  for (const face of selected) {
    for (const edge of face.edges) {
      if (visited.some((e) => e.isSame(edge)) || r.measureDistanceBetween(edge, band) > 0.001)
        continue
      visited.push(edge)
      if (!owners) {
        owners = new Map()
        for (const other of faces)
          for (const e of other.edges) {
            const list = owners.get(e.hashCode) ?? []
            list.push({ edge: e, face: other })
            owners.set(e.hashCode, list)
          }
      }
      const pair = owners.get(edge.hashCode)?.filter((item) => item.edge.isSame(edge))
      const neighbor = pair?.find((item) => item.face !== face)?.face
      if (pair?.length !== 2 || !neighbor) throw Error('外壁接缝不封闭或跨过孔边界，请缩小范围')
      const spans = common(r, band, edge, false).edges
      if (!spans.length) throw Error('选区擦过面边界，请略微调整长度或宽度')
      for (const span of spans) {
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
          const p = span.pointAt(t).toTuple()
          const a = face.normalAt(p).normalized().toTuple()
          const b = neighbor.normalAt(p).normalized().toTuple()
          if (
            !(
              dot(a, b) >= Math.cos(Math.PI / 180) &&
              dot(a, f.normal) >= 0.65 &&
              dot(b, f.normal) >= 0.65
            )
          )
            throw Error('外壁遇到锐边、孔或曲面折返，请缩小范围')
          if (t !== 0.5) continue
          // Probe both sides, away from ambiguous rays exactly on the trim.
          const across = unit(cross(f.normal, span.tangentAt(t).toTuple()))
          const [x, y] = local(f, p)
          const step = Math.min(
            0.05,
            (spec.length / 2 - Math.abs(x)) / 2,
            (spec.width / 2 - Math.abs(y)) / 2,
          )
          if (!(step > 0.001)) throw Error('选区擦过面边界，请略微调整长度或宽度')
          for (const sign of [-1, 1]) {
            const q = local(
              f,
              p.map((value: number, i: number) => value + sign * step * across[i]),
            )
            probes.push([q[0], q[1], 0])
          }
        }
        if (probes.length > 64) throw Error('选区接缝过多，请缩小范围')
      }
      selected.add(neighbor)
      if (selected.size > 16) throw Error('一次最多覆盖 16 张外壁面，请缩小范围')
    }
  }
  return { faces, selected, probes }
}
export function formFrame(
  r: Kernel,
  base: Kernel,
  spec: OuterForm,
  bounds = base.boundingBox.bounds,
): FormFrame {
  const { point: center, normal, face } = locateFace(r, base, spec.point)
  const [lo, hi] = bounds
  const axes: Triple[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]
  const lengths = axes.map((a, i) => Math.hypot(...cross(normal, a)) * (hi[i] - lo[i]))
  const v = unit(cross(normal, axes[lengths.indexOf(Math.max(...lengths))]))
  const u = cross(v, normal)
  const a = (spec.angle * Math.PI) / 180
  const along = u.map((x, i) => x * Math.cos(a) + v[i] * Math.sin(a)) as Triple
  const f: FormFrame = { center, normal, along, across: cross(normal, along), skin: [] }
  // A clear ray alone also occurs in an open cavity. Require an exterior support plane.
  const depth = Math.hypot(...hi.map((x: number, i: number) => x - lo[i])) + 5
  if (
    volume(
      r,
      common(r, base, block(r, f, { ...spec, length: depth * 2, width: depth * 2 }, 0.1, depth)),
    ) > 1e-6
  )
    throw Error('外侧有遮挡，可能点到了内腔。请重选外壁')
  if (spec.fit) {
    const fit = spec.fit
    const delta: Triple = [fit.x - center[0], fit.y - center[1], fit.z - center[2]]
    if (
      dot(outward(fit), normal) > -0.7 ||
      dot(delta, normal) >= 0 ||
      Math.abs(dot(delta, along)) > spec.length / 2 ||
      Math.abs(dot(delta, f.across)) > spec.width / 2
    )
      throw Error('请在喇叭槽背面的外壁选点，覆盖安装中心，并核对开槽方向')
  }
  const hits: Triple[] = []
  const offsets = [-2, -1, 0, 1, 2]
  const grid = offsets.flatMap((j) =>
    offsets.map((i): Triple => [(i * spec.length) / 4, (j * spec.width) / 4, 0]),
  )
  const sections = gridSections(r, base, f, grid)
  for (const j of offsets) {
    const heights = offsets.map((i) => {
      const segment = sections[(j + 2) * 5 + i + 2].at(-1)
      if (!segment) throw Error('选区越过外壁，请缩小长度或宽度')
      const [bottom, top] = segment
      const hit = world(f, [(i * spec.length) / 4, (j * spec.width) / 4, top])
      hits.push(hit)
      if (top - bottom < 0.25) throw Error('外壁太薄，请缩小选区')
      return top
    })
    f.skin.push(skinRow(heights))
  }
  const { selected } = outerPatch(r, base, face, f, spec)
  for (const hit of hits) {
    const point = r.makeVertex(hit)
    if (
      ![...selected].some(
        (s) =>
          r.measureDistanceBetween(point, s) < 0.0001 &&
          dot(s.normalAt(hit).normalized().toTuple(), normal) >= 0.65,
      )
    )
      throw Error('选区越过外壁边界、孔或曲面折返，请缩小范围')
  }
  return f
}

function cubic(points: Triple[], t: number) {
  const s = 1 - t
  return points[0].map(
    (x, i) =>
      s ** 3 * x +
      3 * s * s * t * points[1][i] +
      3 * s * t * t * points[2][i] +
      t ** 3 * points[3][i],
  ) as Triple
}
function skinSolid(r: Kernel, f: FormFrame, top: FormCurves, back: number) {
  const wires = top.map((row, i) => {
    const p = row.map((pt) => world(f, pt))
    const b = row.map(([x, y], j) => world(f, [x, y, f.skin[i][j] + back])).reverse()
    return r.assembleWire([
      r.makeBezierCurve(p.slice(0, 4)),
      r.makeBezierCurve(p.slice(3)),
      r.makeLine(p[6], b[0]),
      r.makeBezierCurve(b.slice(0, 4)),
      r.makeBezierCurve(b.slice(3)),
      r.makeLine(b[6], p[0]),
    ])
  })
  return r.loft(wires, { ruled: false })
}
const round = (x: number) => Number(x.toFixed(6))
export async function rebuildForm(
  r: Kernel,
  base: Kernel,
  spec: OuterForm,
  curves: FormCurves,
  measure: (s: Kernel) => CadScriptMeasurements,
  frame = formFrame(r, base, spec),
  progress?: FormProgress,
) {
  const inward = spec.rise < 0
  const sign = inward ? -1 : 1
  const valid = (s: Kernel) => {
    const m = measure(s)
    if (!m.valid || m.solidCount !== 1 || !(m.volumeMm3 > 0))
      throw Error('外形重建未得到一个有效实体，请减小变形或重选外壁')
    return m
  }
  const { face } = locateFace(r, base, spec.point)
  // Check the whole curved backing, not just the center ray.
  const skin = curves.map((row, i) =>
    row.map(([x, y], j): Triple => [x, y, frame.skin[i][j] - 0.09]),
  )
  const foot = skinSolid(r, frame, skin, -0.24)
  valid(foot)
  if (volume(r, cut(r, foot, base)) > 1e-6)
    throw Error('外壁曲率变化过大、过薄或跨过开口，请缩小范围')
  const tool = skinSolid(r, frame, curves, -sign * 0.21)
  valid(tool)
  const low = Math.min(...frame.skin.flat())
  const high = Math.max(...frame.skin.flat())
  if (
    volume(
      r,
      cut(
        r,
        tool,
        block(
          r,
          frame,
          spec,
          low + Math.min(-0.25, spec.rise - 0.03),
          high + Math.max(0.25, spec.rise + 0.03),
        ),
      ),
    ) > 1e-6
  )
    throw Error('过渡超出限定范围，请缩小选区')
  // Reject a cutter reaching any other trimmed face, even a hidden internal hole.
  // For contraction the clearance to all protected faces is a conservative wall bound.
  let wall = Infinity
  const { faces, selected, probes } = outerPatch(r, base, face, frame, spec)
  const [min, max] = tool.boundingBox.bounds
  const protectedFaces = faces
    .filter((other) => !selected.has(other))
    .map((other) => {
      const [lo, hi] = enclosure(r, other)
      const lowerBound = Math.hypot(
        ...lo.map((x: number, i: number) => Math.max(0, x - max[i], min[i] - hi[i])),
      )
      return { other, lowerBound }
    })
    .sort((a, b) => a.lowerBound - b.lowerBound)
  for (const { other, lowerBound } of protectedFaces) {
    if (lowerBound > (inward ? wall : 0.0001)) break
    const gap = r.measureDistanceBetween(tool, other)
    if (!(gap > 0.0001)) throw Error('外形触及内腔或其他面，请缩小范围或减小内收量')
    wall = Math.min(wall, gap)
  }
  if (inward && (!(wall >= spec.minWall! - 0.0001) || !Number.isFinite(wall)))
    throw Error('内收后距保护面仅 ' + round(wall) + ' mm，低于最小壁厚 ' + spec.minWall + ' mm')
  const model = inward ? cut(r, base, tool, false) : extend(r, base, tool)
  valid(model)
  const blob = await model.blobSTEP()
  const check = await r.importSTEP(blob)
  const measurements = valid(check)
  progress?.('增材核对')
  const { added, removed } = solidDifference(r, base, check, model, () => progress?.('去料核对'))
  const actual = inward ? removed : added
  const delta = volume(r, actual)
  const expected = inward ? common(r, base, tool) : cut(r, tool, base)
  if (
    !(delta > 0.001) ||
    Math.abs(delta - volume(r, expected)) > Math.max(0.001, delta * 0.002) ||
    volume(r, inward ? added : removed) > 0.0001 ||
    volume(r, cut(r, actual, tool)) > 0.0001 ||
    volume(r, cut(r, expected, actual)) > 0.0001
  )
    throw Error('回读 STEP 的变化超出选区或原结构发生变动，不能采纳')
  let samples = 0,
    deviation = 0,
    rise = 0
  progress?.('截面复测')
  const stations: Triple[] = []
  for (const i of [1, 2, 3]) {
    const row = curves[i]
    for (const t of [-0.5, 0, 0.5])
      stations.push(t < 0 ? cubic(row.slice(0, 4), 1 + t) : cubic(row.slice(3), t))
  }
  const points = [...stations, ...probes]
  const inputSections = gridSections(r, base, frame, points)
  const outputSections = gridSections(r, check, frame, points)
  points.forEach(([x, y, z], index) => {
    const seam = index >= stations.length
    const before = inputSections[index]
    const after = outputSections[index]
    if (
      !before.length ||
      before.length !== after.length ||
      before.some(
        ([a, b], k) =>
          Math.abs(a - after[k][0]) > 0.001 ||
          (k < before.length - 1 && Math.abs(b - after[k][1]) > 0.001),
      )
    )
      throw Error('回读时内壁截面发生变化，请重新选区')
    const height = after.at(-1)![1]
    const original = before.at(-1)![1]
    if (!seam && x === 0 && y === 0) rise = height
    if (seam) {
      // Compare to the requested displacement on the *original* surface.
      // Comparing to the fitted skin alone would miss a bridged valley.
      const u = (2 * Math.abs(x)) / spec.length
      const v = (2 * y) / spec.width
      const rim = -sign * 0.12
      z = original + rim + (spec.rise - rim) * (1 - v * v) ** 2 * (1 - u) ** 2 * (1 + 2 * u)
    }
    deviation = Math.max(deviation, Math.abs(height - (inward ? Math.min : Math.max)(z, original)))
    samples++
  })
  if (deviation > 0.01 || Math.abs(rise - spec.rise) > 0.01)
    throw Error('重建偏差超过 0.01 mm，请缩小范围或重选较平缓外壁')
  const report: FormReport = {
    faces: selected.size,
    samples,
    deviation: round(deviation),
    rise: round(rise),
    added: inward ? 0 : round(delta),
    removed: inward ? round(delta) : 0,
    relief: round(high - low),
    wall: inward ? round(wall) : undefined,
  }
  return { shape: check, bytes: Buffer.from(await blob.arrayBuffer()), measurements, report }
}
