import type { CaptureSource, LocalCaptureApi } from '@shared/ipc/local-capture'

interface Options {
  api: LocalCaptureApi
  videos: [HTMLVideoElement, HTMLVideoElement]
  getDisplayMedia: (options: DisplayMediaStreamOptions) => Promise<MediaStream>
  connected: (source: CaptureSource, video: HTMLVideoElement) => void
  failed: (message: string, retained: boolean) => void
  interrupted: (source: CaptureSource) => void
  clock?: Pick<Window, 'setTimeout' | 'clearTimeout'>
}
interface Preview {
  source: CaptureSource
  video: HTMLVideoElement
  stream: MediaStream
}
const failure = {
  permission: '请检查屏幕录制权限',
  'source-gone': '先把窗口恢复到桌面，或选择其他来源',
  busy: '另一项预览正在打开，请稍后重试',
  failed: '未能打开预览，请刷新列表重试',
  timeout: '等待画面超时，请确认来源在当前桌面',
}
function release(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    track.onended = null
    track.stop()
  }
}
function detach({ video, stream }: Preview) {
  release(stream)
  video.srcObject = null
  video.hidden = true
}

/** A generation owns at most one outstanding grant and a hidden first-frame candidate. */
export class LocalCaptureController {
  private unwatch?: () => void
  private current?: Preview
  private candidate?: Preview
  private generation = 0
  private disposed = false
  private queue = Promise.resolve()
  private abort?: () => void
  private ticket?: string
  private clock: NonNullable<Options['clock']>
  constructor(private options: Options) {
    this.clock = options.clock ?? window
  }

  private cancelPending() {
    this.generation++
    this.abort?.()
    this.abort = undefined
    if (this.candidate) detach(this.candidate)
    this.candidate = undefined
    this.cancelTicket()
  }
  private cancelTicket() {
    if (this.ticket) void this.options.api.cancel(this.ticket).catch(() => {})
    this.ticket = undefined
  }

  start(source: CaptureSource) {
    if (this.disposed) return Promise.resolve()
    this.cancelPending()
    const gen = this.generation
    this.queue = this.queue.then(async () => {
      if (gen !== this.generation) return
      try {
        await this.open(source, gen)
      } catch {
        if (gen === this.generation) this.fail('failed')
      }
    })
    return this.queue
  }

  private fail(reason: keyof typeof failure) {
    this.cancelPending()
    this.options.failed(failure[reason], !!this.current)
  }

  private async open(source: CaptureSource, gen: number) {
    const { api, getDisplayMedia, videos } = this.options
    const prepared = await api.prepare(source.id)
    if (gen !== this.generation) {
      if (prepared.ok) await api.cancel(prepared.ticket)
      return
    }
    if (!prepared.ok) return this.fail(prepared.reason)
    this.ticket = prepared.ticket
    const request = getDisplayMedia({ audio: false, video: { frameRate: { max: 30 } } })
    const stream = await this.waitFor(request, 5000)
    if (!stream) {
      void request.then(release, () => {})
      if (gen === this.generation) this.fail('timeout')
      return
    }
    if (gen !== this.generation) {
      release(stream)
      return
    }
    this.cancelTicket()
    const video = this.current?.video === videos[0] ? videos[1] : videos[0]
    const next = { video, stream, source: { ...source, containsStudio: prepared.containsStudio } }
    this.candidate = next
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    let frame = 0
    const first = new Promise<boolean>((resolve, reject) => {
      frame = video.requestVideoFrameCallback(() => resolve(true))
      void video.play().catch(reject)
    })
    const ready = await this.waitFor(first, 3000).finally(() =>
      video.cancelVideoFrameCallback(frame),
    )
    if (gen !== this.generation) return
    if (!ready) return this.fail('timeout')
    const track = stream.getVideoTracks()[0]
    if (!track || track.readyState === 'ended') return this.fail('source-gone')
    const previous = this.current
    this.unwatch?.()
    this.current = next
    this.candidate = undefined
    video.hidden = false
    if (previous) detach(previous)
    track.onended = () => {
      if (this.current === next) this.interrupt()
    }
    this.watch(next)
    this.options.connected(next.source, video)
  }
  private waitFor<T>(request: Promise<T>, ms: number) {
    let timer: number
    const timeout = new Promise<null>((resolve) => {
      this.abort = () => resolve(null)
      timer = this.clock.setTimeout(this.abort, ms)
    })
    return Promise.race([request, timeout]).finally(() => {
      this.clock.clearTimeout(timer)
      this.abort = undefined
    })
  }
  // Frame silence is only a reason to probe. Static and occluded windows can be healthy.
  private watch(preview: Preview) {
    const { video, source } = preview
    let misses = 0
    let frame = 0
    let timer: number
    let revision = 0
    const schedule = () => {
      this.clock.clearTimeout(timer)
      if (document.visibilityState === 'visible') timer = this.clock.setTimeout(check, 2000)
    }
    const check = async () => {
      const version = revision
      const visible = await this.options.api.sourceVisible(source.id).catch(() => null)
      if (version !== revision || this.current !== preview) return
      misses = visible === false ? misses + 1 : 0
      if (misses >= 2) this.interrupt()
      else schedule()
    }
    const reset = () => {
      revision++
      misses = 0
      schedule()
    }
    const received = () => {
      reset()
      frame = video.requestVideoFrameCallback(received)
    }
    received()
    document.addEventListener('visibilitychange', reset)
    this.unwatch = () => {
      revision++
      video.cancelVideoFrameCallback(frame)
      this.clock.clearTimeout(timer)
      document.removeEventListener('visibilitychange', reset)
    }
  }

  async checkMissingSource(id: string) {
    const preview = this.current
    if (preview?.source.id !== id) return
    const visible = await this.options.api.sourceVisible(id).catch(() => null)
    if (this.current === preview && visible === false) this.interrupt()
  }
  private interrupt() {
    if (!this.current) return
    const { source } = this.current
    this.stop()
    this.options.interrupted(source)
  }
  stop() {
    this.cancelPending()
    this.unwatch?.()
    this.unwatch = undefined
    if (this.current) detach(this.current)
    this.current = undefined
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.stop()
  }
}
