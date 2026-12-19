/** Shared geometry for live clearance, ratsnest, drag and pre-commit connectivity. */
import type { PcbPad } from './kicad-pcb'
import { padOutline } from './kicad-pcb-render'
import { circleThrough, segmentDistance } from './kicad-pcb-shapes'
import type { Point } from './kicad-schematic'
export type ClearanceShape =
  | { kind: 'capsule'; a: Point; b: Point; radius: number }
  | { kind: 'circle'; center: Point; radius: number }
  | { kind: 'polygon'; points: Point[] }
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
      return best
    }
    case 'polyline': {
      let best = Infinity
      for (let i = 1; i < shape.points.length; i += 1)
        best = Math.min(best, segmentSegmentDistance(a, b, shape.points[i - 1], shape.points[i]))
      return best
    }
  }
}

/** An arc start → mid → end as a polyline (KiCad's max error is 5 µm; 32 pieces is finer). */
export function arcPoints(start: Point, mid: Point, end: Point): Point[] {
  const circle = circleThrough(start, mid, end)
  if (!circle) return [start, end]
  const angle = (p: Point): number => Math.atan2(p.y - circle.center.y, p.x - circle.center.x)
  const from = angle(start)
  const turn = (value: number): number =>
    (((value - from) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
  const to = turn(angle(end))
  const sweep = turn(angle(mid)) <= to ? to : to - Math.PI * 2
  return Array.from({ length: 33 }, (_, index) => ({
    x: circle.center.x + Math.cos(from + (sweep * index) / 32) * circle.radius,
    y: circle.center.y + Math.sin(from + (sweep * index) / 32) * circle.radius,
  }))
}

export function padShape(
  center: Point,
  pad: PcbPad,
): Extract<ClearanceShape, { kind: 'circle' | 'polygon' }> {
  if (pad.shape === 'circle') return { kind: 'circle', center, radius: pad.size.x / 2 }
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
