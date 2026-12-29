import { useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactElement } from 'react'
import { z } from 'zod'
import { AGENT_FOCUS_COMPOSER_EVENT } from '../markdown/markdown-navigation'
import {
  productMenuEvents,
  showProductMenu,
} from '../context-actions/app-development-context-surface'
import type { ProductNode, ProductScreenState } from '@shared/app-development'

const menuMessage = z
  .object({
    __studioMockup: z.literal(true),
    type: z.literal('contextmenu'),
    x: z.number().finite(),
    y: z.number().finite(),
    text: z
      .string()
      .min(1)
      .max(60)
      .regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]+$/u)
      .optional(),
    tag: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,23}$/)
      .optional(),
  })
  .strict()
const validState = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 120 &&
  !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)

function mockupMenuPoint(data: unknown, frame: HTMLIFrameElement) {
  const parsed = menuMessage.safeParse(data)
  if (!parsed.success) return
  const rect = frame.getBoundingClientRect()
  if (!rect.width || !rect.height || !frame.offsetWidth || !frame.offsetHeight) return
  const { x, y, text, tag } = parsed.data
  // The rendered bounds include stage pan, CSS scale and fullscreen layout.
  return {
    x: rect.left + Math.min(rect.width - 1, Math.max(0, (x * rect.width) / frame.offsetWidth)),
    y: rect.top + Math.min(rect.height - 1, Math.max(0, (y * rect.height) / frame.offsetHeight)),
    control: text?.trim() || tag,
  }
}

export interface MockupViewerProps {
  node: ProductNode
  mockupOrigin?: string
  mockupPath?: string
  alternativeMockupPath?: string
  hasAlternativeB?: boolean
  showSpec: boolean
  onToggleSpec: () => void
  states: ProductScreenState[]
  activeState: string
  onStateChange: (name: string) => void
  onReportedStates?: (names: string[]) => void
  variant: 'a' | 'b'
  onVariantChange?: (variant: 'a' | 'b') => void
  screenName: string
}

const ZOOM_STEPS = [0.5, 0.65, 0.8, 0.9, 1, 1.15, 1.3, 1.5]

