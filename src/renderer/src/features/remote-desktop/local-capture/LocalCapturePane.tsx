import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CaptureSource } from '@shared/ipc/local-capture'
import type { Tab } from '../../../types'
import { useTabStore } from '../../../stores/tab-store'
import { useToastStore } from '../../../components/common/Toast'
import {
  registerDesktopController,
  useDesktopSessionStore,
  type DesktopPhase,
  type DesktopSessionView,
} from '../desktop-session-store'
import { useDesktopFullscreen } from '../use-desktop-fullscreen'
import { LocalCaptureController } from './local-capture-controller'
import { CaptureSourceList } from './CaptureSourceList'
import { rememberSource } from './last-source'
import './local-capture.css'

const displays: DesktopSessionView['displays'] = []
export function LocalCapturePane({
  tab,
  active,
  modeSwitch,
}: {
  tab: Tab
  active: boolean
  modeSwitch: React.ReactNode
}) {
  const first = useRef<HTMLVideoElement>(null)
  const second = useRef<HTMLVideoElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const controller = useRef<LocalCaptureController | null>(null)
  const [phase, setPhase] = useState<DesktopPhase>('idle')
  const [source, setSource] = useState<CaptureSource>()
  const [canFocus, setCanFocus] = useState(false)
  const [message, setMessage] = useState('')
  const [focusing, setFocusing] = useState(false)
  const [warn, setWarn] = useState(false)
  const [video, setVideo] = useState<HTMLVideoElement>()
  const [resolution, setResolution] = useState('')
  const publish = useDesktopSessionStore((s) => s.publish)
  const { fullscreen, change, exitFullscreen } = useDesktopFullscreen({
    enabled: phase === 'connected',
    active,
    targetRef: stage,
  })
  const startCapture = (item: CaptureSource, focus = canFocus) => {
    setMessage('')
    if (phase !== 'connected') {
      setSource(item)
      setCanFocus(focus)
      setPhase('connecting')
    }
    void controller.current?.start(item)
  }
  const openPicker = () => {
    controller.current?.stop()
    setPhase('idle')
    setMessage('')
    setVideo(undefined)
    setResolution('')
  }
  const switchToVnc = () => {
    controller.current?.stop()
    useTabStore.getState().setDesktopMode(tab.id, 'vnc')
  }

  useLayoutEffect(() => {
    const ctl = new LocalCaptureController({
      api: window.cclinkStudio.localCapture,
      videos: [first.current!, second.current!],
      getDisplayMedia: (options) => navigator.mediaDevices.getDisplayMedia(options),
      connected: (item, video) => {
        setSource(item)
        setPhase('connected')
        setVideo(video)
        setWarn(item.containsStudio)
        rememberSource(tab.id, item.id)
        const { kind, appName, title } = item
        useTabStore.getState().setDesktopCapture(tab.id, title, { kind, appName, title })
      },
      failed: (text, retained) => {
        if (retained) useToastStore.getState().show(text, 'error')
        else {
          setPhase('idle')
          setMessage(text)
        }
      },
      interrupted: (item) => {
        setPhase('ended')
        setVideo(undefined)
        setMessage(
          item.kind === 'window'
            ? '窗口已关闭、最小化，或不在当前桌面，预览已停止'
            : '屏幕已断开或共享已结束，预览已停止',
        )
      },
    })
    controller.current = ctl
    return () => {
      ctl.dispose()
      controller.current = null
      publish(tab.id, null)
    }
  }, [tab.id, publish])

  useLayoutEffect(() => {
    if (!video) return
    const size = () => {
      const { videoWidth: w, videoHeight: h } = video
      const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0]
      const settings = track?.getSettings() as
        | (MediaTrackSettings & { screenPixelRatio?: number })
        | undefined
      const scale = settings?.screenPixelRatio ?? 1
      setResolution(Math.round(w / scale) + '×' + Math.round(h / scale))
      const original = !fullscreen && tab.desktopView === 'original'
      video.style.width = original ? w / window.devicePixelRatio + 'px' : '100%'
      video.style.height = original ? h / window.devicePixelRatio + 'px' : '100%'
    }
    size()
    video.addEventListener('resize', size)
    window.addEventListener('resize', size)
    return () => {
      video.removeEventListener('resize', size)
      window.removeEventListener('resize', size)
    }
  }, [video, tab.desktopView, fullscreen])
  useLayoutEffect(() => {
    if (video && active) stage.current?.focus({ preventScroll: true })
  }, [video, active])

  async function focusSource() {
    const ctl = controller.current
    if (!ctl || !source || !canFocus || focusing || source.kind !== 'window') return
    setFocusing(true)
    const toast = useToastStore.getState().show
    try {
      if (fullscreen) await exitFullscreen()
      if (controller.current !== ctl || !video?.srcObject) return
      const result = await window.cclinkStudio.localCapture.focusWindow(source.id).catch(() => null)
      if (controller.current !== ctl || !video.srcObject) return
      if (result?.ok) {
        if (!result.windowVisible)
          toast(
            '已切到 ' +
              (source.appName || '应用') +
              '，但该窗口仍处于最小化或在其他桌面，请从程序坞恢复',
            'warning',
          )
      } else if (result?.reason === 'source-gone') {
        toast('原窗口已关闭', 'warning')
        await ctl.checkMissingSource(source.id)
      } else toast('未能切到原窗口，请从程序坞手动切换', 'warning')
    } finally {
      if (controller.current === ctl) setFocusing(false)
    }
  }

  useLayoutEffect(() =>
    registerDesktopController(tab.id, {
      setView: (view) => useTabStore.getState().setDesktopView(tab.id, view),
      setFullscreen: change,
      currentSourceId: () => source?.id,
      disconnect: openPicker,
      reconnect: openPicker,
      openPicker,
      startCapture,
      switchToVnc,
      focusSource,
    }),
  )
  useEffect(() => {
    publish(tab.id, {
      mode: 'local-capture',
      phase,
      deviceName: source?.title ?? '桌面',
      endpoint: [source?.appName, resolution].filter(Boolean).join(' · '),
      interrupted: phase === 'ended',
      fullscreen,
      pointerSize: 'remote',
      displays,
      shownDisplay: null,
      capture: source
        ? { kind: source.kind, canFocus: canFocus && source.kind === 'window', focusing }
        : undefined,
    })
  }, [tab.id, publish, phase, source, resolution, fullscreen, canFocus, focusing])

  return (
    <section
      className={'remote-desktop local-capture' + (fullscreen ? ' fullscreen' : '')}
      hidden={!active}
      aria-label="本机预览"
    >
      {phase === 'idle' && (
        <>
          {message && <p role="alert">{message}</p>}
          <CaptureSourceList
            tab={tab}
            modeSwitch={modeSwitch}
            onSelect={startCapture}
            toVnc={switchToVnc}
          />
        </>
      )}
      {phase === 'connecting' && <div className="capture-state">正在打开…</div>}
      {phase === 'ended' && source && (
        <div className="capture-state">
          <h2>预览已暂停</h2>
          <p>{message}</p>
          <button className="desktop-primary" onClick={() => startCapture(source)}>
            重新预览
          </button>
          <button onClick={openPicker}>切换其他屏幕 / 窗口</button>
        </div>
      )}
      {fullscreen && (
        <div className="remote-desktop-fullscreen-bar">
          <span>{source?.title} · 预览中</span>{' '}
          {canFocus && source?.kind === 'window' && (
            <button disabled={focusing} onClick={focusSource}>
              切到原窗口
            </button>
          )}
          <button onClick={exitFullscreen}>退出全屏 ⌘Esc</button>
        </div>
      )}
      {phase === 'connected' && warn && (
        <div className="capture-warning">
          <span>此屏幕包含 Studio，画面可能重复嵌套。</span>
          <button onClick={openPicker}>改选单窗口</button>
          <button aria-label="关闭提示" onClick={() => setWarn(false)}>
            ×
          </button>
        </div>
      )}
      <div ref={stage} className="capture-stage" tabIndex={0} hidden={phase !== 'connected'}>
        {[first, second].map((ref, index) => (
          <video
            key={index}
            muted
            playsInline
            ref={ref}
            hidden
            onPause={(event) => {
              const element = event.currentTarget
              if ((element.srcObject as MediaStream | null)?.active)
                void element.play().catch(() => {})
            }}
          />
        ))}
      </div>
    </section>
  )
}
