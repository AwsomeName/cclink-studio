/**
 * Drawing and reshaping board areas (ADR 0054, P1): copper zones and rule areas of any
 * polygon, and board outlines as rectangles, circles, polygons and arcs on Edge.Cuts; plus
 * dragging the vertices of a selected zone or shape. Each finished drawing or drag is one edit
 * operation sent to the document service; the hook keeps only the in-progress preview.
 */
import { useCallback, useMemo, useState } from 'react'
import type { KicadRequestOp } from '@shared/ipc/eda'
import type { KicadBoard, PcbGraphic, PcbZone, RuleAreaKeepout } from '@shared/eda/kicad-pcb'
import {
  circleThrough,
  editablePoints,
  isPolygonal,
  rectCorners,
} from '@shared/eda/kicad-pcb-shapes'
import type { Point } from '@shared/eda/kicad-schematic'

export type ShapeTool = 'zone' | 'keepout' | 'rect' | 'circle' | 'polygon' | 'arc'

export interface ZoneSettings {
  net: string
  layer: string
  keepout: RuleAreaKeepout
}

const GRID = 0.1
const snapGrid = (value: number): number =>
  Math.round(Math.round(value / GRID) * GRID * 1000) / 1000
const snapPoint = (point: Point): Point => ({ x: snapGrid(point.x), y: snapGrid(point.y) })

/** Keeps the new edge at a multiple of 45° from `from`, as KiCad does by default. */
function constrain45(from: Point, to: Point): Point {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
  const length = Math.hypot(dx, dy)
  return snapPoint({ x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length })
}

const NEEDED: Record<Exclude<ShapeTool, 'zone' | 'keepout' | 'polygon'>, number> = {
  rect: 2,
  circle: 2,
  arc: 3,
}

const LABEL: Record<ShapeTool, string> = {
  zone: '覆铜',
  keepout: '禁布区',
  rect: '矩形板框',
  circle: '圆形板框',
  polygon: '多边形板框',
  arc: '圆弧板框',
}

type Editable = PcbZone | PcbGraphic

