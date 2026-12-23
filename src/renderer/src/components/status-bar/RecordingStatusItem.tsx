import { openVideo } from '../../features/media-production/video-navigation'
import { createPortal } from 'react-dom'
import { useRecordingSlot } from './recording-slot'
import { useEffect, useRef, useState } from 'react'
import {
  recordingFps,
  recordingSpeeds,
  type RecordingCommand,
  type RecordingSnapshot,
  type RecordingSpeed,
} from '../../../../shared/recording'
import { useEscapeDismiss } from '../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../common/floating-surface-registry'
import { IconClose, IconFolder } from '../common/Icons'
import { useFsStore } from '../../stores/fs-store'
import { openRecordingLocation, recordingFolder } from './recording-location'
import './recording-status.css'

function duration(seconds: number): string {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

export function RecordingStatusItem({
  workspacePath,
}: {
  workspacePath: string | null
}): React.ReactElement {
  const slot = useRecordingSlot((state) => state.slot)
  const [speed, setSpeed] = useState<RecordingSpeed>(1)
  const [snapshot, setSnapshot] = useState<RecordingSnapshot>({ phase: 'idle' })
  const [panel, setPanel] = useState<'setup' | 'result' | null>(null)
  const [pending, setPending] = useState(false)
  const [locationError, setLocationError] = useState('')
  const folder = useFsStore((s) =>
    panel === 'setup' && workspacePath && s.workspacePath === workspacePath
      ? recordingFolder(s.tree)
      : undefined,
  )
  const switching = useFsStore((s) => !!s.switchingPath)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const sequence = useRef(0)
  const live = snapshot.phase === 'recording'
  const busy = snapshot.phase === 'starting' || snapshot.phase === 'saving'
  const open = !!panel
  useFloatingSurfaceRegistration(open)
  useEscapeDismiss(open, () => {
    setPanel(null)
    trigger.current?.focus()
  })

  useEffect(() => {
    setLocationError('')
    if (panel !== 'setup' || !workspacePath) return
    let cancelled = false
    void useFsStore
      .getState()
      .refreshDir(workspacePath)
      .then((ok) => {
        if (!ok && !cancelled) setLocationError('无法读取项目目录，请检查访问权限')
      })
    return () => {
      cancelled = true
    }
  }, [panel, workspacePath])

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setPanel(null)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])

  useEffect(() => {
    let cancelled = false
    let timeout: ReturnType<typeof setTimeout>
    const poll = async () => {
      const token = sequence.current
      try {
        const state = await window.cclinkStudio.window.recording({ action: 'status' })
        if (cancelled || token !== sequence.current) return
        if (state.phase !== 'idle' || snapshot.phase !== 'idle') setSnapshot(state)
        if (state.phase === 'saved' || state.phase === 'failed') setPanel('result')
      } catch {
        if (!cancelled && token === sequence.current) timeout = setTimeout(poll, 1000)
      }
    }
    if (!pending && (live || busy || snapshot.phase === 'idle')) {
      timeout = setTimeout(poll, snapshot.phase === 'idle' ? 0 : 350)
    }
    return () => {
      cancelled = true
      clearTimeout(timeout)
    }
  }, [pending, snapshot, live, busy])

  async function send(command: RecordingCommand) {
    sequence.current++
    setPending(true)
    setPanel(null)
    try {
      const state = await window.cclinkStudio.window.recording(command)
      setSnapshot(state)
      if (state.phase === 'failed' || state.phase === 'saved') setPanel('result')
    } catch {
      setSnapshot({ phase: 'failed', message: '录屏服务暂时不可用，请重试' })
      setPanel('result')
    } finally {
      setPending(false)
    }
  }

  async function locate() {
    const source = panel === 'result' && snapshot.phase === 'saved' ? snapshot : workspacePath
    if (!source || pending) return
    setPending(true)
    setLocationError('')
    try {
      await openRecordingLocation(source)
      slot?.revealWorkbench()
      setPanel(null)
    } catch (error) {
      setLocationError(error instanceof Error ? error.message : '无法打开录屏目录，请重试')
    } finally {
      setPending(false)
    }
  }

  const directory = workspacePath?.split(/[\\/]/).filter(Boolean).at(-1)
  const invalidFolder = folder && (folder.type !== 'directory' || !!folder.symbolicLink)
  const label = live
    ? '停止录制'
    : snapshot.phase === 'saving'
      ? '正在保存'
      : snapshot.phase === 'starting'
        ? '准备录制'
        : '录屏'
  const control = (
    <div className="recording-root" ref={root}>
      <button
        ref={trigger}
        type="button"
        className={'status-bar-item recording-trigger' + (live ? ' live' : '')}
        data-overflow={!slot && !live && !busy ? label : undefined}
        aria-label={label}
        aria-expanded={open}
        disabled={busy || pending}
        title={live ? '停止并保存到 ' + snapshot.workspacePath + '/录屏/' : label}
        onClick={() =>
          live ? void send({ action: 'stop', id: snapshot.id }) : setPanel(open ? null : 'setup')
        }
      >
        <span className="recording-dot" />
        {live ? (
          <>
            <span className="recording-duration">{duration(snapshot.elapsedMs / 1000)}</span>
            <span className="recording-speed">{snapshot.speed}×</span>
            <span className="recording-stop">■ 停止</span>
          </>
        ) : (
          label
        )}
      </button>
      {panel && (
        <div
          className="recording-popover"
          role="dialog"
          aria-label={panel === 'setup' ? '录屏设置' : '录屏结果'}
        >
          <div className="recording-heading">
            <strong>
              {panel === 'setup'
                ? '录制整个 Studio 窗口'
                : snapshot.phase === 'saved'
                  ? '录屏已保存'
                  : '录屏提示'}
            </strong>
            <button type="button" aria-label="关闭录屏面板" onClick={() => setPanel(null)}>
              <IconClose size={15} />
            </button>
          </div>
          {panel === 'setup' ? (
            <>
              <div className="recording-hint">静音 · 30 fps · MP4　 切换项目后继续录制</div>
              <div className="recording-heading">
                延时摄影<span>{speed === 1 ? '正常速度' : speed + ' 倍速'}</span>
              </div>
              <div className="recording-options" role="group" aria-label="成片倍速">
                {recordingSpeeds.map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={n === speed}
                    onClick={() => setSpeed(n)}
                  >
                    {n}×
                  </button>
                ))}
              </div>
              <div className="recording-hint">
                录制 30 分钟　→　成片 <b>{speed === 60 ? '30 秒' : 30 / speed + ' 分钟'}</b>
              </div>
              <div className="recording-location" title={workspacePath ?? ''}>
                <IconFolder size={15} />
                <span>
                  {directory ? '保存到　' + directory + '/录屏/' : '请先打开可写的本地项目'}
                </span>
                {directory &&
                  !invalidFolder &&
                  (folder ? (
                    <button
                      className="recording-link"
                      type="button"
                      disabled={pending}
                      onClick={() => void locate()}
                    >
                      在侧栏打开
                    </button>
                  ) : (
                    !locationError && <small>首次录制后可打开</small>
                  ))}
              </div>
              {invalidFolder ? (
                <p role="alert">项目中的「录屏」是文件或链接，请先将它移走或重命名。</p>
              ) : (
                locationError && <p role="alert">{locationError}</p>
              )}
              <button
                className="recording-primary"
                type="button"
                disabled={!directory || pending || invalidFolder}
                onClick={() => {
                  if (workspacePath) void send({ action: 'start', workspacePath, speed })
                }}
              >
                <span className="recording-dot" />
                开始录制
              </button>
            </>
          ) : (
            <>
              {snapshot.phase === 'saved' && (
                <>
                  <div className="recording-path">
                    {snapshot.workspacePath}/录屏/{snapshot.fileName}
                  </div>
                  <div className="recording-hint">
                    录制 {duration(snapshot.elapsedMs / 1000)}　·　{snapshot.speed}×　·　成片{' '}
                    {snapshot.frames < recordingFps
                      ? '不足 1 秒'
                      : duration(snapshot.frames / recordingFps)}
                  </div>
                </>
              )}
              {'message' in snapshot && snapshot.message && <p role="alert">{snapshot.message}</p>}
              {locationError && <p role="alert">{locationError}</p>}
              {snapshot.phase === 'saved' &&
                snapshot.fileName &&
                snapshot.workspacePath === workspacePath && (
                  <button
                    className="recording-primary"
                    onClick={() => {
                      slot?.revealWorkbench()
                      setPanel(null)
                      void openVideo(
                        snapshot.workspacePath,
                        undefined,
                        snapshot.workspacePath + '/录屏/' + snapshot.fileName,
                      )
                    }}
                  >
                    剪成演示视频
                  </button>
                )}
              <div className="recording-heading">
                {snapshot.phase === 'saved' && (
                  <button
                    className="recording-link"
                    type="button"
                    disabled={pending || switching}
                    onClick={() => void locate()}
                  >
                    <IconFolder size={15} />
                    在侧栏打开录屏目录
                  </button>
                )}
                <button type="button" disabled={pending} onClick={() => setPanel('setup')}>
                  {snapshot.phase === 'saved' ? '再录一段' : '返回设置'}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
  return slot ? createPortal(control, slot.element) : control
}
