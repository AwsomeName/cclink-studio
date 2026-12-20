/** Shared geometry for live clearance, ratsnest, drag and pre-commit connectivity. */
import type { PcbPad } from './kicad-pcb'
import { padOutline } from './kicad-pcb-render'
import { arcDistance, circleThrough, segmentDistance } from './kicad-pcb-shapes'
import type { Point } from './kicad-schematic'
export type ClearanceShape =
  | { kind: 'capsule'; a: Point; b: Point; radius: number }
  | { kind: 'circle'; center: Point; radius: number }
  | { kind: 'polygon'; points: Point[]; radius?: number }
  | CopperArc
  | { kind: 'polyline'; points: Point[] }

export function insidePolygon(point: Point, polygon: Point[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i]
    const b = polygon[j]
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside
    }
  }
  return inside
}

function segmentSegmentDistance(a: Point, b: Point, c: Point, d: Point): number {
  if (segmentsIntersect(a, b, c, d)) return 0
  return Math.min(
    segmentDistance(a, c, d),
    segmentDistance(b, c, d),
    segmentDistance(c, a, b),
    segmentDistance(d, a, b),
  )
}

function orientation(p: Point, q: Point, r: Point): number {
  const value = (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y)
  return Math.abs(value) < 1e-12 ? 0 : value > 0 ? 1 : 2
}

function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const o1 = orientation(a, b, c)
  const o2 = orientation(a, b, d)
  const o3 = orientation(c, d, a)
  const o4 = orientation(c, d, b)
  return o1 !== o2 && o3 !== o4 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0
}

/** Distance from segment a–b (zero width) to the edge of `shape`; 0 when they overlap. */
export function distanceTo(shape: ClearanceShape, a: Point, b: Point): number {
  switch (shape.kind) {
    case 'arc':
      return Math.max(0, arcSegmentDistance(shape, a, b) - shape.radius)
    case 'capsule':
      return Math.max(0, segmentSegmentDistance(a, b, shape.a, shape.b) - shape.radius)
    case 'circle':
      return Math.max(0, segmentDistance(shape.center, a, b) - shape.radius)
    case 'polygon': {
      if (insidePolygon(a, shape.points) || insidePolygon(b, shape.points)) return 0
      let best = Infinity
      const points = shape.points
      for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1)
        best = Math.min(best, segmentSegmentDistance(a, b, points[j], points[i]))
      return Math.max(0, best - (shape.radius ?? 0))
    }
    case 'polyline': {
      let best = Infinity
      for (let i = 1; i < shape.points.length; i += 1)
        best = Math.min(best, segmentSegmentDistance(a, b, shape.points[i - 1], shape.points[i]))
      return best
    }
  }
}

// The points are support points for the spatial bounds and the eight PNS
// planes only. Connectivity and clearance use the circular centreline.
interface CopperArc {
  kind: 'arc'
  start: Point
  mid: Point
  end: Point
  center: Point
  r: number
  radius: number
  points: Point[]
  from: number
  sweep: number
}
const tau = Math.PI * 2
const turn = (value: number) => ((value % tau) + tau) % tau
function onSweep(arc: CopperArc, p: Point) {
  const angle = Math.atan2(p.y - arc.center.y, p.x - arc.center.x)
  return turn((angle - arc.from) * Math.sign(arc.sweep)) <= Math.abs(arc.sweep) + 1e-12
}
export function copperArc(start: Point, mid: Point, end: Point, radius: number): CopperArc | null {
  const circle = circleThrough(start, mid, end)
  if (!circle) return null
  const { center, radius: r } = circle
  const angle = (p: Point) => Math.atan2(p.y - center.y, p.x - center.x)
  const from = angle(start),
    to = turn(angle(end) - from)
  const sweep = turn(angle(mid) - from) <= to ? to : to - tau
  const arc: CopperArc = {
    kind: 'arc',
    start,
    mid,
    end,
    center,
    r,
    radius,
    from,
    sweep,
    points: [start, end],
  }
  for (let i = 0; i < 8; i++) {
    const angle = (i * tau) / 8
    const p = { x: center.x + r * Math.cos(angle), y: center.y + r * Math.sin(angle) }
    if (onSweep(arc, p)) arc.points.push(p)
  }
  return arc
}

