import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TtsSnapshot } from '@shared/local-tts'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function download(percent: number): TtsSnapshot['resource'] {
  return {
    componentId: 'kokoro-tts-model',
    displayName: 'Kokoro',
    constrainedVersion: '1',
    availableVersion: '1',
    updateAvailable: false,
    health: 'not-installed',
    installedVersion: null,
    phase: 'downloading',
    activation: 'domain-managed',
    progress: { receivedBytes: percent, totalBytes: 100, percent },
    failure: null,
  }
}
const clip = { key: 's:1:0', base64: 'UklGRg==', duration: 1 }
let detach: (() => void) | undefined
const instances: Array<{ play: ReturnType<typeof vi.fn> }> = []
class TestAudio {
  paused = true
  ended = false
  play = vi.fn(async () => {
    this.paused = false
  })
  pause() {
    this.paused = true
  }
  load() {}
  removeAttribute() {}
  constructor() {
    instances.push(this)
  }
}
function setup() {
  let snapshot: TtsSnapshot = {
    revision: 1,
    sessionId: 's',
    generation: 1,
    phase: 'ready',
    wantPlaying: true,
    source: null,
    segments: ['正文'],
    index: 0,
    voice: 3,
    rate: 1,
    volume: 0.8,
    audioKey: clip.key,
    error: null,
    resource: null,
  }
  const audio = deferred<typeof clip | null>()
  const control = deferred<{ ok: true }>()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', doc)
  const listeners = new Set<() => void>()
  const api = {
    onChanged: vi.fn((cb: () => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }),
    getSnapshot: vi.fn(async () => ({ ...snapshot })),
    audio: vi
      .fn()
      .mockImplementationOnce(() => audio.promise)
      .mockResolvedValue(clip),
    control: vi.fn(() => control.promise),
    report: vi.fn(async () => {}),
  }
  vi.stubGlobal('window', { cclinkStudio: { localTts: api } })
  return {
    doc,
    listeners,
    notify: () => listeners.forEach((cb) => cb()),
    audio,
    control,
    api,
    setSnapshot: (patch: Partial<TtsSnapshot>) => {
      snapshot = { ...snapshot, ...patch, revision: snapshot.revision + 1 }
    },
  }
}
beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  instances.length = 0
  vi.stubGlobal('Audio', TestAudio)
})
afterEach(() => {
  detach?.()
  detach = undefined
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
describe('TTS audio transport races', () => {
  it('retries an audio fetch interrupted by a preference command', async () => {
    const f = setup()
    const controller = await import('./tts-controller')
    detach = controller.attachTtsTransport()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.api.audio).toHaveBeenCalledTimes(1)
    const operation = controller.controlTts('rate', 1.5)
    f.audio.resolve(clip)
    await vi.advanceTimersByTimeAsync(0)
    expect(instances).toHaveLength(0)
    f.setSnapshot({ rate: 1.5 })
    f.control.resolve({ ok: true })
    await operation
    expect(f.api.audio).toHaveBeenCalledTimes(2)
    expect(instances).toHaveLength(1)
    expect(instances[0].play).toHaveBeenCalledTimes(1)
  })
  it('never plays a late audio response after stop', async () => {
    const f = setup()
    const controller = await import('./tts-controller')
    detach = controller.attachTtsTransport()
    await vi.advanceTimersByTimeAsync(0)
    const operation = controller.controlTts('stop')
    f.setSnapshot({ phase: 'stopped', wantPlaying: false, audioKey: null })
    f.control.resolve({ ok: true })
    await operation
    f.audio.resolve(clip)
    await vi.advanceTimersByTimeAsync(300)
    expect(instances).toHaveLength(0)
  })
  it('does not let an old snapshot replay audio while stop awaits its fresh snapshot', async () => {
    const f = setup()
    const controller = await import('./tts-controller')
    detach = controller.attachTtsTransport()
    f.audio.resolve(clip)
    await vi.advanceTimersByTimeAsync(0)
    expect(instances).toHaveLength(1)
    const old = deferred<TtsSnapshot>()
    const fresh = deferred<TtsSnapshot>()
    const oldValue = await f.api.getSnapshot()
    f.api.getSnapshot
      .mockImplementationOnce(() => old.promise)
      .mockImplementationOnce(() => fresh.promise)
    const oldRefresh = controller.refreshTts()
    const stop = controller.controlTts('stop')
    f.control.resolve({ ok: true })
    await vi.advanceTimersByTimeAsync(0)
    old.resolve(oldValue)
    await oldRefresh
    expect(instances).toHaveLength(1)
    fresh.resolve({
      ...oldValue,
      revision: 2,
      phase: 'stopped',
      audioKey: null,
      wantPlaying: false,
    })
    await stop
  })

  it('opens first-use setup for a native menu request without reopening after dismissal', async () => {
    const f = setup()
    f.setSnapshot({ phase: 'needs-model', wantPlaying: false, audioKey: null })
    const controller = await import('./tts-controller')
    detach = controller.attachTtsTransport()
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.useTtsStore.getState().open).toBe(true)
    controller.useTtsStore.setState({ open: false })
    await vi.advanceTimersByTimeAsync(300)
    expect(controller.useTtsStore.getState().open).toBe(false)
  })
  it('lets a new source play without waiting for an older unresolved content request', async () => {
    const f = setup()
    const stale = deferred<{ ok: false; error: { code: string; message: string } }>()
    Object.assign(f.api, {
      start: vi
        .fn()
        .mockImplementationOnce(() => stale.promise)
        .mockImplementation(async () => {
          f.setSnapshot({
            sessionId: 'new',
            generation: 2,
            audioKey: 'new:2:0',
            phase: 'ready',
            wantPlaying: true,
          })
          return { ok: true }
        }),
    })
    const controller = await import('./tts-controller')
    detach = controller.attachTtsTransport()
    f.audio.resolve(clip)
    await vi.advanceTimersByTimeAsync(0)
    const input = {
      source: { kind: 'markdown' as const, workspaceKey: null, title: 'test', selection: false },
      text: '正文',
    }
    const first = controller.startTts(input)
    await controller.startTts(input)
    expect(instances).toHaveLength(2)
    expect(instances[1].play).toHaveBeenCalledTimes(1)
    stale.resolve({ ok: false, error: { code: 'CANCELLED', message: 'cancelled' } })
    await first
    expect(controller.useTtsStore.getState().error).toBeNull()
  })
})

