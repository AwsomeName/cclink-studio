import type { SpeakerFit } from './speaker-fit'

export type Wire = NonNullable<SpeakerFit['wire']>
export type XY = [number, number]
type Segment = { end: XY; via?: XY }
export type WireProfile = { start: XY; segments: Segment[] }
export function bendMetrics(w: Wire) {
  const b = w.bend
  if (!b || !b.offset) return { radius: Infinity, length: w.length }
  const d = Math.abs(b.offset)
  const radius = (b.span * b.span + 4 * d * d) / (16 * d)
  return { radius, length: w.length - b.span + 8 * radius * Math.atan2(2 * d, b.span) }
}
export function bendIssue(w: Wire, wall: number) {
  const b = w.bend
  if (!b) return ''
  if (!b.offset || b.span > w.length || b.span <= 2 * Math.abs(b.offset))
    return '偏移不能为零，弯段跨度须大于两倍偏移且不超过出线长度'
  const m = bendMetrics(w)
  if (m.radius < b.radius - 1e-7) return '弯曲半径不足，请增加跨度或减小偏移'
  if (m.radius <= w.width / 2 + w.gap + wall + 0.0001) return '内弯没有足够空间容纳线槽和侧壁'
  if (b.available != null && b.available < m.length - 1e-7) return '可用线长不足，请补量或调整走线'
  return ''
}
// Two fixed terminals, both tangents along +X. Three circular arcs turn by a, -2a, a.
// Each offset edge is concentric with its centreline. CAD and the viewer use the same edges.
export function wireProfile(w: Wire, exit: number, pad?: number): WireProfile {
  const b = w.bend!
  const startX = pad === undefined ? exit : 0,
    endX = exit + w.length + (pad ?? 0)
  const half = w.width / 2 + (pad ?? 0)
  const radius = bendMetrics(w).radius
  const a = 2 * Math.atan2(2 * b.offset, b.span)
  function side(side: number) {
    let x = exit + (w.length - b.span) / 2,
      y = 0,
      angle = 0
    const start: XY = [startX, side]
    const segments: Segment[] = []
    if (x - startX > 1e-7) segments.push({ end: [x, side] })
    for (const turn of [a, -2 * a, a]) {
      const r = radius * Math.sign(turn)
      const cx = x - r * Math.sin(angle),
        cy = y + r * Math.cos(angle)
      const point = (t: number, d: number): XY => [
        cx + (r - d) * Math.sin(t),
        cy - (r - d) * Math.cos(t),
      ]
      segments.push({ via: point(angle + turn / 2, side), end: point(angle + turn, side) })
      angle += turn
      ;[x, y] = point(angle, 0)
    }
    if (endX - x > 1e-7) segments.push({ end: [endX, side] })
    return { start, segments }
  }
  const bottom = side(-half),
    top = side(half)
  const segments = [...bottom.segments, { end: top.segments.at(-1)!.end }]
  for (let i = top.segments.length - 1; i >= 0; i--)
    segments.push({ end: i ? top.segments[i - 1].end : top.start, via: top.segments[i].via })
  return { start: bottom.start, segments }
}
