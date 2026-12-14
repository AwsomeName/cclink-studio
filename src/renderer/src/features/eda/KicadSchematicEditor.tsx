/**
 * Studio's own KiCad schematic editor (ADR 0054, MVP-1 "审阅与微调"). Drawn by Studio from the
 * file using KiCad's rules; KiCad only runs headless to validate saves, run ERC and supply the
 * reference picture for "对照 KiCad 出图". The main-process document service owns the document:
 * this view renders its snapshot and sends edit operations.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ErcViolation, KicadRequestOp as SchematicEditOp } from '@shared/ipc/eda'
import { computeConnectivity, displayReference } from '@shared/eda/kicad-connectivity'
import { parseKicadSchematic, type KicadSchematic, type Point } from '@shared/eda/kicad-schematic'
import { diffSchematics } from '@shared/eda/kicad-schematic-diff'
import { boundsUnion, hitTest } from '@shared/eda/kicad-schematic-hit'
import {
  KICAD_COLORS,
  renderSchematic,
  unescapeKicad,
  type DrawnItem,
} from '@shared/eda/kicad-schematic-render'
import { useSheetContext, useSchematicHierarchy } from './use-schematic-hierarchy'
import { ExternalToolCard } from '../../components/external-tools/ExternalToolCard'
import { DrawnItemView } from './SchematicPrimitives'
import { SchematicLibraryDrawer } from './SchematicLibraryDrawer'
import { useSchematicTools, type ToolMode } from './use-schematic-tools'
import { registerKicadSurface } from './kicad-surface'
import { useKicadDocument } from './use-kicad-document'
import { wheelZoomFactor } from '../../components/workbench/altium-zoom'
import { planDrag } from '@shared/eda/kicad-schematic-drag'
import './kicad-schematic-editor.css'

const GRID = 1.27
const MIN_SCALE = 0.5
const MAX_SCALE = 120

interface View {
  /** Sheet coordinate at the view's top-left corner, in mm. */
  x: number
  y: number
  /** Screen pixels per mm. */
  scale: number
}

type ErcState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'done'; violations: ErcViolation[]; revision: number; kicadVersion: string }
  | { status: 'missing'; problem?: string }
  | { status: 'failed'; message: string }

type Drag =
  | { kind: 'pan'; startX: number; startY: number; view: View }
  | {
      kind: 'move'
      startX: number
      startY: number
      uuids: string[]
      delta: Point
      moved: boolean
      /** ⌘/Ctrl held: KiCad's Move (wires stay); otherwise Drag (connected wires follow). */
      detach: boolean
    }

interface Parsed {
  schematic: KicadSchematic
  items: DrawnItem[]
  byUuid: Map<string, DrawnItem>
  connectivity: ReturnType<typeof computeConnectivity>
}