// The minimum occurs at an endpoint, a crossing, or a common normal.
// Return the interior candidates as well for retaining stationary joints.
export function arcContacts(arc: CopperArc, a: Point, b: Point): Point[] {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    len = Math.hypot(dx, dy)
  if (!len) return []
  const ux = dx / len,
    uy = dy / len
  const t = (arc.center.x - a.x) * ux + (arc.center.y - a.y) * uy
  const at = (s: number) => ({ x: a.x + s * ux, y: a.y + s * uy })
  const foot = at(t)
  const d = Math.hypot(foot.x - arc.center.x, foot.y - arc.center.y)
  const candidates = t >= 0 && t <= len ? [foot] : []
  if (d <= arc.r) {
    const offset = Math.sqrt((arc.r - d) * (arc.r + d))
    for (const s of [t - offset, t + offset]) if (s >= 0 && s <= len) candidates.push(at(s))
  }
  return candidates.filter((p) => onSweep(arc, p))
}
const toArc = (arc: CopperArc, p: Point) => arcDistance(p, arc.start, arc.mid, arc.end)
function arcSegmentDistance(arc: CopperArc, a: Point, b: Point) {
  let best = Math.min(
    toArc(arc, a),
    toArc(arc, b),
    segmentDistance(arc.start, a, b),
    segmentDistance(arc.end, a, b),
  )
  for (const p of arcContacts(arc, a, b)) best = Math.min(best, toArc(arc, p))
  return best
}
function arcsDistance(a: CopperArc, b: CopperArc) {
  let best = Math.min(toArc(a, b.start), toArc(a, b.end), toArc(b, a.start), toArc(b, a.end))
  const dx = b.center.x - a.center.x,
    dy = b.center.y - a.center.y,
    d = Math.hypot(dx, dy)
  if (!d) return best
  const ux = dx / d,
    uy = dy / d
  for (const sign of [-1, 1]) {
    const p = { x: a.center.x + sign * a.r * ux, y: a.center.y + sign * a.r * uy }
    if (onSweep(a, p)) best = Math.min(best, toArc(b, p))
  }
  if (d <= a.r + b.r && d >= Math.abs(a.r - b.r)) {
    const t = (a.r * a.r - b.r * b.r + d * d) / (2 * d)
    const h = Math.sqrt(Math.max(0, a.r * a.r - t * t))
    for (const s of [-h, h]) {
      const p = { x: a.center.x + t * ux - s * uy, y: a.center.y + t * uy + s * ux }
      if (onSweep(a, p) && onSweep(b, p)) return 0
    }
  }
  return best
}
export function distanceFromArc(arc: CopperArc, shape: ClearanceShape): number {
  if (shape.kind === 'arc') return Math.max(0, arcsDistance(arc, shape) - shape.radius)
  if (shape.kind === 'circle') return Math.max(0, toArc(arc, shape.center) - shape.radius)
  if (shape.kind === 'capsule')
    return Math.max(0, arcSegmentDistance(arc, shape.a, shape.b) - shape.radius)
  if (shape.kind === 'polygon' && insidePolygon(arc.start, shape.points)) return 0
  let best = Infinity
  const pts = shape.points
  for (let i = shape.kind === 'polygon' ? 0 : 1; i < pts.length; i++)
    best = Math.min(best, arcSegmentDistance(arc, pts[i], pts[(i + pts.length - 1) % pts.length]))
  return Math.max(0, best - (shape.kind === 'polygon' ? (shape.radius ?? 0) : 0))
}

