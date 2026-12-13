/**
 * Geometry of board shapes for drawing and editing them in Studio (ADR 0054, P1): picking a
 * shape by its stroke, the editable points of zones and graphics, and the open ends of the
 * Edge.Cuts outline (KiCad needs closed outlines to make a board).
 */
import type { KicadBoard, PcbGraphic, PcbZone } from './kicad-pcb'
import type { Point } from './kicad-schematic'

export function segmentDistance(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t =
    length === 0
      ? 0
      : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length))
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy))
}

/** Centre and radius of the circle through three points; null when they are on one line. */
export function circleThrough(
  a: Point,
  b: Point,
  c: Point,
): { center: Point; radius: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y))
  if (Math.abs(d) < 1e-12) return null
  const sa = a.x * a.x + a.y * a.y
  const sb = b.x * b.x + b.y * b.y
  const sc = c.x * c.x + c.y * c.y
  const center = {
    x: (sa * (b.y - c.y) + sb * (c.y - a.y) + sc * (a.y - b.y)) / d,
    y: (sa * (c.x - b.x) + sb * (a.x - c.x) + sc * (b.x - a.x)) / d,
  }
  return { center, radius: Math.hypot(a.x - center.x, a.y - center.y) }
}

/** Angle of `p` seen from `center`, in [0, 2π). */
const angleOf = (center: Point, p: Point): number => {
  const angle = Math.atan2(p.y - center.y, p.x - center.x)
  return angle < 0 ? angle + Math.PI * 2 : angle
}

/** True when going from `from` towards `to` counter-clockwise passes `through` (angles). */
function sweepContains(from: number, through: number, to: number): boolean {
  const span = (to - from + Math.PI * 4) % (Math.PI * 2)
  const at = (through - from + Math.PI * 4) % (Math.PI * 2)
  return at <= span
}

/** Distance from `point` to the arc start → mid → end. */
export function arcDistance(point: Point, start: Point, mid: Point, end: Point): number {
  const circle = circleThrough(start, mid, end)
  if (!circle) return segmentDistance(point, start, end)
  const a0 = angleOf(circle.center, start)
  const am = angleOf(circle.center, mid)
  const a1 = angleOf(circle.center, end)
  const counterClockwise = sweepContains(a0, am, a1)
  const ap = angleOf(circle.center, point)
  const onArc = counterClockwise ? sweepContains(a0, ap, a1) : sweepContains(a1, ap, a0)
  if (onArc) {
    return Math.abs(
      Math.hypot(point.x - circle.center.x, point.y - circle.center.y) - circle.radius,
    )
  }
  return Math.min(
    Math.hypot(point.x - start.x, point.y - start.y),
    Math.hypot(point.x - end.x, point.y - end.y),
  )
}

/** Corners of a KiCad rectangle given by two opposite corners. */
export function rectCorners(a: Point, b: Point): Point[] {
  return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]
}

/** Distance from `point` to the stroke of a board graphic (text: to its anchor). */
export function graphicDistance(graphic: PcbGraphic, point: Point): number {
  const [a, b, c] = graphic.points
  switch (graphic.kind) {
    case 'line':
      return segmentDistance(point, a, b)
    case 'rect':
      return polygonDistance(rectCorners(a, b), point)
    case 'circle': {
      const radius = Math.hypot(b.x - a.x, b.y - a.y)
      return Math.abs(Math.hypot(point.x - a.x, point.y - a.y) - radius)
    }
    case 'arc':
      return arcDistance(point, a, b, c)
    case 'poly':
      return polygonDistance(graphic.points, point)
    case 'text':
      return Math.hypot(point.x - a.x, point.y - a.y)
  }
}

/** Distance from `point` to the edges of a closed polygon. */
export function polygonDistance(polygon: Point[], point: Point): number {
  let best = Infinity
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1)
    best = Math.min(best, segmentDistance(point, polygon[j], polygon[i]))
  return best
}

/** The points a user drags to reshape a zone or graphic, in the order `set_shape_points` takes. */
export function editablePoints(shape: PcbZone | PcbGraphic): Point[] {
  if ('outline' in shape) return shape.outline
  return shape.kind === 'text' ? [] : shape.points
}

/** Whether new vertices can be inserted on the edges (polygons and zones). */
export function isPolygonal(shape: PcbZone | PcbGraphic): boolean {
  return 'outline' in shape || shape.kind === 'poly'
}

const keyOf = (point: Point): string =>
  `${Math.round(point.x * 1000)},${Math.round(point.y * 1000)}`

/**
 * Open ends of the Edge.Cuts outline: line and arc ends not shared with another line or arc
 * end (to 1 µm, KiCad's own resolution). Rectangles, circles and polygons close themselves.
 */
export function outlineGaps(board: KicadBoard): Point[] {
  const ends = new Map<string, { point: Point; count: number }>()
  for (const graphic of board.graphics) {
    if (graphic.layer !== 'Edge.Cuts') continue
    if (graphic.kind !== 'line' && graphic.kind !== 'arc') continue
    const pair = graphic.kind === 'line' ? graphic.points : [graphic.points[0], graphic.points[2]]
    for (const point of pair) {
      const key = keyOf(point)
      const entry = ends.get(key)
      if (entry) entry.count += 1
      else ends.set(key, { point, count: 1 })
    }
  }
  return [...ends.values()].filter((entry) => entry.count % 2 === 1).map((entry) => entry.point)
}
