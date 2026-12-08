import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type { AppSettings } from '@shared/settings-constants'
import type { VoiceStatus } from '@shared/voice-input'
import { useCommandShortcutLabel } from '../shortcuts/use-command-shortcut-label'
import { describeCaptureError, MicCaptureError, openMicStream } from './mic-capture'
import { openMicrophoneSettings, useVoiceInputStore } from './voice-input-controller'
import { VOICE_INPUT_TOGGLE_COMMAND } from './voice-input-commands'

type RowKey = 'voiceInputDeviceId' | 'voiceInputSilenceTimeoutSec'

const TEST_SECONDS = 5
const HEARD_LEVEL = 0.08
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

function describeResource(status: VoiceStatus | null): string {
  const resource = status?.resource
  if (!resource) return '正在读取…'
  if (resource.health === 'healthy') return '已安装，可离线使用'
  if (['downloading', 'verifying', 'installing', 'checking'].includes(resource.phase))
    return '正在安装…'
  if (resource.phase === 'failed') return '安装失败，可在「组件管理」重试'
  return '未安装，首次点麦克风时会提示下载（约 130 MiB）'
}

/** 设置页「语音输入」分区。两个持久化设置走传入的 renderRow（带修改标记与恢复默认）。 */
export function VoiceInputSettings({
  settings,
  update,
  renderRow,
}: {
  settings: AppSettings
  update(partial: Partial<AppSettings>): void
  renderRow(settingKey: RowKey, children: ReactNode): ReactElement
}): ReactElement {
  const [devices, setDevices] = useState<Device[]>([])
  const [status, setStatus] = useState<VoiceStatus | null>(null)
  const [test, setTest] = useState<TestState>({ phase: 'idle' })
  const stopTest = useRef<(() => void) | null>(null)
  const recording = useVoiceInputStore((state) => state.phase !== 'idle')
  const shortcut = useCommandShortcutLabel(VOICE_INPUT_TOGGLE_COMMAND)

  const refresh = useCallback(async () => {
    setDevices(await listInputs())
    setStatus(await window.cclinkStudio.voiceInput.status().catch(() => null))
  }, [])

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    void refresh()
    const onChange = (): void => void refresh()
    navigator.mediaDevices.addEventListener('devicechange', onChange)
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', onChange)
      mounted.current = false
      stopTest.current?.()
    }
  }, [refresh])

  const selected = settings.voiceInputDeviceId
  const selectedMissing = Boolean(selected) && !devices.some((d) => d.deviceId === selected)

  const runTest = async (): Promise<void> => {
    stopTest.current?.()
    setTest({ phase: 'testing', level: 0, heard: false, left: TEST_SECONDS, fellBack: false })
    let stream: MediaStream
    let fellBack = false
    try {
      ;({ stream, fellBack } = await openMicStream(selected))
    } catch (error) {
      const failure = error instanceof MicCaptureError ? error : describeCaptureError(error)
      setTest({ phase: 'error', message: failure.message, denied: failure.kind === 'denied' })
      void refresh()
      return
    }
    // 授权弹窗期间离开了设置页：立刻关掉刚打开的麦克风。
    if (!mounted.current) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }
    // 授权之后设备名才拿得到。
    void refresh()
    const context = new AudioContext()
    const analyser = context.createAnalyser()
    analyser.fftSize = 2048
    context.createMediaStreamSource(stream).connect(analyser)
    const buffer = new Float32Array(analyser.fftSize)
    const started = performance.now()
    let heard = false
    let frame = 0
    const stop = (): void => {
      cancelAnimationFrame(frame)
      stream.getTracks().forEach((track) => track.stop())
      void context.close().catch(() => undefined)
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
        setTest({ phase: 'done', heard, fellBack })
        return
      }
      setTest({
        phase: 'testing',
        level,
        heard,
        left: Math.ceil(TEST_SECONDS - elapsed),
        fellBack,
      })
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  }

  const microphone = status?.microphone
  return (
    <section className="settings-section voice-settings">
      <h2>语音输入</h2>
      <div className="settings-group">
        <div className="settings-row">
          <div className="settings-label">
            <span>使用方式</span>
            <span className="settings-description">
              点 Agent 输入框里的麦克风，或按 {shortcut ?? '快捷键'}{' '}
              开始；说完一句停一下，文字会插到光标处。完成后不会自动发送。快捷键可在「快捷键」里修改。
            </span>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-label">
            <span>识别模型</span>
            <span className="settings-description">
              X-ASR 中英混说离线模型，录音只在本机内存中识别，不保存、不上传。
            </span>
          </div>
          <div className="settings-control voice-settings-status">{describeResource(status)}</div>
        </div>
        <div className="settings-row">
          <div className="settings-label">
            <span>麦克风权限</span>
            <span className="settings-description">
              由 macOS 管理；拒绝后需在系统设置里重新允许。
            </span>
          </div>
          <div className="settings-control voice-settings-status">
            {microphone === 'granted'
              ? '已允许'
              : microphone === 'denied' || microphone === 'restricted'
                ? '已拒绝'
                : '尚未询问'}
            {microphone === 'denied' || microphone === 'restricted' ? (
              <button
                type="button"
                className="settings-secondary-btn"
                onClick={openMicrophoneSettings}
              >
                打开系统麦克风设置
              </button>
            ) : null}
          </div>
        </div>
        {renderRow(
          'voiceInputDeviceId',
          <>
            <div className="settings-label">
              <label htmlFor="voice-input-device">输入设备</label>
              <span className="settings-description">
                {selectedMissing
                  ? '选中的麦克风现在没有连接，录音时会临时改用系统默认。'
                  : '录音使用的麦克风。设备不在时自动改用系统默认。'}
              </span>
            </div>
            <div className="settings-control">
              <select
                id="voice-input-device"
                className="settings-select"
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
          </>,
        )}
        <div className="settings-row">
          <div className="settings-label">
            <span>试一下麦克风</span>
            <span className="settings-description" role="status">
              {test.phase === 'idle'
                ? `打开所选麦克风 ${TEST_SECONDS} 秒，看看能不能听到你的声音。不会识别或保存。`
                : test.phase === 'testing'
                  ? `请说几句话…（${test.left} 秒）${test.heard ? ' 听到了' : ''}`
                  : test.phase === 'done'
                    ? test.heard
                      ? `麦克风正常，听到了你的声音。${test.fellBack ? '（所选设备不在，用的是系统默认）' : ''}`
                      : '没有听到声音：检查麦克风是否静音、是否选对设备，或靠近一点再试。'
                    : test.message}
            </span>
          </div>
          <div className="settings-control voice-settings-test">
            {test.phase === 'testing' ? (
              <span className="voice-settings-meter" aria-hidden="true">
                <span style={{ width: `${Math.round(test.level * 100)}%` }} />
              </span>
            ) : null}
            {test.phase === 'error' && test.denied ? (
              <button
                type="button"
                className="settings-secondary-btn"
                onClick={openMicrophoneSettings}
              >
                打开系统麦克风设置
              </button>
            ) : null}
            <button
              type="button"
              className="settings-secondary-btn"
              disabled={test.phase === 'testing' || recording}
              title={recording ? '正在语音输入，结束后再试' : undefined}
              onClick={() => void runTest()}
            >
              {test.phase === 'testing' ? '正在听…' : '开始测试'}
            </button>
          </div>
        </div>
        {renderRow(
          'voiceInputSilenceTimeoutSec',
          <>
            <div className="settings-label">
              <label htmlFor="voice-input-silence">没说话自动结束</label>
              <span className="settings-description">
                一直没听到说话就自动结束录音，避免忘了关麦。单次录音最长 3 分钟。
              </span>
            </div>
            <div className="settings-control">
              <select
                id="voice-input-silence"
                className="settings-select"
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
              </select>
            </div>
          </>,
        )}
      </div>
    </section>
  )
}
