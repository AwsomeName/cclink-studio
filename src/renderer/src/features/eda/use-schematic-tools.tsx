/**
 * Drawing tools of the schematic editor (ADR 0054, MVP-2): place a library part, draw wires,
 * add net labels and no-connect flags. Every result is one edit operation sent to the document
 * service; the tool itself only keeps the in-progress preview.
 */
import { useCallback, useMemo, useState } from 'react'
import type { KicadRequestOp } from '@shared/ipc/eda'
import type { computeConnectivity } from '@shared/eda/kicad-connectivity'
import { onSegment } from '@shared/eda/kicad-geometry'
import { parseKicadSchematic, type KicadSchematic, type Point } from '@shared/eda/kicad-schematic'
import { blankSchematic } from '@shared/eda/kicad-schematic-create'
import { applySchematicEdits } from '@shared/eda/kicad-schematic-edit'
import { renderSchematic, type DrawnItem } from '@shared/eda/kicad-schematic-render'
import { DrawnItemView } from './SchematicPrimitives'

export type ToolMode =
  | 'sheet'
  | 'select'
  | 'place'
  | 'bus'
  | 'bus_entry'
  | 'hierarchical_label'
  | 'wire'
  | 'label'
  | 'no_connect'

const GRID = 1.27
const snapToGrid = (value: number): number =>
  Math.round(Math.round(value / GRID) * GRID * 10000) / 10000

export interface PendingPart {
  libId: string
  /** Library definition (for the preview only; the edit sends the libId). */
  text: string
  angle: number
  mirror: 'x' | 'y' | null
}

interface ToolModel {
  schematic: KicadSchematic
  connectivity: ReturnType<typeof computeConnectivity>
}

/** The part drawn at the origin, as the ghost that follows the pointer. */
export function partPreview(part: PendingPart): { items: DrawnItem[]; reference: string } | null {
  try {
    const text = applySchematicEdits(blankSchematic('00000000-0000-0000-0000-000000000000'), [
      {
        op: 'place_symbol',
        libId: part.libId,
        symbolText: part.text,
        at: { x: 0, y: 0 },
        angle: part.angle,
        mirror: part.mirror,
        uuid: 'preview',
      },
    ])
    const schematic = parseKicadSchematic(text)
    return { items: renderSchematic(schematic), reference: schematic.symbols[0]?.reference ?? '' }
  } catch {
    return null
  }
}

