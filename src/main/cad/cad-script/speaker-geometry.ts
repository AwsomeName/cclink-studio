import { common, cut } from './shape-operations'
import { enclosure } from './shape-bounds'
import type { FormProgress } from './form-phases'
import { solidDifference } from './solid-difference'
import { bendIssue, wireProfile } from '../../../shared/cad/wire-route'
import type { CadScriptMeasurements } from '../../../shared/cad/cad-script'
import {
  fitOrientation,
  type SurfacePoint,
  type Closure,
  type FitAxis,
  type FitReport,
  type SpeakerFit,
  type Triple,
} from '../../../shared/cad/speaker-fit'

// Only called inside the disposable modelling worker. No agent-provided code is run here.
type Kernel = Record<string, any>
const rounded = (n: number) => {
  if (!Number.isFinite(n)) throw Error('无效几何读数')
  return Math.round(n * 1e6) / 1e6
}

export function section(
  r: Kernel,
  shape: Kernel,
  point: Triple,
  axis: FitAxis,
): [number, number][] {
  const index = 'XYZ'.indexOf(axis[1])
  const a: Triple = [...point],
    b: Triple = [...point]
  const [lo, hi] = enclosure(r, shape)
  a[index] = lo[index] - 1
  b[index] = hi[index] + 1
  const hits = common(r, shape, r.makeLine(a, b))
  return hits.edges
    .map((edge: Kernel) => {
      const start = rounded(edge.startPoint.toTuple()[index])
      const end = rounded(edge.endPoint.toTuple()[index])
      return [Math.min(start, end), Math.max(start, end)]
    })
    .sort((x: Triple, y: Triple) => x[0] - y[0])
}

// The picked STL triangle is only a hint. Use the closest point on one trimmed STEP face.
export function locateSurface(r: Kernel, base: Kernel, point: Triple): SurfacePoint {
  const { point: hit, normal } = locateFace(r, base, point)
  return { point: hit, normal }
}
export function locateFace(r: Kernel, base: Kernel, point: Triple) {
  const vertex = r.makeVertex(point)
  const tool = new r.DistanceTool()
  const matches: { gap: number; face: Kernel }[] = []
  for (const face of base.faces) {
    const [a, b] = enclosure(r, face)
    if (point.some((v, i) => v < a[i] - 0.1 || v > b[i] + 0.1)) continue
    const gap = tool.distanceBetween(vertex, face)
    if (gap <= 0.1) matches.push({ gap, face })
  }
  matches.sort((a, b) => a.gap - b.gap)
  if (!matches.length || (matches[1] && matches[1].gap - matches[0].gap < 0.001))
    throw Error('点选处离曲面过远或靠近交界，请在面内重新点选')
  const face = matches[0].face
  tool.distanceBetween(vertex, face)
  if (tool.wrapped.NbSolution() !== 1) throw Error('曲面投影不唯一，请重新点选')
  const hit = tool.wrapped.PointOnShape2(1)
  const center: Triple = [hit.X(), hit.Y(), hit.Z()]
  const normal = face.normalAt(center).normalized().toTuple() as Triple
  if (Math.abs(Math.hypot(...normal) - 1) > 1e-7 || ![...center, ...normal].every(Number.isFinite))
    throw Error('曲面法向无效')
  return { point: center, normal, face }
}

const origin = (f: SpeakerFit): Triple => [f.x, f.y, f.z]
const dot = (a: Triple, b: Triple) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export function outward(f: SpeakerFit): Triple {
  if (f.curve) return f.curve.normal
  const n: Triple = [0, 0, 0]
  n['XYZ'.indexOf(f.axis[1])] = f.axis[0] === '+' ? 1 : -1
  return n
}
// Signed distance along the installation normal. The opening is zero, the seat is negative.
function normalSection(r: Kernel, shape: Kernel, fit: SpeakerFit): [number, number][] {
  return sectionsAlong(r, shape, origin(fit), outward(fit))
}

