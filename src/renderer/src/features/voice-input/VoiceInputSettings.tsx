import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/settings-constants'
import type { VoiceStatus } from '@shared/voice-input'
import { useCommandShortcutLabel } from '../shortcuts/use-command-shortcut-label'
import { describeCaptureError, MicCaptureError, openMicStream } from './mic-capture'
import { openMicrophoneSettings, useVoiceInputStore } from './voice-input-controller'
import { VOICE_INPUT_TOGGLE_COMMAND } from './voice-input-commands'
import './voice-input.css'

type RowKey = 'voiceInputDeviceId' | 'voiceInputSilenceTimeoutSec'

const TEST_SECONDS = 5
const HEARD_LEVEL = 0.08
const INSTALL_POLL_MS = 800
const INSTALL_START_TIMEOUT_MS = 6_000
const INSTALLING_PHASES = new Set(['downloading', 'verifying', 'installing', 'checking'])
const SILENCE_OPTIONS = [
  { value: 0, label: '不自动结束' },
  { value: 30, label: '30 秒' },
  { value: 60, label: '60 秒（默认）' },
  { value: 120, label: '2 分钟' },
]

interface Device {
  deviceId: string
  label: string
}

type TestState =
  | { phase: 'idle' }
  | { phase: 'testing'; level: number; heard: boolean; left: number; fellBack: boolean }
  | { phase: 'done'; heard: boolean; fellBack: boolean }
  | { phase: 'error'; message: string; denied: boolean }

async function listInputs(): Promise<Device[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return []
  const all = await navigator.mediaDevices.enumerateDevices().catch(() => [])
  let unnamed = 0
  return all
    .filter((device) => device.kind === 'audioinput' && device.deviceId !== 'default')
    .map((device) => ({
      deviceId: device.deviceId,
      // 没授权过麦克风前系统不给设备名。
      label: device.label || `麦克风 ${++unnamed}`,
    }))
}

type ModelTone = 'ready' | 'installing' | 'error' | 'pending'

function resolveModelState(
  status: VoiceStatus | null,
  startingInstall: boolean,
): { tone: ModelTone; badge: string; percent: number | null; failureMessage: string | null } {
  const resource = status?.resource
  if (startingInstall || (resource && INSTALLING_PHASES.has(resource.phase))) {
    const raw = resource?.progress?.percent
    const percent = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : null
    return {
      tone: 'installing',
      badge: percent != null ? `正在下载 ${percent}%` : '正在安装…',
      percent,
      failureMessage: null,
    }
  }
  if (!resource) {
    return {
      tone: 'pending',
      badge: status ? '未安装' : '正在读取…',
      percent: null,
      failureMessage: null,
    }
  }
  if (resource.health === 'healthy') {
    return { tone: 'ready', badge: '已安装 · 可离线使用', percent: null, failureMessage: null }
  }
  if (resource.health === 'damaged') {
    return {
      tone: 'error',
      badge: '模型损坏',
      percent: null,
      failureMessage: resource.failure?.message ?? '本地语音模型文件不完整，请重新下载。',
    }
  }
  if (resource.phase === 'failed') {
    return {
      tone: 'error',
      badge: '安装失败',
      percent: null,
      failureMessage: resource.failure?.message ?? null,
    }
  }
  return { tone: 'pending', badge: '未安装', percent: null, failureMessage: null }
}

