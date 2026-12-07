import { randomUUID } from 'node:crypto'
import type { RuntimeResourceStatus } from '../../shared/ipc/runtime-components'
import {
  VOICE_MAX_SESSION_MS,
  VOICE_SAMPLE_RATE,
  type VoiceError,
  type VoiceFinishResult,
  type VoiceMicrophoneAccess,
  type VoicePushResult,
  type VoiceResult,
  type VoiceSegment,
  type VoiceStartResult,
  type VoiceStatus,
} from '../../shared/voice-input'
import { normalizeRecognizedText } from '../../shared/voice-input-text'
import type { AsrEngine, AsrEngineEvents } from './asr-engine'

export interface VoiceInputDependencies {
  resource(): RuntimeResourceStatus | null
  install(): Promise<{ success: boolean; error?: string }>
  createEngine(events: AsrEngineEvents): Promise<AsrEngine>
  microphone(): VoiceMicrophoneAccess
  /** 会话结束后多久卸载识别进程。 */
  idleMs?: number
  /** 停止后等待最后一句识别完成的上限（含模型冷启动）。 */
  finishTimeoutMs?: number
}

interface Session {
  id: string
  expectedSeq: number
  audioBytes: number
  nextSegmentSeq: number
  undelivered: VoiceSegment[]
  error: VoiceError | null
  warning: string | null
  flushed: (() => void) | null
}

const ok: VoiceResult = { ok: true }
function error(code: string, message: string): VoiceError {
  return { code, message }
}

/**
 * 语音输入会话的唯一状态所有者。renderer 只负责麦克风和插入位置；
 * 会话、分段序号、已识别文本和识别进程生命周期都在这里。
 */
export class VoiceInputService {
  private session: Session | null = null
  private engine: AsrEngine | null = null
  private creating: Promise<AsrEngine> | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private installing = false
  private disposed = false

  constructor(private readonly deps: VoiceInputDependencies) {}

  status(): VoiceStatus {
    return {
      resource: this.deps.resource(),
      microphone: this.deps.microphone(),
      activeSessionId: this.session?.id ?? null,
    }
  }

  install(): VoiceResult {
    if (this.disposed) return { ok: false, error: error('UNAVAILABLE', '语音输入服务已停止') }
    if (this.installing) return ok
    this.installing = true
    void this.deps
      .install()
      .catch(() => undefined)
      .finally(() => {
        this.installing = false
      })
    return ok
  }

  async start(): Promise<VoiceStartResult> {
    if (this.disposed) return { ok: false, error: error('UNAVAILABLE', '语音输入服务已停止') }
    if (this.deps.resource()?.health !== 'healthy')
      return { ok: false, error: error('NEEDS_MODEL', '首次使用需要先下载本地语音识别模型') }
    // 同一时间只有一个会话：新会话直接取代旧会话。
    if (this.session) this.end(this.session.id)
    this.clearIdle()
    let engine: AsrEngine
    try {
      engine = await this.ensureEngine()
    } catch (cause) {
      return {
        ok: false,
        error: error(
          'ENGINE_UNAVAILABLE',
          cause instanceof Error ? cause.message : '本地语音引擎启动失败，请重试',
        ),
      }
    }
    if (this.disposed) return { ok: false, error: error('UNAVAILABLE', '语音输入服务已停止') }
    const session: Session = {
      id: randomUUID(),
      expectedSeq: 0,
      audioBytes: 0,
      nextSegmentSeq: 0,
      undelivered: [],
      error: null,
      warning: null,
      flushed: null,
    }
    this.session = session
    engine.reset(session.id)
    return { ok: true, sessionId: session.id }
  }

