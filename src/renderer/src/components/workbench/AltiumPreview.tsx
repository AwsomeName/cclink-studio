import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type {
  AltiumDrawingPreview,
  AltiumPreview as AltiumPreviewResult,
} from '@shared/altium-preview'
import { useTabStore } from '../../stores/tab-store'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import type { ContextTarget } from '../../features/context-actions/context-target'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import { AudioGuidePanel, AudioOverlay } from './AltiumAudioGuide'
import { DrawingStatusBar, DrawingToolbar } from './DrawingToolbar'
import { loadZoomSensitivity, saveZoomSensitivity, wheelZoomFactor } from './altium-zoom'
import { audioSheet, audioLessons, type AudioChannel } from './altium-audio-lesson'
import {
  notifyLiveAltiumDrawingChanged,
  recallAltiumView,
  rememberAltiumView,
  trackLiveAltiumView,
  type AltiumViewMemory,
} from './altium-view-memory'
import { canvasMeasure, describeOwner, findOverlapClusters } from './altium-text-overlaps'
import { AltiumTidyLeaders, AltiumTidySwitch, useAltiumTidy } from './AltiumTidyView'
import { AltiumPartHighlightOverlay } from '../../features/altium/AltiumPartHighlightOverlay'
import {
  computeAdaptivePartView,
  computeComponentFocusGeometry,
} from '../../features/altium/altium-part-focus'
import type { PartCandidate } from '../../features/altium/altium-part-matcher'
import {
  cancelPendingAltiumLocateIntent,
  clearActiveAltiumLocatedPart,
  consumePendingAltiumLocateIntent,
  getPendingAltiumLocateIntent,
  reportAltiumPartNotFoundOnDrawing,
  setActiveAltiumLocatedPart,
  subscribeAltiumPartNavigation,
} from '../../features/altium/altium-part-navigation'
import './altium-preview.css'

/** Optional component picking on a PCB (used by 板子检查 short work). */
export interface AltiumBoardSelection {
  selected: string | null
  /** Designators to mark as problems. */
  highlighted: string[]
  /** Bump to center the selected component. */
  focusKey: number
  onSelect: (designator: string) => void
}

type RemoteRender = (
  options: import('@shared/altium-preview').AltiumRenderOptions,
) => Promise<AltiumDrawingPreview>

interface Props {
  remoteRender?: RemoteRender
  result: AltiumPreviewResult
  onOpenExternal: () => void
  board?: AltiumBoardSelection
  /** Present in a workbench tab: enables picking parts and the context menu (send to 会话). */
  menu?: { tabId: string; workspaceKey: string | null }
}

export function AltiumPreview({
  result,
  onOpenExternal,
  board,
  menu,
  remoteRender,
}: Props): React.ReactElement {
  const openTab = useTabStore((state) => state.openTab)
  if (result.kind === 'altium-project') {
    return (
      <div className="file-preview altium-preview" data-testid="altium-project">
        <DrawingToolbar
          docKind="project"
          fileName={result.fileName}
          filePath={result.path}
          badgeTypeLabel="工程"
          onOpenExternal={onOpenExternal}
          openExternalLabel="系统打开"
        />
        <div className="altium-project-documents">
          <p>选择原理图或 PCB 查看图纸。</p>
          {result.documents.length === 0 && <p>此工程没有图纸引用。</p>}
          {result.documents.map((entry, index) => (
            <div className="altium-project-document" key={`${entry.name}-${index}`}>
              <div>
                <strong>{entry.name}</strong>
                <span>{entry.reason ?? '可预览'}</span>
              </div>
              <button
                type="button"
                disabled={entry.status !== 'ready' || !entry.path}
                onClick={() => {
                  if (entry.path)
                    openTab({
                      type: 'file-preview',
                      icon: '▧',
                      title: entry.path.split('/').pop() ?? entry.name,
                      filePath: entry.path,
                    })
                }}
              >
                查看图纸
              </button>
            </div>
          ))}
        </div>
      </div>
    )
  }
  return (
    <AltiumDrawing
      key={result.path}
      initial={result}
      remoteRender={remoteRender}
      onOpenExternal={onOpenExternal}
      board={board}
      menu={menu}
    />
  )
}