it('perf B reads once across consumers, sleeps in foreground and background and resyncs on return', async () => {
  const f = setup()
  f.setSnapshot({ phase: 'idle', audioKey: null, wantPlaying: false })
  const c = await import('./tts-controller')
  detach = c.attachTtsTransport()
  const second = c.attachTtsTransport()
  await vi.advanceTimersByTimeAsync(0)
  const first = f.api.getSnapshot.mock.calls.length
  await vi.advanceTimersByTimeAsync(60000)
  const idle = f.api.getSnapshot.mock.calls.length - first
  f.doc.hidden = true
  f.doc.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(60000)
  const background = f.api.getSnapshot.mock.calls.length - first - idle
  f.doc.hidden = false
  f.doc.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  const returned = f.api.getSnapshot.mock.calls.length - first - idle - background
  second()
  detach()
  console.info('perf B', { first, idle, background, returned, timers: vi.getTimerCount() })
  expect([first, idle, background, returned]).toEqual([1, 0, 0, 1])
  expect(f.api.onChanged.mock.invocationCallOrder[0]).toBeLessThan(
    f.api.getSnapshot.mock.invocationCallOrder[0]!,
  )
  expect(f.listeners.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  detach = c.attachTtsTransport()
  await vi.advanceTimersByTimeAsync(0)
  expect(f.api.getSnapshot).toHaveBeenCalledTimes(3)
})

it('coalesces changes during a read, switches audio and stops without polling', async () => {
  const f = setup()
  const initial = await f.api.getSnapshot()
  const delayed = deferred<TtsSnapshot>()
  f.api.getSnapshot.mockClear().mockImplementationOnce(() => delayed.promise)
  const c = await import('./tts-controller')
  detach = c.attachTtsTransport()
  for (let i = 0; i < 100; i++) f.notify()
  expect(f.api.getSnapshot).toHaveBeenCalledOnce()
  f.audio.resolve(clip)
  delayed.resolve(initial)
  await vi.advanceTimersByTimeAsync(0)
  expect(f.api.getSnapshot).toHaveBeenCalledTimes(2)
  expect(instances[0].play).toHaveBeenCalledOnce()
  f.setSnapshot({ audioKey: 's:1:1', index: 1 })
  f.notify()
  await vi.advanceTimersByTimeAsync(0)
  expect(instances[1].play).toHaveBeenCalledOnce()
  f.setSnapshot({ phase: 'stopped', audioKey: null, wantPlaying: false })
  f.notify()
  await vi.advanceTimersByTimeAsync(0)
  expect(instances[1]).toMatchObject({ paused: true })
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds retries, recovers from the next event and ignores detached responses', async () => {
  const f = setup()
  const value = await f.api.getSnapshot()
  f.api.getSnapshot.mockClear().mockRejectedValue(Error('read'))
  const c = await import('./tts-controller')
  detach = c.attachTtsTransport()
  await vi.advanceTimersByTimeAsync(10000)
  expect(f.api.getSnapshot).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
  const stale = deferred<TtsSnapshot>()
  f.api.getSnapshot
    .mockImplementationOnce(() => stale.promise)
    .mockResolvedValue({ ...value, phase: 'stopped', audioKey: null })
  f.notify()
  await vi.advanceTimersByTimeAsync(0)
  expect(f.api.getSnapshot).toHaveBeenCalledTimes(4)
  detach()
  detach = c.attachTtsTransport()
  await vi.advanceTimersByTimeAsync(0)
  stale.resolve({ ...value, revision: 99 })
  await vi.advanceTimersByTimeAsync(0)
  expect(c.useTtsStore.getState().snapshot?.phase).toBe('stopped')
  expect(f.api.audio).not.toHaveBeenCalled()
  f.api.getSnapshot.mockRejectedValueOnce(Error('read'))
  f.notify()
  await vi.advanceTimersByTimeAsync(0)
  detach()
  expect(vi.getTimerCount()).toBe(0)
})

it('clears the transient read error after a successful retry', async () => {
  const f = setup()
  f.setSnapshot({ phase: 'idle', audioKey: null })
  f.api.getSnapshot.mockRejectedValueOnce(Error('temporarily offline'))
  const c = await import('./tts-controller')
  detach = c.attachTtsTransport()
  await vi.advanceTimersByTimeAsync(500)
  expect(c.useTtsStore.getState().error).toBeNull()
  expect(c.useTtsStore.getState().snapshot?.phase).toBe('idle')
  expect(vi.getTimerCount()).toBe(0)
})

it('does not play pre-pause audio between the command and its fresh snapshot', async () => {
  const f = setup()
  const c = await import('./tts-controller')
  detach = c.attachTtsTransport()
  await vi.advanceTimersByTimeAsync(0)
  const value = await f.api.getSnapshot()
  const pending = deferred<TtsSnapshot>()
  f.api.getSnapshot.mockImplementationOnce(() => pending.promise)
  const pause = c.controlTts('pause')
  f.control.resolve({ ok: true })
  await vi.advanceTimersByTimeAsync(0)
  f.audio.resolve(clip)
  await vi.advanceTimersByTimeAsync(0)
  expect(instances).toHaveLength(0)
  pending.resolve({ ...value, revision: 2, phase: 'paused', wantPlaying: false })
  await pause
  expect(instances[0].play).not.toHaveBeenCalled()
})

it('R1 speech publishes loading while web extraction is pending, then supersedes a hung read', async () => {
  const f = setup()
  f.setSnapshot({ phase: 'idle', audioKey: null, wantPlaying: false })
  const c = await import('./tts-controller')
  const start = deferred<{ ok: true }>()
  Object.assign(f.api, { start: () => start.promise })
  detach = c.attachTtsTransport()
  await vi.advanceTimersByTimeAsync(0)
  const pending = c.startTts({
    source: { kind: 'browser', workspaceKey: null, title: 'web', tabId: 'tab', selection: false },
  })
  f.setSnapshot({ phase: 'loading', wantPlaying: true })
  f.notify()
  await vi.advanceTimersByTimeAsync(1200)
  const during = c.useTtsStore.getState().snapshot?.phase
  console.info('R1 speech', during, f.api.getSnapshot.mock.calls.length)
  expect(during).toBe('loading')
  const stale = deferred<TtsSnapshot>()
  const value = c.useTtsStore.getState().snapshot!
  const priorReads = f.api.getSnapshot.mock.calls.length
  f.api.getSnapshot.mockImplementationOnce(() => stale.promise)
  f.doc.dispatchEvent(new Event('visibilitychange'))
  expect(f.api.getSnapshot).toHaveBeenCalledTimes(priorReads + 1)
  f.setSnapshot({ phase: 'needs-model', wantPlaying: false })
  start.resolve({ ok: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(c.useTtsStore.getState().snapshot?.phase).toBe('needs-model')
  stale.resolve({ ...value, revision: 99, phase: 'ready', audioKey: clip.key })
  await pending
  await vi.advanceTimersByTimeAsync(0)
  expect(c.useTtsStore.getState().snapshot?.phase).toBe('needs-model')
  expect(f.api.audio).not.toHaveBeenCalled()
})

it.each(['pause', 'stop', 'install'] as const)(
  'R1 speech observes %s notifications before command completion',
  async (action) => {
    const f = setup()
    f.setSnapshot({ phase: 'idle', audioKey: null, wantPlaying: false })
    Object.assign(f.api, { install: () => f.control.promise })
    const c = await import('./tts-controller')
    detach = c.attachTtsTransport()
    await vi.advanceTimersByTimeAsync(0)
    const command = action === 'install' ? c.installTts() : c.controlTts(action)
    const phase = action === 'pause' ? 'paused' : action === 'stop' ? 'stopped' : 'needs-model'
    f.setSnapshot({
      phase,
      audioKey: action === 'pause' ? clip.key : null,
      resource: action === 'install' ? download(20) : null,
    })
    f.notify()
    await vi.advanceTimersByTimeAsync(0)
    const during = c.useTtsStore.getState().snapshot?.phase
    console.info('R1 speech', action, during)
    if (action === 'install')
      expect(c.useTtsStore.getState().snapshot?.resource?.progress?.percent).toBe(20)
    expect(f.api.audio).not.toHaveBeenCalled()
    f.setSnapshot({ phase, audioKey: null })
    f.control.resolve({ ok: true })
    await command
    expect(during).toBe(phase)
    expect(c.useTtsStore.getState().snapshot?.phase).toBe(phase)
    expect(instances).toHaveLength(0)
  },
)

it.each(['notify', 'foreground', 'install'])(
  'R2 speech replaces a hung snapshot on %s and rejects its late result',
  async (signal) => {
    const f = setup()
    f.setSnapshot({ phase: 'needs-model', audioKey: null, wantPlaying: false })
    Object.assign(f.api, { install: async () => ({ ok: true }) })
    const c = await import('./tts-controller')
    detach = c.attachTtsTransport()
    await vi.advanceTimersByTimeAsync(0)
    const initial = c.useTtsStore.getState().snapshot!
    const stale = deferred<TtsSnapshot>()
    f.api.getSnapshot.mockClear().mockImplementationOnce(() => stale.promise)
    const oldRead = c.refreshTts()
    f.setSnapshot({
      phase: 'idle',
      resource: {
        componentId: 'kokoro-tts-model',
        displayName: 'Kokoro',
        constrainedVersion: '1',
        availableVersion: '1',
        updateAvailable: false,
        health: 'healthy',
        installedVersion: '1',
        phase: 'idle',
        activation: 'domain-managed',
        progress: null,
        failure: null,
      },
    })
    let done = signal !== 'install'
    if (signal === 'install')
      void c.installTts().then(() => {
        done = true
      })
    else if (signal === 'notify') f.notify()
    else f.doc.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    const healthy = c.useTtsStore.getState().snapshot?.resource?.health
    console.info('R2 speech', signal, f.api.getSnapshot.mock.calls.length, healthy, done)
    expect(healthy).toBe('healthy')
    expect(done).toBe(true)
    expect(f.api.getSnapshot).toHaveBeenCalledTimes(2)
    f.audio.resolve(null)
    stale.resolve({
      ...initial,
      revision: 99,
      phase: 'ready',
      wantPlaying: true,
      audioKey: clip.key,
    })
    await oldRead
    await vi.advanceTimersByTimeAsync(0)
    expect(c.useTtsStore.getState().snapshot?.resource?.health).toBe('healthy')
    expect(f.api.audio).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('R2 speech grants a fresh retry budget to the next ready notification', async () => {
  const f = setup()
  const value = await f.api.getSnapshot()
  f.api.getSnapshot.mockClear().mockRejectedValue(Error('offline'))
  const c = await import('./tts-controller')
  detach = c.attachTtsTransport()
  await vi.advanceTimersByTimeAsync(10000)
  const first = f.api.getSnapshot.mock.calls.length
  f.api.getSnapshot.mockRejectedValueOnce(Error('transient')).mockResolvedValue(value)
  f.audio.resolve(clip)
  f.notify()
  await vi.advanceTimersByTimeAsync(10000)
  const next = f.api.getSnapshot.mock.calls.length - first
  console.info('R2 ready', first, next, instances[0]?.play.mock.calls.length ?? 0)
  expect([first, next]).toEqual([3, 2])
  expect(instances[0].play).toHaveBeenCalledOnce()
  expect(c.useTtsStore.getState().error).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps the current audio retry when a new snapshot reuses the pending clip', async () => {
  const f = setup()
  let fail!: (error: Error) => void
  const audio = new Promise<never>((_, reject) => {
    fail = reject
  })
  f.api.audio.mockReset().mockReturnValueOnce(audio).mockResolvedValue(clip)
  const c = await import('./tts-controller')
  detach = c.attachTtsTransport()
  await vi.advanceTimersByTimeAsync(0)
  f.notify()
  await vi.advanceTimersByTimeAsync(0)
  expect(f.api.audio).toHaveBeenCalledOnce()
  fail(Error('clip unavailable'))
  await vi.advanceTimersByTimeAsync(1500)
  expect(f.api.audio).toHaveBeenCalledTimes(2)
  expect(instances[0].play).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([400, 1000])(
  'R3 speech advances on 250 ms notifications with %i ms reads',
  async (delay) => {
    const f = setup()
    f.setSnapshot({
      phase: 'needs-model',
      wantPlaying: false,
      audioKey: null,
      resource: download(0),
    })
    const c = await import('./tts-controller')
    detach = c.attachTtsTransport()
    await vi.advanceTimersByTimeAsync(0)
    let active = 0,
      peak = 0
    // Resource progress can change independently of the speech revision.
    const revision = c.useTtsStore.getState().snapshot!.revision
    const current = f.api.getSnapshot.getMockImplementation()!
    f.api.getSnapshot.mockImplementation(async () => {
      peak = Math.max(peak, ++active)
      const snapshot = await current()
      await new Promise((done) => setTimeout(done, delay))
      active--
      return { ...snapshot, revision }
    })
    const percent = () => c.useTtsStore.getState().snapshot?.resource?.progress?.percent
    const samples = []
    for (let i = 1; i <= 20; i++) {
      await vi.advanceTimersByTimeAsync(250)
      f.setSnapshot({ resource: download(i) })
      f.notify()
      await vi.advanceTimersByTimeAsync(0)
      if (i % 5 === 0) samples.push(percent())
    }
    const calls = f.api.getSnapshot.mock.calls.length
    await vi.advanceTimersByTimeAsync(2000)
    console.info('R3 progress', delay, calls, peak, samples, percent())
    for (let i = 0; i < samples.length; i++) expect(samples[i]).toBeGreaterThan(samples[i - 1] ?? 0)
    expect(peak).toBeLessThanOrEqual(2)
    expect(calls).toBe(delay === 400 ? 21 : 11)
    expect(percent()).toBe(20)
    expect(active).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('R3 speech coalesces saturated reads and ignores an older response with a higher revision', async () => {
  const f = setup()
  f.setSnapshot({ phase: 'idle', audioKey: null, wantPlaying: false })
  const c = await import('./tts-controller')
  const oldest = deferred<TtsSnapshot>(),
    next = deferred<TtsSnapshot>()
  const snapshot = await f.api.getSnapshot()
  f.api.getSnapshot
    .mockClear()
    .mockImplementationOnce(() => oldest.promise)
    .mockImplementationOnce(() => next.promise)
  detach = c.attachTtsTransport()
  for (let i = 0; i < 20; i++) {
    f.notify()
    await vi.advanceTimersByTimeAsync(1)
  }
  const held = f.api.getSnapshot.mock.calls.length
  f.setSnapshot({ phase: 'stopped' })
  next.resolve(snapshot)
  await vi.advanceTimersByTimeAsync(0)
  oldest.resolve({
    ...snapshot,
    revision: 99,
    phase: 'ready',
    audioKey: clip.key,
    wantPlaying: true,
  })
  await vi.advanceTimersByTimeAsync(0)
  console.info(
    'R3 saturated',
    held,
    f.api.getSnapshot.mock.calls.length,
    c.useTtsStore.getState().snapshot?.phase,
  )
  expect([held, f.api.getSnapshot.mock.calls.length]).toEqual([2, 3])
  expect(c.useTtsStore.getState().snapshot?.phase).toBe('stopped')
  expect(f.api.audio).not.toHaveBeenCalled()
})
