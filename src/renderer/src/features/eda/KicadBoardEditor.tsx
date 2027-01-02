import { useCircuitPanel, useCircuitView, patchCircuitTab } from './circuit-navigation'
import { CircuitSession, ExportPanel } from './CircuitPanels'
import { BoardLiveDelta, useBoardLiveView } from './BoardLiveView'
import { KicadToolbar } from './KicadToolbar'
import { BoardLayers, useBoardLayers, fitBoardView } from './board-view'
import { BoardAutorouteDialog } from './BoardAutorouteDialog'
/**
 * Studio's own KiCad board editor (ADR 0054, MVP-3: placement). Drawn by Studio from the file
 * with KiCad's placement rules; KiCad runs headless to validate saves, run DRC with schematic
 * parity, read the schematic's netlist for "update from schematic" and write production files.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ErcViolation, BoardUpdateSummary, BoardRulesSource } from '@shared/ipc/eda'
import { parseBoardRules, type BoardRules } from '@shared/eda/kicad-rules'
import {
  checkCopperBatch,
  type NewCopper,
  describeViolation,
  type Violation,
} from '@shared/eda/kicad-clearance'
import { prepareFootprintMove } from '@shared/eda/kicad-pcb-edit'
import {
  boardBounds,
  IncrementalBoardParser,
  parseKicadBoard,
  type KicadBoard,
  type PcbFootprint,
  type RuleAreaKeepout,
} from '@shared/eda/kicad-pcb'
import {
  computeBoardConnectivity,
  copperLayers,
  expandViaLayers,
  createBoardConnectivityCache,
  type BoardConnectivityCache,
} from '@shared/eda/kicad-pcb-connectivity'
import {
  layerColor,
  PCB_COLORS,
  renderBoard,
  type BoardDrawnItem,
} from '@shared/eda/kicad-pcb-render'
import { diffBoards } from '@shared/eda/kicad-schematic-diff'
import type { Point } from '@shared/eda/kicad-schematic'
import { ExternalToolCard } from '../../components/external-tools/ExternalToolCard'
import { wheelZoomFactor } from '../../components/workbench/altium-zoom'
import { PnsRouter } from '@shared/eda/kicad-pns'
import { BoardCanvas } from './BoardCanvas'
import { BoardItemView } from './BoardPrimitives'
import { useBoardLength } from './use-board-length'
import { useBoardRouting, type RouteSettings } from './use-board-routing'
import { useBoardShapes, type ShapeTool } from './use-board-shapes'
import { graphicDistance, outlineGaps } from '@shared/eda/kicad-pcb-shapes'
import { insidePolygon } from '@shared/eda/kicad-pcb-connectivity'
import { registerKicadSurface } from './kicad-surface'
import { useToastStore } from '../../components/common/Toast'
import { useKicadDocument } from './use-kicad-document'
import './kicad-schematic-editor.css'

const GRID = 0.1
const snap = (value: number): number => Math.round(value / GRID) * GRID

interface View {
  x: number
  y: number
  scale: number
}

type DrcState =
  | { status: 'idle' }
  | { status: 'running' }
  | {
      status: 'done'
      violations: ErcViolation[]
      unconnected: ErcViolation[]
      parity: ErcViolation[] | null
      revision: number
      kicadVersion: string
    }
  | { status: 'missing'; problem?: string }
  | { status: 'failed'; message: string }

interface ParsedBoard {
  board: KicadBoard
  items: BoardDrawnItem[]
  byUuid: Map<string, BoardDrawnItem>
  connectivity: ReturnType<typeof computeBoardConnectivity>
}

/**
 * Reads the board for display. With a `reader` (the editor's own) an edit re-reads, redraws
 * and reconnects only the items it changed; without one (the review baseline) it is a full
 * read.
 */
interface BoardReader {
  parser: IncrementalBoardParser
  drawings: WeakMap<object, BoardDrawnItem>
  connectivity: BoardConnectivityCache
  /** The last result, returned again for the same text (a second render of one snapshot). */
  last: { board: KicadBoard; parsed: ParsedBoard } | null
}

function createBoardReader(): BoardReader {
  return {
    parser: new IncrementalBoardParser(),
    drawings: new WeakMap(),
    connectivity: createBoardConnectivityCache(),
    last: null,
  }
}

