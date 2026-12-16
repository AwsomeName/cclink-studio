import { hingeAxis, type Hinge, type Cable } from '../../../shared/cad/hinge'
import {
  cablePath,
  criticalAngles,
  delta,
  norm,
  dot,
  cross,
  rotatePoint,
  type CableBand,
  type CableIssue,
  type CableReading,
  type CableReport,
} from '../../../shared/cad/hinge-cable'
import type { Triple } from '../../../shared/cad/speaker-fit'

type Kernel = Record<string, any>
type Path = ReturnType<typeof cablePath>
type Site = { center: Triple; surface: Triple; gap: number }
type Body = { name: string; shape: Kernel; moving: boolean }
const epsilon = 1e-5
const opposing = 0.95

// Extrema of the *whole* trimmed arc against each STEP solid, in that
// solid's local coordinates. Distances include the spherical end caps.
function nearest(tool: Kernel, probe: Kernel, body: Body, h: Hinge, t: number): Site {
  try {
    const gap = tool.distanceBetween(probe, body.shape)
    const d = tool.wrapped
    if (!Number.isFinite(gap) || gap < 0 || !d.IsDone() || !d.NbSolution())
      throw Error(body.name + ' 软线间距计算失败')
    function read(p: Kernel): Triple {
      try {
        const v: Triple = [p.X(), p.Y(), p.Z()]
        if (!v.every(Number.isFinite)) throw Error('软线最近点无效')
        return body.moving ? rotatePoint(h, v, t) : v
      } finally {
        p.delete()
      }
    }
    return {
      gap: d.InnerSolution() ? 0 : gap,
      center: read(d.PointOnShape1(1)),
      surface: read(d.PointOnShape2(1)),
    }
  } finally {
    probe.delete()
  }
}

function inspectAt(r: Kernel, tool: Kernel, h: Hinge, c: Cable, bodies: Body[], angle: number) {
  const path = cablePath(h, c, angle)
  const issues = new Map<CableIssue, CableReading>()
  const local = (body: Body, p: Triple) => (body.moving ? rotatePoint(h, p, -angle) : p)
  const hits = bodies.map((body) => {
    const a = local(body, path.a),
      b = local(body, path.b)
    const curve =
      path.d < 1e-7
        ? r.makeVertex(a)
        : path.sag < 1e-6
          ? r.makeLine(a, b)
          : r.makeThreePointArc(a, local(body, path.at(0.5)), b)
    return nearest(tool, curve, body, h, angle)
  })
  const closest = hits.reduce((i, v, j) => (v.gap < hits[i].gap ? j : i), 0)
  const reading: CableReading = {
    angle,
    point: hits[closest].center,
    part: bodies[closest].name,
    clearance: hits[closest].gap - c.diameter / 2,
  }
  const mid = { ...reading, part: '软线', point: path.at(0.5) }
  if (path.d > c.length) issues.set('short', mid)
  if (!path.valid) issues.set('invalid', mid)
  if (path.radius < Math.max(c.radius, c.diameter / 2 + epsilon)) issues.set('bend', mid)
  if (path.sag > c.space) issues.set('space', mid)
  if (path.exit <= 0) issues.set('exit', mid)
  let throat: CableReading | undefined
  // A small distance to two different points on the wire is not a pinch.
  // Check the opposite solid at the same station, in both directions.
  for (let j = 1; j < bodies.length; j++) {
    for (const i of [0, j]) {
      const k = i === 0 ? j : 0
      const p = hits[i].center
      const other = nearest(tool, r.makeVertex(local(bodies[k], p)), bodies[k], h, angle)
      const first = i === 0 ? hits[i] : other,
        second = i === 0 ? other : hits[i]
      const u = delta(first.surface, p),
        v = delta(second.surface, p)
      if (first.gap < epsilon || second.gap < epsilon || dot(u, v) > -opposing * norm(u) * norm(v))
        continue
      const opening = norm(delta(first.surface, second.surface))
      if (throat?.opening === undefined || opening < throat.opening) {
        throat = {
          angle,
          point: p,
          part: '镜框 / ' + bodies[j].name,
          opening,
          clearance: opening - c.diameter,
          sides: [first.surface, second.surface],
        }
      }
    }
  }
  if (throat && throat.clearance <= epsilon) issues.set('pinch', throat)
  else if (throat && throat.clearance < c.margin) issues.set('clearance', throat)
  if (reading.clearance <= epsilon && !issues.has('pinch')) issues.set('rub', reading)
  else if (reading.clearance < c.margin / 2 && !issues.has('pinch') && !issues.has('clearance'))
    issues.set('clearance', reading)
  const pairBound =
    (hits[0].gap + Math.min(...hits.slice(1).map((hit) => hit.gap))) * Math.sqrt((1 + opposing) / 2)
  return { path, issues, reading, throat, mid, pairBound }
}
type Pose = ReturnType<typeof inspectAt>

