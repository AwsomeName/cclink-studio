/** Which drawn item a click lands on, in sheet millimetres. */
import type { Point } from './kicad-schematic'
import type { DrawnItem } from './kicad-schematic-render'

function segmentDistance(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t =
    length === 0
      ? 0
      : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length))
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy))
}

function inside(item: DrawnItem, point: Point, pad: number): boolean {
  const { minX, minY, maxX, maxY } = item.bounds
  return (
    point.x >= minX - pad && point.x <= maxX + pad && point.y >= minY - pad && point.y <= maxY + pad
  )
}

/**
 * Junctions and labels win when touched, then a wire within `tolerance`, then the smallest
 * symbol or sheet whose outline contains the point (so a part inside a sheet box is reachable).
 */
export function hitTest(items: DrawnItem[], point: Point, tolerance: number): DrawnItem | null {
  let best: { item: DrawnItem; score: number } | null = null
  const consider = (item: DrawnItem, score: number): void => {
    if (!best || score < best.score) best = { item, score }
  }
  for (const item of items) {
    if (item.kind === 'junction' || item.kind === 'label' || item.kind === 'no_connect') {
      if (inside(item, point, tolerance * 0.5)) consider(item, 0)
    } else if (
      item.kind === 'wire' ||
      item.kind === 'bus' ||
      item.kind === 'bus_entry' ||
      item.kind === 'graphic'
    ) {
      for (const primitive of item.primitives) {
        if (primitive.kind !== 'polyline') continue
        for (let index = 1; index < primitive.points.length; index += 1) {
          const distance = segmentDistance(
            point,
            primitive.points[index - 1],
            primitive.points[index],
          )
          if (distance <= tolerance) consider(item, distance)
        }
      }
    } else if (inside(item, point, tolerance * 0.3)) {
      const { minX, minY, maxX, maxY } = item.bounds
      // Prefer a wire right under the pointer; otherwise the smallest enclosing part.
      consider(item, tolerance * 0.6 + Math.sqrt((maxX - minX) * (maxY - minY)) * 1e-3)
    }
  }
  return (best as { item: DrawnItem } | null)?.item ?? null
}

export function boundsUnion(items: DrawnItem[]): DrawnItem['bounds'] | null {
  if (items.length === 0) return null
  return items.reduce(
    (acc, item) => ({
      minX: Math.min(acc.minX, item.bounds.minX),
      minY: Math.min(acc.minY, item.bounds.minY),
      maxX: Math.max(acc.maxX, item.bounds.maxX),
      maxY: Math.max(acc.maxY, item.bounds.maxY),
    }),
    { ...items[0].bounds },
  )
}