function parse(
  text: string,
  instance?: { project: string; path: string },
): Parsed | { error: string } {
  try {
    const schematic = parseKicadSchematic(text, instance)
    const items = renderSchematic(schematic)
    return {
      schematic,
      items,
      byUuid: new Map(items.map((item) => [item.uuid, item])),
      connectivity: computeConnectivity(schematic),
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

const snap = (value: number): number => Math.round(value / GRID) * GRID

export function KicadSchematicEditor({
  filePath,
  tabId,
  fallback,
}: {
  filePath: string
  tabId: string
  /** KiCad's own read-only picture, shown when Studio cannot read this file. */
  fallback: (reason: string) => React.ReactElement
}): React.ReactElement {
  const eda = window.cclinkStudio.eda
  // The main-process document service owns the document; this view follows its snapshots.
  const context = useSheetContext(tabId)
  const doc = useKicadDocument(filePath, tabId, context)
  const { snapshot, loadError, saving, banner, setBanner } = doc
  const hierarchy = useSchematicHierarchy(snapshot, context, doc.accept, doc.fail)
  const [frame, setFrame] = useState<{ start: Point; end: Point; done: boolean } | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [selection, setSelection] = useState<string[]>([])
  const [netIndex, setNetIndex] = useState<number | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [erc, setErc] = useState<ErcState>({ status: 'idle' })
  const [dockTab, setDockTab] = useState<'erc' | 'changes'>('erc')
  const [dockOpen, setDockOpen] = useState(true)
  const [inspectorOpen, setInspectorOpen] = useState(true)
  const [compare, setCompare] = useState<{
    on: boolean
    image: string | null
    message: string | null
  }>({
    on: false,
    image: null,
    message: null,
  })
  const [search, setSearch] = useState<{ open: boolean; query: string; index: number }>({
    open: false,
    query: '',
    index: 0,
  })
  const [reviewIndex, setReviewIndex] = useState(0)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [labelDraft, setLabelDraft] = useState({ text: '', global: false })
  const canvasRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = canvasRef.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [snapshot === null])

  // ---------- derived ----------

  const projectName = hierarchy.active?.root
    .split('/')
    .pop()
    ?.replace(/\.kicad_sch$/i, '')
  const instance = useMemo(
    () =>
      hierarchy.active && projectName
        ? { project: projectName, path: hierarchy.active.instance }
        : undefined,
    [hierarchy.active?.instance, projectName],
  )
  const parsed = useMemo(
    () => (snapshot ? parse(snapshot.text, instance) : null),
    [snapshot?.text, instance],
  )
  const model = parsed && 'schematic' in parsed ? parsed : null

  const review = useMemo(() => {
    if (!snapshot?.review || !model) return null
    const baseline = parse(snapshot.review.baselineText)
    if (!('schematic' in baseline)) return null
    const diff = diffSchematics(
      baseline.schematic,
      snapshot.review.baselineText,
      model.schematic,
      snapshot.text,
    )
    const removed = diff.removed
      .map((uuid) => baseline.byUuid.get(uuid))
      .filter((item): item is DrawnItem => !!item)
    const order = [
      ...diff.modified.map((uuid) => ({
        uuid,
        kind: 'modified' as const,
        item: model.byUuid.get(uuid),
      })),
      ...diff.added.map((uuid) => ({ uuid, kind: 'added' as const, item: model.byUuid.get(uuid) })),
      ...removed.map((item) => ({ uuid: item.uuid, kind: 'removed' as const, item })),
    ].filter(
      (entry): entry is { uuid: string; kind: 'modified' | 'added' | 'removed'; item: DrawnItem } =>
        !!entry.item,
    )
    return { origin: snapshot.review.origin, diff, removed, order, baseline: baseline.schematic }
  }, [snapshot?.review, snapshot?.text, model])

  // Fit the sheet when the drawing first appears.
  useEffect(() => {
    if (!model || view || size.width === 0) return
    setView(fitView(0, 0, model.schematic.paper.width, model.schematic.paper.height, size))
  }, [model, size, view])

  const selectedItems = useMemo(
    () =>
      model
        ? selection
            .map((uuid) => model.byUuid.get(uuid))
            .filter((item): item is DrawnItem => !!item)
        : [],
    [model, selection],
  )
  const net = model && netIndex !== null ? model.connectivity.nets[netIndex] : null
  const netItems = useMemo(() => new Set(net?.itemUuids ?? []), [net])
  const netPins = useMemo(() => {
    if (!model || netIndex === null) return []
    return model.connectivity.pins.filter(
      (pin) => model.connectivity.pinNet.get(`${pin.symbolUuid}:${pin.number}`) === netIndex,
    )
  }, [model, netIndex])

  // ---------- view helpers ----------

  const toSheet = useCallback(
    (clientX: number, clientY: number): Point => {
      const rect = canvasRef.current?.getBoundingClientRect()
      if (!rect || !view) return { x: 0, y: 0 }
      return {
        x: view.x + (clientX - rect.left) / view.scale,
        y: view.y + (clientY - rect.top) / view.scale,
      }
    },
    [view],
  )

  const centerOn = useCallback(
    (bounds: DrawnItem['bounds'] | null, minScale = 6) => {
      if (!bounds || size.width === 0) return
      setView((current) => {
        const scale = Math.max(current?.scale ?? minScale, minScale)
        const cx = (bounds.minX + bounds.maxX) / 2
        const cy = (bounds.minY + bounds.maxY) / 2
        return { scale, x: cx - size.width / 2 / scale, y: cy - size.height / 2 / scale }
      })
    },
    [size],
  )

  const zoomBy = useCallback(
    (factor: number, anchor?: Point) => {
      setView((current) => {
        if (!current) return current
        const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current.scale * factor))
        const at = anchor ?? {
          x: current.x + size.width / 2 / current.scale,
          y: current.y + size.height / 2 / current.scale,
        }
        const sx = (at.x - current.x) * current.scale
        const sy = (at.y - current.y) * current.scale
        return { scale, x: at.x - sx / scale, y: at.y - sy / scale }
      })
    },
    [size],
  )

  const fit = useCallback(() => {
    if (!model) return
    setView(fitView(0, 0, model.schematic.paper.width, model.schematic.paper.height, size))
  }, [model, size])

  useEffect(() => {
    const element = canvasRef.current
    if (!element) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) >= Math.abs(event.deltaX) * 2) {
        zoomBy(
          wheelZoomFactor(event.deltaY, event.deltaMode, 1, event.ctrlKey),
          toSheet(event.clientX, event.clientY),
        )
      } else {
        setView((current) =>
          current
            ? {
                ...current,
                x: current.x + event.deltaX / current.scale,
                y: current.y + event.deltaY / current.scale,
              }
            : current,
        )
      }
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [toSheet, zoomBy])

  // ---------- editing ----------

  const runEdit = doc.edit

  const tools = useSchematicTools({ model, scale: view?.scale ?? 1, runEdit })
  const chooseTool = (next: ToolMode): void => {
    setLibraryOpen(false)
    setFrame(null)
    tools.setMode(tools.mode === next ? 'select' : next)
    rootRef.current?.focus()
  }
  const openLibrary = (): void => {
    tools.setMode('select')
    setLibraryOpen(true)
  }

  const editable = (uuid: string): boolean => {
    const kind = model?.byUuid.get(uuid)?.kind
    return kind === 'symbol' || kind === 'label' || kind === 'text'
  }

  const rotateSelection = (): void => {
    void runEdit(selection.filter(editable).map((uuid) => ({ op: 'rotate' as const, uuid })))
  }
  const mirrorSelection = (axis: 'x' | 'y'): void => {
    void runEdit(
      selection
        .filter((uuid) => model?.byUuid.get(uuid)?.kind === 'symbol')
        .map((uuid) => ({ op: 'mirror' as const, uuid, axis })),
    )
  }
  const deleteSelection = (): void => {
    if (selection.length === 0) return
    void runEdit([{ op: 'delete', uuids: selection }]).then(() => setSelection([]))
  }

  const { undo, redo } = doc

  const runErc = useCallback(async () => {
    if (!snapshot) return
    setErc({ status: 'running' })
    setDockOpen(true)
    setDockTab('erc')
    try {
      const result = await eda.ercSchematic(snapshot.path, context)
      if (result.status === 'ok') {
        setErc({
          status: 'done',
          violations: result.violations,
          revision: result.revision,
          kicadVersion: result.kicadVersion,
        })
      } else if (result.status === 'missing') setErc({ status: 'missing', problem: result.problem })
      else setErc({ status: 'failed', message: result.message })
    } catch (error) {
      setErc({ status: 'failed', message: error instanceof Error ? error.message : String(error) })
    }
  }, [eda, snapshot, context])

  const save = useCallback(
    async (force = false) => {
      // Saved means KiCad read the file first (when installed); then run its ERC.
      if (await doc.save(force)) void runErc()
    },
    [doc, runErc],
  )

  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(
    () =>
      registerKicadSurface(tabId, {
        save: async () => {
          // Commit a field being typed in before saving.
          ;(document.activeElement as HTMLElement | null)?.blur()
          await new Promise((done) => window.setTimeout(done, 0))
          await saveRef.current()
        },
        openFind: () => setSearch((current) => ({ ...current, open: true })),
      }),
    [tabId],
  )

  const reload = doc.reload

  const resolveReview = async (action: 'accept' | 'revert'): Promise<void> => {
    await doc.review(action)
    setReviewIndex(0)
  }

  // When changes arrive for review, bring the first one into view.
  const reviewStarted = useRef(false)
  useEffect(() => {
    if (!review || review.order.length === 0) {
      reviewStarted.current = false
      return
    }
    if (reviewStarted.current) return
    reviewStarted.current = true
    const first = review.order[0]
    setReviewIndex(0)
    setSelection(first.kind === 'removed' ? [] : [first.uuid])
    centerOn(first.item.bounds)
  }, [review, centerOn])

  const gotoReview = (step: number): void => {
    if (!review || review.order.length === 0) return
    const index = (reviewIndex + step + review.order.length) % review.order.length
    setReviewIndex(index)
    const entry = review.order[index]
    setSelection(entry.kind === 'removed' ? [] : [entry.uuid])
    centerOn(entry.item.bounds)
  }

  // ---------- compare with KiCad ----------

  const toggleCompare = async (): Promise<void> => {
    if (compare.on) {
      setCompare((current) => ({ ...current, on: false }))
      return
    }
    setCompare({ on: true, image: compare.image, message: compare.image ? null : 'KiCad 出图中…' })
    if (compare.image) return
    try {
      const result = await window.cclinkStudio.fs.renderFile(filePath, { kicadSheet: 0 })
      if (result.kind === 'kicad-drawing' && result.content) {
        setCompare({
          on: true,
          image: `data:image/svg+xml;base64,${result.content}`,
          message: null,
        })
      } else {
        setCompare({ on: true, image: null, message: 'KiCad 不可用，无法对照出图' })
      }
    } catch (error) {
      setCompare({
        on: true,
        image: null,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // ---------- search ----------

  const matches = useMemo(() => {
    const query = search.query.trim().toLowerCase()
    if (!model || !query) return [] as Array<{ uuid: string; label: string; net?: number }>
    const found: Array<{ uuid: string; label: string; net?: number }> = []
    for (const symbol of model.schematic.symbols) {
      const reference = displayReference(model.schematic, symbol)
      if (reference.startsWith('#')) continue
      if (reference.toLowerCase().includes(query) || symbol.value.toLowerCase().includes(query)) {
        found.push({ uuid: symbol.uuid, label: `${reference} ${symbol.value}` })
      }
    }
    model.connectivity.nets.forEach((candidate, index) => {
      if (unescapeKicad(candidate.name).toLowerCase().includes(query) && candidate.itemUuids[0]) {
        found.push({
          uuid: candidate.itemUuids[0],
          label: `网络 ${unescapeKicad(candidate.name)}`,
          net: index,
        })
      }
    })
    return found.slice(0, 200)
  }, [model, search.query])

  const showMatch = (index: number): void => {
    const match = matches[index]
    if (!match || !model) return
    setSearch((current) => ({ ...current, index }))
    setSelection([match.uuid])
    setNetIndex(match.net ?? null)
    centerOn(model.byUuid.get(match.uuid)?.bounds ?? null)
  }

  // ---------- pointer ----------

  const onPointerDown = (event: React.PointerEvent): void => {
    if (!model || !view) return
    rootRef.current?.focus()
    const point = toSheet(event.clientX, event.clientY)
    if (event.button === 1 || (event.button === 0 && event.altKey)) {
      setDrag({ kind: 'pan', startX: event.clientX, startY: event.clientY, view })
      ;(event.target as Element).setPointerCapture?.(event.pointerId)
      return
    }
    if (event.button !== 0) return
    if (tools.mode === 'sheet') {
      const start = tools.snapPoint(point)
      setFrame({ start, end: start, done: false })
      event.currentTarget.setPointerCapture(event.pointerId)
      return
    }
    if (tools.onPointerDown(point, event.detail >= 2)) return
    const hit = hitTest(model.items, point, 6 / view.scale)
    if (!hit) {
      setSelection([])
      setNetIndex(null)
      setDrag({ kind: 'pan', startX: event.clientX, startY: event.clientY, view })
      ;(event.target as Element).setPointerCapture?.(event.pointerId)
      return
    }
    let nextSelection = selection
    if (event.shiftKey) {
      nextSelection = selection.includes(hit.uuid)
        ? selection.filter((uuid) => uuid !== hit.uuid)
        : [...selection, hit.uuid]
    } else if (!selection.includes(hit.uuid)) nextSelection = [hit.uuid]
    setSelection(nextSelection)
    const netOfHit = model.connectivity.itemNet.get(hit.uuid)
    setNetIndex(hit.kind === 'symbol' ? null : (netOfHit ?? null))
    const movable = nextSelection.filter((uuid) => {
      const kind = model.byUuid.get(uuid)?.kind
      return kind && kind !== 'sheet'
    })
    if (!event.shiftKey && movable.length > 0) {
      setDrag({
        kind: 'move',
        startX: event.clientX,
        startY: event.clientY,
        uuids: movable,
        delta: { x: 0, y: 0 },
        moved: false,
        detach: event.metaKey || event.ctrlKey,
      })
      ;(event.target as Element).setPointerCapture?.(event.pointerId)
    }
  }

  const onPointerMove = (event: React.PointerEvent): void => {
    if (frame && !frame.done && tools.mode === 'sheet') {
      setFrame({ ...frame, end: tools.snapPoint(toSheet(event.clientX, event.clientY)) })
      return
    }
    tools.onPointerMove(toSheet(event.clientX, event.clientY))
    if (!drag || !view) return
    // No button held any more (released outside the window, or a synthetic move): ignore it,
    // the drag ends with the last real position on pointer up.
    if (event.buttons === 0) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (drag.kind === 'pan') {
      setView({
        ...drag.view,
        x: drag.view.x - dx / drag.view.scale,
        y: drag.view.y - dy / drag.view.scale,
      })
      return
    }
    if (!drag.moved && Math.hypot(dx, dy) < 4) return
    setDrag({
      ...drag,
      moved: true,
      delta: { x: snap(dx / view.scale), y: snap(dy / view.scale) },
      detach: event.metaKey || event.ctrlKey,
    })
  }

  const onPointerUp = (): void => {
    if (frame && !frame.done && tools.mode === 'sheet') {
      if (
        Math.abs(frame.end.x - frame.start.x) >= 5.079 &&
        Math.abs(frame.end.y - frame.start.y) >= 5.079
      )
        setFrame({ ...frame, done: true })
      else {
        setFrame(null)
        doc.fail('子图框宽高至少为 5.08 mm')
      }
      return
    }
    if (drag?.kind === 'move' && drag.moved && (drag.delta.x !== 0 || drag.delta.y !== 0)) {
      void runEdit([
        {
          op: drag.detach ? 'move' : 'drag',
          uuids: drag.uuids,
          dx: drag.delta.x,
          dy: drag.delta.y,
        },
      ])
    }
    setDrag(null)
  }

  // ---------- keyboard ----------

  const onKeyDown = (event: React.KeyboardEvent): void => {
    const target = event.target as HTMLElement
    const typing = target.closest('input, textarea, select')
    // ⌘S and ⌘F arrive through workbench.save / workbench.find (registerKicadSurface).
    const mod = event.metaKey || event.ctrlKey
    if (typing) return
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      void (event.shiftKey ? redo() : undo())
      return
    }
    if (mod && event.key.toLowerCase() === 'y') {
      event.preventDefault()
      void redo()
      return
    }
    if (mod) return
    if (tools.onKey(event.key)) {
      event.preventDefault()
      return
    }
    switch (event.key) {
      case 'a':
      case 'A':
        openLibrary()
        break
      case 's':
      case 'S':
        chooseTool('sheet')
        break
      case 'b':
      case 'B':
        chooseTool('bus')
        break
      case 'z':
      case 'Z':
        chooseTool('bus_entry')
        break
      case 'h':
      case 'H':
        chooseTool('hierarchical_label')
        break
      case 'w':
      case 'W':
        chooseTool('wire')
        break
      case 'l':
      case 'L':
        chooseTool('label')
        break
      case 'q':
      case 'Q':
        chooseTool('no_connect')
        break
      case 'r':
      case 'R':
        rotateSelection()
        break
      case 'x':
      case 'X':
        mirrorSelection('x')
        break
      case 'y':
      case 'Y':
        mirrorSelection('y')
        break
      case 'Delete':
      case 'Backspace':
        if (event.key === 'Backspace' && !selection.length && hierarchy.ancestors.length > 1)
          hierarchy.showPage(hierarchy.ancestors[hierarchy.ancestors.length - 2])
        else deleteSelection()
        break
      case 'Escape':
        setSelection([])
        setNetIndex(null)
        setSearch((current) => ({ ...current, open: false }))
        break
      case '0':
        fit()
        break
      case '+':
      case '=':
        zoomBy(1.25)
        break
      case '-':
        zoomBy(0.8)
        break
      default:
        return
    }
    event.preventDefault()
  }

  // ---------- render ----------

  if (loadError) return fallback(`Studio 无法读取这份原理图，先显示 KiCad 出图：${loadError}`)
  if (!snapshot || !parsed)
    return (
      <div className="file-preview">
        <div className="file-preview-empty">打开原理图中…</div>
      </div>
    )
  if (!model)
    return fallback(
      `Studio 无法读取这份原理图，先显示 KiCad 出图：${'error' in parsed ? parsed.error : ''}`,
    )

  const { schematic } = model
  const viewBox =
    view && size.width > 0
      ? `${view.x} ${view.y} ${size.width / view.scale} ${size.height / view.scale}`
      : `0 0 ${schematic.paper.width} ${schematic.paper.height}`
  // While dragging: the wires that follow (KiCad's Drag), shown moved / stretched.
  const dragPlan =
    model && drag?.kind === 'move' && drag.moved && !drag.detach
      ? planDrag(model.schematic, drag.uuids, drag.delta.x, drag.delta.y)
      : null
  const moving =
    drag?.kind === 'move' && drag.moved
      ? new Set([
          ...drag.uuids,
          ...(dragPlan ? [...dragPlan.moved, ...dragPlan.junctions] : []),
          ...(dragPlan?.stretched.map((change) => change.uuid) ?? []),
        ])
      : null
  const highlightWidth = view ? Math.max(0.35, 3 / view.scale) : 0.5
  const selectedSymbol =
    selectedItems.length === 1 && selectedItems[0].kind === 'symbol'
      ? (schematic.symbols.find((symbol) => symbol.uuid === selectedItems[0].uuid) ?? null)
      : null
  const ercStale = erc.status === 'done' && erc.revision !== snapshot.revision
  const errorCount =
    erc.status === 'done'
      ? erc.violations.filter((violation) => violation.severity === 'error').length
      : 0
  const warningCount = erc.status === 'done' ? erc.violations.length - errorCount : 0
  const reviewCount = review?.order.length ?? 0

  return (
    <div
      className="sch-editor"
      ref={rootRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      data-testid="kicad-schematic-editor"
    >
      <div className="sch-toolbar">
        <span className="sch-title" title={snapshot.path}>
          {snapshot.fileName}
          {snapshot.dirty && (
            <span className="sch-dirty" title="有未保存的修改">
              ●
            </span>
          )}
        </span>
        <span className="sch-sep" />
        <button
          type="button"
          className={libraryOpen || tools.mode === 'place' ? 'on' : ''}
          onClick={openLibrary}
          title="从元件库放置器件（A）"
        >
          ＋ 放置器件 <kbd>A</kbd>
        </button>
        <button
          type="button"
          className={tools.mode === 'wire' ? 'on' : ''}
          onClick={() => chooseTool('wire')}
          title="连线（W）"
        >
          ╱ 连线 <kbd>W</kbd>
        </button>
        {(
          [
            ['sheet', '子图', 'S'],
            ['bus', '总线', 'B'],
            ['bus_entry', '总线入口', 'Z'],
            ['hierarchical_label', '层级标签', 'H'],
          ] as const
        ).map(([mode, name, key]) => (
          <button
            key={mode}
            type="button"
            className={tools.mode === mode ? 'on' : ''}
            onClick={() => chooseTool(mode)}
          >
            {name} <kbd>{key}</kbd>
          </button>
        ))}
        <button
          type="button"
          className={tools.mode === 'label' ? 'on' : ''}
          onClick={() => chooseTool('label')}
          title="网络标签（L）"
        >
          ⌗ 标签 <kbd>L</kbd>
        </button>
        <button
          type="button"
          className={tools.mode === 'no_connect' ? 'on' : ''}
          onClick={() => chooseTool('no_connect')}
          title="不连接标记（Q）"
        >
          ⊗ 不连接 <kbd>Q</kbd>
        </button>
        <span className="sch-sep" />
        <button
          type="button"
          onClick={rotateSelection}
          disabled={!selection.some(editable)}
          title="旋转 90°（R）"
        >
          ⟳ 旋转 <kbd>R</kbd>
        </button>
        <button
          type="button"
          onClick={() => mirrorSelection('y')}
          disabled={!selectedItems.some((item) => item.kind === 'symbol')}
          title="左右镜像（Y）"
        >
          ⇋ 镜像 <kbd>Y</kbd>
        </button>
        <button
          type="button"
          onClick={deleteSelection}
          disabled={selection.length === 0}
          title="删除（Delete）"
        >
          ✕ 删除
        </button>
        <span className="sch-sep" />
        <button
          type="button"
          onClick={() => void undo()}
          disabled={!snapshot.canUndo}
          title="撤销（⌘Z）"
        >
          ↶
        </button>
        <button
          type="button"
          onClick={() => void redo()}
          disabled={!snapshot.canRedo}
          title="重做（⌘⇧Z）"
        >
          ↷
        </button>
        <span className="sch-sep" />
        {search.open ? (
          <span className="sch-search">
            <input
              autoFocus
              placeholder="位号、值或网络"
              value={search.query}
              onChange={(event) => setSearch({ open: true, query: event.target.value, index: 0 })}
              onKeyDown={(event) => {
                if (event.key === 'Enter')
                  showMatch(
                    matches.length
                      ? (search.index + (event.shiftKey ? -1 : 1) + matches.length) % matches.length
                      : 0,
                  )
                if (event.key === 'Escape') {
                  setSearch((current) => ({ ...current, open: false }))
                  rootRef.current?.focus()
                }
              }}
            />
            <span className="sch-search-count">
              {matches.length ? `${search.index + 1}/${matches.length}` : search.query ? '无' : ''}
            </span>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setSearch((current) => ({ ...current, open: true }))}
            title="搜索（⌘F）"
          >
            ⌕ 搜索
          </button>
        )}
        <span className="sch-spacer" />
        <button
          type="button"
          className={compare.on ? 'on' : ''}
          onClick={() => void toggleCompare()}
          title="叠加 KiCad 对已保存文件的出图，核对 Studio 的画法"
        >
          ◐ 对照 KiCad 出图
        </button>
        <button
          type="button"
          onClick={() => void runErc()}
          disabled={erc.status === 'running'}
          title="由 KiCad 在后台做电气规则检查"
        >
          {erc.status === 'running' ? '检查中…' : '✓ 检查'}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => void save()}
          disabled={saving || !snapshot.dirty}
          title="保存（⌘S），保存前 KiCad 会校验文件"
        >
          {saving ? '保存中…' : '保存'}
        </button>
        <span className="sch-zoom">{view ? `${Math.round((view.scale / 3.78) * 100)}%` : ''}</span>
      </div>

      <div className="sch-hierarchy">
        <nav aria-label="原理图层级">
          {hierarchy.ancestors.map((p, i) => (
            <span key={p.instance}>
              {i ? ' › ' : ''}
              <button type="button" onClick={() => hierarchy.showPage(p)}>
                {i ? p.name : '根图'} · {p.file.split('/').pop()}
              </button>
            </span>
          ))}
        </nav>
        {hierarchy.ancestors.length > 1 && (
          <button
            type="button"
            onClick={() => hierarchy.showPage(hierarchy.ancestors[hierarchy.ancestors.length - 2])}
          >
            上一层
          </button>
        )}
        <button
          type="button"
          disabled={!hierarchy.active}
          onClick={() => void hierarchy.act({ kind: 'annotate' })}
        >
          全工程重新编号
        </button>
        {hierarchy.error && <span role="alert">{hierarchy.error}</span>}
      </div>
      {snapshot.externalChange && (
        <div className="sch-banner warn">
          文件在 Studio 之外被修改过，而这里还有未保存的修改。
          <button type="button" onClick={() => void reload()}>
            载入磁盘上的版本（丢弃这里的修改）
          </button>
          <button type="button" onClick={() => void save(true)}>
            用这里的版本覆盖
          </button>
        </div>
      )}
      {banner && (
        <div className={`sch-banner ${banner.kind === 'invalid' ? 'error' : 'warn'}`}>
          {banner.message}
          {banner.kind === 'conflict' && (
            <>
              <button type="button" onClick={() => void reload()}>
                载入磁盘上的版本
              </button>
              <button type="button" onClick={() => void save(true)}>
                用这里的版本覆盖
              </button>
            </>
          )}
          <button type="button" onClick={() => setBanner(null)}>
            关闭
          </button>
        </div>
      )}

      <div className={`sch-body${inspectorOpen ? '' : ' no-inspector'}`}>
        <div
          className={`sch-canvas${drag?.kind === 'pan' ? ' panning' : ''}${tools.mode !== 'select' ? ' drawing' : ''}`}
          ref={canvasRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => setDrag(null)}
          onDoubleClick={(event) => {
            if (!model || !view || tools.mode !== 'select') return
            const hit = hitTest(model.items, toSheet(event.clientX, event.clientY), 6 / view.scale)
            const sheet =
              hit?.kind === 'sheet'
                ? schematic.sheets.find((candidate) => candidate.uuid === hit.uuid)
                : null
            const child = hierarchy.pages.find(
              (p) => p.parent === hierarchy.active?.instance && p.sheetUuid === sheet?.uuid,
            )
            if (child) hierarchy.showPage(child)
          }}
        >
          <svg
            viewBox={viewBox}
            preserveAspectRatio="xMinYMin meet"
            width="100%"
            height="100%"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
          >
            <rect
              x={-10000}
              y={-10000}
              width={20000}
              height={20000}
              fill={KICAD_COLORS.background}
            />
            <rect
              x={0}
              y={0}
              width={schematic.paper.width}
              height={schematic.paper.height}
              fill={KICAD_COLORS.paper}
              stroke="#c8c6bd"
              strokeWidth={0.2}
            />
            <SheetFrame
              width={schematic.paper.width}
              height={schematic.paper.height}
              title={schematic.title}
            />
            {model.items.map((item) =>
              moving?.has(item.uuid) ? null : <DrawnItemView key={item.uuid} item={item} />,
            )}
            {/* Net highlight */}
            {net &&
              model.items
                .filter((item) => netItems.has(item.uuid))
                .map((item) => (
                  <DrawnItemView
                    key={`net-${item.uuid}`}
                    item={item}
                    color="rgba(2,132,199,0.55)"
                  />
                ))}
            {netPins.map((pin) => (
              <circle
                key={`pin-${pin.symbolUuid}-${pin.number}`}
                cx={pin.at.x}
                cy={pin.at.y}
                r={0.6}
                fill="rgba(2,132,199,0.8)"
              />
            ))}
            {/* Review */}
            {review?.removed.map((item) => (
              <DrawnItemView key={`removed-${item.uuid}`} item={item} color="#dc2626" dashed />
            ))}
            {review?.order
              .filter((entry) => entry.kind !== 'removed')
              .map((entry) => (
                <BoundsBox
                  key={`review-${entry.uuid}`}
                  bounds={entry.item.bounds}
                  pad={0.8}
                  stroke={entry.kind === 'added' ? '#16a34a' : '#f59e0b'}
                  fill={entry.kind === 'added' ? 'rgba(74,222,128,0.16)' : 'rgba(245,158,11,0.16)'}
                  width={highlightWidth * 0.6}
                />
              ))}
            {/* Selection */}
            {selectedItems.map((item) => (
              <BoundsBox
                key={`sel-${item.uuid}`}
                bounds={item.bounds}
                pad={0.6}
                stroke="#0284c7"
                fill="rgba(56,189,248,0.12)"
                width={highlightWidth * 0.5}
                dashed
              />
            ))}
            {moving &&
              drag?.kind === 'move' &&
              model.items
                .filter(
                  (item) =>
                    moving.has(item.uuid) &&
                    !dragPlan?.stretched.some((change) => change.uuid === item.uuid),
                )
                .map((item) => (
                  <DrawnItemView key={`drag-${item.uuid}`} item={item} offset={drag.delta} />
                ))}
            {dragPlan?.added.map(([a, b], index) => (
              <line
                key={`link-${index}`}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="#009600"
                strokeWidth={0.1524}
                strokeLinecap="round"
                pointerEvents="none"
              />
            ))}
            {dragPlan?.stretched.map((change) => {
              const wire = model.schematic.wires.find((candidate) => candidate.uuid === change.uuid)
              const bus = wire?.kind === 'bus'
              const segments = [change.points, ...(change.added ? [change.added] : [])]
              return segments.map(([a, b], index) => (
                <line
                  key={`stretch-${change.uuid}-${index}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={bus ? '#0000c8' : '#009600'}
                  strokeWidth={bus ? 0.3048 : 0.1524}
                  strokeLinecap="round"
                  pointerEvents="none"
                />
              ))
            })}
            {compare.on && compare.image && (
              <image
                href={compare.image}
                x={0}
                y={0}
                width={schematic.paper.width}
                height={schematic.paper.height}
                opacity={0.45}
                style={{ mixBlendMode: 'multiply' }}
              />
            )}
            {erc.status === 'done' &&
              dockOpen &&
              dockTab === 'erc' &&
              erc.violations.flatMap((violation, index) =>
                violation.items.slice(0, 1).map((item) => (
                  // ERC markers: small crosses, so they never read as review highlights.
                  <path
                    key={`erc-${index}`}
                    d={`M${item.x - 0.5} ${item.y - 0.5}L${item.x + 0.5} ${item.y + 0.5}M${item.x - 0.5} ${item.y + 0.5}L${item.x + 0.5} ${item.y - 0.5}`}
                    stroke={violation.severity === 'error' ? '#dc2626' : '#c026d3'}
                    strokeWidth={Math.min(0.25, highlightWidth * 0.35)}
                    pointerEvents="none"
                  />
                )),
              )}
            {tools.mode === 'sheet' && frame && (
              <rect
                x={Math.min(frame.start.x, frame.end.x)}
                y={Math.min(frame.start.y, frame.end.y)}
                width={Math.abs(frame.start.x - frame.end.x)}
                height={Math.abs(frame.start.y - frame.end.y)}
                fill="none"
                stroke="#840000"
                strokeWidth=".3"
              />
            )}
            {tools.overlay}
          </svg>
          {libraryOpen && (
            <SchematicLibraryDrawer
              schematicPath={snapshot.path}
              onClose={() => {
                setLibraryOpen(false)
                rootRef.current?.focus()
              }}
              onPlace={(libId, text) => {
                setLibraryOpen(false)
                tools.startPlacing(libId, text)
                rootRef.current?.focus()
              }}
            />
          )}
          {tools.hint && <div className="sch-tool-hint">{tools.hint}</div>}
          {!tools.hint && drag?.kind === 'move' && drag.moved && (
            <div className="sch-tool-hint" data-testid="drag-hint">
              {drag.detach
                ? '移动：只移动对象，导线不跟随（松开 ⌘ 恢复跟随）'
                : '拖动：连接的导线跟随 · 按住 ⌘ 只移动对象'}
            </div>
          )}
          {tools.mode === 'sheet' && frame?.done && (
            <form
              className="sch-sheet-form"
              onPointerDown={(e) => e.stopPropagation()}
              onSubmit={async (e) => {
                e.preventDefault()
                const data = new FormData(e.currentTarget)
                const ok = await hierarchy.act({
                  kind: data.get('mode') === 'reference' ? 'reference' : 'create',
                  file: String(data.get('file')).trim(),
                  name: String(data.get('name')).trim(),
                  at: {
                    x: Math.min(frame.start.x, frame.end.x),
                    y: Math.min(frame.start.y, frame.end.y),
                  },
                  size: {
                    x: Math.abs(frame.start.x - frame.end.x),
                    y: Math.abs(frame.start.y - frame.end.y),
                  },
                })
                if (ok) chooseTool('select')
              }}
            >
              <label>
                子图名
                <input autoFocus name="name" required />
              </label>
              <label>
                文件
                <select name="mode">
                  <option value="create">新建文件</option>
                  <option value="reference">引用已有文件</option>
                </select>
              </label>
              <label>
                文件名
                <input name="file" placeholder="memory.kicad_sch" required />
              </label>
              <button type="submit">添加子图</button>
              <button type="button" onClick={() => chooseTool('select')}>
                取消
              </button>
            </form>
          )}
          {tools.labelAt && view && (
            <form
              className="sch-label-prompt"
              style={{
                left: (tools.labelAt.x - view.x) * view.scale + 8,
                top: (tools.labelAt.y - view.y) * view.scale - 40,
              }}
              onPointerDown={(event) => event.stopPropagation()}
              onSubmit={(event) => {
                event.preventDefault()
                void tools.submitLabel(labelDraft.text, labelDraft.global)
                setLabelDraft({ text: '', global: labelDraft.global })
                rootRef.current?.focus()
              }}
            >
              <input
                autoFocus
                placeholder="网络名，如 VBAT"
                value={labelDraft.text}
                onChange={(event) => setLabelDraft({ ...labelDraft, text: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    tools.cancelLabel()
                    rootRef.current?.focus()
                  }
                }}
              />
              {tools.mode !== 'hierarchical_label' && (
                <label>
                  <input
                    type="checkbox"
                    checked={labelDraft.global}
                    onChange={(event) =>
                      setLabelDraft({ ...labelDraft, global: event.target.checked })
                    }
                  />
                  全局
                </label>
              )}
              <button type="submit">添加</button>
            </form>
          )}
          {review && reviewCount > 0 && (
            <div className="sch-review-bar">
              <b>
                {review.origin === 'agent'
                  ? `Agent 改了 ${reviewCount} 处`
                  : `文件在外部被修改：${reviewCount} 处`}
              </b>
              {snapshot.dirty && <span className="muted">· 未保存</span>}
              <button type="button" onClick={() => gotoReview(-1)}>
                ◀ 上一处
              </button>
              <button type="button" onClick={() => gotoReview(1)}>
                下一处 ▶
              </button>
              <button type="button" onClick={() => void resolveReview('accept')}>
                全部保留
              </button>
              <button type="button" onClick={() => void resolveReview('revert')}>
                全部撤销
              </button>
            </div>
          )}
          {review && reviewCount > 0 && (
            <div className="sch-legend">
              <span>
                <i style={{ background: '#16a34a' }} />
                新增
              </span>
              <span>
                <i style={{ background: '#f59e0b' }} />
                修改
              </span>
              <span>
                <i style={{ background: '#dc2626' }} />
                删除
              </span>
            </div>
          )}
          {compare.on && compare.message && (
            <div className="sch-compare-note">{compare.message}</div>
          )}
          {compare.on && compare.image && !compare.message && (
            <div className="sch-compare-note">
              半透明层是 KiCad 对已保存文件的出图{snapshot.dirty ? '（不含未保存的修改）' : ''}
            </div>
          )}
        </div>

        {inspectorOpen && (
          <aside className="sch-inspector">
            {netIndex !== null && hierarchy.active?.nets?.[netIndex] && (
              <section data-testid="sch-project-net">
                <b>工程网络 {unescapeKicad(hierarchy.active.nets[netIndex].name)}</b>
                <p>{hierarchy.active.nets[netIndex].pins.join(' · ')}</p>
              </section>
            )}
            {schematic.sheets
              .filter((s) => selection.includes(s.uuid))
              .map((sheet) => {
                const page = hierarchy.pages.find(
                  (p) => p.parent === hierarchy.active?.instance && p.sheetUuid === sheet.uuid,
                )
                if (!page) return null
                const names = new Set([
                  ...sheet.pins.map((p) => p.name),
                  ...page.labels.map((l) => l.text),
                ])
                return (
                  <section key={sheet.uuid}>
                    <b>子图引脚 ↔ 层级标签</b>
                    {[...names].map((name) => (
                      <div key={name}>
                        {name} ·{' '}
                        {sheet.pins.some((p) => p.name === name)
                          ? page.labels.some((l) => l.text === name)
                            ? '已配对'
                            : '子图内缺少标签'
                          : '框上缺少引脚'}
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => void hierarchy.act({ kind: 'import', uuid: sheet.uuid })}
                    >
                      导入层级标签
                    </button>
                  </section>
                )
              })}

            <Inspector
              key={selection.join(',') + snapshot.revision}
              model={model}
              selectedItems={selectedItems}
              symbol={selectedSymbol}
              net={net}
              reviewBaseline={review?.baseline ?? null}
              onEdit={(ops) => void runEdit(ops)}
              onSelectNet={(index) => setNetIndex(index)}
            />
          </aside>
        )}
      </div>

      {dockOpen && (
        <div className="sch-dock">
          <div className="sch-dock-head">
            <button
              type="button"
              className={dockTab === 'erc' ? 'on' : ''}
              onClick={() => setDockTab('erc')}
            >
              检查（ERC）{erc.status === 'done' ? ` ${errorCount} 错误 · ${warningCount} 警告` : ''}
            </button>
            <button
              type="button"
              className={dockTab === 'changes' ? 'on' : ''}
              onClick={() => setDockTab('changes')}
            >
              改动{reviewCount ? ` ${reviewCount}` : ''}
            </button>
            <span className="sch-spacer" />
            {dockTab === 'erc' && erc.status === 'done' && (
              <span className="muted">
                KiCad {erc.kicadVersion}
                {ercStale ? ' · 图纸已修改，结果可能过期' : ''}
              </span>
            )}
            <button type="button" onClick={() => setDockOpen(false)} title="收起">
              ▾
            </button>
          </div>
          <div className="sch-dock-body">
            {dockTab === 'erc' && (
              <ErcList
                erc={erc}
                onRun={() => void runErc()}
                onPick={(item) => {
                  if (item.uuid && model.byUuid.has(item.uuid)) setSelection([item.uuid])
                  centerOn({
                    minX: item.x - 5,
                    minY: item.y - 5,
                    maxX: item.x + 5,
                    maxY: item.y + 5,
                  })
                }}
              />
            )}
            {dockTab === 'changes' &&
              (review && reviewCount > 0 ? (
                review.order.map((entry, index) => (
                  <button
                    type="button"
                    key={`${entry.kind}-${entry.uuid}`}
                    className="sch-row"
                    onClick={() => {
                      setReviewIndex(index)
                      setSelection(entry.kind === 'removed' ? [] : [entry.uuid])
                      centerOn(entry.item.bounds)
                    }}
                  >
                    <span className={`sch-change ${entry.kind}`}>
                      {entry.kind === 'added' ? '新增' : entry.kind === 'removed' ? '删除' : '修改'}
                    </span>
                    {describeItem(
                      entry.kind === 'removed' ? review.baseline : schematic,
                      entry.uuid,
                      entry.item,
                    )}
                  </button>
                ))
              ) : (
                <div className="sch-empty">
                  没有待审阅的改动。Agent 修改原理图后，改动会列在这里并在图上标出。
                </div>
              ))}
          </div>
        </div>
      )}

      <div className="sch-status">
        <span>
          {snapshot.dirty
            ? '未保存的修改'
            : snapshot.lastSave
              ? snapshot.lastSave.validation === 'kicad'
                ? `已保存 · KiCad ${snapshot.lastSave.kicadVersion ?? ''} 校验通过`
                : '已保存 · 未经 KiCad 校验'
              : '已是磁盘上的版本'}
        </span>
        <span>
          {schematic.symbols.filter((symbol) => !symbol.reference.startsWith('#')).length} 个器件 ·{' '}
          {
            model.connectivity.nets.filter(
              (candidate) => candidate.pins.length + candidate.itemUuids.length > 1,
            ).length
          }{' '}
          个网络
        </span>
        {schematic.unsupported.length > 0 && (
          <span className="muted" title={schematic.unsupported.join('、')}>
            未绘制：{schematic.unsupported.length} 类对象
          </span>
        )}
        <span className="sch-spacer" />
        {!dockOpen && (
          <button type="button" onClick={() => setDockOpen(true)}>
            检查栏
          </button>
        )}
        <button type="button" onClick={() => setInspectorOpen((open) => !open)}>
          {inspectorOpen ? '隐藏属性栏' : '属性栏'}
        </button>
        <span>拖动空白处平移 · 滚轮缩放 · 0 适应</span>
      </div>
    </div>
  )
}

function fitView(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  size: { width: number; height: number },
): View {
  const pad = 8
  const scale = Math.max(
    MIN_SCALE,
    Math.min((size.width - pad * 2) / (maxX - minX), (size.height - pad * 2) / (maxY - minY)),
  )
  return {
    scale,
    x: minX - (size.width / scale - (maxX - minX)) / 2,
    y: minY - (size.height / scale - (maxY - minY)) / 2,
  }
}

function BoundsBox({
  bounds,
  pad,
  stroke,
  fill,
  width,
  dashed,
}: {
  bounds: DrawnItem['bounds']
  pad: number
  stroke: string
  fill: string
  width: number
  dashed?: boolean
}): React.ReactElement {
  return (
    <rect
      x={bounds.minX - pad}
      y={bounds.minY - pad}
      width={bounds.maxX - bounds.minX + pad * 2}
      height={bounds.maxY - bounds.minY + pad * 2}
      fill={fill}
      stroke={stroke}
      strokeWidth={width}
      strokeDasharray={dashed ? `${width * 4} ${width * 2}` : undefined}
      rx={0.4}
      pointerEvents="none"
    />
  )
}

/** KiCad's default drawing sheet, simplified: border and title block. */
function SheetFrame({
  width,
  height,
  title,
}: {
  width: number
  height: number
  title: string
}): React.ReactElement {
  const margin = 10
  const blockWidth = 110
  const blockHeight = 32
  const right = width - margin
  const bottom = height - margin
  return (
    <g stroke={KICAD_COLORS.frame} strokeWidth={0.15} fill="none" pointerEvents="none">
      <rect x={margin} y={margin} width={width - margin * 2} height={height - margin * 2} />
      <rect
        x={right - blockWidth}
        y={bottom - blockHeight}
        width={blockWidth}
        height={blockHeight}
      />
      {title && (
        <text
          x={right - blockWidth + 2}
          y={bottom - blockHeight + 6}
          fontSize={2.2}
          fill={KICAD_COLORS.frame}
          stroke="none"
        >
          {unescapeKicad(title)}
        </text>
      )}
    </g>
  )
}

function describeItem(schematic: KicadSchematic, uuid: string, item: DrawnItem): string {
  const symbol = schematic.symbols.find((candidate) => candidate.uuid === uuid)
  if (symbol) return `${displayReference(schematic, symbol)} ${symbol.value}`
  const label = schematic.labels.find((candidate) => candidate.uuid === uuid)
  if (label) return `标签 ${unescapeKicad(label.text)}`
  const names: Record<DrawnItem['kind'], string> = {
    symbol: '器件',
    wire: '导线',
    bus: '总线',
    bus_entry: '总线入口',
    junction: '连接点',
    no_connect: '不连接标记',
    label: '标签',
    text: '文字',
    sheet: '子图',
    graphic: '图形',
  }
  return names[item.kind]
}

function ErcList({
  erc,
  onRun,
  onPick,
}: {
  erc: ErcState
  onRun: () => void
  onPick: (item: ErcViolation['items'][number]) => void
}): React.ReactElement {
  if (erc.status === 'idle') {
    return (
      <div className="sch-empty">
        保存后会自动检查；也可以
        <button type="button" className="link" onClick={onRun}>
          现在检查
        </button>
        （包含未保存的修改）。
      </div>
    )
  }
  if (erc.status === 'running') return <div className="sch-empty">KiCad 正在后台检查…</div>
  if (erc.status === 'missing') {
    return (
      <div className="sch-empty">
        <p>
          规则检查由 KiCad 在后台完成。没装 KiCad 时，查看、编辑和保存都能用，保存会标“未经 KiCad
          校验”。{erc.problem ? `（${erc.problem}）` : ''}
        </p>
        <ExternalToolCard toolId="kicad" onReady={onRun} />
      </div>
    )
  }
  if (erc.status === 'failed') return <div className="sch-empty error">检查失败：{erc.message}</div>
  if (erc.violations.length === 0) return <div className="sch-empty">没有错误或警告。</div>
  return (
    <>
      {erc.violations.map((violation, index) => (
        <button
          type="button"
          key={index}
          className="sch-row"
          onClick={() => violation.items[0] && onPick(violation.items[0])}
        >
          <span className={`sch-sev ${violation.severity}`}>
            {violation.severity === 'error' ? '●' : '▲'}
          </span>
          <span className="grow">{violation.description}</span>
          <span className="muted">
            {violation.items.map((item) => item.description).join('；')}
          </span>
        </button>
      ))}
    </>
  )
}

const MAIN_FIELDS = ['Reference', 'Value', 'Footprint', 'Datasheet']
const FIELD_LABELS: Record<string, string> = {
  Reference: '位号',
  Value: '值',
  Footprint: '封装',
  Datasheet: '数据手册',
  Description: '描述',
}

function Inspector({
  model,
  selectedItems,
  symbol,
  net,
  reviewBaseline,
  onEdit,
  onSelectNet,
}: {
  model: Parsed
  selectedItems: DrawnItem[]
  symbol: KicadSchematic['symbols'][number] | null
  net: Parsed['connectivity']['nets'][number] | null
  reviewBaseline: KicadSchematic | null
  onEdit: (ops: SchematicEditOp[]) => void
  onSelectNet: (index: number) => void
}): React.ReactElement {
  if (symbol) {
    const previous =
      reviewBaseline?.symbols.find((candidate) => candidate.uuid === symbol.uuid) ?? null
    const fields = [
      ...MAIN_FIELDS.map(
        (name) => symbol.fields.find((field) => field.name === name) ?? { name, value: '' },
      ),
      ...symbol.fields.filter(
        (field) =>
          !MAIN_FIELDS.includes(field.name) && field.value && !field.name.startsWith('ki_'),
      ),
    ]
    const pins = model.connectivity.pins.filter((pin) => pin.symbolUuid === symbol.uuid)
    const lib = model.schematic.libSymbols.get(symbol.libId)
    return (
      <>
        <h4>
          <span>{displayReference(model.schematic, symbol)}</span>
          <span className="muted">{symbol.libId}</span>
        </h4>
        {fields.map((field) => {
          const before = previous?.fields.find((candidate) => candidate.name === field.name)?.value
          return (
            <FieldInput
              key={field.name}
              label={FIELD_LABELS[field.name] ?? field.name}
              value={field.name === 'Reference' ? symbol.reference : field.value}
              previous={before !== undefined && before !== field.value ? before : undefined}
              onCommit={(value) =>
                onEdit([{ op: 'set_field', uuid: symbol.uuid, field: field.name, value }])
              }
            />
          )
        })}
        <div className="sch-field">
          <label>选项</label>
          <div className="sch-checks">
            <label>
              <input
                type="checkbox"
                checked={symbol.dnp}
                onChange={(event) =>
                  onEdit([{ op: 'set_attributes', uuid: symbol.uuid, dnp: event.target.checked }])
                }
              />{' '}
              不贴（DNP）
            </label>
            <label>
              <input
                type="checkbox"
                checked={symbol.inBom}
                onChange={(event) =>
                  onEdit([{ op: 'set_attributes', uuid: symbol.uuid, inBom: event.target.checked }])
                }
              />{' '}
              进 BOM
            </label>
            <label>
              <input
                type="checkbox"
                checked={symbol.onBoard}
                onChange={(event) =>
                  onEdit([
                    { op: 'set_attributes', uuid: symbol.uuid, onBoard: event.target.checked },
                  ])
                }
              />{' '}
              进电路板
            </label>
          </div>
        </div>
        {lib?.power ? null : (
          <div className="sch-field">
            <label>引脚 → 网络</label>
            <table className="sch-pins">
              <tbody>
                {pins.map((pin) => {
                  const index = model.connectivity.pinNet.get(`${pin.symbolUuid}:${pin.number}`)
                  const name =
                    index === undefined ? '' : unescapeKicad(model.connectivity.nets[index].name)
                  return (
                    <tr key={pin.number}>
                      <td className="mono">{pin.number}</td>
                      <td className="muted">
                        {pin.name && pin.name !== '~' ? unescapeKicad(pin.name) : ''}
                      </td>
                      <td>
                        {index !== undefined && (
                          <button
                            type="button"
                            className="link mono"
                            onClick={() => onSelectNet(index)}
                          >
                            {name}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </>
    )
  }
  if (net) {
    const pins = net.pins.filter((pin) => !pin.reference.startsWith('#'))
    return (
      <>
        <h4>
          <span>网络 {unescapeKicad(net.name)}</span>
          <span className="muted">{pins.length} 个引脚</span>
        </h4>
        <div className="sch-field">
          {pins.map((pin) => (
            <div key={`${pin.symbolUuid}-${pin.number}`} className="mono">
              {pin.reference}.{pin.number}
              {pin.name && pin.name !== '~' ? `（${unescapeKicad(pin.name)}）` : ''}
            </div>
          ))}
        </div>
      </>
    )
  }
  if (selectedItems.length > 1) {
    return (
      <div className="sch-empty">
        已选 {selectedItems.length} 个对象。可以一起拖动、旋转（R）或删除。
      </div>
    )
  }
  return (
    <div className="sch-empty">
      点器件查看和修改属性；点导线高亮整个网络；Shift 加选；拖动移动（按 1.27 mm 格点）。
      <br />
      所有绘制和编辑都在 Studio 中完成，KiCad 只在后台做校验和检查。
    </div>
  )
}

function FieldInput({
  label,
  value,
  previous,
  onCommit,
}: {
  label: string
  value: string
  previous?: string
  onCommit: (value: string) => void
}): React.ReactElement {
  const [draft, setDraft] = useState(value)
  // Enter commits and the following blur must not send the same edit again.
  const committed = useRef(false)
  const commit = (): void => {
    if (draft === value || committed.current) return
    committed.current = true
    onCommit(draft)
  }
  return (
    <div className="sch-field">
      <label>
        {label}
        {previous !== undefined && <span className="sch-was">原为 {previous || '（空）'}</span>}
      </label>
      <input
        className={draft !== value ? 'changed' : previous !== undefined ? 'reviewed' : ''}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
          if (event.key === 'Escape') setDraft(value)
        }}
      />
    </div>
  )
}

export { boundsUnion }