// Each cell is split at every chord extremum. The half-angle, sag and
// transverse chord then have endpoint extrema too. Work in both local frames:
// one endpoint is stationary and the other moves by at most 'travel'.
function separated(c: Cable, a: Path, m: Pose, b: Path, travel: number) {
  const p = m.path
  if (!a.valid || !b.valid || Math.max(a.d, b.d) > c.length) return false
  const dh = Math.max(Math.abs(a.half - p.half), Math.abs(b.half - p.half))
  const direction = travel / Math.min(a.d, b.d)
  const side = travel / Math.min(a.lateral, b.lateral)
  const bow = side + (c.bow === 'up' || c.bow === 'down' ? direction : 0)
  if ((c.exitA !== 'free' || c.exitB !== 'free') && p.exit <= direction + bow + dh) return false
  // Parameterise by fractional arc length. The axial and lateral coefficients
  // are integrals of cos(s*half) and sin(s*half) over disjoint subsets of
  // [0,1]. Their combined variation is bounded by length * dh / 4.
  const displacement =
    travel / 2 + c.length * (dh / 4 + direction / 2) + Math.max(a.sag, b.sag) * bow
  // Opposing vectors can deviate from collinearity. The cosine law gives
  // a conservative lower bound on the opening, even away from our witnesses.
  return (
    m.reading.clearance > c.margin / 2 + displacement + epsilon &&
    m.pairBound > c.diameter + c.margin + 2 * displacement + epsilon
  )
}

export function inspectCable(
  r: Kernel,
  h: Hinge,
  c: Cable,
  frame: Kernel,
  parts: Record<string, Kernel | null>,
): CableReport {
  const bodies: Body[] = [{ name: '镜框', shape: frame, moving: false }]
  for (const [name, shape] of Object.entries(parts))
    if (shape) bodies.push({ name, shape, moving: true })
  const axis = hingeAxis(h)
  const reach = Math.max(...[c.fixed, c.moving].map((p) => norm(cross(delta(p, h.from), axis))))
  const samples = new Map<number, Pose>()
  const tool = new r.DistanceTool()
  const ranges = new Map<CableIssue, CableBand[]>()
  let farthest: Pose | undefined,
    closest: CableReading | undefined,
    narrowest: CableReading | undefined
  function sample(angle: number) {
    const prev = samples.get(angle)
    if (prev) return prev
    const s = inspectAt(r, tool, h, c, bodies, angle)
    samples.set(angle, s)
    if (!farthest || s.path.d > farthest.path.d) farthest = s
    if (!closest || s.reading.clearance < closest.clearance) closest = s.reading
    if (s.throat && (!narrowest || s.throat.clearance < narrowest.clearance)) narrowest = s.throat
    return s
  }
  function add(issue: CableIssue, from: number, to: number, pose: Pose) {
    const list = ranges.get(issue) ?? []
    const last = list.at(-1)
    const hit = pose.issues.get(issue) ?? pose.reading
    if (last && last.to === from && last.sample.part === hit.part) {
      last.to = to
      if (
        issue === 'short'
          ? pose.path.d > sample(last.sample.angle).path.d
          : hit.clearance < last.sample.clearance
      )
        last.sample = hit
    } else list.push({ from, to, issue, sample: hit })
    ranges.set(issue, list)
  }
  function visit(lo: number, hi: number) {
    const mid = (lo + hi) / 2,
      width = Math.abs(hi - lo)
    const a = sample(lo),
      m = sample(mid),
      b = sample(hi)
    const poses = [a, m, b]
    const issues = new Set(poses.flatMap((v) => Array.from(v.issues.keys())))
    const travel = 2 * reach * Math.sin((width * Math.PI) / 720)
    if (!issues.size && separated(c, a.path, m, b.path, travel)) return
    const stable = issues.size && poses.every((p) => p.issues.size === issues.size)
    if (width > 0.125 && samples.size < 513 && (!stable || width > 1.5)) {
      visit(lo, mid)
      visit(mid, hi)
      return
    }
    if (!issues.size) add('unknown', lo, hi, m)
    for (const issue of issues) {
      const hits = poses.filter((p) => p.issues.has(issue))
      const worst = hits.reduce((x, y) =>
        (
          issue === 'short'
            ? x.path.d > y.path.d
            : x.issues.get(issue)!.clearance < y.issues.get(issue)!.clearance
        )
          ? x
          : y,
      )
      add(issue, lo, hi, worst)
    }
  }
  try {
    const stops = [
      ...new Set([
        ...Array.from({ length: 33 }, (_, i) => (h.angle * i) / 32),
        ...criticalAngles(h, c),
      ]),
    ].sort((a, b) => Math.abs(a) - Math.abs(b))
    stops.forEach(sample)
    for (let i = 1; i < stops.length; i++) visit(stops[i - 1], stops[i])
    if (!farthest || !closest) throw Error('没有软线测量结果')
    return {
      bands: Array.from(ranges.values())
        .flat()
        .sort((a, b) => Math.abs(a.from) - Math.abs(b.from)),
      farthest: farthest.mid,
      closest,
      narrowest,
      samples: samples.size,
    }
  } finally {
    tool.delete()
  }
}
