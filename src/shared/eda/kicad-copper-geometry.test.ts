import { expect, it } from 'vitest'
import { visitCopperCells, copperArc, distanceFromArc, distanceTo } from './kicad-copper-geometry'
const p = (x: number, y: number) => ({ x, y })
const upper = copperArc(p(-5, 0), p(0, 5), p(5, 0), 0.1)!
it('measures the selected sweep, common normals, crossings, and degenerate arcs', () => {
  expect(distanceTo(upper, p(-9, 5.2), p(9, 5.2))).toBeCloseTo(0.1)
  expect(distanceTo(upper, p(-9, 4), p(9, 4))).toBe(0)
  expect(distanceTo(upper, p(0, -5), p(0, -5))).toBeCloseTo(Math.sqrt(50) - 0.1)
  expect(copperArc(p(-1, 0), p(0, 0), p(1, 0), 0.1)).toBeNull()
  const other = (y: number) => copperArc(p(-5, y), p(0, y - 5), p(5, y), 0.1)!
  expect(distanceFromArc(upper, other(10.25))).toBeCloseTo(0.15)
  expect(distanceFromArc(upper, other(8))).toBe(0)
  expect(distanceFromArc(upper, other(-2))).toBeCloseTo(1.9)
  const inner = copperArc(p(4, 0), p(0, 4), p(-4, 0), 0.1)!
  expect(distanceFromArc(upper, inner)).toBeCloseTo(0.9)
  expect(
    distanceFromArc(upper, {
      kind: 'polygon',
      points: [p(-1, 5.5), p(1, 5.5), p(1, 6), p(-1, 6)],
      radius: 0.2,
    }),
  ).toBeCloseTo(0.3)
})

it('covers grazes in both directions without enumerating the bounding rectangle', () => {
  for (const [a, b] of [
    [p(10, 10), p(160, 160)],
    [p(160, 160), p(10, 10)],
    [p(-10, 10), p(140, -140)],
    [p(0, 0), p(2, 150)],
    [p(1, 1), p(1, 1)],
  ]) {
    const radius = 0.125
    const cells = new Set<string>()
    visitCopperCells(
      {
        minX: Math.min(a.x, b.x) - radius,
        maxX: Math.max(a.x, b.x) + radius,
        minY: Math.min(a.y, b.y) - radius,
        maxY: Math.max(a.y, b.y) + radius,
      },
      { kind: 'capsule', a, b, radius },
      2,
      (x, y) => cells.add(x + ',' + y),
    )
    expect(cells.size).toBeLessThan(320)
    for (let i = 0; i <= 150; i++) {
      const x = a.x + ((b.x - a.x) * i) / 150,
        y = a.y + ((b.y - a.y) * i) / 150
      for (const [dx, dy] of [
        [radius, 0],
        [-radius, 0],
        [0, radius],
        [0, -radius],
      ]) {
        expect(cells.has(Math.floor((x + dx) / 2) + ',' + Math.floor((y + dy) / 2))).toBe(true)
      }
    }
  }
})
