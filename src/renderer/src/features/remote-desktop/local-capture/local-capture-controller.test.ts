// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CaptureSource } from '@shared/ipc/local-capture'
import { LocalCaptureController } from './local-capture-controller'

const source = (id: string) => ({ id, kind: 'window', title: id }) as CaptureSource
function media() {
  const track = { stop: vi.fn(), onended: null as null | (() => void), readyState: 'live' }
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream
  return { stream, track }
}
function video() {
  const el = document.createElement('video')
  let frame: VideoFrameRequestCallback | undefined
  el.play = vi.fn(async () => {})
  el.requestVideoFrameCallback = (cb) => {
    frame = cb
    return 1
  }
  el.cancelVideoFrameCallback = () => {
    frame = undefined
  }
  return { el, draw: () => frame?.(0, {} as VideoFrameCallbackMetadata) }
}
function setup() {
  const prepare = vi.fn(async (id: string) => ({
    ok: true as const,
    ticket: id,
    containsStudio: false,
  }))
  const cancel = vi.fn(async () => {})
  const visible = vi.fn(async (): Promise<boolean | null> => true)
  const a = video(),
    b = video()
  const get = vi.fn<() => Promise<MediaStream>>()
  const connected = vi.fn(),
    interrupted = vi.fn(),
    failed = vi.fn()
  const controller = new LocalCaptureController({
    api: { prepare, cancel, sourceVisible: visible } as never,
    videos: [a.el, b.el],
    getDisplayMedia: get,
    connected,
    interrupted,
    failed,
    clock: window,
  })
  const first = media()
  async function start() {
    get.mockResolvedValueOnce(first.stream)
    const opening = controller.start(source('one'))
    await vi.advanceTimersByTimeAsync(0)
    a.draw()
    await opening
  }
  return {
    a,
    b,
    controller,
    first,
    get,
    start,
    prepare,
    cancel,
    visible,
    connected,
    interrupted,
    failed,
  }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('times out a hung request, cancels its ticket and immediately stops a late stream', async () => {
  const { controller, get, failed, cancel, first } = setup()
  let late!: (stream: MediaStream) => void
  get.mockReturnValueOnce(
    new Promise((resolve) => {
      late = resolve
    }),
  )
  const opening = controller.start(source('one'))
  await vi.advanceTimersByTimeAsync(5000)
  await opening
  expect(failed).toHaveBeenCalledWith(expect.stringContaining('超时'), false)
  expect(cancel).toHaveBeenCalledWith('one')
  late(first.stream)
  await Promise.resolve()
  expect(first.track.stop).toHaveBeenCalledOnce()
  controller.dispose()
})
it('retains the visible stream until the last requested source has a frame', async () => {
  const { controller, first, start, get, b, connected } = setup()
  await start()
  const skipped = media(),
    last = media()
  get.mockResolvedValueOnce(skipped.stream).mockResolvedValueOnce(last.stream)
  void controller.start(source('two'))
  await vi.advanceTimersByTimeAsync(0)
  const done = controller.start(source('three'))
  await vi.advanceTimersByTimeAsync(0)
  expect(skipped.track.stop).toHaveBeenCalledOnce()
  expect(first.track.stop).not.toHaveBeenCalled()
  b.draw()
  await done
  expect(first.track.stop).toHaveBeenCalledOnce()
  expect(connected.mock.calls.map(([s]) => s.id)).toEqual(['one', 'three'])
  controller.dispose()
  controller.dispose()
  expect(last.track.stop).toHaveBeenCalledOnce()
  expect(b.el.srcObject).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})
it('keeps the old stream on denial and first-frame timeout', async () => {
  const { controller, start, first, get, failed } = setup()
  await start()
  get.mockRejectedValueOnce(Error('denied'))
  await controller.start(source('two'))
  const next = media()
  get.mockResolvedValueOnce(next.stream)
  const opening = controller.start(source('three'))
  await vi.advanceTimersByTimeAsync(3000)
  await opening
  expect(failed.mock.calls.map((c) => c[1])).toEqual([true, true])
  expect(next.track.stop).toHaveBeenCalledOnce()
  expect(first.track.stop).not.toHaveBeenCalled()
  controller.dispose()
})
it('does not interrupt a static source or unknown visibility, and requires consecutive misses', async () => {
  const { controller, start, first, visible, interrupted } = setup()
  await start()
  await vi.advanceTimersByTimeAsync(60000)
  visible.mockResolvedValueOnce(false).mockResolvedValueOnce(null).mockResolvedValue(false)
  await vi.advanceTimersByTimeAsync(6000)
  expect(interrupted).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2000)
  expect(interrupted).toHaveBeenCalledOnce()
  expect(first.track.stop).toHaveBeenCalledOnce()
  controller.dispose()
})
it('resets on frames and visibility changes, reacts immediately to ended', async () => {
  const { controller, start, first, a, visible, interrupted } = setup()
  await start()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(8000)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(1500)
  a.draw()
  await vi.advanceTimersByTimeAsync(1500)
  expect(visible).not.toHaveBeenCalled()
  first.track.onended?.()
  expect(interrupted).toHaveBeenCalledOnce()
  controller.dispose()
})
it('disposes both live and pending tracks and ignores a late prepare', async () => {
  const { controller, start, first, get, prepare, cancel } = setup()
  await start()
  const next = media()
  get.mockResolvedValueOnce(next.stream)
  void controller.start(source('two'))
  await vi.advanceTimersByTimeAsync(0)
  controller.stop()
  expect(first.track.stop).toHaveBeenCalledOnce()
  expect(next.track.stop).toHaveBeenCalledOnce()
  prepare.mockImplementationOnce(async () => {
    controller.dispose()
    return { ok: true, ticket: 'late', containsStudio: false }
  })
  await controller.start(source('late'))
  expect(cancel).toHaveBeenCalledWith('late')
  expect(get).toHaveBeenCalledTimes(2)
})
