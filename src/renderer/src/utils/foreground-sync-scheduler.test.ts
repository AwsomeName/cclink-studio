import { beforeEach, afterEach, it, vi, expect } from 'vitest'
import { createForegroundSyncScheduler } from './foreground-sync-scheduler'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 1, 1, 12, 59, 59))
})
afterEach(() => vi.useRealTimers())

function deferred() {
  let resolve!: (value: boolean) => void, reject!: (reason: Error) => void
  const promise = new Promise<boolean>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}
const interval = 15 * 60_000
function setup(cadence: 'hourly' | '15m' | null = '15m', initial = Promise.resolve(true)) {
  let update!: (active: boolean) => void
  const off = vi.fn()
  const api = {
    isForeground: vi.fn(async () => true).mockReturnValueOnce(initial),
    onForegroundChanged: (cb: typeof update) => {
      update = cb
      return off
    },
  }
  const enter = vi.fn(),
    tick = vi.fn()
  const dispose = createForegroundSyncScheduler(api, { cadence, onActive: enter, onTick: tick })
  return { update, enter, tick, dispose, off, probe: api.isForeground }
}
it('drops the late probe after a blur and refocus', async () => {
  const a = setup()
  const gate = deferred()
  a.probe.mockReturnValueOnce(gate.promise)
  await vi.advanceTimersByTimeAsync(interval)
  a.update(false)
  a.update(true)
  gate.resolve(true)
  await vi.advanceTimersByTimeAsync(interval)
  expect(a.enter.mock.calls).toEqual([[true], [false]])
  expect(a.tick).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(1)
  a.dispose()
  expect(a.off).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
it('retries rejection but waits for focus after false', async () => {
  const a = setup()
  a.probe.mockRejectedValueOnce(Error('IPC')).mockResolvedValueOnce(false)
  await vi.advanceTimersByTimeAsync(3 * interval)
  expect(a.probe).toHaveBeenCalledTimes(3)
  expect(a.tick).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  a.update(true)
  await vi.advanceTimersByTimeAsync(interval)
  expect(a.tick).toHaveBeenCalledOnce()
  a.dispose()
})
it('ignores an initial response overtaken by an event and schedules no manual ticks', async () => {
  const a = setup(null)
  a.update(false)
  await vi.advanceTimersByTimeAsync(interval)
  expect(a.enter).not.toHaveBeenCalled()
  a.update(true)
  expect(a.enter).toHaveBeenCalledWith(false)
  expect(vi.getTimerCount()).toBe(0)
  a.dispose()
})
it('keeps A/B/A instances independent and aligns ticks with the hour', async () => {
  const a = setup('hourly'),
    b = setup('hourly')
  const gate = deferred()
  a.probe.mockReturnValueOnce(gate.promise)
  await vi.advanceTimersByTimeAsync(1000)
  a.dispose()
  b.dispose()
  const next = setup('hourly')
  gate.reject(Error('stale'))
  await vi.advanceTimersByTimeAsync(3600000)
  expect(a.tick).not.toHaveBeenCalled()
  expect(b.tick).toHaveBeenCalledOnce()
  expect(next.tick).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(1)
  next.dispose()
})

it.each(['15m', 'hourly'] as const)(
  'recovers the first %s probe without a window event',
  async (cadence) => {
    const a = setup(cadence, Promise.reject(Error('IPC')))
    await vi.advanceTimersByTimeAsync(5000)
    expect(a.enter).toHaveBeenCalledExactlyOnceWith(true)
    expect(a.tick).not.toHaveBeenCalled()
    await vi.advanceTimersToNextTimerAsync()
    expect(a.tick).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(1)
    a.dispose()
  },
)
it('drops an in-flight initial retry overtaken by blur', async () => {
  const a = setup('15m', Promise.reject(Error('IPC')))
  const late = deferred()
  a.probe.mockReturnValueOnce(late.promise)
  await vi.advanceTimersByTimeAsync(5000)
  expect(a.probe).toHaveBeenCalledTimes(2)
  a.update(false)
  late.resolve(true)
  await vi.advanceTimersByTimeAsync(interval)
  expect(a.enter).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  a.dispose()
})
it.each(['manual', 'blur', 'dispose'])('cancels an initial retry on %s', async (reason) => {
  const a = setup(reason === 'manual' ? null : 'hourly', Promise.reject(Error('IPC')))
  await vi.advanceTimersByTimeAsync(0)
  if (reason === 'blur') a.update(false)
  if (reason === 'dispose') a.dispose()
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(interval)
  expect(a.probe).toHaveBeenCalledOnce()
  a.dispose()
})
