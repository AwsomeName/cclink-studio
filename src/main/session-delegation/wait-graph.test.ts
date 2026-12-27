import { expect, it } from 'vitest'
import { WaitGraph } from './wait-graph'

const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => ({ id, turn: 'first' }))

it('checks the complete batch atomically, including indirect paths and self waits', () => {
  const graph = new WaitGraph()
  graph.reserve(a, [b])
  graph.reserve(b, [c])
  for (const [from, targets] of [
    [a, [a]],
    [b, [a]],
    [c, [d, a]],
  ] as const)
    expect(() => graph.reserve(from, [...targets])).toThrow(
      expect.objectContaining({ reason: 'cycle' }),
    )
  expect(graph.waitsFor(c, d)).toBe(false)
  graph.reserve(d, [c])
})

it('releases individual targets and does not release another invocation of the same wait', () => {
  const graph = new WaitGraph()
  const first = graph.reserve(a, [b, c])
  const second = graph.reserve(a, [b])
  first.settle(b.id)
  first.settle(b.id)
  expect(() => graph.reserve(b, [a])).toThrow()
  second.release()
  second.release()
  graph.reserve(b, [a])
  expect(() => graph.reserve(c, [a])).toThrow()
  first.release()
  graph.reserve(c, [a])
})

it('removes both directions of the exact ended turn and ignores late cleanup', () => {
  const graph = new WaitGraph()
  const next = { ...b, turn: 'next' }
  const old = graph.reserve(a, [b])
  graph.reserve(b, [c])
  graph.reserve(a, [next])
  graph.reserve(next, [d])
  graph.turnEnded(b)
  graph.turnEnded(b)
  old.release()
  expect(graph.waitsFor(a, b)).toBe(false)
  expect(graph.waitsFor(b, c)).toBe(false)
  expect(graph.waitsFor(a, next)).toBe(true)
  expect(graph.waitsFor(next, d)).toBe(true)
  graph.reserve(c, [a])
  expect(() => graph.reserve(d, [a])).toThrow()
})

it('serializes simultaneous opposite reservations without a check/add gap', async () => {
  const graph = new WaitGraph()
  const result = await Promise.allSettled([
    Promise.resolve().then(() => graph.reserve(a, [b])),
    Promise.resolve().then(() => graph.reserve(b, [a])),
  ])
  expect(result).toMatchObject([
    { status: 'fulfilled' },
    { status: 'rejected', reason: { reason: 'cycle' } },
  ])
})
