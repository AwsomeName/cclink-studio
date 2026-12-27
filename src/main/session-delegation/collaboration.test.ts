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