function parse(text: string, reader?: BoardReader): ParsedBoard | { error: string } {
  try {
    const board = reader ? reader.parser.parse(text) : parseKicadBoard(text)
    if (reader?.last?.board === board) return reader.last.parsed
    const items = renderBoard(board, reader?.drawings)
    const connectivity = computeBoardConnectivity(board, reader?.connectivity)
    const parsed: ParsedBoard = {
      board,
      items,
      byUuid: new Map(items.map((item) => [item.uuid, item])),
      connectivity,
    }
    if (reader) reader.last = { board, parsed }
    return parsed
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

export function KicadBoardEditor({
  filePath,
  tabId,
  fallback,
}: {
  filePath: string
  tabId: string
  fallback: (reason: string) => React.ReactElement
}): React.ReactElement {
  const eda = window.cclinkStudio.eda
  const doc = useKicadDocument(filePath, tabId)
  const { snapshot } = doc
  const [view, setView] = useCircuitView(tabId)
  const panel = useCircuitPanel(tabId)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [selection, setSelection] = useState<string[]>([])
  const [drag, setDrag] = useState<
    | { kind: 'pan'; startX: number; startY: number; view: View }
    | {
        kind: 'move'
        startX: number
        startY: number
        uuids: string[]
        delta: Point
        moved: boolean
        /** ⌘ held: only the footprints move (KiCad's plain move), tracks stay. */
        detach: boolean
      }
    | null
  >(null)
  const layers = useBoardLayers()
  const { visibleLayer } = layers
  const [ratsnestOn, setRatsnestOn] = useState(true)
  const [autoroute, setAutoroute] = useState(false)
  const [showUnrouted, setShowUnrouted] = useState(false)
  const [comparison, setComparison] = useState<number | null>(null)
  const drcRequest = useRef(0)
  const [drc, setDrc] = useState<DrcState>({ status: 'idle' })
  const [dockTab, setDockTab] = useState<'drc' | 'changes'>('drc')
  const [update, setUpdate] = useState<{ running: boolean; summary: BoardUpdateSummary | null }>({
    running: false,
    summary: null,
  })
  const [outlineForm, setOutlineForm] = useState<{ open: boolean; width: string; height: string }>({
    open: false,
    width: '40',
    height: '25',
  })
  const [search, setSearch] = useState({ open: false, query: '' })
  const [routeSettings, setRouteSettings] = useState<RouteSettings>({
    mode: 'shove',
    layer: 'F.Cu',
    width: 0.25,
    viaSize: 0.6,
    viaDrill: 0.3,
    netclassWidth: true,
    allowViolations: false,
  })
  // KiCad's design rules for this board (project files beside it), re-read on focus.
  const [rulesSource, setRulesSource] = useState<BoardRulesSource | null>(null)
  const rules = useMemo(
    () => (rulesSource ? parseBoardRules(rulesSource.project, rulesSource.dru) : null),
    [rulesSource],
  )
  const [zoneForm, setZoneForm] = useState<{
    open: boolean
    kind: 'copper' | 'keepout'
    net: string
    layer: string
    keepout: RuleAreaKeepout
  }>({
    open: false,
    kind: 'copper',
    net: 'GND',
    layer: 'B.Cu',
    // KiCad's defaults for a new rule area: no tracks, vias or copper pour.
    keepout: { tracks: true, vias: true, pads: false, copperpour: true, footprints: false },
  })
  const [filling, setFilling] = useState(false)
  const canvasRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const readerRef = useRef<BoardReader | null>(null)
  readerRef.current ??= createBoardReader()
  const parsed = useMemo(
    () => (snapshot ? parse(snapshot.text, readerRef.current ?? undefined) : null),
    [snapshot?.text],
  )
  const model = parsed && 'board' in parsed ? parsed : null
  const live = useBoardLiveView(rootRef, snapshot, model?.byUuid)

  useEffect(() => {
    if (!snapshot?.path) return
    const path = snapshot.path
    let current = ''
    const load = (): void => {
      void eda
        .boardRulesSource(path)
        .then((source) => {
          const key = `${source.project ?? ''}\u0000${source.dru ?? ''}`
          if (key !== current) {
            current = key
            setRulesSource(source)
          }
        })
        .catch(() => undefined)
    }
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [eda, snapshot?.path])

  const routing = useBoardRouting({
    rules,
    board: model?.board ?? null,
    scale: view?.scale ?? 1,
    settings: routeSettings,
    edit: doc.edit,
    notify: (message) => doc.fail(new Error(message)),
  })

  const length = useBoardLength(filePath, model?.board ?? null, rules, doc.edit, (s) =>
    doc.fail(new Error(s)),
  )
  const [trackDrag, setTrackDrag] = useState<{
    uuid: string
    source: KicadBoard
    cursor: Point
  } | null>(null)
  const dragBoard = trackDrag?.source
  const dragRouter = useMemo(
    () =>
      dragBoard && rules && dragBoard === model?.board ? new PnsRouter(model.board, rules) : null,
    [dragBoard, model?.board, rules],
  )
  const draggedTrack = useMemo(
    () =>
      trackDrag && dragRouter?.dragSegment(trackDrag.uuid, trackDrag.cursor, routeSettings.mode),
    [trackDrag, dragRouter, routeSettings.mode],
  )
  const showToast = useToastStore((store) => store.show)
  const [upgrading, setUpgrading] = useState(false)
  /** Older boards: KiCad rewrites the file in the current format (undoable, saved with ⌘S). */
  const upgradeFormat = async (): Promise<void> => {
    if (!snapshot) return
    setUpgrading(true)
    try {
      doc.accept(await eda.upgradeBoardFormat(snapshot.path))
      showToast('已按 KiCad 10 格式重写，⌘Z 可撤销，⌘S 保存', 'success')
    } catch (error) {
      doc.fail(error)
    } finally {
      setUpgrading(false)
      // The button goes away with the old format: keep the keyboard (⌘Z, ⌘S) on the board.
      rootRef.current?.focus()
    }
  }

  const fillZones = async (): Promise<void> => {
    if (!snapshot) return
    setFilling(true)
    try {
      const result = await eda.fillBoardZones(snapshot.path)
      doc.accept(result.snapshot)
    } catch (error) {
      doc.fail(error)
    } finally {
      setFilling(false)
    }
  }

  /** A copper zone over the whole outline (inset 0.5 mm), filled by KiCad right away. */
  const addZone = async (): Promise<void> => {
    if (!model || !snapshot) return
    const outline = boardBounds(model.board)
    if (!outline) {
      doc.fail(new Error('先画板框，覆铜按板框范围铺'))
      return
    }
    setZoneForm({ ...zoneForm, open: false })
    const inset = 0.5
    await doc.edit([
      {
        op: 'add_zone',
        net: zoneForm.net,
        layer: zoneForm.layer,
        outline: [
          { x: outline.minX + inset, y: outline.minY + inset },
          { x: outline.maxX - inset, y: outline.minY + inset },
          { x: outline.maxX - inset, y: outline.maxY - inset },
          { x: outline.minX + inset, y: outline.maxY - inset },
        ],
      },
    ])
    await fillZones()
  }

  const shapes = useBoardShapes({
    board: model?.board ?? null,
    scale: view?.scale ?? 1,
    selection,
    zoneSettings: { net: zoneForm.net, layer: zoneForm.layer, keepout: zoneForm.keepout },
    edit: doc.edit,
    afterZone: fillZones,
    notify: (message) => doc.fail(new Error(message)),
  })
  /** Starts a drawing tool (and leaves routing). */
  const draw = (tool: ShapeTool): void => {
    length.cancel()
    setTrackDrag(null)
    if (routing.active) routing.stop()
    setZoneForm((form) => ({ ...form, open: false }))
    setOutlineForm((form) => ({ ...form, open: false }))
    setSelection([])
    shapes.start(tool)
  }
  const gaps = useMemo(() => (model ? outlineGaps(model.board) : []), [model])

  const review = useMemo(() => {
    if (!snapshot?.review || !model) return null
    const baseline = parse(snapshot.review.baselineText)
    if (!('board' in baseline)) return null
    const diff = diffBoards(
      baseline.board,
      snapshot.review.baselineText,
      model.board,
      snapshot.text,
    )
    const removed = diff.removed
      .map((uuid) => baseline.byUuid.get(uuid))
      .filter((item): item is BoardDrawnItem => !!item)
    const added = new Set(diff.added)
    const changed = [...diff.modified, ...diff.added]
      .map((uuid) => ({ uuid, added: added.has(uuid), item: model.byUuid.get(uuid) }))
      .filter(
        (entry): entry is { uuid: string; added: boolean; item: BoardDrawnItem } => !!entry.item,
      )
    return {
      origin: snapshot.review.origin,
      removed,
      changed,
      count: changed.length + removed.length,
      tracks: changed.filter((entry) => entry.added && entry.item.kind === 'track').length,
      vias: changed.filter((entry) => entry.added && entry.item.kind === 'via').length,
      unrouted:
        snapshot.review.origin === 'autorouter'
          ? new Map(model.connectivity.ratsnest.map((edge) => [edge.net, edge.from]))
          : null,
    }
  }, [snapshot?.review, snapshot?.text, model])

  // After a drag, the tracks that followed are checked against KiCad's rules; conflicts are
  // marked until the next change.
  const [drop, setDrop] = useState<{
    revision: number
    followed: Set<string>
    before: ParsedBoard['byUuid']
  } | null>(null)
  const [dropConflicts, setDropConflicts] = useState<Violation[]>([])
  const conflictRevision = useRef(0)
  useEffect(() => {
    if (!snapshot) return
    if (drop && snapshot.revision > drop.revision) setDrop(null)
    if (drop && snapshot.revision === drop.revision && model && rules) {
      // A split keeps only its first UUID. Include every new span of this
      // exact revision and the moved vias on all their copper layers.
      const changed = (uuid: string) => drop.followed.has(uuid) || !drop.before.has(uuid)
      const items: NewCopper[] = []
      for (const track of model.board.tracks)
        if (changed(track.uuid))
          items.push({
            type: 'track',
            net: track.net,
            layers: [track.layer],
            a: track.start,
            b: track.end,
            mid: track.mid,
            radius: track.width / 2,
          })
      const layers = copperLayers(model.board)
      for (const via of model.board.vias)
        if (changed(via.uuid))
          items.push({
            type: 'via',
            net: via.net,
            layers: expandViaLayers(via.layers, layers),
            a: via.at,
            b: via.at,
            radius: via.size / 2,
            drill: via.drill / 2,
          })
      const found = checkCopperBatch(model.board, rules, items)
      setDrop(null)
      setDropConflicts(found)
      conflictRevision.current = snapshot.revision
      if (found.length)
        showToast(`拖动后有 ${found.length} 处冲突：${describeViolation(found[0])}`, 'error')
      return
    }
    if (dropConflicts.length && snapshot.revision !== conflictRevision.current) setDropConflicts([])
  }, [drop, dropConflicts.length, model, rules, showToast, snapshot])

  // A dropped move stays drawn at its new place until the document service answers, so a
  // large board shows the result at once instead of after the re-read.
  const [pendingMove, setPendingMove] = useState<{
    uuids: string[]
    delta: Point
    detach: boolean
    revision: number
  } | null>(null)
  useEffect(() => {
    if (pendingMove && snapshot && snapshot.revision !== pendingMove.revision) setPendingMove(null)
  }, [pendingMove, snapshot])
  const movingNow =
    drag?.kind === 'move' && drag.moved
      ? { uuids: drag.uuids, delta: drag.delta, detach: drag.detach }
      : pendingMove?.revision === snapshot?.revision
        ? pendingMove
        : null
  // Tracks ending on the moving pads (and vias in them) follow; which ones does not depend on
  // how far, so the set stays stable for the whole drag.
  const movingKey = movingNow && !movingNow.detach ? movingNow.uuids.join(',') : ''
  const projectMove = useMemo(
    () => (model && movingKey ? prepareFootprintMove(model.board, movingKey.split(',')) : null),
    [model, movingKey],
  )
  const attached = useMemo(() => projectMove?.(0, 0) ?? { tracks: [], vias: [] }, [projectMove])
  const following = useMemo(
    () =>
      projectMove && movingNow && !movingNow.detach && attached.tracks.length + attached.vias.length
        ? projectMove(movingNow.delta.x, movingNow.delta.y)
        : null,
    [attached, projectMove, movingNow],
  )
  // Stable while dragging, so the canvas redraws only when a drag starts or ends.
  const draggingKey = movingNow
    ? [...movingNow.uuids, ...attached.tracks.map((track) => track.uuid), ...attached.vias].join(
        ',',
      )
    : ''
  const hiddenWhileDragging = useMemo(
    () => (draggingKey ? new Set(draggingKey.split(',')) : null),
    [draggingKey],
  )

  useEffect(() => {
    const element = canvasRef.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [snapshot === null])

  const fit = useCallback(() => {
    if (model && size.width > 0) setView(fitBoardView(model, size))
  }, [model, size])

  useEffect(() => {
    if (model && !view && size.width > 0) fit()
  }, [fit, model, size, view])

  const placing = live.motion?.changes.some(
    ({ item, dx, dy }) => item.kind === 'footprint' && (dx || dy),
  )
  const followingBoard =
    !placing &&
    live.follow &&
    (live.focus || live.activity?.phase === 'applied' || snapshot?.review?.origin === 'external')
  useEffect(() => {
    if (!followingBoard || !model || !size.width || !size.height) return
    const next = fitBoardView(model, size)
    setView((old) =>
      old && old.x === next.x && old.y === next.y && old.scale === next.scale ? old : next,
    )
  }, [followingBoard, model, size])

  const toBoard = useCallback(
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

  const zoomBy = useCallback(
    (factor: number, anchor?: Point) => {
      setView((current) => {
        if (!current) return current
        const scale = Math.min(400, Math.max(0.5, current.scale * factor))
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

  useEffect(() => {
    const element = canvasRef.current
    if (!element) return
    const onWheel = (event: WheelEvent): void => {
      live.setFollow(false)
      event.preventDefault()
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) >= Math.abs(event.deltaX) * 2) {
        zoomBy(
          wheelZoomFactor(event.deltaY, event.deltaMode, 1, event.ctrlKey),
          toBoard(event.clientX, event.clientY),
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
  }, [toBoard, zoomBy])

  const centerOn = useCallback(
    (point: Point, minScale = 8) => {
      if (size.width === 0) return
      setView((current) => {
        const scale = Math.max(current?.scale ?? minScale, minScale)
        return { scale, x: point.x - size.width / 2 / scale, y: point.y - size.height / 2 / scale }
      })
    },
    [size],
  )

  // ---------- actions ----------

  const footprintOf = (uuid: string): PcbFootprint | undefined =>
    model?.board.footprints.find((footprint) => footprint.uuid === uuid)
  const selectedFootprints = selection.map(footprintOf).filter((fp): fp is PcbFootprint => !!fp)

  const rotate = (): void => {
    void doc.edit(
      selectedFootprints.map((fp) => ({ op: 'rotate_footprint' as const, uuid: fp.uuid })),
    )
  }
  const flip = (): void => {
    void doc.edit(
      selectedFootprints.map((fp) => ({ op: 'flip_footprint' as const, uuid: fp.uuid })),
    )
  }
  const remove = (): void => {
    if (selection.length === 0) return
    void doc.edit([{ op: 'delete_board_items', uuids: selection }]).then(() => setSelection([]))
  }

  const runDrc = useCallback(async () => {
    if (!snapshot) return
    const request = ++drcRequest.current
    setDrc({ status: 'running' })
    setDockTab('drc')
    try {
      const result = await eda.drcBoard(snapshot.path)
      if (request !== drcRequest.current) return
      if (result.status === 'ok') {
        setDrc({
          status: 'done',
          violations: result.violations,
          unconnected: result.unconnected,
          parity: result.parity,
          revision: result.revision,
          kicadVersion: result.kicadVersion,
        })
      } else if (result.status === 'missing') setDrc({ status: 'missing', problem: result.problem })
      else setDrc({ status: 'failed', message: result.message })
    } catch (error) {
      if (request !== drcRequest.current) return
      setDrc({ status: 'failed', message: error instanceof Error ? error.message : String(error) })
    }
  }, [eda, snapshot])

  const save = useCallback(
    async (force = false) => {
      if (doc.snapshot?.externalChange && !force) {
        setComparison(doc.snapshot.revision)
        return
      }
      if (await doc.save(force)) void runDrc()
      else if (force) setComparison(null)
    },
    [doc, runDrc],
  )

  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(
    () =>
      registerKicadSurface(tabId, {
        save: async () => {
          ;(document.activeElement as HTMLElement | null)?.blur()
          await new Promise((done) => window.setTimeout(done, 0))
          await saveRef.current()
        },
        openFind: () => setSearch((current) => ({ ...current, open: true })),
      }),
    [tabId],
  )

  const updateFromSchematic = async (): Promise<void> => {
    if (!snapshot) return
    setUpdate({ running: true, summary: null })
    try {
      const result = await eda.updateBoardFromSchematic(snapshot.path)
      doc.accept(result.snapshot)
      setUpdate({ running: false, summary: result.summary })
      if (!view) fit()
    } catch (error) {
      setUpdate({ running: false, summary: null })
      doc.fail(error)
    }
  }

  const addOutline = (): void => {
    const width = Number(outlineForm.width)
    const height = Number(outlineForm.height)
    if (!(width > 0 && height > 0)) return
    setOutlineForm({ ...outlineForm, open: false })
    void doc
      .edit([{ op: 'add_board_outline', x: 100, y: 80, width, height }])
      .then(() => setView(null))
  }

  // ---------- pointer & keys ----------

  const hit = (point: Point): BoardDrawnItem | null => {
    if (!model || !view) return null
    let best: { item: BoardDrawnItem; area: number } | null = null
    const tolerance = 4 / view.scale
    // Board shapes (outline, drawings) are picked by their stroke. A click right on a stroke
    // wins over a footprint whose box merely contains the point.
    let closest: { uuid: string; distance: number } | null = null
    for (const graphic of model.board.graphics) {
      if (graphic.kind === 'text' || !visibleLayer(graphic.layer)) continue
      const distance = graphicDistance(graphic, point)
      if (distance <= tolerance + 0.05 && (!closest || distance < closest.distance))
        closest = { uuid: graphic.uuid, distance }
    }
    for (const item of model.items) {
      if (item.kind !== 'footprint' && item.kind !== 'track' && item.kind !== 'via') continue
      if (item.kind === 'footprint' && !visibleLayer(item.layer === 'B.Cu' ? 'B.Cu' : 'F.Cu'))
        continue
      const { minX, minY, maxX, maxY } = item.bounds
      if (
        point.x < minX - tolerance ||
        point.x > maxX + tolerance ||
        point.y < minY - tolerance ||
        point.y > maxY + tolerance
      )
        continue
      const area = (maxX - minX) * (maxY - minY) + (item.kind === 'footprint' ? 0 : 1e6)
      if (!best || area < best.area) best = { item, area }
    }
    if (closest) return model.byUuid.get(closest.uuid) ?? null
    if (best) return best.item
    // Zones last: click inside a zone's outline to select it (e.g. to delete it).
    for (const zone of model.board.zones) {
      if (zone.outline.length >= 3 && insidePolygon(point, zone.outline)) {
        return model.byUuid.get(zone.uuid) ?? null
      }
    }
    return null
  }

  const onPointerDown = (event: React.PointerEvent): void => {
    if (!view) return
    rootRef.current?.focus()
    if (event.button === 1 || (event.button === 0 && (live.focus || event.altKey))) {
      setDrag({ kind: 'pan', startX: event.clientX, startY: event.clientY, view })
      ;(event.target as Element).setPointerCapture?.(event.pointerId)
      return
    }
    if (live.focus || event.button !== 0) return
    if (length.drop(toBoard(event.clientX, event.clientY))) return
    if (trackDrag) {
      const drop = dragRouter?.dragSegment(
        trackDrag.uuid,
        toBoard(event.clientX, event.clientY),
        routeSettings.mode,
      )
      if (!drop) {
        doc.fail(new Error('当前拖动位置无法保持连接和间距'))
        return
      }
      void doc.edit([{ op: 'reshape_copper', ...drop.changes }])
      setTrackDrag(null)
      return
    }
    if (routing.onPointerDown(toBoard(event.clientX, event.clientY), event.detail >= 2)) return
    if (shapes.onPointerDown(toBoard(event.clientX, event.clientY), event.detail >= 2)) {
      ;(event.target as Element).setPointerCapture?.(event.pointerId)
      return
    }
    const target = hit(toBoard(event.clientX, event.clientY))
    if (!target) {
      setSelection([])
      setDrag({ kind: 'pan', startX: event.clientX, startY: event.clientY, view })
      ;(event.target as Element).setPointerCapture?.(event.pointerId)
      return
    }
    const next = event.shiftKey
      ? selection.includes(target.uuid)
        ? selection.filter((uuid) => uuid !== target.uuid)
        : [...selection, target.uuid]
      : selection.includes(target.uuid)
        ? selection
        : [target.uuid]
    setSelection(next)
    const movable = next.filter((uuid) => footprintOf(uuid))
    if (!event.shiftKey && movable.length) {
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
    if (trackDrag) {
      setTrackDrag({ ...trackDrag, cursor: toBoard(event.clientX, event.clientY) })
      return
    }
    if (length.active) {
      length.move(toBoard(event.clientX, event.clientY))
      return
    }
    routing.onPointerMove(toBoard(event.clientX, event.clientY))
    // No button held any more (released outside the window, or a synthetic move): ignore it.
    if (event.buttons === 0 && (drag || shapes.dragging)) return
    if (shapes.onPointerMove(toBoard(event.clientX, event.clientY), event.shiftKey)) return
    if (!drag || !view) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (drag.kind === 'pan') {
      live.setFollow(false)
      setView({
        ...drag.view,
        x: drag.view.x - dx / drag.view.scale,
        y: drag.view.y - dy / drag.view.scale,
      })
      return
    }
    if (!drag.moved && Math.hypot(dx, dy) < 4) return
    setDrag({ ...drag, moved: true, delta: { x: snap(dx / view.scale), y: snap(dy / view.scale) } })
  }

  const onPointerUp = (): void => {
    if (shapes.onPointerUp()) {
      setDrag(null)
      return
    }
    if (drag?.kind === 'move' && drag.moved && (drag.delta.x || drag.delta.y) && snapshot) {
      setPendingMove({
        uuids: drag.uuids,
        delta: drag.delta,
        detach: drag.detach,
        revision: snapshot.revision,
      })
      if (
        !drag.detach &&
        routeSettings.mode !== 'highlight' &&
        model &&
        rules &&
        (attached.tracks.length || attached.vias.length)
      ) {
        const board = model.board
        const moved = new Set(drag.uuids)
        const shift = (p: Point) => ({ x: p.x + drag.delta.x, y: p.y + drag.delta.y })
        const arcs = new Map(following!.tracks.filter((t) => t.mid).map((t) => [t.uuid, t]))
        const dest = {
          ...board,
          tracks: arcs.size
            ? board.tracks.map((t) => ({ ...t, ...arcs.get(t.uuid) }))
            : board.tracks,
          footprints: board.footprints.map((f) =>
            moved.has(f.uuid) ? { ...f, at: shift(f.at) } : f,
          ),
        }
        const vias = board.vias
          .filter((v) => attached.vias.includes(v.uuid))
          .map((v) => ({ uuid: v.uuid, at: shift(v.at) }))
        const result = new PnsRouter(dest, rules).followPads(
          following!.tracks,
          vias,
          routeSettings.mode,
        )
        if (result)
          void doc
            .edit([
              {
                op: 'move_footprint',
                uuids: drag.uuids,
                dx: drag.delta.x,
                dy: drag.delta.y,
              },
              { op: 'reshape_copper', ...result },
            ])
            .finally(() => setPendingMove(null))
        else {
          doc.fail(new Error('封装拖动无法保持走线间距或锁定连接，请调整位置'))
          setPendingMove(null)
        }
        setDrag(null)
        return
      }
      void doc
        .edit(
          [
            {
              op: 'move_footprint',
              uuids: drag.uuids,
              dx: drag.delta.x,
              dy: drag.delta.y,
              ...(drag.detach ? { detach: true } : {}),
            },
          ],
          (revision) => {
            if (model && !drag.detach && (attached.tracks.length || attached.vias.length))
              setDrop({
                revision,
                before: model.byUuid,
                followed: new Set([...attached.tracks.map((t) => t.uuid), ...attached.vias]),
              })
          },
        )
        .finally(() => setPendingMove(null))
    }
    setDrag(null)
  }

  function startRouting(onlyPair = false) {
    shapes.cancel()
    length.cancel()
    setTrackDrag(null)
    routing.start(onlyPair)
  }
  function startTuning() {
    shapes.cancel()
    routing.stop()
    setTrackDrag(null)
    length.start(model?.board.tracks.find((t) => selection.includes(t.uuid)))
  }
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (live.focus) return
    if ((event.target as HTMLElement).closest('input, textarea, select')) return
    const mod = event.metaKey || event.ctrlKey
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      void (event.shiftKey ? doc.redo() : doc.undo())
      return
    }
    if (mod) return
    if (length.active && event.key === 'Escape') {
      length.cancel()
      event.preventDefault()
      return
    }
    if (trackDrag && event.key === 'Escape') {
      event.preventDefault()
      setTrackDrag(null)
      return
    }
    if (routing.onKey(event.key) || shapes.onKey(event.key)) {
      event.preventDefault()
      return
    }
    switch (event.key) {
      case '6':
        startRouting(true)
        break
      case 'T':
      case 't':
        startTuning()
        break
      case 'd':
      case 'D': {
        const track = model?.board.tracks.find((t) => selection.includes(t.uuid))
        if (track && model && rules) {
          length.cancel()
          routing.stop()
          shapes.cancel()
          setTrackDrag({
            source: model.board,
            uuid: track.uuid,
            cursor: { x: (track.start.x + track.end.x) / 2, y: (track.start.y + track.end.y) / 2 },
          })
        }
        break
      }
      case 'x':
      case 'X':
        startRouting()
        break
      case 'r':
      case 'R':
        rotate()
        break
      case 'f':
      case 'F':
        flip()
        break
      case 'Delete':
      case 'Backspace':
        remove()
        break
      case 'Escape':
        setSelection([])
        setSearch({ open: false, query: '' })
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

  if (doc.loadError)
    return fallback(`Studio 无法读取这块电路板，先显示 KiCad 出图：${doc.loadError}`)
  if (!snapshot || !parsed)
    return (
      <div className="file-preview">
        <div className="file-preview-empty">打开电路板中…</div>
      </div>
    )
  if (!model)
    return fallback(
      `Studio 无法读取这块电路板，先显示 KiCad 出图：${'error' in parsed ? parsed.error : ''}`,
    )

  const { board, connectivity } = model
  const viewBox =
    view && size.width > 0
      ? `${view.x} ${view.y} ${size.width / view.scale} ${size.height / view.scale}`
      : '0 0 297 210'
  const memoryHint = boardMemoryHint(snapshot.text.length)
  const moving = hiddenWhileDragging
  const line = view ? Math.max(0.05, 1.5 / view.scale) : 0.1
  const selected = selectedFootprints.length === 1 ? selectedFootprints[0] : null
  const drcStale =
    drc.status === 'done' && (drc.revision !== snapshot.revision || snapshot.externalChange)
  const matches = search.query.trim()
    ? board.footprints.filter((fp) =>
        `${fp.reference} ${fp.value}`.toLowerCase().includes(search.query.trim().toLowerCase()),
      )
    : []

  return (
    <div
      className={live.focus ? 'sch-editor pcb-live-focus' : 'sch-editor'}
      ref={rootRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      data-testid="kicad-board-editor"
      data-revision={snapshot.revision}
    >
      <CircuitSession tabId={tabId} file={filePath} />
      <KicadToolbar
        fileName={snapshot.fileName}
        path={snapshot.path}
        dirty={snapshot.dirty}
        saving={doc.saving}
        onSave={() => void save()}
        scale={view?.scale}
        extra={
          <button
            type="button"
            className="pcb-live-enter"
            onClick={live.enter}
            disabled={
              !!drag ||
              !!trackDrag ||
              routing.active ||
              length.active ||
              shapes.dragging ||
              !!shapes.tool
            }
            data-testid="board-focus"
          >
            专注查看
          </button>
        }
        search={
          search.open ? (
            <span className="sch-search">
              <input
                autoFocus
                placeholder="位号或值"
                value={search.query}
                onChange={(event) => setSearch({ open: true, query: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && matches[0]) {
                    setSelection([matches[0].uuid])
                    centerOn(matches[0].at)
                  }
                  if (event.key === 'Escape') {
                    setSearch({ open: false, query: '' })
                    rootRef.current?.focus()
                  }
                }}
              />
              <span className="sch-search-count">
                {search.query ? (matches.length ? `${matches.length}` : '无') : ''}
              </span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setSearch({ open: true, query: '' })}
              title="搜索（⌘F）"
            >
              ⌕ 搜索
            </button>
          )
        }
      >
        <button
          type="button"
          className={routing.active ? 'on' : ''}
          onClick={() => {
            if (routing.active) routing.stop()
            else startRouting()
          }}
          title="布线（X）：从焊盘开始，V 打过孔换层"
        >
          ╱ 布线 <kbd>X</kbd>
        </button>
        <button
          type="button"
          onClick={() => void runDrc()}
          disabled={drc.status === 'running'}
          title="KiCad 在后台做设计规则检查，并核对与原理图是否一致"
        >
          {drc.status === 'running' ? '检查中…' : '✓ 检查'}
        </button>
        <button
          type="button"
          className="primary"
          disabled={panel?.kind === 'export' && panel.busy}
          onClick={() =>
            patchCircuitTab(tabId, {
              circuit: panel?.kind === 'export' ? undefined : { kind: 'export', mode: 'regular' },
            })
          }
          title="由 KiCad 在后台导出 Gerber、钻孔、BOM、坐标"
        >
          导出生产文件
        </button>
        <button
          type="button"
          onClick={() => {
            startRouting(true)
          }}
        >
          差分对 <kbd>6</kbd>
        </button>
        <button type="button" onClick={startTuning}>
          调长度 <kbd>T</kbd>
        </button>
        <button type="button" onClick={() => setAutoroute(true)}>
          自动布线…
        </button>
        <button type="button" onClick={length.toggle}>
          长度
        </button>
        <select
          className="pcb-select"
          aria-label="布线模式"
          title="布线模式"
          value={routeSettings.mode}
          onChange={(e) =>
            setRouteSettings({ ...routeSettings, mode: e.target.value as RouteSettings['mode'] })
          }
        >
          <option value="highlight">高亮冲突</option>
          <option value="walk">绕行</option>
          <option value="shove">推挤</option>
        </select>
        <select
          className="pcb-select"
          value={routeSettings.layer}
          onChange={(event) => setRouteSettings({ ...routeSettings, layer: event.target.value })}
          title="布线层"
          aria-label="布线层"
        >
          {(model?.board.layers.filter((layer) => layer.name.endsWith('.Cu')) ?? []).map(
            (layer) => (
              <option key={layer.name} value={layer.name}>
                {layer.label === layer.name ? layer.name : `${layer.label}（${layer.name}）`}
              </option>
            ),
          )}
        </select>
        <select
          className="pcb-select"
          value={routeSettings.netclassWidth ? 'netclass' : String(routeSettings.width)}
          onChange={(event) =>
            setRouteSettings(
              event.target.value === 'netclass'
                ? { ...routeSettings, netclassWidth: true }
                : { ...routeSettings, netclassWidth: false, width: Number(event.target.value) },
            )
          }
          title="线宽：默认按网络类（KiCad 规则），也可固定一个宽度"
          aria-label="线宽"
        >
          <option value="netclass">网络类线宽</option>
          {[0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.8, 1].map((width) => (
            <option key={width} value={width}>
              {width} mm
            </option>
          ))}
        </select>
        <label className="pcb-check" title="KiCad 的“允许违反 DRC”：冲突仍会标红，但允许放下">
          <input
            type="checkbox"
            disabled={routeSettings.mode !== 'highlight'}
            checked={routeSettings.mode === 'highlight' && routeSettings.allowViolations}
            onChange={(event) =>
              setRouteSettings({ ...routeSettings, allowViolations: event.target.checked })
            }
            aria-label="允许违规"
          />
          允许违规
        </label>
        <button
          type="button"
          className={zoneForm.open ? 'on' : ''}
          onClick={() => setZoneForm({ ...zoneForm, open: !zoneForm.open })}
          title="覆铜或禁布区：在板上画任意多边形，或按板框铺；填充由 KiCad 计算"
        >
          ▦ 铺铜
        </button>
        <button
          type="button"
          onClick={() => void fillZones()}
          disabled={filling}
          title="移动器件或改走线后重新填充覆铜（KiCad 计算）"
        >
          {filling ? '填充中…' : '填充覆铜'}
        </button>
        {!board.namedNets && (
          <button
            type="button"
            onClick={() => void upgradeFormat()}
            disabled={upgrading}
            data-testid="board-upgrade-format"
            title="这块板是 KiCad 9 及更早的格式。Studio 会按原格式写入，也可以让 KiCad 整体改写为 KiCad 10 格式（可撤销，保存后生效）"
          >
            {upgrading ? '升级中…' : '升级到 KiCad 10 格式'}
          </button>
        )}
        <span className="sch-sep" />
        <button
          type="button"
          onClick={rotate}
          disabled={!selectedFootprints.length}
          title="旋转 90°（R）"
        >
          ⟳ 旋转 <kbd>R</kbd>
        </button>
        <button
          type="button"
          onClick={flip}
          disabled={!selectedFootprints.length}
          title="换到另一面（F）"
        >
          ⇅ 换面 <kbd>F</kbd>
        </button>
        <button type="button" onClick={remove} disabled={!selection.length} title="删除（Delete）">
          ✕ 删除
        </button>
        <span className="sch-sep" />
        <button
          type="button"
          onClick={() => void doc.undo()}
          disabled={!snapshot.canUndo}
          title="撤销（⌘Z）"
        >
          ↶
        </button>
        <button
          type="button"
          onClick={() => void doc.redo()}
          disabled={!snapshot.canRedo}
          title="重做（⌘⇧Z）"
        >
          ↷
        </button>
        <span className="sch-sep" />
        <button
          type="button"
          onClick={() => void updateFromSchematic()}
          disabled={update.running}
          title="按原理图添加封装、更新值和网络（需先保存原理图）"
        >
          {update.running ? '更新中…' : '⇣ 从原理图更新'}
        </button>
        <button
          type="button"
          className={outlineForm.open ? 'on' : ''}
          onClick={() => setOutlineForm({ ...outlineForm, open: !outlineForm.open })}
          title="画矩形板框（Edge.Cuts）"
        >
          ▭ 板框
        </button>
      </KicadToolbar>

      {outlineForm.open && (
        <form
          className="sch-banner warn"
          onSubmit={(event) => {
            event.preventDefault()
            addOutline()
          }}
        >
          板框尺寸
          <input
            className="pcb-input"
            value={outlineForm.width}
            onChange={(event) => setOutlineForm({ ...outlineForm, width: event.target.value })}
            aria-label="板宽"
          />{' '}
          ×
          <input
            className="pcb-input"
            value={outlineForm.height}
            onChange={(event) => setOutlineForm({ ...outlineForm, height: event.target.value })}
            aria-label="板高"
          />{' '}
          mm
          <button type="submit">添加板框</button>
          <span className="sch-sep" />
          在板上画
          <button type="button" onClick={() => draw('rect')} data-testid="draw-rect">
            矩形
          </button>
          <button type="button" onClick={() => draw('circle')} data-testid="draw-circle">
            圆
          </button>
          <button type="button" onClick={() => draw('polygon')} data-testid="draw-polygon">
            多边形
          </button>
          <button type="button" onClick={() => draw('arc')} data-testid="draw-arc">
            圆弧
          </button>
          <button type="button" onClick={() => setOutlineForm({ ...outlineForm, open: false })}>
            取消
          </button>
        </form>
      )}
      {zoneForm.open && (
        <form
          className="sch-banner warn"
          data-testid="zone-form"
          onSubmit={(event) => {
            event.preventDefault()
            void addZone()
          }}
        >
          <select
            className="pcb-select"
            value={zoneForm.kind}
            onChange={(event) =>
              setZoneForm({ ...zoneForm, kind: event.target.value as 'copper' | 'keepout' })
            }
            aria-label="区域类型"
          >
            <option value="copper">覆铜</option>
            <option value="keepout">禁布区</option>
          </select>
          {zoneForm.kind === 'copper' ? '网络' : ''}
          <select
            className="pcb-select"
            hidden={zoneForm.kind !== 'copper'}
            value={zoneForm.net}
            onChange={(event) => setZoneForm({ ...zoneForm, net: event.target.value })}
            aria-label="铺铜网络"
          >
            {(model?.board.nets ?? []).map((net) => (
              <option key={net} value={net}>
                {net}
              </option>
            ))}
          </select>
          层
          <select
            className="pcb-select"
            value={zoneForm.layer}
            onChange={(event) => setZoneForm({ ...zoneForm, layer: event.target.value })}
            aria-label="铺铜层"
          >
            {(model?.board.layers.filter((layer) => layer.name.endsWith('.Cu')) ?? []).map(
              (layer) => (
                <option key={layer.name} value={layer.name}>
                  {layer.name}
                </option>
              ),
            )}
          </select>
          {zoneForm.kind === 'keepout' &&
            (
              [
                ['tracks', '禁走线'],
                ['vias', '禁过孔'],
                ['copperpour', '禁铺铜'],
                ['pads', '禁焊盘'],
                ['footprints', '禁封装'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="pcb-check">
                <input
                  type="checkbox"
                  checked={zoneForm.keepout[key]}
                  onChange={(event) =>
                    setZoneForm({
                      ...zoneForm,
                      keepout: { ...zoneForm.keepout, [key]: event.target.checked },
                    })
                  }
                />
                {label}
              </label>
            ))}
          <button
            type="button"
            data-testid="draw-zone"
            onClick={() => draw(zoneForm.kind === 'copper' ? 'zone' : 'keepout')}
          >
            在板上画
          </button>
          {zoneForm.kind === 'copper' && <button type="submit">按板框铺并填充</button>}
          <button type="button" onClick={() => setZoneForm({ ...zoneForm, open: false })}>
            取消
          </button>
        </form>
      )}
      {update.summary && (
        <div className="sch-banner warn" data-testid="board-update-summary">
          从原理图更新：新增 {update.summary.added.length ? update.summary.added.join('、') : '0'} ·
          更新 {update.summary.updated.length} 个封装 · 网络变化 {update.summary.netChanges}
          {update.summary.issues.length > 0 && (
            <span>· 需要处理：{update.summary.issues.join('；')}</span>
          )}
          <button type="button" onClick={() => setUpdate({ running: false, summary: null })}>
            关闭
          </button>
        </div>
      )}
      {snapshot.externalChange && (
        <div className="sch-banner warn">
          <span>
            {snapshot.diskUnavailable ? '磁盘文件暂时不可读' : '磁盘文件已变化'}，草稿 v
            {snapshot.revision} 已保留。
            {snapshot.review ? '还有待审阅的修改，请先保留或撤销再覆盖。' : ''}
          </span>
          {comparison !== snapshot.revision ? (
            <button type="button" onClick={() => setComparison(snapshot.revision)}>
              比较版本
            </button>
          ) : (
            <>
              <span>
                {snapshot.diskChanges} · 当前画布 {model.board.footprints.length} 个封装、
                {model.board.tracks.length} 段走线、{model.board.vias.length} 个过孔
              </span>
              <button
                type="button"
                disabled={doc.saving || snapshot.diskUnavailable}
                onClick={() => {
                  if (
                    window.confirm(
                      '载入磁盘版本将替换当前草稿' +
                        (snapshot.review ? '和未审阅的修改' : '') +
                        '。确定载入？',
                    )
                  )
                    void doc.reload()
                }}
              >
                载入磁盘版本
              </button>
              <button
                type="button"
                disabled={!!snapshot.review || doc.saving || snapshot.diskUnavailable}
                onClick={() => {
                  if (window.confirm('用当前草稿覆盖磁盘上的外部修改？此操作将写入文件。'))
                    void save(true)
                }}
              >
                用草稿覆盖
              </button>
              <button type="button" onClick={() => setComparison(null)}>
                取消
              </button>
            </>
          )}
        </div>
      )}
      {doc.banner?.kind === 'invalid' && (
        <div className="sch-banner error">
          {doc.banner.message}
          <button type="button" onClick={() => doc.setBanner(null)}>
            关闭
          </button>
        </div>
      )}

      <div className="sch-body pcb-editor-body">
        <div
          className={`sch-canvas pcb-canvas${drag?.kind === 'pan' ? ' panning' : ''}`}
          ref={canvasRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => setDrag(null)}
        >
          <BoardCanvas
            revision={snapshot.revision}
            items={model.items}
            visible={visibleLayer}
            view={view}
            width={size.width}
            height={size.height}
            hidden={hiddenWhileDragging ?? live.motion?.hidden ?? null}
          />
          <svg
            className="pcb-overlay"
            viewBox={viewBox}
            preserveAspectRatio="xMinYMin meet"
            width="100%"
            height="100%"
            fontFamily="'Helvetica Neue', Arial, sans-serif"
          >
            {ratsnestOn &&
              !placing &&
              connectivity.ratsnest.map((entry, index) => (
                <line
                  key={index}
                  x1={entry.from.x}
                  y1={entry.from.y}
                  x2={entry.to.x}
                  y2={entry.to.y}
                  stroke={PCB_COLORS.ratsnest}
                  strokeWidth={line * 0.6}
                  opacity={0.75}
                  pointerEvents="none"
                />
              ))}
            {live.motion && !hiddenWhileDragging && (
              <BoardLiveDelta
                key={snapshot.revision}
                changes={live.motion.changes}
                visible={visibleLayer}
              />
            )}
            {!live.focus &&
              review?.removed.map((item) => (
                <BoardItemView
                  key={`removed-${item.uuid}`}
                  item={item}
                  visible={() => true}
                  color="#dc2626"
                />
              ))}
            {!live.focus &&
              review?.changed.map(({ uuid, added, item }) => (
                <rect
                  key={`review-${uuid}`}
                  x={item.bounds.minX - 0.3}
                  y={item.bounds.minY - 0.3}
                  width={item.bounds.maxX - item.bounds.minX + 0.6}
                  height={item.bounds.maxY - item.bounds.minY + 0.6}
                  fill={added ? 'rgba(74,222,128,0.12)' : 'rgba(245,158,11,0.12)'}
                  stroke={added ? '#16a34a' : '#f59e0b'}
                  strokeWidth={line * 0.8}
                  pointerEvents="none"
                />
              ))}
            {selection.map((uuid) => {
              const item = model.byUuid.get(uuid)
              if (!item) return null
              return (
                <rect
                  key={`sel-${uuid}`}
                  x={item.bounds.minX - 0.2}
                  y={item.bounds.minY - 0.2}
                  width={item.bounds.maxX - item.bounds.minX + 0.4}
                  height={item.bounds.maxY - item.bounds.minY + 0.4}
                  fill="rgba(56,189,248,0.12)"
                  stroke="#38bdf8"
                  strokeWidth={line * 0.8}
                  strokeDasharray={`${line * 3} ${line * 2}`}
                  pointerEvents="none"
                />
              )
            })}
            {following?.tracks.map((track) => {
              const original = model.board.tracks.find((candidate) => candidate.uuid === track.uuid)
              if (!original || !visibleLayer(original.layer)) return null
              return (
                <polyline
                  key={`follow-${track.uuid}`}
                  fill="none"
                  points={[track.start, ...track.joints, track.end]
                    .map((p) => p.x + ',' + p.y)
                    .join(' ')}
                  stroke={layerColor(original.layer)}
                  strokeWidth={original.width}
                  strokeLinecap="round"
                  opacity={0.9}
                  pointerEvents="none"
                />
              )
            })}
            {dropConflicts.map((violation, index) => (
              <circle
                key={`drop-conflict-${index}`}
                data-testid="drop-conflict"
                cx={violation.at.x}
                cy={violation.at.y}
                r={Math.max(0.3, line * 4)}
                fill="none"
                stroke="#ff4d4f"
                strokeWidth={line * 1.2}
                pointerEvents="none"
              />
            ))}
            {moving &&
              movingNow &&
              model.items
                .filter(
                  (item) =>
                    moving.has(item.uuid) &&
                    !following?.tracks.some((track) => track.uuid === item.uuid),
                )
                .map((item) => (
                  <BoardItemView
                    key={`drag-${item.uuid}`}
                    item={item}
                    visible={visibleLayer}
                    offset={movingNow.delta}
                  />
                ))}
            {draggedTrack?.changes.tracks.map((t) => (
              <polyline
                data-testid="track-drag-preview"
                key={t.uuid}
                points={t.points.map((p) => p.x + ',' + p.y).join(' ')}
                fill="none"
                stroke="#f2be4a"
                strokeWidth={board.tracks.find((o) => o.uuid === t.uuid)?.width ?? 0.25}
              />
            ))}
            {routing.overlay}
            {length.overlay}
            {shapes.overlay}
            {gaps.map((point, index) => (
              <circle
                key={`gap-${index}`}
                cx={point.x}
                cy={point.y}
                r={Math.max(0.4, line * 4)}
                fill="none"
                stroke="#f87171"
                strokeWidth={line * 1.2}
                pointerEvents="none"
              />
            ))}
            {drc.status === 'done' &&
              !drcStale &&
              [...drc.violations, ...drc.unconnected].flatMap((violation, index) =>
                violation.items
                  .slice(0, 1)
                  .map((item) => (
                    <path
                      key={`drc-${index}`}
                      d={`M${item.x - 0.4} ${item.y - 0.4}L${item.x + 0.4} ${item.y + 0.4}M${item.x - 0.4} ${item.y + 0.4}L${item.x + 0.4} ${item.y - 0.4}`}
                      stroke={violation.severity === 'error' ? '#f87171' : '#e879f9'}
                      strokeWidth={Math.min(0.2, line)}
                      pointerEvents="none"
                    />
                  )),
              )}
          </svg>
          {review && (
            <div
              className={
                review.origin === 'autorouter' ? 'sch-review-bar pcb-auto-review' : 'sch-review-bar'
              }
            >
              <b>
                {review.origin === 'agent'
                  ? `Agent 改了 ${review.count} 处`
                  : review.origin === 'autorouter'
                    ? `自动布线：新增 ${review.tracks} 段走线、${review.vias} 个过孔 · 全板未布通 ${review.unrouted?.size ?? 0} 网`
                    : `待审阅的改动：${review.count} 处`}
              </b>
              {!!review.unrouted?.size && (
                <button
                  type="button"
                  onClick={() => {
                    setAutoroute(true)
                    setShowUnrouted(true)
                  }}
                >
                  查看未布通
                </button>
              )}
              {snapshot.dirty && <span className="muted">· 未保存</span>}
              <button type="button" onClick={() => void doc.review('accept')}>
                全部保留
              </button>
              {snapshot.mixedReview ? (
                <button type="button" disabled={!snapshot.canUndo} onClick={() => void doc.undo()}>
                  含手动修改，逐步撤销
                </button>
              ) : (
                <button type="button" onClick={() => void doc.review('revert')}>
                  全部撤销
                </button>
              )}
            </div>
          )}
          {trackDrag && (
            <div className="pcb-route-hint">
              {draggedTrack
                ? '拖动走线 · 点击落位 · Esc 取消'
                : '当前不可落位 · 移动鼠标或按 Esc 取消'}
            </div>
          )}
          {(length.hint ?? shapes.hint ?? routing.hint) && (
            <div className="sch-tool-hint" data-testid="board-tool-hint">
              {length.hint ?? shapes.hint ?? routing.hint}
            </div>
          )}
          {!routing.hint && !shapes.hint && !boardBounds(board) && (
            <div className="sch-tool-hint">还没有板框：点工具栏“板框”画一个矩形板框</div>
          )}
        </div>

        {autoroute && snapshot && (
          <BoardAutorouteDialog
            key={filePath}
            board={board}
            path={filePath}
            revision={snapshot.revision}
            review={!!snapshot.review}
            selection={selection}
            unrouted={review?.unrouted}
            showUnrouted={showUnrouted}
            locate={(point) => {
              centerOn(point)
              setRatsnestOn(true)
              setAutoroute(false)
              setShowUnrouted(false)
            }}
            close={() => {
              setAutoroute(false)
              setShowUnrouted(false)
            }}
          />
        )}
        {panel?.kind === 'export' ? (
          <ExportPanel
            tabId={tabId}
            board={snapshot.path}
            panel={panel}
            dirty={snapshot.dirty || snapshot.externalChange}
          />
        ) : (
          <aside className="sch-inspector">
            {length.panel((at, net) => {
              centerOn(at)
              const track = model?.board.tracks.find((t) => t.net === net)
              if (track) setSelection([track.uuid])
            })}
            {selected ? (
              <>
                <h4>
                  <span>{selected.reference}</span>
                  <span className="muted">{selected.layer === 'B.Cu' ? '底面' : '顶面'}</span>
                </h4>
                <BoardField
                  label="位号"
                  value={selected.reference}
                  onCommit={(value) =>
                    void doc.edit([
                      { op: 'set_footprint_field', uuid: selected.uuid, field: 'Reference', value },
                    ])
                  }
                />
                <BoardField
                  label="值"
                  value={selected.value}
                  onCommit={(value) =>
                    void doc.edit([
                      { op: 'set_footprint_field', uuid: selected.uuid, field: 'Value', value },
                    ])
                  }
                />
                <div className="sch-field">
                  <label>封装</label>
                  <div className="mono">{selected.libId}</div>
                </div>
                <div className="sch-field">
                  <label>位置 / 角度</label>
                  <div className="mono">
                    {selected.at.x.toFixed(2)}, {selected.at.y.toFixed(2)} mm · {selected.angle}°
                  </div>
                </div>
                <div className="sch-field">
                  <label>焊盘 → 网络</label>
                  <table className="sch-pins">
                    <tbody>
                      {selected.pads
                        .filter((pad) => pad.number)
                        .map((pad, index) => (
                          <tr key={`${pad.number}-${index}`}>
                            <td className="mono">{pad.number}</td>
                            <td className="mono">{pad.net || '—'}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div className="sch-empty">
                点封装查看和修改；拖动摆放（0.1 mm 格点），R 旋转，F 换面。X 布线（从焊盘开始，V
                打过孔换层）。白色细线是还没连上的飞线。
                <br />
                绘制和编辑都在 Studio 中完成，KiCad 只在后台做检查、导出和保存校验。
              </div>
            )}
            <div className="sch-field">
              <label>图层</label>
              <BoardLayers board={board} layers={layers} />
              <label className="pcb-layer">
                <input
                  type="checkbox"
                  checked={ratsnestOn}
                  onChange={(event) => setRatsnestOn(event.target.checked)}
                />
                <i style={{ background: PCB_COLORS.ratsnest }} />
                飞线（{connectivity.ratsnest.length}）
              </label>
            </div>
            {rules && <RulesPanel rules={rules} source={rulesSource} />}
          </aside>
        )}
      </div>

      {live.bar}
      <div className="sch-dock">
        <div className="sch-dock-head">
          <button
            type="button"
            className={dockTab === 'drc' ? 'on' : ''}
            onClick={() => setDockTab('drc')}
          >
            检查（DRC）
            {drc.status === 'done'
              ? ` ${drc.violations.filter((item) => item.severity === 'error').length} 错误 · ${drc.unconnected.length} 未连接${drc.parity ? ` · ${drc.parity.length} 与原理图不一致` : ''}`
              : ''}
          </button>
          <span className="sch-spacer" />
          {drc.status === 'done' && (
            <span className="muted">
              KiCad {drc.kicadVersion}
              {drcStale ? ' · 结果已过期，请重新检查' : ''}
            </span>
          )}
        </div>
        <div className="sch-dock-body">
          {drc.status === 'idle' && (
            <div className="sch-empty">
              保存后会自动检查；也可以
              <button type="button" className="link" onClick={() => void runDrc()}>
                现在检查
              </button>
              （包含未保存的修改）。
            </div>
          )}
          {drc.status === 'running' && <div className="sch-empty">KiCad 正在后台检查…</div>}
          {drc.status === 'missing' && (
            <div className="sch-empty">
              <p>设计规则检查由 KiCad 在后台完成。没装 KiCad 时，查看、摆放和保存都能用。</p>
              <ExternalToolCard toolId="kicad" onReady={() => void runDrc()} />
            </div>
          )}
          {drc.status === 'failed' && (
            <div className="sch-empty error">检查失败：{drc.message}</div>
          )}
          {drc.status === 'done' &&
            [
              ...(drc.parity ?? []).map((item) => ({ item, group: '与原理图不一致' })),
              ...drc.violations.map((item) => ({ item, group: '规则' })),
              ...drc.unconnected.map((item) => ({ item, group: '未连接' })),
            ].map(({ item, group }, index) => (
              <button
                type="button"
                key={index}
                className="sch-row"
                disabled={drcStale}
                onClick={() => {
                  const at = item.items[0]
                  if (!at) return
                  if (at.uuid && model.byUuid.has(at.uuid)) setSelection([at.uuid])
                  centerOn({ x: at.x, y: at.y })
                }}
              >
                <span className={`sch-sev ${item.severity}`}>
                  {item.severity === 'error' ? '●' : '▲'}
                </span>
                <span className="muted">{group}</span>
                <span className="grow">{item.description}</span>
                <span className="muted">
                  {item.items.map((entry) => entry.description).join('；')}
                </span>
              </button>
            ))}
          {drc.status === 'done' &&
            !drcStale &&
            !drc.violations.length &&
            !drc.unconnected.length &&
            !(drc.parity ?? []).length && (
              <div className="sch-empty">没有错误、未连接或与原理图不一致的地方。</div>
            )}
        </div>
      </div>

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
          {board.footprints.length} 个封装 · {board.tracks.length} 段走线 ·{' '}
          {connectivity.ratsnest.length} 条飞线
        </span>
        {gaps.length > 0 && (
          <span
            className="pcb-memory-hint"
            data-testid="outline-gaps"
            title="板框（Edge.Cuts）的线段首尾没有接上，KiCad 无法据此生成板子形状；红圈标出断点"
          >
            板框未闭合：{gaps.length} 个断点
          </span>
        )}
        {memoryHint && (
          <span
            className="pcb-memory-hint"
            title={memoryHint.detail}
            data-testid="board-memory-hint"
          >
            {memoryHint.label}
          </span>
        )}
        <span className="sch-spacer" />
        <span>拖动空白处平移 · 滚轮缩放 · 0 适应</span>
      </div>
    </div>
  )
}

/** Files at least this large get the memory hint in the status bar. */
const MEMORY_HINT_BYTES = 20e6
/**
 * Parsed tree size per copy as a multiple of the file size, measured on KiCad's 85 MB jetson
 * demo board (about 1.8 GB of heap). The view keeps one copy; the document service keeps
 * another from the first edit on.
 */
const TREE_BYTES_PER_FILE_BYTE = 21

/** Decimal units, as Finder shows file sizes. */
function formatBytes(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`
}

/** Status-bar note for very large boards: how much memory Studio keeps for this file. */
function boardMemoryHint(fileBytes: number): { label: string; detail: string } | null {
  if (fileBytes < MEMORY_HINT_BYTES) return null
  const copy = fileBytes * TREE_BYTES_PER_FILE_BYTE
  const heap = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory
    ?.usedJSHeapSize
  return {
    label: `大文件 ${formatBytes(fileBytes)} · 约占内存 ${formatBytes(copy)}，编辑后约 ${formatBytes(copy * 2)}`,
    detail: [
      `这块板的文件有 ${formatBytes(fileBytes)}。`,
      `界面为显示和交互保留一份解析结果，约 ${formatBytes(copy)}；`,
      `开始编辑后，后台文档服务再保留一份，合计约 ${formatBytes(copy * 2)}。`,
      '关闭这个标签页后两份都会释放。',
      heap ? `界面当前 JS 内存：${formatBytes(heap)}。` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

/** KiCad's design rules for this board, as routing uses them (P2). */
function RulesPanel({
  rules,
  source,
}: {
  rules: BoardRules
  source: BoardRulesSource | null
}): React.ReactElement {
  const mm = (value: number): string => `${Math.round(value * 1000) / 1000}`
  return (
    <div className="sch-field pcb-rules" data-testid="board-rules">
      <label>
        设计规则<span>{source?.project ? '来自 KiCad 工程' : 'KiCad 默认值（没有工程文件）'}</span>
      </label>
      <table>
        <tbody>
          <tr>
            <td>最小间距</td>
            <td>{mm(rules.board.clearance)} mm</td>
          </tr>
          <tr>
            <td>最小线宽</td>
            <td>{mm(rules.board.trackWidth)} mm</td>
          </tr>
          <tr>
            <td>铜到板边</td>
            <td>{mm(rules.board.copperEdgeClearance)} mm</td>
          </tr>
          <tr>
            <td>铜到孔</td>
            <td>{mm(rules.board.holeClearance)} mm</td>
          </tr>
        </tbody>
      </table>
      <label>网络类（间距 / 线宽 / 过孔）</label>
      <table>
        <tbody>
          {rules.classes.map((item) => (
            <tr key={item.name}>
              <td>{item.name}</td>
              <td>
                {mm(item.clearance)} / {mm(item.trackWidth)} / {mm(item.viaDiameter)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {(rules.custom.length > 0 || rules.unsupported.length > 0) && (
        <>
          <label>
            自定义规则（.kicad_dru）<span>实时检查 {rules.custom.length} 条</span>
          </label>
          {rules.unsupported.map((line) => (
            <div key={line} className="pcb-rules-skip" title="保存后由 KiCad 的 DRC 检查">
              {line}
            </div>
          ))}
        </>
      )}
    </div>
  )
}

function BoardField({
  label,
  value,
  onCommit,
}: {
  label: string
  value: string
  onCommit: (value: string) => void
}): React.ReactElement {
  const [draft, setDraft] = useState(value)
  const committed = useRef(false)
  useEffect(() => {
    setDraft(value)
    committed.current = false
  }, [value])
  const commit = (): void => {
    if (draft === value || committed.current) return
    committed.current = true
    onCommit(draft)
  }
  return (
    <div className="sch-field">
      <label>{label}</label>
      <input
        className={draft !== value ? 'changed' : ''}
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