  push(sessionId: string, seq: number, pcm: Uint8Array): VoicePushResult {
    const session = this.session
    if (!session || session.id !== sessionId)
      return { ok: false, error: error('STALE_SESSION', '语音输入已结束'), segments: [] }
    if (session.error) {
      const failure = session.error
      const segments = this.take(session)
      this.end(session.id)
      return { ok: false, error: failure, segments }
    }
    if (seq !== session.expectedSeq)
      return {
        ok: false,
        error: error('OUT_OF_ORDER', '音频顺序错误'),
        segments: this.take(session),
      }
    session.expectedSeq += 1
    const limitBytes = (VOICE_MAX_SESSION_MS / 1000) * VOICE_SAMPLE_RATE * 2
    if (session.audioBytes + pcm.byteLength > limitBytes)
      return {
        ok: false,
        error: error('MAX_DURATION', '已达单次 3 分钟上限'),
        segments: this.take(session),
      }
    session.audioBytes += pcm.byteLength
    this.engine?.audio(session.id, pcm)
    return {
      ok: true,
      segments: this.take(session),
      engine: this.engine?.ready ? 'ready' : 'loading',
      ...this.takeWarning(session),
    }
  }

  async finish(sessionId: string): Promise<VoiceFinishResult> {
    const session = this.session
    if (!session || session.id !== sessionId)
      return { ok: false, error: error('STALE_SESSION', '语音输入已结束'), segments: [] }
    if (!session.error && this.engine) {
      const engine = this.engine
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          session.error ??= error('FINISH_TIMEOUT', '最后一句识别超时，已输入的内容不受影响')
          resolve()
        }, this.deps.finishTimeoutMs ?? 60_000)
        session.flushed = () => {
          clearTimeout(timer)
          resolve()
        }
        engine.flush(session.id)
      })
    }
    const segments = this.take(session)
    const failure = session.error
    this.end(session.id)
    return failure
      ? { ok: false, error: failure, segments }
      : { ok: true, segments, ...this.takeWarning(session) }
  }

  cancel(sessionId: string): VoiceResult {
    if (this.session?.id === sessionId) {
      this.engine?.reset(null)
      this.end(sessionId)
    }
    return ok
  }

  /** 主窗口导航、渲染进程崩溃、切换工作空间：立即结束当前会话。 */
  interrupt(): void {
    if (this.session) this.cancel(this.session.id)
  }

  dispose(): void {
    this.disposed = true
    if (this.session) this.end(this.session.id)
    this.clearIdle()
    this.engine?.dispose()
    this.engine = null
  }

  private async ensureEngine(): Promise<AsrEngine> {
    if (this.engine) return this.engine
    this.creating ??= this.deps
      .createEngine({
        onSegment: (session, text) => this.onSegment(session, text),
        onFlushed: (session) => {
          if (this.session?.id === session) this.session.flushed?.()
        },
        onError: (session, code, message) => this.onError(session, code, message),
        onExit: () => {
          this.engine = null
        },
      })
      .then((engine) => {
        if (this.disposed) {
          engine.dispose()
          throw new Error('语音输入服务已停止')
        }
        this.engine = engine
        return engine
      })
      .finally(() => {
        this.creating = null
      })
    return this.creating
  }

  private onSegment(sessionId: string, raw: string): void {
    const session = this.session
    if (!session || session.id !== sessionId) return
    const text = normalizeRecognizedText(raw)
    if (text) session.undelivered.push({ seq: session.nextSegmentSeq++, text })
  }

  private onError(sessionId: string | null, code: string, message: string): void {
    const session = this.session
    if (!session || (sessionId !== null && session.id !== sessionId)) return
    // 单句识别失败不终止会话，只在下一次返回时提示；引擎级故障会结束会话。
    if (code === 'RECOGNITION_FAILED' && sessionId !== null) {
      session.warning = message
      return
    }
    session.error ??= error(code, message)
    session.flushed?.()
  }

  private take(session: Session): VoiceSegment[] {
    return session.undelivered.splice(0)
  }

  private takeWarning(session: Session): { warning?: string } {
    const warning = session.warning
    session.warning = null
    return warning ? { warning } : {}
  }

  private end(sessionId: string): void {
    if (this.session?.id !== sessionId) return
    this.session.flushed = null
    this.session = null
    this.scheduleIdle()
  }

  private scheduleIdle(): void {
    this.clearIdle()
    if (!this.engine && !this.creating) return
    this.idleTimer = setTimeout(
      () => {
        this.idleTimer = null
        if (this.session) return
        this.engine?.dispose()
        this.engine = null
      },
      this.deps.idleMs ?? 5 * 60_000,
    )
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }
}