export function sectionsAlong(r: Kernel, shape: Kernel, p: Triple, n: Triple): [number, number][] {
  const span =
    Math.max(
      ...enclosure(r, shape).map((c) =>
        Math.hypot(...c.map((v, i) => Math.abs(v) + Math.abs(p[i]))),
      ),
    ) + 10
  const end = (d: number) => p.map((v, i) => v + d * n[i])
  const coord = (v: Triple) => rounded(dot(v, n) - dot(p, n))
  return shape
    .intersect(r.makeLine(end(-span), end(span)))
    .edges.map((e: Kernel) => {
      const a = coord(e.startPoint.toTuple()),
        b = coord(e.endPoint.toTuple())
      return [Math.min(a, b), Math.max(a, b)]
    })
    .sort((a: Triple, b: Triple) => a[0] - b[0])
}
function place(s: Kernel, f: SpeakerFit) {
  const { degrees, direction } = fitOrientation(f)
  if (f.turn) s = s.rotate(f.turn, [0, 0, 0], [0, 0, 1])
  if (degrees) s = s.rotate(degrees, [0, 0, 0], direction)
  return s.translate(origin(f))
}
function body(r: Kernel, f: SpeakerFit, lo: number, hi: number, pad = 0) {
  const w = f.width / 2 + pad,
    l = f.length / 2 + pad
  return place(
    f.shape === 'round'
      ? r.makeCylinder(w, hi - lo, [0, 0, lo])
      : r.makeBox([-w, -l, lo], [w, l, hi]),
    f,
  )
}
function lead(r: Kernel, f: SpeakerFit, lo: number, hi: number, pad?: number) {
  const w = f.wire!
  if (w.bend) {
    const path = wireProfile(w, f.width / 2, pad)
    const pen = r.draw(path.start)
    for (const { via, end } of path.segments)
      if (via) pen.threePointsArcTo(end, via)
      else pen.lineTo(end)
    return place(
      pen
        .close()
        .sketchOnPlane('XY', lo)
        .extrude(hi - lo),
      f,
    )
  }
  // Start the cutting tool inside the speaker pocket, to connect even on a circular rim.
  const start = pad === undefined ? f.width / 2 : 0
  const half = w.width / 2 + (pad ?? 0)
  return place(r.makeBox([start, -half, lo], [f.width / 2 + w.length + (pad ?? 0), half, hi]), f)
}
function volume(r: Kernel, s: Kernel) {
  return Math.abs(rounded(r.measureVolume(s)))
}
function contact(r: Kernel, a: Kernel, b: Kernel) {
  const overlap = volume(r, a.intersect(b))
  return { overlap, distance: overlap > 0 ? 0 : rounded(r.measureDistanceBetween(a, b)) }
}
function validatePlacement(r: Kernel, base: Kernel, fit: SpeakerFit) {
  if (fit.curve) {
    const snap = locateSurface(r, base, origin(fit))
    if (
      dot(snap.normal, fit.curve.normal) < 1 - 1e-9 ||
      snap.point.some((x, i) => Math.abs(x - origin(fit)[i]) > 0.0001)
    )
      throw Error('安装基准已变化，请重新贴合曲面')
  }
  const w = fit.wire
  const issue = w && bendIssue(w, fit.minWall)
  if (issue) throw Error(issue)
  if (
    w &&
    (w.depth > fit.depth ||
      w.width + 2 * w.gap >= (fit.shape === 'round' ? fit.width : fit.length) ||
      w.length <= fit.clearance)
  )
    throw Error('线槽深度不能超过喇叭槽深，槽宽须小于出线侧尺寸，出线长度须超过每侧余量')
}
export function references(r: Kernel, f: SpeakerFit) {
  const w = f.wire
  return {
    speaker: body(r, f, -f.depth, f.height - f.depth),
    wire: w ? lead(r, f, -w.depth, w.thickness - w.depth) : null,
    coverGap: f.cover === null ? null : rounded(f.cover + f.depth - f.height),
    wireGap: w && f.cover !== null ? rounded(f.cover + w.depth - w.thickness) : null,
  }
}
function closure(
  r: Kernel,
  base: Kernel,
  fit: SpeakerFit,
  refs: ReturnType<typeof references>,
  lid?: Kernel,
): Closure | null {
  if (!fit.lid) return null
  if (!lid) throw Error('未读到盖板 STEP')
  const shell = contact(r, lid, base)
  const speaker = contact(r, lid, refs.speaker)
  const wire = refs.wire ? contact(r, lid, refs.wire) : null
  const issues: string[] = []
  if (!normalSection(r, lid, fit).some(([, b]) => b > -fit.depth))
    issues.push('盖板未覆盖喇叭中心，请核对装配坐标与朝向')
  if (shell.overlap > 0) issues.push('盖板与壳体干涉 ' + shell.overlap + ' mm³')
  for (const [label, c] of [
    ['喇叭', speaker],
    ['线束', wire],
  ] as const) {
    if (!c) continue
    if (c.overlap > 0) issues.push('盖板压住' + label + ' ' + c.overlap + ' mm³')
    else if (c.distance < fit.lid.gap)
      issues.push(label + '到盖板仅 ' + c.distance + ' mm，低于要求 ' + fit.lid.gap + ' mm')
  }
  return { shell, speaker, wire, issues }
}
export function checkContact(r: Kernel, base: Kernel, fit: SpeakerFit, lid?: Kernel) {
  validatePlacement(r, base, fit)
  const refs = references(r, fit)
  return {
    kind: 'check' as const,
    ...contact(r, base, refs.speaker),
    wire: refs.wire ? contact(r, base, refs.wire) : null,
    coverGap: refs.coverGap,
    wireGap: refs.wireGap,
    closure: closure(r, base, fit, refs, lid),
  }
}

