import { useEffect, useState, type ReactElement } from 'react'
import { IconClose, IconMic, IconStop } from '../../components/common/Icons'
import {
  cancelVoiceInput,
  dismissVoiceNotice,
  finishVoiceInput,
  installVoiceModel,
  openMicrophoneSettings,
  setVoiceInputPreferences,
  useVoiceInputStore,
} from './voice-input-controller'
import { useSettingsStore } from '../../stores/settings-store'
import { useCommandShortcutLabel } from '../shortcuts/use-command-shortcut-label'
import { VOICE_INPUT_TOGGLE_COMMAND } from './voice-input-commands'
import { attachVoiceTtsExclusion } from './voice-tts-exclusion'
import './voice-input.css'

function useElapsed(startedAt: number, running: boolean): string {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [running])
  const seconds = running && startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

function LevelBars({ level }: { level: number }): ReactElement {
  const bars = [0.35, 0.7, 1, 0.8, 0.5, 0.3]
  return (
    <span className="voice-level" aria-hidden="true">
      {bars.map((weight, index) => (
        <i
          key={index}
          style={{ transform: `scaleY(${0.15 + Math.min(1, level * weight) * 0.85})` }}
        />
      ))}
    </span>
  )
}

/** 输入框右下角的麦克风按钮：灰色线框 → 录音中变红色停止态。 */
export function VoiceMicButton({
  owner,
  disabled,
  onToggle,
}: {
  owner: string
  disabled?: boolean
  onToggle(): void
}): ReactElement {
  const mine = useVoiceInputStore((state) => state.owner === owner && state.phase !== 'idle')
  const label = mine ? '停止语音输入' : '语音输入'
  const shortcut = useCommandShortcutLabel(VOICE_INPUT_TOGGLE_COMMAND)
  return (
    <button
      type="button"
      className={`voice-mic-btn ${mine ? 'recording' : ''}`}
      data-agent-action="voice-input"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
      disabled={disabled}
      title={shortcut ? `${label}（${shortcut}）` : label}
      aria-label={label}
      aria-pressed={mine}
    >
      {mine ? <IconStop size={13} /> : <IconMic size={16} />}
    </button>
  )
}

/** 输入卡片内、文本框和工具栏之间的录音状态条 / 提示条。 */
export function VoiceInputStrip({ owner }: { owner: string }): ReactElement | null {
  const state = useVoiceInputStore()
  const mine = state.owner === owner && state.phase !== 'idle'
  const elapsed = useElapsed(state.startedAt, mine && state.phase === 'listening')
  const notice = state.notice?.owner === owner ? state.notice : null
  const resource = state.resource
  const installing =
    notice?.action !== 'install' &&
    resource &&
    ['checking', 'downloading', 'verifying', 'installing'].includes(resource.phase)

  if (mine) {
    const label =
      state.phase === 'starting'
        ? '正在打开麦克风…'
        : state.phase === 'finishing'
          ? '正在识别最后一句…'
          : state.engineReady
            ? '正在聆听'
            : '正在启动本地语音引擎…'
    return (
      <div className="voice-strip recording" role="status" aria-live="polite">
        <span className={`voice-dot ${state.phase === 'listening' ? 'live' : ''}`} />
        <span className="voice-strip-label">{label}</span>
        {notice ? <span className="voice-strip-note">{notice.message}</span> : null}
        {state.phase === 'listening' ? <LevelBars level={state.level} /> : null}
        {state.phase === 'listening' ? <span className="voice-time">{elapsed}</span> : null}
        <span className="voice-strip-actions">
          <button
            type="button"
            onClick={() => void finishVoiceInput()}
            disabled={state.phase !== 'listening'}
          >
            完成 ↵
          </button>
          <button type="button" onClick={cancelVoiceInput} disabled={state.phase === 'finishing'}>
            取消 Esc
          </button>
        </span>
      </div>
    )
  }
  if (!notice) return null
  const percent = resource?.progress?.percent
  return (
    <div
      className={`voice-strip ${notice.tone}`}
      role={notice.tone === 'error' ? 'alert' : 'status'}
    >
      <span className="voice-strip-label">
        {installing
          ? resource.phase === 'downloading'
            ? `正在下载本地语音识别模型${percent != null ? ` ${Math.round(percent)}%` : '…'}`
            : resource.phase === 'verifying'
              ? '正在校验文件完整性…'
              : '正在安装…'
          : notice.message}
      </span>
      <span className="voice-strip-actions">
        {notice.action === 'install' ? (
          <button type="button" className="primary" onClick={() => void installVoiceModel(owner)}>
            下载并安装
          </button>
        ) : null}
        {notice.action === 'settings' ? (
          <button type="button" onClick={openMicrophoneSettings}>
            打开系统麦克风设置
          </button>
        ) : null}
        {notice.action === 'copy' && notice.text ? (
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(notice.text ?? '').catch(() => undefined)
              dismissVoiceNotice(owner)
            }}
          >
            复制文字
          </button>
        ) : null}
        <button
          type="button"
          className="voice-strip-close"
          aria-label="关闭提示"
          onClick={() => dismissVoiceNotice(owner)}
        >
          <IconClose size={12} />
        </button>
      </span>
    </div>
  )
}

/** 底栏全局录音指示：任何页面都能看到并停止。 */
export function VoiceInputStatusItem(): ReactElement | null {
  useEffect(() => attachVoiceTtsExclusion(), [])
  useEffect(() => {
    setVoiceInputPreferences(() => {
      const settings = useSettingsStore.getState().settings
      return {
        deviceId: settings.voiceInputDeviceId ?? '',
        silenceTimeoutMs: (settings.voiceInputSilenceTimeoutSec ?? 60) * 1000,
      }
    })
  }, [])
  const owner = useVoiceInputStore((state) => state.owner)
  const phase = useVoiceInputStore((state) => state.phase)
  const startedAt = useVoiceInputStore((state) => state.startedAt)
  const elapsed = useElapsed(startedAt, phase === 'listening')
  const orphan = useVoiceInputStore((state) =>
    state.notice?.action === 'copy' ? state.notice : null,
  )
  if (orphan?.text && (!owner || phase === 'idle')) {
    // 原输入框已不在了：底栏是唯一还看得到的地方，在这里给出复制入口。
    const text = orphan.text
    return (
      <span className="status-bar-item voice-status" role="status" aria-label="语音输入结果待复制">
        <span>语音文字未插入</span>
        <button
          type="button"
          title={text}
          onClick={() => {
            void navigator.clipboard.writeText(text).catch(() => undefined)
            dismissVoiceNotice(orphan.owner)
          }}
        >
          复制
        </button>
        <button
          type="button"
          title="丢弃"
          aria-label="丢弃语音文字"
          onClick={() => dismissVoiceNotice(orphan.owner)}
        >
          <IconClose size={10} />
        </button>
      </span>
    )
  }
  if (!owner || phase === 'idle') return null
  return (
    <span className="status-bar-item voice-status" role="status" aria-label="语音输入录音中">
      <span className={`voice-dot ${phase === 'listening' ? 'live' : ''}`} />
      <span>{phase === 'finishing' ? '识别中' : `录音中 ${elapsed}`}</span>
      <button
        type="button"
        title="完成语音输入"
        aria-label="完成语音输入"
        disabled={phase !== 'listening'}
        onClick={() => void finishVoiceInput()}
      >
        <IconStop size={10} />
      </button>
      <button
        type="button"
        title="取消语音输入"
        aria-label="取消语音输入"
        onClick={cancelVoiceInput}
      >
        <IconClose size={10} />
      </button>
    </span>
  )
}