/** 设置页「语音输入」分区。两个持久化设置支持独立修改标记与单项恢复默认。 */
export function VoiceInputSettings({
  settings,
  update,
  onReset,
  onOpenShortcuts,
  onOpenComponents,
}: {
  settings: AppSettings
  update(partial: Partial<AppSettings>): void
  onReset?: (settingKey: RowKey) => void
  onOpenShortcuts?: () => void
  onOpenComponents?: () => void
}): ReactElement {
  const [devices, setDevices] = useState<Device[]>([])
  const [status, setStatus] = useState<VoiceStatus | null>(null)
  const [startingInstall, setStartingInstall] = useState(false)
  const [installError, setInstallError] = useState<string | null>(null)
  const [test, setTest] = useState<TestState>({ phase: 'idle' })
  const stopTest = useRef<(() => void) | null>(null)
  const testToken = useRef(0)
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const installStartedAt = useRef<number | null>(null)
  const sawInstallingPhase = useRef(false)
  const recording = useVoiceInputStore((state) => state.phase !== 'idle')
  const shortcut = useCommandShortcutLabel(VOICE_INPUT_TOGGLE_COMMAND)
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    const [nextDevices, nextStatus] = await Promise.all([
      listInputs(),
      window.cclinkStudio?.voiceInput?.status().catch(() => null) ?? Promise.resolve(null),
    ])
    if (!mounted.current) return
    setDevices(nextDevices)
    setStatus(nextStatus)
    const resource = nextStatus?.resource
    const inProgress = Boolean(resource && INSTALLING_PHASES.has(resource.phase))
    if (inProgress) {
      sawInstallingPhase.current = true
      return
    }
    if (installStartedAt.current === null) return
    const finished =
      resource?.health === 'healthy' ||
      resource?.phase === 'failed' ||
      sawInstallingPhase.current ||
      Date.now() - installStartedAt.current >= INSTALL_START_TIMEOUT_MS
    if (finished) {
      const timedOutWithoutStart =
        !sawInstallingPhase.current &&
        resource?.health !== 'healthy' &&
        resource?.phase !== 'failed'
      installStartedAt.current = null
      sawInstallingPhase.current = false
      setStartingInstall(false)
      if (timedOutWithoutStart) {
        setInstallError('未能启动模型下载，请检查网络或前往「组件管理」重试。')
      }
    }
  }, [])

  const stopInstallPoll = useCallback(() => {
    if (pollTimer.current) {
      clearInterval(pollTimer.current)
      pollTimer.current = null
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    void refresh()
    const onChange = (): void => void refresh()
    navigator.mediaDevices?.addEventListener?.('devicechange', onChange)
    window.addEventListener('focus', onChange)
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', onChange)
      window.removeEventListener('focus', onChange)
      mounted.current = false
      testToken.current += 1
      stopTest.current?.()
      stopInstallPoll()
    }
  }, [refresh, stopInstallPoll])

  const modelState = resolveModelState(status, startingInstall)
  const isModelInstalling = modelState.tone === 'installing'

  useEffect(() => {
    if (!isModelInstalling) {
      stopInstallPoll()
      return
    }
    if (!pollTimer.current) {
      pollTimer.current = setInterval(() => {
        void refresh()
      }, INSTALL_POLL_MS)
    }
    return () => stopInstallPoll()
  }, [isModelInstalling, refresh, stopInstallPoll])

  const startInstall = async (): Promise<void> => {
    if (isModelInstalling) return
    setInstallError(null)
    installStartedAt.current = Date.now()
    sawInstallingPhase.current = false
    setStartingInstall(true)
    try {
      const result = await window.cclinkStudio.voiceInput.install()
      if (!mounted.current) return
      if (!result.ok) {
        installStartedAt.current = null
        sawInstallingPhase.current = false
        setStartingInstall(false)
        setInstallError(result.error.message)
      }
      await refresh()
    } catch (error) {
      if (!mounted.current) return
      installStartedAt.current = null
      sawInstallingPhase.current = false
      setStartingInstall(false)
      setInstallError(error instanceof Error ? error.message : '启动下载失败，请稍后重试')
    }
  }

  const selected = settings.voiceInputDeviceId
  const selectedMissing = Boolean(selected) && !devices.some((d) => d.deviceId === selected)
  const deviceModified = settings.voiceInputDeviceId !== DEFAULT_SETTINGS.voiceInputDeviceId
  const silenceModified =
    settings.voiceInputSilenceTimeoutSec !== DEFAULT_SETTINGS.voiceInputSilenceTimeoutSec

  const cancelTest = (): void => {
    testToken.current += 1
    stopTest.current?.()
    setTest({ phase: 'idle' })
  }

  const runTest = async (): Promise<void> => {
    const token = ++testToken.current
    stopTest.current?.()
    setTest({ phase: 'testing', level: 0, heard: false, left: TEST_SECONDS, fellBack: false })
    let stream: MediaStream
    let fellBack = false
    try {
      ;({ stream, fellBack } = await openMicStream(selected))
    } catch (error) {
      if (!mounted.current || token !== testToken.current) return
      const failure = error instanceof MicCaptureError ? error : describeCaptureError(error)
      setTest({ phase: 'error', message: failure.message, denied: failure.kind === 'denied' })
      void refresh()
      return
    }
    // 授权弹窗期间离开了设置页或用户已点停止测试：立刻关掉刚打开的麦克风。
    if (!mounted.current || token !== testToken.current) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }
    // 授权之后设备名才拿得到。
    void refresh()
    let context: AudioContext | null = null
    let analyser: AnalyserNode
    try {
      context = new AudioContext()
      analyser = context.createAnalyser()
      analyser.fftSize = 2048
      context.createMediaStreamSource(stream).connect(analyser)
    } catch {
      stream.getTracks().forEach((track) => track.stop())
      void context?.close().catch(() => undefined)
      if (mounted.current && token === testToken.current) {
        setTest({ phase: 'error', message: '无法初始化音频检测，请重试。', denied: false })
      }
      return
    }
    const activeContext = context
    const buffer = new Float32Array(analyser.fftSize)
    const started = performance.now()
    let heard = false
    let frame = 0
    const stop = (): void => {
      cancelAnimationFrame(frame)
      stream.getTracks().forEach((track) => track.stop())
      void activeContext.close().catch(() => undefined)
      stopTest.current = null
    }
    stopTest.current = stop
    const tick = (): void => {
      analyser.getFloatTimeDomainData(buffer)
      let sum = 0
      for (const sample of buffer) sum += sample * sample
      const level = Math.min(1, Math.sqrt(sum / buffer.length) * 8)
      if (level >= HEARD_LEVEL) heard = true
      const elapsed = (performance.now() - started) / 1000
      if (elapsed >= TEST_SECONDS) {
        stop()
        if (mounted.current) setTest({ phase: 'done', heard, fellBack })
        return
      }
      if (mounted.current) {
        setTest({
          phase: 'testing',
          level,
          heard,
          left: Math.ceil(TEST_SECONDS - elapsed),
          fellBack,
        })
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  }

  const microphone = status?.microphone
  const micDenied = microphone === 'denied' || microphone === 'restricted'
  const micGranted = microphone === 'granted'

  const testDescClass =
    test.phase === 'error'
      ? ' is-error'
      : test.phase === 'done'
        ? test.heard
          ? ' is-success'
          : ' is-warning'
        : test.phase === 'testing' && test.heard
          ? ' is-success'
          : ''

  return (
    <section className="settings-section voice-settings">
      <div className="voice-settings-header">
        <div className="voice-settings-title-wrap">
          <h2>语音输入</h2>
          <span className="voice-settings-subtitle">
            本机离线语音转文字，录音仅在内存中识别、不保存也不上传
          </span>
        </div>
      </div>

      <div className="voice-settings-usage">
        <div className="voice-settings-usage-text">
          <span>点 Agent 输入框里的麦克风，或按</span>
          <kbd className="voice-kbd-inline">{shortcut ?? '快捷键'}</kbd>
          <span>
            开始说话；停顿一下文字会插到光标处，<strong>不会自动发送</strong>。
          </span>
        </div>
        {onOpenShortcuts && (
          <button type="button" className="vs-btn vs-btn-ghost vs-btn-sm" onClick={onOpenShortcuts}>
            修改快捷键
          </button>
        )}
      </div>

      <div className="voice-settings-section">
        <div className="voice-settings-section-head">
          <strong className="voice-settings-section-title">就绪状态</strong>
          <span className="voice-settings-section-desc">
            离线识别模型与系统麦克风权限均就绪后即可直接使用
          </span>
        </div>
        <div className="voice-settings-card">
          <div className="voice-settings-row">
            <div className="voice-settings-row-info">
              <div className="voice-settings-row-title-line">
                <span className="voice-settings-row-title">识别模型</span>
                <span className={`vs-status-pill is-${modelState.tone}`}>
                  <span className="vs-status-dot" aria-hidden="true" />
                  {modelState.badge}
                </span>
              </div>
              <span
                className={`voice-settings-row-desc${
                  installError || modelState.tone === 'error' ? ' is-error' : ''
                }`}
              >
                {installError ??
                  modelState.failureMessage ??
                  'X-ASR 中英混说离线模型；只在本机内存中识别，不保存、不上传。'}
              </span>
            </div>
            <div className="voice-settings-row-control">
              {modelState.tone === 'ready' && onOpenComponents && (
                <button
                  type="button"
                  className="vs-btn vs-btn-ghost vs-btn-sm"
                  onClick={onOpenComponents}
                >
                  组件管理
                </button>
              )}
              {modelState.tone === 'installing' && (
                <div className="voice-settings-progress-wrap">
                  {modelState.percent != null && (
                    <span className="voice-settings-progress-bar" aria-hidden="true">
                      <span
                        style={{ width: `${Math.min(100, Math.max(0, modelState.percent))}%` }}
                      />
                    </span>
                  )}
                  <button type="button" className="vs-btn vs-btn-sm" disabled>
                    下载中…
                  </button>
                </div>
              )}
              {modelState.tone === 'error' && (
                <>
                  <button
                    type="button"
                    className="vs-btn vs-btn-primary vs-btn-sm"
                    onClick={() => void startInstall()}
                  >
                    重试下载
                  </button>
                  {onOpenComponents && (
                    <button type="button" className="vs-btn vs-btn-sm" onClick={onOpenComponents}>
                      前往组件管理
                    </button>
                  )}
                </>
              )}
              {modelState.tone === 'pending' && status && (
                <button
                  type="button"
                  className="vs-btn vs-btn-primary vs-btn-sm"
                  onClick={() => void startInstall()}
                >
                  下载模型（约 130 MiB）
                </button>
              )}
            </div>
          </div>

          <div className="voice-settings-row">
            <div className="voice-settings-row-info">
              <div className="voice-settings-row-title-line">
                <span className="voice-settings-row-title">麦克风权限</span>
                <span
                  className={`vs-status-pill is-${
                    micGranted ? 'ready' : micDenied ? 'error' : 'pending'
                  }`}
                >
                  <span className="vs-status-dot" aria-hidden="true" />
                  {!status
                    ? '正在读取…'
                    : micGranted
                      ? '已允许'
                      : micDenied
                        ? '已拒绝'
                        : '尚未询问'}
                </span>
              </div>
              <span className={`voice-settings-row-desc${micDenied ? ' is-error' : ''}`}>
                {micGranted
                  ? '由 macOS 管理，Studio 已获得麦克风访问权限。'
                  : micDenied
                    ? 'macOS 已拒绝麦克风访问，请在系统设置里重新允许后返回测试。'
                    : '由 macOS 管理；点击下方「开始测试」或首次语音输入时会自动弹出授权请求。'}
              </span>
            </div>
            <div className="voice-settings-row-control">
              {micDenied ? (
                <button
                  type="button"
                  className="vs-btn vs-btn-primary vs-btn-sm"
                  onClick={openMicrophoneSettings}
                >
                  打开系统麦克风设置
                </button>
              ) : !micGranted && status ? (
                <button
                  type="button"
                  className="vs-btn vs-btn-sm"
                  disabled={test.phase === 'testing' || recording}
                  onClick={() => void runTest()}
                >
                  测试并申请授权
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <div className="voice-settings-section">
        <div className="voice-settings-section-head">
          <strong className="voice-settings-section-title">麦克风与录音行为</strong>
          <span className="voice-settings-section-desc">
            选择录音设备、测试收音效果并控制静音自动停止时机
          </span>
        </div>
        <div className="voice-settings-card">
          <div className="voice-settings-row is-interactive" data-setting-key="voiceInputDeviceId">
            <div className="voice-settings-row-info">
              <div className="voice-settings-row-title-line">
                {deviceModified && <span className="vs-modified-dot" title="已修改" />}
                <label className="voice-settings-row-title" htmlFor="voice-input-device">
                  输入设备
                </label>
              </div>
              <span className="voice-settings-row-desc">
                {selectedMissing
                  ? '选中的麦克风现在没有连接，录音时会临时改用系统默认。'
                  : !micGranted && !micDenied
                    ? '录音使用的麦克风（未授权前系统会隐藏具体设备名称；设备不在时自动改用系统默认）。'
                    : '录音使用的麦克风。设备不在时自动改用系统默认。'}
              </span>
            </div>
            <div className="voice-settings-row-control">
              {deviceModified && onReset && (
                <button
                  type="button"
                  className="vs-btn vs-btn-ghost vs-btn-sm"
                  onClick={() => onReset('voiceInputDeviceId')}
                >
                  恢复默认
                </button>
              )}
              <select
                id="voice-input-device"
                className="voice-settings-select"
                value={selected}
                onChange={(event) => update({ voiceInputDeviceId: event.target.value })}
              >
                <option value="">跟随系统默认</option>
                {devices.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label}
                  </option>
                ))}
                {selectedMissing ? <option value={selected}>已断开的麦克风</option> : null}
              </select>
            </div>
          </div>

          <div className="voice-settings-row is-interactive">
            <div className="voice-settings-row-info">
              <div className="voice-settings-row-title-line">
                <span className="voice-settings-row-title">试一下麦克风</span>
              </div>
              <span className={`voice-settings-row-desc${testDescClass}`} role="status">
                {test.phase === 'idle'
                  ? `打开所选麦克风 ${TEST_SECONDS} 秒，看看能不能听到你的声音。不会识别或保存。`
                  : test.phase === 'testing'
                    ? `请说几句话…（${test.left} 秒）${test.heard ? ' · 已听到你的声音' : ''}`
                    : test.phase === 'done'
                      ? test.heard
                        ? `麦克风正常，听到了你的声音。${test.fellBack ? '（所选设备不在，用的是系统默认）' : ''}`
                        : '没有听到声音：检查麦克风是否静音、是否选对设备，或靠近一点再试。'
                      : test.message}
              </span>
            </div>
            <div className="voice-settings-row-control voice-settings-test">
              {test.phase === 'testing' ? (
                <>
                  <span className="voice-settings-meter" aria-hidden="true">
                    <span style={{ width: `${Math.round(test.level * 100)}%` }} />
                  </span>
                  <button type="button" className="vs-btn vs-btn-sm" onClick={cancelTest}>
                    停止测试
                  </button>
                </>
              ) : (
                <>
                  {test.phase === 'error' && test.denied ? (
                    <button
                      type="button"
                      className="vs-btn vs-btn-sm"
                      onClick={openMicrophoneSettings}
                    >
                      打开系统麦克风设置
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="vs-btn vs-btn-sm"
                    disabled={recording}
                    title={recording ? '正在语音输入，结束后再试' : undefined}
                    onClick={() => void runTest()}
                  >
                    {test.phase === 'done' ? '重新测试' : '开始测试'}
                  </button>
                </>
              )}
            </div>
          </div>

          <div
            className="voice-settings-row is-interactive"
            data-setting-key="voiceInputSilenceTimeoutSec"
          >
            <div className="voice-settings-row-info">
              <div className="voice-settings-row-title-line">
                {silenceModified && <span className="vs-modified-dot" title="已修改" />}
                <label className="voice-settings-row-title" htmlFor="voice-input-silence">
                  没说话自动结束
                </label>
              </div>
              <span className="voice-settings-row-desc">
                一直没听到说话就自动结束录音，避免忘了关麦。单次录音最长 3 分钟。
              </span>
            </div>
            <div className="voice-settings-row-control">
              {silenceModified && onReset && (
                <button
                  type="button"
                  className="vs-btn vs-btn-ghost vs-btn-sm"
                  onClick={() => onReset('voiceInputSilenceTimeoutSec')}
                >
                  恢复默认
                </button>
              )}
              <select
                id="voice-input-silence"
                className="voice-settings-select"
                value={settings.voiceInputSilenceTimeoutSec}
                onChange={(event) =>
                  update({ voiceInputSilenceTimeoutSec: Number(event.target.value) })
                }
              >
                {SILENCE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
                {!SILENCE_OPTIONS.some(
                  (option) => option.value === settings.voiceInputSilenceTimeoutSec,
                ) && (
                  <option value={settings.voiceInputSilenceTimeoutSec}>
                    {settings.voiceInputSilenceTimeoutSec} 秒
                  </option>
                )}
              </select>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
