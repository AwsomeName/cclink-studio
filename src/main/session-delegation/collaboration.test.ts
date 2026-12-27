import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CollaborationGuard, BURST_WINDOW_MS } from './collaboration'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function setup() {
  const guard = new CollaborationGuard()
  function reserve(batch: 'failed' | 'ok' | 'neutral' = 'neutral') {
    const result = guard.reserve('a', 'wake', batch)
    if ('refused' in result) throw Error(result.refused)
    return result
  }
  return { guard, reserve }
}

it('reserves synchronously, releases exactly once and latches a burst until user reset', () => {
  const { guard, reserve } = setup()
  const pending = reserve()
  for (let i = 0; i < 3; i++) reserve().confirm()
  pending.release()
  pending.confirm()
  const fourth = reserve()
  fourth.confirm()
  fourth.release()
  expect(guard.reserve('a', 'wake')).toEqual({ refused: 'burst' })
  vi.advanceTimersByTime(BURST_WINDOW_MS)
  expect(guard.reserve('a', 'wake')).toEqual({ refused: 'burst' })
  expect(guard.reserve('b', 'wake')).toHaveProperty('confirm')
  guard.reset('a')
  reserve().confirm()
})

it('counts twelve confirmed deliveries across half-open windows', () => {
  const { guard, reserve } = setup()
  for (let i = 0; i < 12; i++) {
    if (i % 4 === 0) vi.advanceTimersByTime(BURST_WINDOW_MS)
    reserve('failed').release()
    reserve('ok').confirm()
  }
  expect(guard.reserve('a', 'wake')).toEqual({ refused: 'budget' })
})

it('ignores a stale confirmation after reset, neutral batches and failed starts', () => {
  const { guard, reserve } = setup()
  const old = reserve('failed')
  guard.reset('a')
  old.confirm()
  reserve('failed').confirm()
  reserve('ok').release()
  reserve().confirm()
  expect(guard.reserve('a', 'wake', 'failed')).toEqual({ refused: 'circuit' })
  expect(guard.reserve('a', 'wake', 'ok')).toEqual({ refused: 'circuit' })
  guard.reset('a')
  reserve('failed').confirm()
  reserve('ok').confirm()
  reserve('failed').confirm()
  guard.finished('a', 'failed')
  expect(guard.reserve('a', 'wake')).toEqual({ refused: 'circuit' })
})

it('unions sixteen distinct advances, including reservations, across repeated merges', () => {
  const guard = new CollaborationGuard()
  for (let i = 0; i < 8; i++) {
    for (const id of ['a', 'b']) {
      const slot = guard.reserve(id, 'wake')
      if ('refused' in slot) throw Error(slot.refused)
      slot.confirm()
    }
    vi.advanceTimersByTime(40_000)
  }
  const pending = guard.reserve('b', 'reverse-send')
  guard.merge('a', 'b')
  guard.merge('b', 'a')
  guard.merge('c', 'b')
  if ('refused' in pending) throw Error(pending.refused)
  pending.release()
  expect(guard['scopes'].get('c')?.advances.size).toBe(16)
  expect(guard.reserve('b', 'wake')).toEqual({ refused: 'budget' })
  guard.merge('d', 'c')
  expect(guard.reserve('d', 'wake')).toEqual({ refused: 'budget' })
  expect(guard.notifyOnce('d', 'budget')).toBe(true)
  expect(guard.notifyOnce('a', 'budget')).toBe(false)
})

it('uses the same open-left window for merged chains, including an event exactly 120s old', () => {
  const { guard, reserve } = setup()
  reserve().confirm()
  vi.advanceTimersByTime(10_000)
  reserve().confirm()
  guard.reserve('b', 'reverse-send')
  guard.reserve('b', 'new-session')
  guard.merge('a', 'b')
  guard.merge('b', 'a')
  vi.advanceTimersByTime(BURST_WINDOW_MS - 10_000)
  reserve().confirm()
  expect(guard.reserve('b', 'wake')).toEqual({ refused: 'burst' })
})

it('keeps pending slots across reset and ignores stale settlements after a split', () => {
  const guard = new CollaborationGuard()
  const slots = Array.from({ length: 8 }, (_, i) =>
    guard.reserveRun('a', {
      automatic: true,
      create: true,
      target: 'child' + i,
      turn: 'turn',
    }),
  )
  guard.merge('old', 'a')
  guard.reset('a', [['child0', 'waiting']])
  for (const id of ['a', 'child0', 'waiting'])
    expect(() => guard.reserveRun(id, { automatic: false })).toThrow('等待已有任务结束')
  guard.reserveRun('old', { automatic: false }).release()
  slots[0].release()
  slots[1].confirm()
  slots[1].release()
  expect(guard.automatic('child1', 'turn')).toBe(true)
  guard.ended('child1', 'old')
  expect(guard.automatic('child1', 'turn')).toBe(true)
  guard.reserveRun('a', { automatic: true, create: true }).confirm()
  expect(() => guard.reserveRun('a', { automatic: false })).toThrow('等待已有任务结束')
  guard.ended('child1', 'turn')
  guard.reserveRun('waiting', { automatic: true, create: true }).release()
})

it('shares the failure circuit and does not reset it by linking a fresh target', () => {
  const { guard, reserve } = setup()
  reserve('failed').confirm()
  guard.merge('b', 'a')
  expect(guard.reserve('b', 'wake', 'failed')).toEqual({ refused: 'circuit' })
  expect(() => guard.reserveRun('a', { automatic: true, create: true, target: 'fresh' })).toThrow(
    '请用户',
  )
  expect(guard['scopes'].has('fresh')).toBe(false)
  guard.merge('fresh', 'b')
  expect(guard.reserve('fresh', 'wake')).toEqual({ refused: 'circuit' })
})

it('does not permanently trip the circuit on a reservation that never starts', () => {
  const { guard, reserve } = setup()
  for (let i = 0; i < 3; i++) reserve().confirm()
  const fourth = guard.reserveRun('a', {
    automatic: true,
    advance: 'new-session',
    create: true,
    target: 'child',
  })
  expect(() => guard.reserveRun('a', { automatic: true, advance: 'reverse-send' })).toThrow(
    '请用户',
  )
  fourth.release()
  expect(guard['scopes'].has('child')).toBe(false)
  reserve().confirm()
  expect(guard.reserve('a', 'wake')).toEqual({ refused: 'burst' })
})