/** For routing paths, edge graphics and DSN export. Limit chord error to 1 µm on normal boards. */
export function arcPoints(start: Point, mid: Point, end: Point): Point[] {
  const arc = copperArc(start, mid, end, 0)
  if (!arc) return [start, end]
  const { center, r, from, sweep } = arc
  const count = Math.min(8192, Math.max(32, Math.ceil(Math.abs(sweep) / Math.sqrt(0.008 / r))))
  return Array.from({ length: count + 1 }, (_, i) =>
    i === 0
      ? start
      : i === count
        ? end
        : {
            x: center.x + Math.cos(from + (sweep * i) / count) * r,
            y: center.y + Math.sin(from + (sweep * i) / count) * r,
          },
  )
}

export function padShape(
  center: Point,
  pad: PcbPad,
): Extract<ClearanceShape, { kind: 'circle' | 'polygon' }> {
  if (pad.shape === 'circle') return { kind: 'circle', center, radius: pad.size.x / 2 }
  // An oval is a degenerate rounded rectangle. Its inner rectangle
  // collapses to a segment or point. Expand the core by the true radius
  // instead of using the inscribed polygon drawn by the renderer.
  if (pad.shape === 'oval' || pad.shape === 'roundrect') {
    const ratio = pad.shape === 'oval' ? 0.5 : Math.max(0, Math.min(0.5, pad.roundrectRatio))
    const radius = Math.min(pad.size.x, pad.size.y) * ratio
    const size = { x: pad.size.x - 2 * radius, y: pad.size.y - 2 * radius }
    return { kind: 'polygon', points: padOutline(center, { ...pad, shape: 'rect', size }), radius }
  }
  return { kind: 'polygon', points: padOutline(center, pad) }
}

// A copper span is a closed capsule. Use the same distance calculation for
// point-like items (a == b) and full tracks, including perpendicular crossings.
export const contactEpsilon = 1e-6
export function touches(shape: ClearanceShape, a: Point, b: Point, radius: number) {
  return distanceTo(shape, a, b) <= radius + contactEpsilon
}
export function crossingPoint(a: Point, b: Point, c: Point, d: Point): Point | undefined {
  if (!segmentsIntersect(a, b, c, d)) return
  const dx = b.x - a.x,
    dy = b.y - a.y,
    ex = d.x - c.x,
    ey = d.y - c.y
  const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / (dx * ey - dy * ex)
  return { x: a.x + t * dx, y: a.y + t * dy }
}

// Clip the centreline to each grid column expanded by the copper radius.
// Only rows reached in that column can touch it, including corner grazes.
// Handles either direction, vertical lines and zero-length spans.
export function visitCopperCells(
  box: { minX: number; minY: number; maxX: number; maxY: number },
  span: Extract<ClearanceShape, { kind: 'capsule' }> | undefined,
  cell: number,
  visit: (x: number, y: number) => void,
) {
  const x0 = Math.floor(box.minX / cell),
    x1 = Math.floor(box.maxX / cell)
  const y0 = Math.floor(box.minY / cell),
    y1 = Math.floor(box.maxY / cell)
  if (!span || x0 === x1 || y0 === y1 || span.a.x === span.b.x) {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) visit(x, y)
    return
  }
  const [a, b] = span.a.x < span.b.x ? [span.a, span.b] : [span.b, span.a]
  const slope = (b.y - a.y) / (b.x - a.x)
  for (let x = x0; x <= x1; x++) {
    const first = a.y + Math.max(0, x * cell - span.radius - a.x) * slope
    const last = a.y + Math.min(b.x - a.x, (x + 1) * cell + span.radius - a.x) * slope
    const low = Math.max(
      y0,
      Math.floor((Math.min(first, last) - span.radius - contactEpsilon) / cell),
    )
    const high = Math.min(
      y1,
      Math.floor((Math.max(first, last) + span.radius + contactEpsilon) / cell),
    )
    for (let y = low; y <= high; y++) visit(x, y)
  }
}