export function useBoardShapes({
  board,
  scale,
  selection,
  zoneSettings,
  edit,
  afterZone,
  notify,
}: {
  board: KicadBoard | null
  scale: number
  selection: string[]
  zoneSettings: ZoneSettings
  edit: (ops: KicadRequestOp[]) => Promise<void>
  /** Runs after a copper zone is added (KiCad fills it). */
  afterZone: () => Promise<void>
  notify: (message: string) => void
}) {
  const [tool, setTool] = useState<ShapeTool | null>(null)
  const [points, setPoints] = useState<Point[]>([])
  const [cursor, setCursor] = useState<Point | null>(null)
  const [free, setFree] = useState(false)
  const [vertexDrag, setVertexDrag] = useState<{
    uuid: string
    index: number
    /** Inserting a new vertex after `index` (dragged from an edge midpoint). */
    insert: boolean
    at: Point
  } | null>(null)

  const reach = 8 / Math.max(scale, 0.1)

  /** The selected zone or top-level shape whose vertices can be dragged. */
  const editable = useMemo((): Editable | null => {
    if (!board || selection.length !== 1) return null
    const uuid = selection[0]
    return (
      board.zones.find((zone) => zone.uuid === uuid) ??
      board.graphics.find((graphic) => graphic.uuid === uuid && graphic.kind !== 'text') ??
      null
    )
  }, [board, selection])

  const handles = useMemo(() => (editable ? editablePoints(editable) : []), [editable])
  const midpoints = useMemo(
    () =>
      editable && isPolygonal(editable)
        ? handles.map((point, index) => {
            const next = handles[(index + 1) % handles.length]
            return { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 }
          })
        : [],
    [editable, handles],
  )

  const start = useCallback((next: ShapeTool) => {
    setTool(next)
    setPoints([])
  }, [])

  const cancel = useCallback(() => {
    setTool(null)
    setPoints([])
  }, [])

  const nextPoint = useCallback(
    (raw: Point): Point => {
      const snapped = snapPoint(raw)
      const last = points[points.length - 1]
      const polygonal = tool === 'zone' || tool === 'keepout' || tool === 'polygon'
      return polygonal && last && !free ? constrain45(last, snapped) : snapped
    },
    [free, points, tool],
  )

  const finish = useCallback(
    async (done: Point[]) => {
      const current = tool
      setPoints([])
      setTool(null)
      if (!current) return
      if (current === 'zone' || current === 'keepout') {
        if (done.length < 3) {
          notify('区域至少需要三个顶点')
          return
        }
        const keepout = current === 'keepout'
        await edit([
          {
            op: 'add_zone',
            net: keepout ? '' : zoneSettings.net,
            layer: zoneSettings.layer,
            outline: done,
            ...(keepout ? { keepout: zoneSettings.keepout } : {}),
          },
        ])
        if (!keepout) await afterZone()
        return
      }
      const shape = current
      await edit([{ op: 'add_board_shape', shape, points: done }])
    },
    [afterZone, edit, notify, tool, zoneSettings],
  )

  /** Returns true when the click was used. */
  const onPointerDown = useCallback(
    (raw: Point, double: boolean): boolean => {
      if (tool) {
        const point = nextPoint(raw)
        const polygonal = tool === 'zone' || tool === 'keepout' || tool === 'polygon'
        if (polygonal) {
          const first = points[0]
          const closes =
            points.length >= 3 &&
            (double || (first && Math.hypot(raw.x - first.x, raw.y - first.y) < reach))
          if (closes) {
            void finish(double ? [...points, point].filter(distinct) : points)
            return true
          }
          setPoints([...points, point])
          return true
        }
        const next = [...points, point]
        if (next.length >= NEEDED[tool]) {
          if (tool === 'arc') {
            // Clicks: start, end, then a point the arc passes through; KiCad stores start/mid/end.
            const [arcStart, arcEnd, through] = next
            const circle = circleThrough(arcStart, through, arcEnd)
            if (!circle) {
              notify('三点在一条直线上，画不出圆弧')
              setPoints(next.slice(0, 2))
              return true
            }
            void finish([arcStart, midOfArc(arcStart, through, arcEnd, circle), arcEnd])
          } else void finish(next)
        } else setPoints(next)
        return true
      }
      if (!editable) return false
      const index = handles.findIndex(
        (handle) => Math.hypot(handle.x - raw.x, handle.y - raw.y) < reach,
      )
      if (index >= 0) {
        if (double && isPolygonal(editable)) {
          if (handles.length <= 3) notify('至少保留三个顶点')
          else
            void edit([
              {
                op: 'set_shape_points',
                uuid: editable.uuid,
                points: handles.filter((_, at) => at !== index),
              },
            ])
          return true
        }
        setVertexDrag({ uuid: editable.uuid, index, insert: false, at: handles[index] })
        return true
      }
      const mid = midpoints.findIndex(
        (handle) => Math.hypot(handle.x - raw.x, handle.y - raw.y) < reach,
      )
      if (mid >= 0) {
        setVertexDrag({ uuid: editable.uuid, index: mid, insert: true, at: midpoints[mid] })
        return true
      }
      return false
    },
    [editable, edit, finish, handles, midpoints, nextPoint, notify, points, reach, tool],
  )

  const onPointerMove = useCallback(
    (raw: Point, shift: boolean): boolean => {
      setFree(shift)
      if (vertexDrag) {
        setVertexDrag({ ...vertexDrag, at: snapPoint(raw) })
        return true
      }
      if (tool) setCursor(nextPoint(raw))
      return false
    },
    [nextPoint, tool, vertexDrag],
  )

  const draggedPoints = useCallback(
    (drag: NonNullable<typeof vertexDrag>): Point[] => {
      if (drag.insert)
        return [...handles.slice(0, drag.index + 1), drag.at, ...handles.slice(drag.index + 1)]
      if (editable && !isPolygonal(editable) && 'kind' in editable && editable.kind === 'circle') {
        // Moving the centre moves the circle; moving the rim changes the radius.
        if (drag.index === 0) {
          const dx = drag.at.x - handles[0].x
          const dy = drag.at.y - handles[0].y
          return [drag.at, { x: handles[1].x + dx, y: handles[1].y + dy }]
        }
      }
      return handles.map((point, index) => (index === drag.index ? drag.at : point))
    },
    [editable, handles],
  )

  /** Returns true when a vertex drag ended here. */
  const onPointerUp = useCallback((): boolean => {
    if (!vertexDrag) return false
    const drag = vertexDrag
    setVertexDrag(null)
    const moved =
      drag.insert || drag.at.x !== handles[drag.index]?.x || drag.at.y !== handles[drag.index]?.y
    if (moved) {
      const isZone = board?.zones.some((zone) => zone.uuid === drag.uuid && !zone.keepout)
      void edit([{ op: 'set_shape_points', uuid: drag.uuid, points: draggedPoints(drag) }]).then(
        () => (isZone ? afterZone() : undefined),
      )
    }
    return true
  }, [afterZone, board, draggedPoints, edit, handles, vertexDrag])

  const onKey = useCallback(
    (key: string): boolean => {
      if (!tool) return false
      if (key === 'Escape') {
        cancel()
        return true
      }
      if (key === 'Enter' && points.length >= 3) {
        void finish(points)
        return true
      }
      if (key === 'Backspace') {
        if (points.length) setPoints(points.slice(0, -1))
        else cancel()
        return true
      }
      return false
    },
    [cancel, finish, points, tool],
  )

  const line = Math.max(0.05, 1.5 / Math.max(scale, 0.1))
  const color = tool === 'zone' ? '#c83434' : tool === 'keepout' ? '#e6e6e6' : '#d0d2cd'
  const preview = tool ? previewOf(tool, cursor ? [...points, cursor] : points) : null
  const overlay = (
    <g pointerEvents="none">
      {preview && (
        <g
          fill={tool === 'zone' ? 'rgba(200,52,52,0.18)' : 'none'}
          stroke={color}
          strokeWidth={line}
        >
          {preview}
        </g>
      )}
      {tool &&
        points.map((point, index) => (
          <rect
            key={`p-${index}`}
            x={point.x - line * 2}
            y={point.y - line * 2}
            width={line * 4}
            height={line * 4}
            fill={index === 0 ? '#38bdf8' : '#fff'}
          />
        ))}
      {editable && !tool && (
        <g>
          {(vertexDrag ? draggedPoints(vertexDrag) : handles).map((point, index) => (
            <rect
              key={`h-${index}`}
              data-testid="shape-vertex"
              x={point.x - line * 2.5}
              y={point.y - line * 2.5}
              width={line * 5}
              height={line * 5}
              fill="#fff"
              stroke="#38bdf8"
              strokeWidth={line * 0.8}
            />
          ))}
          {!vertexDrag &&
            midpoints.map((point, index) => (
              <circle
                key={`m-${index}`}
                cx={point.x}
                cy={point.y}
                r={line * 1.8}
                fill="#38bdf8"
                opacity={0.8}
              />
            ))}
        </g>
      )}
    </g>
  )

  const hint = tool
    ? tool === 'rect'
      ? `${LABEL[tool]}：点两个对角 · Esc 取消`
      : tool === 'circle'
        ? `${LABEL[tool]}：点圆心，再点圆上一点 · Esc 取消`
        : tool === 'arc'
          ? `${LABEL[tool]}：点起点、终点，再点圆弧经过的一点 · Esc 取消`
          : `${LABEL[tool]}：点顶点（45° 约束，按住 ⇧ 自由角度）· 点回起点、双击或 Enter 闭合 · Backspace 删上一个顶点 · Esc 取消`
    : editable
      ? '拖动顶点改形状 · 拖动边中点加顶点 · 双击顶点删除'
      : null

  return {
    tool,
    start,
    cancel,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onKey,
    overlay,
    hint,
    dragging: vertexDrag !== null,
  }
}