export async function buildPocket(
  r: Kernel,
  base: Kernel,
  fit: SpeakerFit,
  measure: (s: Kernel) => CadScriptMeasurements,
  lid?: Kernel,
  progress?: FormProgress,
) {
  validatePlacement(r, base, fit)
  const { height, depth, clearance, minWall, axis, wire: w } = fit
  const epsilon = 0.0001
  const sectionsOf = (shape: Kernel) =>
    fit.curve ? normalSection(r, shape, fit) : section(r, shape, origin(fit), axis)
  const sections = sectionsOf(base)
  const index = 'XYZ'.indexOf(axis[1])
  const sign = fit.curve || axis[0] === '+' ? 1 : -1
  const top = fit.curve ? 0 : origin(fit)[index]
  const seat = top - sign * depth
  if (
    !sections.some(([a, b]) => {
      const recess = sign * (top - (sign > 0 ? b : a))
      return recess >= -0.05 && recess <= depth + 0.0001
    })
  )
    throw Error('开口基准未贴合该方向的实体表面，请点选安装面并检查朝向')
  const refs = references(r, fit)
  const { speaker, wire, coverGap, wireGap } = refs
  if (coverGap !== null && coverGap < 0)
    throw Error('合盖净高不足 ' + -coverGap + ' mm，请调整位置或厚度')
  if (wireGap !== null && wireGap < 0) throw Error('合盖压线，线束净高不足 ' + -wireGap + ' mm')
  // For curved walls, the user bounds how much the surface may rise or fall from the tangent.
  const rise = fit.curve?.relief ?? 0.1
  const drop = fit.curve?.relief ?? Math.min(0.05, depth / 2, (w?.depth ?? depth) / 2)
  if (drop >= Math.min(depth, w?.depth ?? depth))
    throw Error('曲面起伏上限须小于喇叭槽和线槽的深度')
  const main = body(r, fit, -depth, rise, clearance)
  const cutter = w ? main.fuse(lead(r, fit, -w.depth, rise, w.gap)) : main
  if (fit.guard) {
    const n = outward(fit)
    const g = fit.guard
    const delta = dot([g.x - fit.x, g.y - fit.y, g.z - fit.z], n)
    const center = [g.x, g.y, g.z].map((v, i) => v - n[i] * (delta + depth))
    const column = r.makeCylinder(g.radius, depth + rise, center, n)
    if (
      volume(r, column.intersect(cutter)) > 0 ||
      rounded(r.measureDistanceBetween(column, cutter)) <= epsilon
    )
      throw Error('开槽触及保护柱，请移开槽位或复核保护范围')
  }
  const floor = body(r, fit, -depth - minWall, -depth, clearance)
  const side = body(r, fit, -depth, -drop, clearance + minWall).cut(cutter)
  const bounds: [Kernel, string][] = [
    [floor, '槽底'],
    [side, '侧壁'],
  ]
  if (w) {
    // Remove the common junction before checking the web beside and beneath the wire.
    bounds.push([
      lead(r, fit, -w.depth - minWall, -drop, w.gap + minWall).cut(cutter),
      '线槽底部或侧壁',
    ])
  }
  function checkWalls(shape: Kernel) {
    for (const [zone, name] of bounds)
      if (volume(r, cut(r, zone, shape)) > epsilon)
        throw Error(name + '预留不足，请调整槽深、位置或复核曲面起伏')
  }
  checkWalls(base)
  const entryTop = Math.max(rise + 1, height, w?.thickness ?? 0)
  if (
    volume(r, common(r, base, body(r, fit, rise, entryTop, clearance))) > epsilon ||
    (w && volume(r, lead(r, fit, rise, entryTop, w.gap).intersect(base)) > epsilon)
  )
    throw Error('开口前方有遮挡或超出曲面起伏上限，请复核安装方向与进入空间')
  const candidate = cut(r, base, cutter, false)
  const bytes = Buffer.from(await (await candidate.blobSTEP()).arrayBuffer())
  const shape = await r.importSTEP(new Blob([bytes]))
  const measurements = measure(shape)
  if (!measurements.valid || measurements.solidCount !== 1 || !(measurements.volumeMm3 > 0))
    throw Error('STEP 回读未得到一个有效实体')
  // Measure the local difference directly. Subtracting two large volumes loses
  // precision on trimmed curved faces. Validate the symmetric difference too.
  const { removed: actual, added } = solidDifference(r, base, shape, candidate)
  const removed = volume(r, actual)
  const intendedShape = common(r, base, cutter)
  const intended = volume(r, intendedShape)
  const tolerance = Math.max(epsilon, intended * 0.000001)
  if (
    removed <= epsilon ||
    Math.abs(removed - intended) > tolerance ||
    volume(r, cut(r, intendedShape, actual)) > tolerance
  )
    throw Error('去料体积与预定范围不一致')
  progress?.('开槽保护区核对')
  const protectedDelta = rounded(volume(r, added) + volume(r, cut(r, actual, cutter)))
  if (protectedDelta > tolerance) throw Error('受保护区域发生变化')
  checkWalls(shape)
  const overlapAfter = volume(r, common(r, shape, speaker))
  const wireAfter = wire ? volume(r, common(r, shape, wire)) : null
  if (
    overlapAfter > epsilon ||
    (wireAfter ?? 0) > epsilon ||
    volume(r, common(r, shape, cutter)) > epsilon
  )
    throw Error('回读后喇叭、线束或预留空间仍与外壳干涉')
  const afterSections = sectionsOf(shape)
  const segment = afterSections.find(([a, b]) => Math.abs((sign > 0 ? b : a) - seat) < 0.001)
  if (!segment || segment[1] - segment[0] < minWall - 0.0001)
    throw Error('回读未找到指定深度的槽底或中心余厚不足')
  const closed = closure(r, shape, fit, refs, lid)
  if (closed?.issues.length) throw Error(closed.issues.join('。'))
  const report: FitReport = {
    overlapBefore: volume(r, common(r, base, speaker)),
    overlapAfter,
    removed,
    wall: rounded(segment[1] - segment[0]),
    coverGap,
    sections,
    afterSections,
    protectedDelta,
    wireBefore: wire ? volume(r, common(r, base, wire)) : null,
    wireAfter,
    wireGap,
    closure: closed,
  }
  return { report, shape, bytes, measurements }
}
