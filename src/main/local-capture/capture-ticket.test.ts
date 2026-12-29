import { afterEach, expect, it, vi } from 'vitest'
import { CaptureTicket } from './capture-ticket'
const video = { id: 'window:5:0', name: 'sample' }
const frame = {} as Electron.WebFrameMain
afterEach(() => {
  vi.useRealTimers()
})
it('binds one grant to one frame and excludes concurrent grants', () => {
  const t = new CaptureTicket()
  expect(t.issue(7, frame, video)).toBeTruthy()
  expect(t.issue(7, frame, video)).toBeNull()
  expect(t.allowed(8)).toBe(false)
  expect(t.consume({} as typeof frame)).toBeNull()
  expect(t.allowed(7)).toBe(true)
  expect(t.consume(frame)).toEqual(video)
  expect(t.consume(frame)).toBeNull()
})
it('expires after ten seconds and supports cancellation and reload', () => {
  vi.useFakeTimers()
  const t = new CaptureTicket()
  const token = t.issue(7, frame, video)!
  vi.advanceTimersByTime(10000)
  expect(t.consume(frame)).toBeNull()
  const next = t.issue(7, frame, video)!
  t.cancel(token)
  expect(t.allowed(7)).toBe(true)
  t.cancel(next)
  expect(t.allowed(7)).toBe(false)
  t.issue(7, frame, video)
  t.clear()
  expect(t.allowed(7)).toBe(false)
})