export function useSchematicTools({
  model,
  scale,
  runEdit,
}: {
  model: ToolModel | null
  scale: number
  runEdit: (ops: KicadRequestOp[]) => Promise<void>
}) {
  const [mode, setModeState] = useState<ToolMode>('select')
  const [cursor, setCursor] = useState<Point | null>(null)
  const [part, setPart] = useState<PendingPart | null>(null)
  const [wire, setWire] = useState<Point[]>([])
  const [labelAt, setLabelAt] = useState<Point | null>(null)

  const drawingLine = mode === 'wire' || mode === 'bus'
  const [entryDirection, setEntryDirection] = useState<Point>({ x: 1.27, y: 1.27 })

  /** Pin ends, wire ends, labels and junctions: where a click should land exactly. */
  const anchors = useMemo(() => {
    if (!model) return [] as Point[]
    const points: Point[] = mode === 'bus' ? [] : model.connectivity.pins.map((pin) => pin.at)
    for (const sheet of model.schematic.sheets) for (const pin of sheet.pins) points.push(pin.at)
    for (const entry of model.schematic.busEntries) points.push(entry.at, entry.end)
    for (const item of model.schematic.wires) {
      if (!drawingLine || item.kind === mode)
        points.push(item.points[0], item.points[item.points.length - 1])
    }
    for (const label of model.schematic.labels) points.push(label.at)
    for (const junction of model.schematic.junctions) points.push(junction.at)
    return points
  }, [drawingLine, mode, model])

  const snapPoint = useCallback(
    (point: Point): Point => {
      // A magnet must not jump across an adjacent grid point at low zoom.
      const reach = Math.min(8 / Math.max(scale, 0.1), GRID * 0.7)
      let best: Point | null = null
      let distance = reach
      for (const anchor of anchors) {
        const d = Math.hypot(anchor.x - point.x, anchor.y - point.y)
        if (d < distance) {
          distance = d
          best = anchor
        }
      }
      return best ?? { x: snapToGrid(point.x), y: snapToGrid(point.y) }
    },
    [anchors, scale],
  )

  const isConnection = useCallback(
    (point: Point): boolean => {
      if (anchors.some((anchor) => anchor.x === point.x && anchor.y === point.y)) return true
      return (model?.schematic.wires ?? []).some(
        (item) =>
          (!drawingLine || item.kind === mode) &&
          item.points.slice(1).some((end, index) => onSegment(point, item.points[index], end)),
      )
    },
    [anchors, drawingLine, mode, model],
  )

  const setMode = useCallback((next: ToolMode) => {
    setModeState(next)
    setWire([])
    setLabelAt(null)
    if (next !== 'place') setPart(null)
  }, [])

  const startPlacing = useCallback((libId: string, text: string) => {
    setPart({ libId, text, angle: 0, mirror: null })
    setWire([])
    setLabelAt(null)
    setModeState('place')
  }, [])

  const preview = useMemo(() => (part ? partPreview(part) : null), [part])

  /** L-shaped route (horizontal first) from the last fixed point to `to`. */
  const route = (from: Point, to: Point): Point[] => {
    if (from.x === to.x || from.y === to.y) return [to]
    return [{ x: to.x, y: from.y }, to]
  }

  const finishWire = useCallback(
    async (points: Point[]) => {
      setWire([])
      const cleaned = points.filter(
        (point, index) =>
          index === 0 || point.x !== points[index - 1].x || point.y !== points[index - 1].y,
      )
      if (cleaned.length >= 2)
        await runEdit([{ op: 'add_wire', kind: mode === 'bus' ? 'bus' : 'wire', points: cleaned }])
    },
    [mode, runEdit],
  )

  /** Returns true when the click was used by a tool. */
  const onPointerDown = useCallback(
    (raw: Point, double = false): boolean => {
      if (mode === 'select') return false
      const point = snapPoint(raw)
      if (mode === 'place' && part) {
        void runEdit([
          {
            op: 'place_symbol',
            libId: part.libId,
            at: point,
            angle: part.angle,
            mirror: part.mirror,
          },
        ])
        return true
      }
      if (mode === 'bus_entry') {
        void runEdit([{ op: 'add_bus_entry', at: point, size: entryDirection }])
        return true
      }
      if (drawingLine) {
        if (wire.length === 0) {
          setWire([point])
          return true
        }
        const next = [...wire, ...route(wire[wire.length - 1], point)]
        // Ending on a pin, a wire end or another wire completes the wire, as in KiCad.
        if (double || isConnection(point)) void finishWire(next)
        else setWire(next)
        return true
      }
      if (mode === 'label' || mode === 'hierarchical_label') {
        setLabelAt(point)
        return true
      }
      if (mode === 'no_connect') {
        void runEdit([{ op: 'add_no_connect', at: point }])
        return true
      }
      return false
    },
    [drawingLine, entryDirection, finishWire, isConnection, mode, part, runEdit, snapPoint, wire],
  )

  const onPointerMove = useCallback(
    (raw: Point) => {
      if (mode !== 'select') setCursor(snapPoint(raw))
    },
    [mode, snapPoint],
  )

  /** Keys the active tool handles; returns true when used. */
  const onKey = useCallback(
    (key: string): boolean => {
      if (mode === 'bus_entry' && key.toLowerCase() === 'r') {
        setEntryDirection(({ x, y }) => ({ x: -y, y: x }))
        return true
      }
      if (key === 'Escape') {
        if (drawingLine && wire.length >= 2) void finishWire(wire)
        else if (mode !== 'select') setMode('select')
        else return false
        return true
      }
      if (drawingLine && key === 'Enter' && wire.length >= 2) {
        void finishWire(wire)
        return true
      }
      if (drawingLine && key === 'Backspace' && wire.length > 0) {
        setWire(wire.slice(0, -1))
        return true
      }
      if (mode === 'place' && part) {
        if (key === 'r' || key === 'R') {
          setPart({ ...part, angle: (part.angle + 90) % 360 })
          return true
        }
        if (key === 'x' || key === 'X' || key === 'y' || key === 'Y') {
          const axis = key.toLowerCase() as 'x' | 'y'
          setPart({ ...part, mirror: part.mirror === axis ? null : axis })
          return true
        }
      }
      return false
    },
    [drawingLine, finishWire, mode, part, setMode, wire],
  )

  const submitLabel = useCallback(
    async (text: string, global: boolean) => {
      const at = labelAt
      setLabelAt(null)
      if (!at || !text.trim()) return
      await runEdit([
        {
          op: 'add_label',
          text: text.trim(),
          at,
          kind: mode === 'hierarchical_label' ? mode : global ? 'global_label' : 'label',
        },
      ])
    },
    [labelAt, mode, runEdit],
  )

  const width = Math.max(0.15, 1.5 / Math.max(scale, 0.1))
  const overlay = (
    <g pointerEvents="none">
      {mode === 'place' && preview && cursor && (
        <g opacity={0.6}>
          {preview.items.map((item) => (
            <DrawnItemView key={item.uuid} item={item} offset={cursor} />
          ))}
        </g>
      )}
      {mode === 'bus_entry' && cursor && (
        <line
          x1={cursor.x}
          y1={cursor.y}
          x2={cursor.x + entryDirection.x}
          y2={cursor.y + entryDirection.y}
          stroke="#000084"
          strokeWidth={width}
        />
      )}
      {drawingLine && wire.length > 0 && (
        <polyline
          points={[...wire, ...(cursor ? route(wire[wire.length - 1], cursor) : [])]
            .map((point) => `${point.x},${point.y}`)
            .join(' ')}
          fill="none"
          stroke={mode === 'bus' ? '#000084' : '#009600'}
          strokeWidth={width}
          strokeDasharray={`${width * 3} ${width * 2}`}
        />
      )}
      {mode !== 'select' && cursor && (
        <g stroke="#0284c7" strokeWidth={width * 0.6}>
          <line x1={cursor.x - 1} y1={cursor.y} x2={cursor.x + 1} y2={cursor.y} />
          <line x1={cursor.x} y1={cursor.y - 1} x2={cursor.x} y2={cursor.y + 1} />
          {isConnection(cursor) && (
            <circle cx={cursor.x} cy={cursor.y} r={0.7} fill="none" stroke="#16a34a" />
          )}
        </g>
      )}
      {labelAt && <circle cx={labelAt.x} cy={labelAt.y} r={0.5} fill="#0284c7" />}
    </g>
  )

  const hint =
    mode === 'place'
      ? `放置 ${part?.libId ?? ''}：点击放下（可连续放置）· R 旋转 · X/Y 镜像 · Esc 结束`
      : mode === 'bus_entry'
        ? '总线入口 · 点击放置 · R 旋转 · Esc 结束'
        : mode === 'hierarchical_label'
          ? '层级标签 · 点击引脚或导线输入名称'
          : mode === 'bus'
            ? '总线 · 点击拐点 · 双击或 Enter 结束'
            : mode === 'wire'
              ? wire.length === 0
                ? '连线：点击起点（会吸附到引脚端点）'
                : '点击拐点；点在引脚或导线上、双击或 Enter 结束 · Backspace 退回 · Esc 结束'
              : mode === 'label'
                ? '标签：点击导线上的位置，输入网络名'
                : mode === 'no_connect'
                  ? '不连接：点击不用的引脚端点 · Esc 结束'
                  : null

  return {
    mode,
    setMode,
    startPlacing,
    snapPoint,
    onPointerDown,
    onPointerMove,
    onKey,
    overlay,
    hint,
    labelAt,
    submitLabel,
    cancelLabel: () => setLabelAt(null),
  }
}