export function MockupViewer({
  node,
  mockupOrigin,
  mockupPath,
  alternativeMockupPath,
  hasAlternativeB,
  states,
  showSpec,
  onToggleSpec,
  activeState,
  onStateChange,
  onReportedStates,
  variant,
  onVariantChange,
  screenName,
}: MockupViewerProps): ReactElement {
  const effectivePath =
    variant === 'b' && alternativeMockupPath ? alternativeMockupPath : mockupPath
  const hasB = Boolean(alternativeMockupPath || hasAlternativeB)

  const [reportedStates, setReportedStates] = useState<string[]>([])
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number }>({
    width: 390,
    height: 760,
  })
  const [fitMode, setFitMode] = useState(true)
  const [manualZoom, setManualZoom] = useState(1)
  const [dragMode, setDragMode] = useState(false)
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [fullscreen, setFullscreen] = useState(false)
  const [viewportSize, setViewportSize] = useState<{
    width: number
    height: number
    winHeight: number
  }>({
    width: 640,
    height: 460,
    winHeight: typeof window !== 'undefined' ? window.innerHeight : 800,
  })

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const fullscreenIframeRef = useRef<HTMLIFrameElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const dragOrigin = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const onStateChangeRef = useRef(onStateChange)
  const onReportedStatesRef = useRef(onReportedStates)
  onStateChangeRef.current = onStateChange
  onReportedStatesRef.current = onReportedStates
  const mountStateRef = useRef<{ path: string | undefined; state: string }>({
    path: effectivePath,
    state: activeState,
  })
  if (mountStateRef.current.path !== effectivePath) {
    mountStateRef.current = { path: effectivePath, state: activeState }
  }

  const stateNames = useMemo(() => {
    if (reportedStates.length > 0) return reportedStates
    return states.map((s) => s.name).filter(Boolean)
  }, [reportedStates, states])

  const currentState = useMemo(() => {
    if (stateNames.length === 0) return ''
    return stateNames.includes(activeState) ? activeState : stateNames[0]
  }, [stateNames, activeState])

  const currentIndex = currentState ? Math.max(0, stateNames.indexOf(currentState)) : 0

  // 切换文件或方案时重置尺寸和上报状态
  useEffect(() => {
    setReportedStates([])
    onReportedStatesRef.current?.([])
    setNaturalSize({ width: 390, height: 760 })
    setPan({ x: 0, y: 0 })
    setFitMode(true)
  }, [effectivePath])

  // 监听画布容器尺寸与窗口高度以计算自适应缩放比
  useEffect(() => {
    const el = stageRef.current
    const update = () => {
      const rect = el?.getBoundingClientRect()
      setViewportSize((prev) => ({
        width: rect && rect.width > 0 ? rect.width : prev.width,
        height: rect && rect.height > 0 ? rect.height : prev.height,
        winHeight: window.innerHeight,
      }))
    }
    update()
    const observer = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    if (observer && el) observer.observe(el)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [])

  const item = useMemo(
    () => ({
      type: 'mockup' as const,
      state: validState(currentState) ? currentState : '',
      variant: variant === 'b' && alternativeMockupPath ? ('b' as const) : ('a' as const),
    }),
    [currentState, variant, alternativeMockupPath],
  )

  // 监听隔离壳页回传的状态列表和效果图真实尺寸
  useEffect(() => {
    const handleMessage = (event: MessageEvent): void => {
      const srcWindow = iframeRef.current?.contentWindow
      const fullWindow = fullscreenIframeRef.current?.contentWindow
      if (event.source !== srcWindow && event.source !== fullWindow) return
      if (!mockupOrigin || event.origin !== mockupOrigin || !event.source) return
      const data = event.data as Record<string, unknown> | null
      if (!data || data.__studioMockup !== true) return

      if ('type' in data) {
        const frame = fullscreen ? fullscreenIframeRef.current : iframeRef.current
        if (!frame || event.source !== frame.contentWindow) return
        const hit = mockupMenuPoint(data, frame)
        if (hit) showProductMenu(node, { item, control: hit.control }, frame, hit.x, hit.y)
        return
      }
      if (Array.isArray(data.states) && data.states.length <= 100) {
        const nextStates = data.states.filter(validState)
        if (nextStates.length > 0) {
          setReportedStates(nextStates)
          onReportedStatesRef.current?.(nextStates)
        }
      }
      if (validState(data.state)) {
        onStateChangeRef.current(data.state)
      }
      if (
        typeof data.width === 'number' &&
        typeof data.height === 'number' &&
        data.width >= 120 &&
        data.height >= 120 &&
        data.height <= 16384 &&
        data.width <= 16384
      ) {
        setNaturalSize({ width: Math.round(data.width), height: Math.round(data.height) })
      }
    }
    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [mockupOrigin, fullscreen, item, node])

  // 当选中状态、方案或全屏浮层变化时通过 postMessage 通知 iframe 切换，不重新加载页面
  useEffect(() => {
    if (!currentState || !mockupOrigin) return
    iframeRef.current?.contentWindow?.postMessage({ showState: currentState }, mockupOrigin)
    fullscreenIframeRef.current?.contentWindow?.postMessage(
      { showState: currentState },
      mockupOrigin,
    )
  }, [currentState, mockupOrigin, effectivePath, fullscreen])

  // 全屏模式支持 Escape 退出
  useEffect(() => {
    if (!fullscreen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false)
    }
    // A confirmed menu action focuses the composer. Keep the draft visible while typing.
    const showComposer = () => setFullscreen(false)
    window.addEventListener(AGENT_FOCUS_COMPOSER_EVENT, showComposer)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener(AGENT_FOCUS_COMPOSER_EVENT, showComposer)
    }
  }, [fullscreen])

  const iframeSrc = useMemo(() => {
    if (!mockupOrigin || !effectivePath) return ''
    const params = new URLSearchParams({ src: '/' + effectivePath })
    if (mountStateRef.current.state) params.set('state', mountStateRef.current.state)
    return `${mockupOrigin}/__studio_frame__.html?${params.toString()}`
  }, [mockupOrigin, effectivePath])

  const fullscreenSrc = useMemo(() => {
    if (!mockupOrigin || !effectivePath) return ''
    const params = new URLSearchParams({ src: '/' + effectivePath })
    if (currentState) params.set('state', currentState)
    return `${mockupOrigin}/__studio_frame__.html?${params.toString()}`
  }, [mockupOrigin, effectivePath, fullscreen])

  const fitZoom = useMemo(() => {
    const padX = 32
    const maxStageH = Math.max(420, Math.round(viewportSize.winHeight * 0.68))
    const availW = Math.max(220, viewportSize.width - padX)
    const ratio = Math.min(availW / naturalSize.width, maxStageH / naturalSize.height, 1)
    return Math.max(0.25, Math.round(ratio * 100) / 100)
  }, [viewportSize.width, viewportSize.winHeight, naturalSize])

  const activeZoom = fitMode ? fitZoom : manualZoom
  const zoomPercent = Math.round(activeZoom * 100)

  const stepZoom = (delta: number): void => {
    setFitMode(false)
    const base = activeZoom
    if (delta > 0) {
      const next = ZOOM_STEPS.find((z) => z > base + 0.02) ?? Math.min(2, base + 0.15)
      setManualZoom(Math.round(next * 100) / 100)
    } else {
      const reversed = [...ZOOM_STEPS].reverse()
      const next = reversed.find((z) => z < base - 0.02) ?? Math.max(0.3, base - 0.15)
      setManualZoom(Math.round(next * 100) / 100)
    }
  }

  const stepState = (delta: number): void => {
    if (stateNames.length <= 1) return
    const nextIdx = (currentIndex + delta + stateNames.length) % stateNames.length
    onStateChange(stateNames[nextIdx])
  }

  const handleStageMouseDown = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (!dragMode) return
    event.preventDefault()
    dragOrigin.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y }
  }

  const handleStageMouseMove = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const origin = dragOrigin.current
    if (!origin) return
    setPan({
      x: origin.panX + (event.clientX - origin.x),
      y: origin.panY + (event.clientY - origin.y),
    })
  }

  const handleStageMouseUp = (): void => {
    dragOrigin.current = null
  }

  const toolbar = (
    <div className="appdev-mockup-toolbar">
      <div className="appdev-state-tabs" role="group" aria-label="切换画面状态">
        {stateNames.length ? (
          stateNames.map((name, idx) => (
            <button
              key={`${idx}:${name}`}
              type="button"
              aria-pressed={name === currentState}
              className={`appdev-tool-pill${name === currentState ? ' is-active' : ''}`}
              onClick={() => onStateChange(name)}
            >
              {name}
            </button>
          ))
        ) : (
          <span className="appdev-state-single">默认状态</span>
        )}
      </div>
      <button
        type="button"
        className="appdev-tool-pill"
        aria-expanded={showSpec}
        onClick={onToggleSpec}
      >
        {showSpec ? '收起说明' : '显示说明'}
      </button>

      {hasB && onVariantChange && (
        <div className="appdev-ab-switch" role="group" aria-label="切换方案">
          <button
            type="button"
            className={variant === 'a' ? 'is-active' : ''}
            onClick={() => onVariantChange('a')}
          >
            方案 A
          </button>
          <button
            type="button"
            className={variant === 'b' ? 'is-active' : ''}
            onClick={() => onVariantChange('b')}
          >
            方案 B
          </button>
        </div>
      )}

      <div className="appdev-zoom-tools">
        <button
          type="button"
          className="appdev-tool-btn"
          title="缩小"
          aria-label="缩小"
          onClick={() => stepZoom(-1)}
        >
          −
        </button>
        <span className="appdev-zoom-label">{zoomPercent}%</span>
        <button
          type="button"
          className="appdev-tool-btn"
          title="放大"
          aria-label="放大"
          onClick={() => stepZoom(1)}
        >
          +
        </button>
        <button
          type="button"
          className={`appdev-tool-pill${fitMode ? ' is-active' : ''}`}
          onClick={() => {
            setFitMode(true)
            setPan({ x: 0, y: 0 })
          }}
        >
          适应
        </button>
        <button
          type="button"
          className={`appdev-tool-pill${dragMode ? ' is-active' : ''}`}
          onClick={() => setDragMode((v) => !v)}
        >
          拖动模式
        </button>
        <button
          type="button"
          className="appdev-tool-pill"
          disabled={!iframeSrc}
          onClick={() => setFullscreen((v) => !v)}
        >
          {fullscreen ? '退出全屏' : '全屏看'}
        </button>
      </div>
    </div>
  )

  if (!effectivePath || !iframeSrc) {
    return (
      <div className="appdev-mockup-card">
        {toolbar}
        <div className="appdev-mockup-empty">
          {effectivePath ? (
            <strong>效果图将在资料核对完成后显示</strong>
          ) : (
            <>
              <strong>暂无效果图文件</strong>
              <p>
                当前画面尚未关联 HTML
                效果图（mockups/&lt;画面标识&gt;.html），右侧仍可查看完整行为与视觉说明。
              </p>
            </>
          )}
        </div>
      </div>
    )
  }

  const scaledW = Math.round(naturalSize.width * activeZoom)
  const scaledH = Math.round(naturalSize.height * activeZoom)

  return (
    <>
      <div className="appdev-mockup-card">
        {toolbar}
        <div
          ref={stageRef}
          {...productMenuEvents(node, { item })}
          className={`appdev-mockup-stage${dragMode ? ' is-drag' : ''}`}
          onMouseDown={handleStageMouseDown}
          onMouseMove={handleStageMouseMove}
          onMouseUp={handleStageMouseUp}
          onMouseLeave={handleStageMouseUp}
        >
          <div
            className="appdev-mockup-frame-wrap"
            style={{
              width: scaledW,
              height: scaledH,
              transform: pan.x || pan.y ? `translate(${pan.x}px, ${pan.y}px)` : undefined,
            }}
          >
            <iframe
              ref={iframeRef}
              key={iframeSrc}
              className="appdev-mockup-iframe"
              title={`${screenName} 效果图`}
              src={iframeSrc}
              sandbox="allow-scripts allow-same-origin"
              style={{
                width: naturalSize.width,
                height: naturalSize.height,
                transform: `scale(${activeZoom})`,
                pointerEvents: dragMode ? 'none' : 'auto',
              }}
            />
          </div>
        </div>
      </div>

      {fullscreen && (
        <div
          className="appdev-fullscreen-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`${screenName} 全屏预览`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setFullscreen(false)
          }}
        >
          <div className="appdev-fullscreen-modal">
            <div className="appdev-fullscreen-head">
              <strong>
                {screenName}
                {currentState ? ` · ${currentState}` : ''}
              </strong>
              <div className="appdev-state-picker">
                <button
                  type="button"
                  className="appdev-tool-btn"
                  disabled={stateNames.length <= 1}
                  onClick={() => stepState(-1)}
                >
                  ◀
                </button>
                {stateNames.length > 0 && (
                  <select
                    className="appdev-state-select"
                    value={currentState}
                    onChange={(e) => onStateChange(e.target.value)}
                  >
                    {stateNames.map((name, idx) => (
                      <option key={`${idx}:${name}`} value={name}>
                        {name} ({idx + 1}/{stateNames.length})
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className="appdev-tool-btn"
                  disabled={stateNames.length <= 1}
                  onClick={() => stepState(1)}
                >
                  ▶
                </button>
              </div>
              <button type="button" className="appdev-button" onClick={() => setFullscreen(false)}>
                关闭
              </button>
            </div>
            <div className="appdev-fullscreen-body" {...productMenuEvents(node, { item })}>
              <iframe
                ref={fullscreenIframeRef}
                key={`full:${effectivePath}`}
                className="appdev-mockup-iframe"
                title={`${screenName} 全屏效果图`}
                src={fullscreenSrc}
                sandbox="allow-scripts allow-same-origin"
                onLoad={() => {
                  if (currentState && mockupOrigin) {
                    fullscreenIframeRef.current?.contentWindow?.postMessage(
                      { showState: currentState },
                      mockupOrigin,
                    )
                  }
                }}
                style={{ width: naturalSize.width, height: naturalSize.height }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}
