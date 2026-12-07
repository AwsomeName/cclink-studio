import { app, utilityProcess, type UtilityProcess } from 'electron'
import { join } from 'node:path'

export interface AsrEngineEvents {
  onSegment(session: string, text: string): void
  onFlushed(session: string): void
  onError(session: string | null, code: string, message: string): void
  onExit(): void
}

export interface AsrEngine {
  readonly ready: boolean
  reset(session: string | null): void
  audio(session: string, pcm: Uint8Array): void
  flush(session: string): void
  dispose(): void
}

const MESSAGES: Record<string, string> = {
  NATIVE_MODULE_MISSING:
    '安装包缺少本机语音引擎，请更新或重新安装 Studio；重新下载模型不能修复此问题',
  NATIVE_MODULE_LOAD_FAILED: '安装包中的语音引擎加载失败，请更新或重新安装 Studio',
  MODEL_LOAD_FAILED: '本地语音识别模型加载失败，请在 设置 → 组件管理 中修复',
  MODEL_LOAD_TIMEOUT: '本地语音引擎启动超时，请重试',
  RECOGNITION_FAILED: '这一句识别失败，已输入的内容不受影响',
}

/** 语音识别 utilityProcess 的薄封装。只做进程与消息转换，不持有会话状态。 */
export class SherpaAsrEngine implements AsrEngine {
  private child: UtilityProcess
  private disposed = false
  private loadTimer: ReturnType<typeof setTimeout> | null = null
  private stage = 'starting'
  ready = false

  constructor(
    root: string,
    private readonly events: AsrEngineEvents,
  ) {
    this.child = utilityProcess.fork(join(__dirname, 'asr-worker.cjs'), [root], {
      serviceName: 'CCLink voice input',
      stdio: 'pipe',
    })
    // 原生日志可能包含识别片段，只排空不记录。
    this.child.stdout?.resume()
    this.child.stderr?.resume()
    this.diagnose('spawn')
    this.loadTimer = setTimeout(() => {
      this.diagnose('timeout', { code: 'MODEL_LOAD_TIMEOUT' })
      this.events.onError(null, 'MODEL_LOAD_TIMEOUT', MESSAGES.MODEL_LOAD_TIMEOUT)
      this.dispose()
    }, 45_000)
    this.child.on('message', (message: Record<string, unknown>) => this.receive(message))
    this.child.once('exit', (exitCode: number) => {
      this.diagnose('exit', { exitCode, expected: this.disposed })
      const unexpected = !this.disposed
      this.disposed = true
      this.clearTimer()
      if (unexpected) this.events.onError(null, 'ENGINE_EXITED', '本地语音进程意外退出，请重试')
      this.events.onExit()
    })
  }

  reset(session: string | null): void {
    this.post({ type: 'reset', session })
  }

  audio(session: string, pcm: Uint8Array): void {
    this.post({ type: 'audio', session, pcm })
  }

  flush(session: string): void {
    this.post({ type: 'flush', session })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearTimer()
    this.child.kill()
  }

  private post(message: Record<string, unknown>): void {
    if (!this.disposed) this.child.postMessage(message)
  }

  private receive(message: Record<string, unknown>): void {
    if (message.type === 'stage' && typeof message.stage === 'string') {
      this.stage = message.stage
    } else if (message.type === 'ready') {
      this.stage = 'ready'
      this.ready = true
      this.clearTimer()
      this.diagnose('ready', { loadMs: message.loadMs })
    } else if (message.type === 'segment' && typeof message.session === 'string') {
      // 只记录时长，不记录识别文字。
      this.diagnose('segment', { audioMs: message.audioMs, decodeMs: message.decodeMs })
      this.events.onSegment(message.session, typeof message.text === 'string' ? message.text : '')
    } else if (message.type === 'flushed' && typeof message.session === 'string') {
      this.events.onFlushed(message.session)
    } else if (message.type === 'error') {
      const code =
        typeof message.code === 'string' && Object.hasOwn(MESSAGES, message.code)
          ? message.code
          : 'RECOGNITION_FAILED'
      this.diagnose('error', { code })
      this.events.onError(
        typeof message.session === 'string' ? message.session : null,
        code,
        MESSAGES[code],
      )
      if (code !== 'RECOGNITION_FAILED') this.dispose()
    }
  }

  private diagnose(event: string, detail: Record<string, unknown> = {}): void {
    console.log('[LocalASR]', {
      event,
      stage: this.stage,
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged,
      ...detail,
    })
  }

  private clearTimer(): void {
    if (this.loadTimer) clearTimeout(this.loadTimer)
    this.loadTimer = null
  }
}