const distinct = (point: Point, index: number, all: Point[]): boolean =>
  index === 0 || point.x !== all[index - 1].x || point.y !== all[index - 1].y

/** Start angle and signed sweep of the arc from `start` through `through` to `end`. */
function arcSweep(
  start: Point,
  through: Point,
  end: Point,
  circle: { center: Point; radius: number },
): { from: number; sweep: number } {
  const angle = (p: Point): number => Math.atan2(p.y - circle.center.y, p.x - circle.center.x)
  const from = angle(start)
  const turn = (value: number): number =>
    (((value - from) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
  const to = turn(angle(end))
  const at = turn(angle(through))
  // Counter-clockwise (in board coordinates) when `through` comes before `end`, else the other way.
  return { from, sweep: at <= to ? to : to - Math.PI * 2 }
}

function pointOnArc(circle: { center: Point; radius: number }, angle: number): Point {
  const round = (value: number): number => Math.round(value * 1000) / 1000
  return {
    x: round(circle.center.x + Math.cos(angle) * circle.radius),
    y: round(circle.center.y + Math.sin(angle) * circle.radius),
  }
}

/** The point halfway along the arc from `start` through `through` to `end`. */
function midOfArc(
  start: Point,
  through: Point,
  end: Point,
  circle: { center: Point; radius: number },
): Point {
  const { from, sweep } = arcSweep(start, through, end, circle)
  return pointOnArc(circle, from + sweep / 2)
}

function previewOf(tool: ShapeTool, points: Point[]): React.ReactElement | null {
  if (points.length < 2) return null
  const path = (list: Point[], close: boolean): string =>
    list.map((point, index) => `${index ? 'L' : 'M'}${point.x} ${point.y}`).join('') +
    (close ? 'Z' : '')
  switch (tool) {
    case 'rect':
      return <path d={path(rectCorners(points[0], points[1]), true)} />
    case 'circle':
      return (
        <circle
          cx={points[0].x}
          cy={points[0].y}
          r={Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y)}
        />
      )
    case 'arc': {
      if (points.length < 3) return <path d={path(points, false)} strokeDasharray="0.5 0.5" />
      const circle = circleThrough(points[0], points[2], points[1])
      if (!circle) return <path d={path(points.slice(0, 2), false)} />
      const { from, sweep } = arcSweep(points[0], points[2], points[1], circle)
      const samples = Array.from({ length: 33 }, (_, index) =>
        pointOnArc(circle, from + (sweep * index) / 32),
      )
      return <path d={path(samples, false)} />
    }
    default:
      return <path d={path(points, false)} />
  }
}