function AltiumDrawing({
  initial,
  remoteRender,
  onOpenExternal,
  board,
  menu,
}: {
  remoteRender?: RemoteRender
  initial: AltiumDrawingPreview
  onOpenExternal: () => void
  board?: AltiumBoardSelection
  menu?: { tabId: string; workspaceKey: string | null }
}): React.ReactElement {
  const showContextMenu = useContextMenuStore((state) => state.show)
  const [picked, setPicked] = useState<string | null>(null)
  const [locateSession, setLocateSession] = useState<{
    requestId: number
    designator: string
    candidates: PartCandidate[]
  } | null>(null)
  const [pulseRequestId, setPulseRequestId] = useState<number | null>(null)
  useEffect(() => {
    if (pulseRequestId === null) return
    const timer = setTimeout(() => setPulseRequestId(null), 1250)
    return () => clearTimeout(timer)
  }, [pulseRequestId])
  // A tab you come back to opens where you left it: same layer, zoom and position.
  const [remembered] = useState(() => (menu ? recallAltiumView(menu.tabId, initial.path) : null))
  const [drawing, setDrawing] = useState(remembered?.drawing ?? initial)
  const [selectedLayer, setSelectedLayer] = useState(
    remembered?.selectedLayer ?? initial.selectedLayer ?? '',
  )
  const [showHidden, setShowHidden] = useState(remembered?.showHidden ?? initial.showHidden)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState(remembered?.view ?? { scale: 1, x: 0, y: 0 })
  const [guideIndex, setGuideIndex] = useState<number | null>(null)
  // Overlapping text: marked on request; the sheet itself is never re-laid out.
  const [showOverlaps, setShowOverlaps] = useState(false)
  const [clusterIndex, setClusterIndex] = useState<number | null>(null)
  const [hoverMember, setHoverMember] = useState<number | null>(null)
  // 整理文字（只读）: off by default; the Tab remembers its own choice.
  const [tidy, setTidy] = useState(remembered?.tidy ?? false)
  const [markTidyOverlaps, setMarkTidyOverlaps] = useState(true)
  const [channel, setChannel] = useState<AudioChannel>('left')
  const beforeGuide = useRef(view)
  const latest = useRef({
    drawing,
    selectedLayer,
    showHidden,
    view,
    guideIndex,
    loading,
    error,
    tidy,
  })
  latest.current = { drawing, selectedLayer, showHidden, view, guideIndex, loading, error, tidy }
  const tabId = menu?.tabId
  useEffect(() => {
    if (!tabId) return
    const read = (): AltiumViewMemory | null => {
      const state = latest.current
      // One still loading or failing has nothing worth coming back to.
      if (state.loading || state.error) return null
      return {
        path: state.drawing.path,
        drawing: state.drawing,
        selectedLayer: state.selectedLayer,
        showHidden: state.showHidden,
        tidy: state.tidy,
        // Leaving mid-guide keeps the view you had before the guide took over.
        view: state.guideIndex === null ? state.view : beforeGuide.current,
      }
    }
    const untrack = trackLiveAltiumView(tabId, read)
    return () => {
      untrack()
      // Kept through Tab and project switches; a Tab the user closed is refused by the memory.
      rememberAltiumView(tabId, read())
    }
  }, [tabId])
  const stops = audioLessons[channel]
  const supported = drawing.guide === 'cs4344-audio-v1' && !loading && !error
  const stop = supported && guideIndex !== null ? stops[guideIndex] : undefined
  const transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
  const request = useRef(0)
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    x: number
    y: number
    offsetX: number
    offsetY: number
    /** Part under the press; a press released without dragging picks it. */
    pick: string | null
    /** Overlap mark under the press; a click opens its list. */
    cluster: number | null
  } | null>(null)
  useEffect(
    () => () => {
      request.current++
    },
    [],
  )
  useEffect(() => {
    if (tabId && !loading && !error) notifyLiveAltiumDrawingChanged()
  }, [tabId, drawing, loading, error])
  useEffect(() => {
    if (error && !remoteRender) cancelPendingAltiumLocateIntent({ filePath: initial.path })
  }, [error, initial.path, remoteRender])

  // Fit the selected region in the same viewport as the original image. Resize
  // only on layout changes; manual pan and wheel zoom stay available at every stop.
  useLayoutEffect(() => {
    const element = stage.current
    if (!element || !stop) return
    const [left, bottom, right, top] = stop.focus
    const focus = (): void => {
      const { width, height } = element.getBoundingClientRect()
      if (!width || !height) return
      const fitScale = Math.min(width / audioSheet.width, height / audioSheet.height)
      const scale = Math.min(
        16,
        (0.92 * Math.min(width / (right - left), height / (top - bottom))) / fitScale,
      )
      setView({
        scale,
        x: (audioSheet.width / 2 - audioSheet.originX - (left + right) / 2) * fitScale * scale,
        y: (audioSheet.height / 2 - audioSheet.originY + (top + bottom) / 2) * fitScale * scale,
      })
    }
    focus()
    const observer = new ResizeObserver(focus)
    observer.observe(element)
    return () => observer.disconnect()
  }, [stop])

  const openGuide = (): void => {
    if (guideIndex === null) beforeGuide.current = view
    setGuideIndex(0)
  }
  const closeGuide = (): void => {
    setGuideIndex(null)
    setChannel('left')
    setView(beforeGuide.current)
  }

  const loadLayer = async (layer: string, hidden = showHidden): Promise<void> => {
    if (guideIndex !== null) closeGuide()
    const generation = ++request.current
    // Overlaps belong to the drawing being replaced.
    setClusterIndex(null)
    setHoverMember(null)
    setSelectedLayer(layer)
    setShowHidden(hidden)
    setLoading(true)
    setError(null)
    try {
      const options = {
        altiumLayer: layer || undefined,
        altiumShowHidden: hidden,
      }
      const result = remoteRender
        ? await remoteRender(options)
        : await window.cclinkStudio.fs.renderFile(initial.path, options)
      if (request.current !== generation) return
      if (result.kind !== 'altium-drawing') throw new Error('文件类型已变化，请重新打开')
      setDrawing(result)
    } catch (reason) {
      if (request.current === generation)
        setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (request.current === generation) setLoading(false)
    }
  }

  const zoom = useCallback((factor: number, x = 0, y = 0): void => {
    setView((current) => {
      const scale = Math.max(0.25, Math.min(16, current.scale * factor))
      const ratio = scale / current.scale
      return { scale, x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio }
    })
  }, [])
  const [sensitivity, setSensitivity] = useState(() => loadZoomSensitivity(initial.documentKind))
  const sensitivityRef = useRef(sensitivity)
  sensitivityRef.current = sensitivity
  const changeSensitivity = (value: number): void => {
    setSensitivity(value)
    saveZoomSensitivity(initial.documentKind, value)
  }
  useEffect(() => {
    const element = stage.current
    if (!element) return
    // React delegates wheel events passively; a native listener can stop page/pinch scrolling.
    const onWheel = (event: WheelEvent): void => {
      if (!event.deltaY) return
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      zoom(
        wheelZoomFactor(event.deltaY, event.deltaMode, sensitivityRef.current, event.ctrlKey),
        event.clientX - rect.left - rect.width / 2,
        event.clientY - rect.top - rect.height / 2,
      )
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [zoom])
  const fit = (): void => setView({ scale: 1, x: 0, y: 0 })

  const geometry = drawing.board
  const originalOverlaps = useMemo(
    () =>
      drawing.texts && !loading && !error
        ? findOverlapClusters(drawing.texts, canvasMeasure())
        : { boxes: [], clusters: [] },
    [drawing.texts, loading, error],
  )
  const tidyView = useAltiumTidy(drawing, tidy && !loading && !error, originalOverlaps.boxes)
  const overlaps = useMemo(
    () =>
      tidyView.result?.moves.length && tidyView.texts
        ? findOverlapClusters(tidyView.texts, canvasMeasure())
        : originalOverlaps,
    [tidyView.result, tidyView.texts, originalOverlaps],
  )
  const marksVisible = tidyView.result ? markTidyOverlaps : showOverlaps
  const changeMarks = tidyView.result ? setMarkTidyOverlaps : setShowOverlaps
  const cluster = clusterIndex === null ? undefined : overlaps.clusters[clusterIndex]
  const clusterAt = (element: EventTarget | null): number | null => {
    const raw =
      element instanceof Element
        ? element.closest<SVGElement>('.altium-overlap-mark')?.dataset.cluster
        : undefined
    return raw === undefined ? null : Number(raw)
  }
  const openCluster = (index: number | null): void => {
    setClusterIndex(index)
    setHoverMember(null)
    if (index !== null) changeMarks(true)
  }
  // Bring the open overlap into view, zoomed in enough to read it.
  useEffect(() => {
    const element = stage.current
    if (!cluster || !geometry || !element) return
    const { width, height } = element.getBoundingClientRect()
    if (!width || !height) return
    const fitScale = Math.min(width / geometry.width, height / geometry.height)
    const box = cluster.box
    const scale = Math.max(
      1,
      Math.min(
        12,
        (0.35 * Math.min(width / (box.x2 - box.x1 + 40), height / (box.y2 - box.y1 + 40))) /
          fitScale,
      ),
    )
    setView({
      scale,
      x: -((box.x1 + box.x2) / 2 - geometry.width / 2) * fitScale * scale,
      y: -((box.y1 + box.y2) / 2 - geometry.height / 2) * fitScale * scale,
    })
    // Only opening another overlap moves the view.
  }, [cluster])
  // About 13px on screen at any zoom: SVG units shown per pixel shrink as the sheet grows.
  const stageWidth = stage.current?.clientWidth ?? 0
  const stageHeight = stage.current?.clientHeight ?? 0
  const sheetFit =
    geometry && stageWidth && stageHeight
      ? Math.min(stageWidth / geometry.width, stageHeight / geometry.height)
      : 0.4
  const badgeSize = 13 / (sheetFit * view.scale)
  const hoveredOwner = hoverMember === null ? undefined : drawing.texts?.[hoverMember]?.owner
  const hoveredPart =
    hoveredOwner?.kind === 'component'
      ? geometry?.components.find((item) => item.designator === hoveredOwner.designator)
      : undefined
  // 板子检查 drives its own selection; a plain preview tab keeps a local, disposable one.
  const picking: AltiumBoardSelection | null = !geometry
    ? null
    : board
      ? board
      : menu
        ? {
            selected: picked,
            highlighted: [],
            focusKey: locateSession?.requestId ?? 0,
            onSelect: setPicked,
          }
        : null

  const pendingLocateIntent = useSyncExternalStore(
    subscribeAltiumPartNavigation,
    getPendingAltiumLocateIntent,
    () => null,
  )

  // Consume chat part-link locate intent through picking.onSelect + focusKey.
  useEffect(() => {
    if (
      board ||
      loading ||
      error ||
      !geometry ||
      !picking ||
      !pendingLocateIntent ||
      useTabStore.getState().activeTabId !== tabId ||
      pendingLocateIntent.filePath !== drawing.path
    ) {
      return
    }
    const consumed = consumePendingAltiumLocateIntent(drawing.path, menu?.workspaceKey ?? null)
    if (!consumed) return

    const normalizedWanted = consumed.designator.trim().toUpperCase()
    const target =
      geometry.components.find((item) => item.designator === consumed.designator) ??
      geometry.components.find((item) => item.designator.toUpperCase() === normalizedWanted)

    if (!target) {
      reportAltiumPartNotFoundOnDrawing({
        workspaceKey: menu?.workspaceKey ?? null,
        filePath: drawing.path,
        fileName: initial.fileName,
        designator: consumed.designator,
      })
      return
    }

    if (guideIndex !== null) setGuideIndex(null)
    setLocateSession({
      requestId: consumed.requestId,
      designator: target.designator,
      candidates: consumed.candidates,
    })
    setPulseRequestId(consumed.requestId)
    picking.onSelect(target.designator)
  }, [
    board,
    loading,
    error,
    geometry,
    picking,
    pendingLocateIntent,
    drawing.path,
    menu?.workspaceKey,
    initial.fileName,
    guideIndex,
  ])

  // Sync active located-part indicator with local `picked` state without modifying stage event handlers.
  useEffect(() => {
    if (board || !locateSession) return
    if (locateSession.designator !== picked) {
      setLocateSession(null)
      setPulseRequestId(null)
      clearActiveAltiumLocatedPart(drawing.path)
      return
    }
    setActiveAltiumLocatedPart({
      requestId: locateSession.requestId,
      workspaceKey: menu?.workspaceKey ?? '',
      filePath: drawing.path,
      designator: picked,
      candidates: locateSession.candidates,
    })
    return () => clearActiveAltiumLocatedPart(drawing.path)
  }, [board, picked, drawing.path, menu?.workspaceKey, locateSession])

  // Independent Esc listener clears active part highlight even when focus stays outside `.altium-stage`.
  useEffect(() => {
    if (board || !picked || clusterIndex !== null) return
    const onWindowKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const active = document.activeElement
      if (
        active instanceof HTMLElement &&
        (active.isContentEditable || active.matches('input, textarea'))
      ) {
        return
      }
      if (useTabStore.getState().activeTabId !== tabId) return
      if (document.querySelector('.altium-candidate-popover, .context-menu, [role="dialog"]'))
        return
      setPicked(null)
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [board, picked, clusterIndex, tabId])

  const pickedComponent =
    !board && locateSession?.designator === picked && picked && geometry
      ? geometry.components.find((item) => item.designator === picked)
      : undefined
  const designatorAt = (element: EventTarget | null): string | null =>
    element instanceof Element
      ? (element.closest<SVGElement>('.altium-board-marker')?.dataset.designator ?? null)
      : null
  const menuTarget = (designator: string | null): ContextTarget | null => {
    if (!menu) return null
    const component = designator
      ? geometry?.components.find((item) => item.designator === designator)
      : undefined
    return {
      kind: 'altium-drawing',
      workspaceKey: menu.workspaceKey,
      tabId: menu.tabId,
      filePath: initial.path,
      fileName: initial.fileName,
      documentKind: drawing.documentKind,
      layer: selectedLayer,
      ...(component
        ? {
            component: {
              designator: component.designator,
              ...(component.comment ? { comment: component.comment } : {}),
              ...(component.footprint ? { footprint: component.footprint } : {}),
              side: component.side,
            },
          }
        : {}),
    }
  }
  // Center the selected component when asked (e.g. you clicked a problem below or a chat part link).
  useEffect(() => {
    if (!picking?.selected || !geometry || !picking.focusKey) return
    const target = geometry.components.find((item) => item.designator === picking.selected)
    const element = stage.current
    if (!target || !element) return
    const events = new AbortController()
    const endTransition = (): void => {
      delete element.dataset.locating
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const applyFocus = (): boolean => {
      const { width, height } = element.getBoundingClientRect()
      if (!width || !height) return false
      if (board) {
        const fitScale = Math.min(width / geometry.width, height / geometry.height)
        const scale = 3
        setView({
          scale,
          x: -(target.x - geometry.width / 2) * fitScale * scale,
          y: -(target.y - geometry.height / 2) * fitScale * scale,
        })
        return true
      }
      const focusGeometry = computeComponentFocusGeometry(
        target,
        geometry,
        drawing.documentKind,
        tidyView.texts ? { texts: tidyView.texts, boxes: overlaps.boxes } : undefined,
      )
      const nextView = computeAdaptivePartView({
        focusBox: focusGeometry.focusBox,
        board: geometry,
        stageWidth: width,
        stageHeight: height,
        documentKind: drawing.documentKind,
      })
      element.dataset.locating = 'true'
      const options = { capture: true, passive: true, signal: events.signal }
      element.addEventListener('pointerdown', endTransition, options)
      element.addEventListener('wheel', endTransition, options)
      timer = setTimeout(endTransition, 220)
      setView({
        scale: nextView.scale,
        x: nextView.x,
        y: nextView.y,
      })
      return true
    }
    let observer: ResizeObserver | undefined
    if (!applyFocus()) {
      observer = new ResizeObserver(() => {
        if (applyFocus()) observer?.disconnect()
      })
      observer.observe(element)
    }
    return () => {
      observer?.disconnect()
      events.abort()
      clearTimeout(timer)
      endTransition()
    }
    // Only a new focus request moves the view.
  }, [picking?.focusKey])

  const countsSummary = drawing.counts
    .map((count) => `${count.label} ${count.value.toLocaleString()}`)
    .join(' · ')

  return (
    <div
      className="file-preview altium-preview"
      data-testid="altium-drawing"
      data-kind={drawing.documentKind}
    >
      <DrawingToolbar
        docKind={drawing.documentKind === 'pcb' ? 'pcb' : 'schematic'}
        fileName={initial.fileName}
        filePath={initial.path}
        badgeTypeLabel={drawing.documentKind === 'pcb' ? 'PCB' : '原理图'}
        contextSelect={
          drawing.documentKind === 'pcb'
            ? {
                prefixLabel: '层',
                ariaLabel: 'PCB 层',
                value: selectedLayer,
                disabled: loading,
                options: [
                  { value: '', label: '全部层' },
                  ...drawing.layers.map((layer) => ({ value: layer, label: layer })),
                ],
                onChange: (value) => void loadLayer(value),
              }
            : undefined
        }
        zoom={{
          scale: view.scale,
          onZoomIn: () => zoom(1.25),
          onZoomOut: () => zoom(1 / 1.25),
          onFit: fit,
        }}
        primaryAction={
          supported && guideIndex === null
            ? {
                label: '定位 U9 · 带我读图',
                title: '定位 U9 · 带我读图',
                variant: 'accent',
                icon: 'sparkle',
                onClick: openGuide,
              }
            : undefined
        }
        onReload={() => void loadLayer(selectedLayer)}
        reloadDisabled={loading}
        onOpenExternal={onOpenExternal}
        openExternalLabel={remoteRender ? '下载到本机' : '系统打开'}
        hiddenTextOption={{
          checked: showHidden,
          disabled: loading,
          onChange: (checked) => void loadLayer(selectedLayer, checked),
        }}
        overlapTextOption={
          overlaps.clusters.length > 0
            ? {
                count: overlaps.clusters.length,
                checked: marksVisible,
                onChange: (checked) => {
                  changeMarks(checked)
                  if (!checked) openCluster(null)
                },
              }
            : undefined
        }
        sensitivityOption={{
          value: sensitivity,
          hint: `滚轮与触控板缩放快慢，${initial.documentKind === 'pcb' ? 'PCB' : '原理图'}单独记住`,
          onChange: changeSensitivity,
        }}
        metaSummary={countsSummary}
      />
      <div
        className="altium-stage"
        data-part-located={pickedComponent ? true : undefined}
        ref={stage}
        tabIndex={0}
        aria-label="Altium 图纸，滚轮缩放，拖动平移"
        aria-busy={loading}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.currentTarget.focus()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            offsetX: view.x,
            offsetY: view.y,
            pick: designatorAt(event.target),
            cluster: clusterAt(event.target),
          }
        }}
        onPointerMove={(event) => {
          const origin = drag.current
          if (origin)
            setView((current) => ({
              ...current,
              x: origin.offsetX + event.clientX - origin.x,
              y: origin.offsetY + event.clientY - origin.y,
            }))
        }}
        onPointerUp={(event) => {
          const origin = drag.current
          drag.current = null
          // A click picks the part under it, a click on blank paper clears the pick; dragging
          // (from a part or not) only pans the drawing.
          if (!origin) return
          if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) >= 4) return
          if (origin.cluster !== null) {
            openCluster(origin.cluster)
            return
          }
          if (!picking) return
          if (origin.pick) picking.onSelect(origin.pick)
          // 板子检查 owns its selection; only a plain preview tab clears its own.
          else if (!board) setPicked(null)
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
        onContextMenu={(event) => {
          // Overlays (e.g. the U9 reading guide) may sit above a part: look through every layer.
          const designator = picking
            ? (document
                .elementsFromPoint(event.clientX, event.clientY)
                .map(designatorAt)
                .find(Boolean) ?? null)
            : null
          const target = menuTarget(designator)
          if (!target) return
          event.preventDefault()
          if (designator) picking?.onSelect(designator)
          event.currentTarget.focus({ preventScroll: true })
          showContextMenu({
            target,
            x: event.clientX,
            y: event.clientY,
            focusReturn: event.currentTarget,
          })
        }}
        onKeyDown={(event) => {
          if (menu && isContextMenuKeyboardEvent(event.nativeEvent)) {
            const target = menuTarget(picking?.selected ?? null)
            if (target) {
              event.preventDefault()
              showContextMenu(buildKeyboardContextMenuInput(target, event.currentTarget))
            }
            return
          }
          if (event.key === 'Escape' && clusterIndex !== null) openCluster(null)
          else if (event.key === 'Escape' && !board && picked) setPicked(null)
          if (
            ['+', '=', '-', '0', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(
              event.key,
            )
          )
            event.preventDefault()
          if (event.key === '+' || event.key === '=') zoom(1.25)
          if (event.key === '-') zoom(1 / 1.25)
          if (event.key === '0') fit()
          if (event.key.startsWith('Arrow'))
            setView((current) => ({
              ...current,
              x:
                current.x + (event.key === 'ArrowLeft' ? 40 : event.key === 'ArrowRight' ? -40 : 0),
              y: current.y + (event.key === 'ArrowUp' ? 40 : event.key === 'ArrowDown' ? -40 : 0),
            }))
        }}
      >
        {loading ? (
          <div className="altium-stage-message" role="status">
            正在读取{selectedLayer || '图纸'}…
          </div>
        ) : error ? (
          <div className="altium-stage-message" role="alert">
            <strong>无法预览</strong>
            <p>{error}</p>
            <button type="button" onClick={() => void loadLayer(selectedLayer)}>
              重试
            </button>
          </div>
        ) : (
          <>
            <img
              alt={`${initial.fileName} ${selectedLayer || '全部层'}只读图纸`}
              draggable={false}
              src={`data:image/svg+xml;base64,${tidyView.content}`}
              onError={() => setError('图纸图像无法显示，请重新加载或用系统应用打开')}
              style={{ transform }}
            />
            {picking && geometry && (
              <svg
                className={`altium-board-markers${board ? '' : ' subtle'}`}
                viewBox={`0 0 ${geometry.width} ${geometry.height}`}
                preserveAspectRatio="xMidYMid meet"
                style={{ transform }}
                aria-label="器件位置"
              >
                {geometry.components.map((item, index) => {
                  const r = Math.max(geometry.width, geometry.height) / 160
                  const state =
                    item.designator === picking.selected
                      ? 'selected'
                      : picking.highlighted.includes(item.designator)
                        ? 'problem'
                        : 'normal'
                  const box = item.box
                  return (
                    <g
                      key={`${item.designator}-${index}`}
                      className={`altium-board-marker ${state}${box ? ' symbol' : ''}`}
                      data-designator={item.designator}
                      role="button"
                      aria-label={`器件 ${item.designator}`}
                    >
                      <title>
                        {[item.designator, item.comment, item.footprint]
                          .filter(Boolean)
                          .join(' · ')}
                      </title>
                      {box ? (
                        <rect x={box.x} y={box.y} width={box.width} height={box.height} rx={2} />
                      ) : (
                        <circle cx={item.x} cy={item.y} r={r} />
                      )}
                      {state !== 'normal' && !box && (
                        <text x={item.x + r * 1.3} y={item.y - r * 1.3} fontSize={r * 2.4}>
                          {item.designator}
                        </text>
                      )}
                    </g>
                  )
                })}
              </svg>
            )}
            {tidyView.result && tidyView.texts && geometry && (
              <AltiumTidyLeaders
                result={tidyView.result}
                texts={tidyView.texts}
                boxes={overlaps.boxes}
                selected={picking?.selected ?? null}
                width={geometry.width}
                height={geometry.height}
                transform={transform}
                zoom={view.scale}
              />
            )}
            {drawing.documentKind === 'schematic' && (
              <AltiumTidySwitch
                overlapCount={overlaps.clusters.length}
                tidy={tidy}
                result={tidyView.result}
                places={{
                  before: originalOverlaps.clusters.length,
                  after: overlaps.clusters.length,
                }}
                layoutStatus={tidyView.status}
                onChange={(next) => {
                  setTidy(next)
                  openCluster(null)
                }}
              />
            )}
            {marksVisible && geometry && overlaps.clusters.length > 0 && (
              <svg
                className="altium-overlaps"
                viewBox={`0 0 ${geometry.width} ${geometry.height}`}
                preserveAspectRatio="xMidYMid meet"
                // The CSS zoom also scales strokes; keep marks a constant width on screen.
                style={{ transform, ['--overlap-px' as string]: 1 / view.scale }}
                aria-label="重叠文字"
              >
                {overlaps.clusters.map((item, index) => {
                  const box = item.box
                  return (
                    <g
                      key={index}
                      className={`altium-overlap-mark${index === clusterIndex ? ' open' : ''}`}
                      data-cluster={index}
                      role="button"
                      aria-label={`第 ${index + 1} 处重叠，${item.members.length} 段文字`}
                    >
                      <title>
                        {item.members.map((member) => drawing.texts?.[member]?.text).join(' / ')}
                      </title>
                      <rect
                        x={box.x1 - 1.5}
                        y={box.y1 - 1.5}
                        width={box.x2 - box.x1 + 3}
                        height={box.y2 - box.y1 + 3}
                        rx={1.5}
                      />
                      <text x={box.x2 + 1} y={box.y1 - 1} fontSize={badgeSize}>
                        叠×{item.members.length}
                      </text>
                    </g>
                  )
                })}
                {cluster &&
                  cluster.members.map((member) => {
                    const box = overlaps.boxes[member]
                    return (
                      <rect
                        key={member}
                        className={`altium-overlap-member${member === hoverMember ? ' hover' : ''}`}
                        x={box.x1}
                        y={box.y1}
                        width={box.x2 - box.x1}
                        height={box.y2 - box.y1}
                      />
                    )
                  })}
                {hoveredPart?.box && (
                  <rect
                    className="altium-overlap-owner"
                    x={hoveredPart.box.x}
                    y={hoveredPart.box.y}
                    width={hoveredPart.box.width}
                    height={hoveredPart.box.height}
                    rx={2}
                  />
                )}
              </svg>
            )}
            {pickedComponent && geometry && locateSession && (
              <AltiumPartHighlightOverlay
                component={pickedComponent}
                board={geometry}
                documentKind={drawing.documentKind}
                filePath={drawing.path}
                showHidden={showHidden}
                sheetTexts={tidyView.texts}
                sheetTextBoxes={overlaps.boxes}
                view={view}
                stageElement={stage.current}
                pulseRequestId={pulseRequestId}
                candidates={locateSession.candidates}
                onClear={() => setPicked(null)}
              />
            )}
            {supported && (
              <AudioOverlay
                stop={stop}
                transform={transform}
                onSelect={openGuide}
                onJump={() =>
                  setGuideIndex((index) =>
                    index === null ? null : Math.min(index + 1, stops.length - 1),
                  )
                }
              />
            )}
          </>
        )}
      </div>
      {stop && guideIndex !== null && (
        <AudioGuidePanel
          stop={stop}
          index={guideIndex}
          count={stops.length}
          channel={channel}
          onChannel={setChannel}
          onNext={() => setGuideIndex(Math.min(guideIndex + 1, stops.length - 1))}
          onBack={() => setGuideIndex(Math.max(guideIndex - 1, 0))}
          onClose={closeGuide}
        />
      )}
      {cluster && (
        <section className="altium-overlap-panel" aria-label="重叠文字逐项展开">
          <div className="altium-overlap-heading">
            <strong>
              重叠 {clusterIndex! + 1} / {overlaps.clusters.length} · {cluster.members.length}{' '}
              段文字压在一起
            </strong>
            <span>
              {tidyView.result
                ? '此处文字保留原位，移到一行上可查看归属'
                : '原图排版，未移动任何文字；移到一行上可看它属于哪个元件'}
            </span>
          </div>
          <ul>
            {cluster.members.map((member) => {
              const text = drawing.texts?.[member]
              if (!text) return null
              const owner = text.owner
              return (
                <li
                  key={member}
                  className={member === hoverMember ? 'hover' : undefined}
                  onMouseEnter={() => setHoverMember(member)}
                  onMouseLeave={() => setHoverMember(null)}
                >
                  <button
                    type="button"
                    disabled={owner?.kind !== 'component' || !picking}
                    onFocus={() => setHoverMember(member)}
                    onClick={() => {
                      if (owner?.kind === 'component') picking?.onSelect(owner.designator)
                    }}
                    title={owner?.kind === 'component' ? `选中 ${owner.designator}` : undefined}
                  >
                    <code>{text.text}</code>
                    <span>{describeOwner(owner)}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="altium-overlap-actions">
            <button
              type="button"
              disabled={clusterIndex === 0}
              onClick={() => openCluster(Math.max(0, clusterIndex! - 1))}
            >
              上一处
            </button>
            <button
              type="button"
              disabled={clusterIndex === overlaps.clusters.length - 1}
              onClick={() => openCluster(Math.min(overlaps.clusters.length - 1, clusterIndex! + 1))}
            >
              下一处
            </button>
            <button type="button" onClick={() => openCluster(null)}>
              关闭
            </button>
          </div>
        </section>
      )}
      {drawing.warnings.length > 0 && (
        <details className="altium-warnings">
          <summary>解析提示 {drawing.warnings.length} 项，显示可能不完整</summary>
          <ul>
            {drawing.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </details>
      )}
      <DrawingStatusBar
        leftText={countsSummary}
        statusPill={showHidden ? '已显示隐藏文字' : undefined}
        rightText={`0 适合窗口${picking && !board ? ' · 点元件选中，右键发送到会话' : ''} · 只读预览，不执行电气规则或制造检查`}
      />
    </div>
  )
}
