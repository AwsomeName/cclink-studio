/** Shared geometry for live clearance, ratsnest, drag and pre-commit connectivity. */
import type { PcbPad } from './kicad-pcb'
import { padOutline } from './kicad-pcb-render'
import { arcDistance, circleThrough, segmentDistance } from './kicad-pcb-shapes'
import type { Point } from './kicad-schematic'
export type ClearanceShape =
  | { kind: 'capsule'; a: Point; b: Point; radius: number }
  | { kind: 'circle'; center: Point; radius: number }
  | { kind: 'polygon'; points: Point[]; radius?: number; corners?: CopperArc[]; axisRect?: boolean }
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
      if (insideOutline(a, shape) || insideOutline(b, shape)) return 0
      let best = Infinity
      if (shape.corners)
        for (const corner of shape.corners) best = Math.min(best, arcSegmentDistance(corner, a, b))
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
export interface CopperArc {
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
function insideOutline(p: Point, shape: Extract<ClearanceShape, { kind: 'polygon' }>) {
  return (
    insidePolygon(p, shape.points) ||
    shape.corners?.some(
      (arc) => onSweep(arc, p) && Math.hypot(p.x - arc.center.x, p.y - arc.center.y) <= arc.r,
    )
  )
}
export function copperArc(start: Point, mid: Point, end: Point, radius: number): CopperArc | null {
  const circle = circleThrough(start, mid, end)
  if (!circle) return null
  const { center, radius: r } = circle
  const angle = (p: Point) => Math.atan2(p.y - center.y, p.x - center.x)
  const from = angle(start),
    to = turn(angle(end) - from)
  const sweep = turn(angle(mid) - from) <= to ? to : to - tau
  return arcSection(center, r, radius, from, sweep, start, mid, end)
}
function arcSection(
  center: Point,
  r: number,
  radius: number,
  from: number,
  sweep: number,
  start: Point,
  mid: Point,
  end: Point,
) {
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

function along(arc: CopperArc, angle: number) {
  return { x: arc.center.x + arc.r * Math.cos(angle), y: arc.center.y + arc.r * Math.sin(angle) }
}

// Local convex obstacles let a path start or finish on the concave side
// of an arc. Every subarc retains its exact circle and support extrema.
export function walkSections(arc: CopperArc) {
  const count = Math.min(
    8192,
    Math.ceil(Math.abs(arc.sweep) / Math.min(Math.PI / 32, Math.sqrt(0.08 / arc.r))),
  )
  const step = arc.sweep / count
  return Array.from({ length: count }, (_, i) => {
    const from = arc.from + i * step
    return arcSection(
      arc.center,
      arc.r,
      arc.radius,
      from,
      step,
      i ? along(arc, from) : arc.start,
      along(arc, from + step / 2),
      i === count - 1 ? arc.end : along(arc, from + step),
    )
  })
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
function arcsDistance(a: CopperArc, b: CopperArc, candidates?: Point[]) {
  let best = Math.min(toArc(a, b.start), toArc(a, b.end), toArc(b, a.start), toArc(b, a.end))
  const dx = b.center.x - a.center.x,
    dy = b.center.y - a.center.y,
    d = Math.hypot(dx, dy)
  if (!d) return best
  const ux = dx / d,
    uy = dy / d
  for (const sign of [-1, 1]) {
    const p = { x: a.center.x + sign * a.r * ux, y: a.center.y + sign * a.r * uy }
    if (onSweep(a, p)) {
      candidates?.push(p)
      best = Math.min(best, toArc(b, p))
    }
  }
  if (d <= a.r + b.r && d >= Math.abs(a.r - b.r)) {
    const t = (a.r * a.r - b.r * b.r + d * d) / (2 * d)
    const h = Math.sqrt(Math.max(0, a.r * a.r - t * t))
    for (const s of [-h, h]) {
      const p = { x: a.center.x + t * ux - s * uy, y: a.center.y + t * uy + s * ux }
      if (onSweep(a, p) && onSweep(b, p)) {
        candidates?.push(p)
        return 0
      }
    }
  }
  return best
}

/** Locate a violation on the actual sweep using the same extrema as the distance test. */
export function closestOnArc(arc: CopperArc, shape: ClearanceShape): Point {
  let result = arc.start
  const core =
    shape.kind === 'polyline' || shape.kind === 'circle' ? shape : { ...shape, radius: 0 }
  let best = distanceTo(core, arc.start, arc.start)
  if (best === 0) return result
  const consider = (point: Point, distance: number) => {
    if (distance < best) {
      best = distance
      result = point
    }
  }
  consider(arc.end, distanceTo(core, arc.end, arc.end))
  const projected = (p: Point) =>
    onSweep(arc, p) ? along(arc, Math.atan2(p.y - arc.center.y, p.x - arc.center.x)) : undefined
  const curve = (other: CopperArc) => {
    const points: Point[] = []
    arcsDistance(arc, other, points)
    for (const q of [projected(other.start), projected(other.end), ...points])
      if (q) consider(q, toArc(other, q))
  }
  // Each candidate only needs its generating edge: the minimum over
  // edges is the minimum over the polygon. Rescanning the whole outline
  // for every projection made a large rule area quadratic.
  const line = (a: Point, b: Point) => {
    for (const p of [a, b, ...arcContacts(arc, a, b)]) {
      const q = projected(p)
      if (q) consider(q, segmentDistance(q, a, b))
    }
  }
  if (shape.kind === 'circle') {
    const q = projected(shape.center)
    if (q) consider(q, distanceTo(shape, q, q))
  } else if (shape.kind === 'capsule') line(shape.a, shape.b)
  else if (shape.kind === 'arc') curve(shape)
  else {
    const pts = shape.points
    for (let i = shape.kind === 'polygon' ? 0 : 1; i < pts.length; i++)
      line(pts[(i + pts.length - 1) % pts.length], pts[i])
    if (shape.kind === 'polygon') shape.corners?.forEach(curve)
  }
  return result
}
export function distanceFromArc(arc: CopperArc, shape: ClearanceShape): number {
  if (shape.kind === 'arc') return Math.max(0, arcsDistance(arc, shape) - shape.radius)
  if (shape.kind === 'circle') return Math.max(0, toArc(arc, shape.center) - shape.radius)
  if (shape.kind === 'capsule')
    return Math.max(0, arcSegmentDistance(arc, shape.a, shape.b) - shape.radius)
  if (shape.kind === 'polygon' && insideOutline(arc.start, shape)) return 0
  let best = Infinity
  if (shape.kind === 'polygon' && shape.corners)
    for (const corner of shape.corners) best = Math.min(best, arcsDistance(arc, corner))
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
  // A mixed pad has straight cuts and circular corners. Keep the true
  // quarter sweeps alongside the rendering polygon for edge contacts.
  if (pad.shape === 'roundrect' && pad.chamfer?.ratio && pad.chamfer.corners.length) {
    const corners: CopperArc[] = []
    const points = padOutline(center, pad, (a, m, b) => {
      const arc = copperArc(a, m, b, 0)
      if (arc) corners.push(arc)
    })
    return { kind: 'polygon', points, corners }
  }
  // An oval is a degenerate rounded rectangle. Its inner rectangle
  // collapses to a segment or point. Expand the core by the true radius
  // instead of using the inscribed polygon drawn by the renderer.
  if (pad.shape === 'oval' || pad.shape === 'roundrect') {
    const ratio = pad.shape === 'oval' ? 0.5 : Math.max(0, Math.min(0.5, pad.roundrectRatio))
    const radius = Math.min(pad.size.x, pad.size.y) * ratio
    const size = { x: pad.size.x - 2 * radius, y: pad.size.y - 2 * radius }
    return { kind: 'polygon', points: padOutline(center, { ...pad, shape: 'rect', size }), radius }
  }
  return {
    kind: 'polygon',
    points: padOutline(center, pad),
    axisRect: pad.shape === 'rect' && pad.angle % 90 === 0,
  }
}

export const contactEpsilon = 1e-6
// KiCad 10 distinguishes a finite-width segment/disc touching a pad
// from an arc. Only cancel numerical noise, never bridge a 1 nm gap.
const noise = 1e-10
export function padContact(shape: ClearanceShape, distance: number, radius: number, arc = false) {
  if (!radius) return distance <= noise
  if (!arc) return distance < radius - noise
  // SHAPE_RECT against an arc accepts a centreline intersection or an
  // exact tangent, but not a cap partially outside the axis-aligned rect.
  if (shape.kind === 'polygon' && shape.axisRect && distance > noise)
    return Math.abs(distance - radius) <= noise
  return distance <= radius + noise
}
export function touches(shape: ClearanceShape, a: Point, b: Point, radius: number) {
  return padContact(shape, distanceTo(shape, a, b), radius)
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
  span: Extract<ClearanceShape, { kind: 'capsule' | 'arc' }> | undefined,
  cell: number,
  visit: (x: number, y: number) => void,
) {
  if (span?.kind === 'arc') {
    // A capsule around each chord, enlarged by its full sagitta,
    // conservatively covers the curve. Deduplicate shared cells at joins.
    const n = Math.max(
      1,
      Math.min(
        8192,
        Math.ceil(Math.abs(span.sweep) / Math.min(Math.PI / 2, Math.sqrt(cell / span.r))),
      ),
    )
    const step = span.sweep / n
    const radius = span.radius + 2 * span.r * Math.sin(step / 4) ** 2 + contactEpsilon
    const seen = new Set<number>()
    const columns = Math.ceil((box.maxX - box.minX) / cell) + 2
    let a = span.start
    for (let i = 1; i <= n; i++) {
      const b = i === n ? span.end : along(span, span.from + i * step)
      const bounds = {
        minX: Math.max(box.minX, Math.min(a.x, b.x) - radius),
        minY: Math.max(box.minY, Math.min(a.y, b.y) - radius),
        maxX: Math.min(box.maxX, Math.max(a.x, b.x) + radius),
        maxY: Math.min(box.maxY, Math.max(a.y, b.y) + radius),
      }
      visitCopperCells(bounds, { kind: 'capsule', a, b, radius }, cell, (x, y) => {
        const id = y * columns + x
        if (!seen.has(id)) {
          seen.add(id)
          visit(x, y)
        }
      })
      a = b
    }
    return
  }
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
