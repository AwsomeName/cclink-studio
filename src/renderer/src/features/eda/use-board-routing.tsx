/**
 * Interactive routing on the board (ADR 0054, MVP-4): start on a pad, track or via (the route
 * takes its net), draw 45°/90° tracks that snap to pad centres, press V to drop a via and switch
 * layer, and finish on copper of the same net. The result is one `add_route` edit. Clearances
 * are not enforced while drawing; KiCad's DRC checks them after saving.
 */
import { useCallback, useMemo, useState } from 'react'
import type { KicadRequestOp } from '@shared/ipc/eda'
import type { KicadBoard } from '@shared/eda/kicad-pcb'
import { insidePad, placedPads, type PlacedPad } from '@shared/eda/kicad-pcb-connectivity'
import { layerColor } from '@shared/eda/kicad-pcb-render'
import type { Point } from '@shared/eda/kicad-schematic'

const GRID = 0.05
const snapGrid = (value: number): number => Math.round(Math.round(value / GRID) * GRID * 1e4) / 1e4

export interface RouteSettings {
  layer: string
  width: number
  viaSize: number
  viaDrill: number
}

interface Route {
  net: string
  runs: Array<{ layer: string; points: Point[] }>
  vias: Array<{ at: Point; size: number; drill: number }>
}

/** 90° then 45°: the straight part first, like KiCad's default posture. */
export function route45(from: Point, to: Point): Point[] {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const adx = Math.abs(dx)
  const ady = Math.abs(dy)
  if (adx < 1e-6 || ady < 1e-6 || Math.abs(adx - ady) < 1e-6) return [to]
  const corner =
    adx > ady
      ? { x: snapGrid(from.x + Math.sign(dx) * (adx - ady)), y: from.y }
      : { x: from.x, y: snapGrid(from.y + Math.sign(dy) * (ady - adx)) }
  return [corner, to]
}

function segmentDistance(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t =
    length === 0
      ? 0
      : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length))
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy))
}

export function useBoardRouting({
  board,
  scale,
  settings,
  edit,
  notify,
}: {
  board: KicadBoard | null
  scale: number
  settings: RouteSettings
  edit: (ops: KicadRequestOp[]) => Promise<void>
  notify: (message: string) => void
}) {
  const [active, setActive] = useState(false)
  const [route, setRoute] = useState<Route | null>(null)
  const [cursor, setCursor] = useState<Point | null>(null)

  const pads = useMemo(() => (board ? placedPads(board) : []), [board])
  /** Pad centres, track ends and vias: where a route snaps and can end. */
  const anchors = useMemo(() => {
    if (!board) return [] as Array<{ at: Point; net: string; layers: string[] }>
    return [
      ...pads
        .filter((pad) => pad.pad.net)
        .map((pad) => ({ at: pad.center, net: pad.pad.net, layers: pad.layers })),
      ...board.tracks.flatMap((track) => [
        { at: track.start, net: track.net, layers: [track.layer] },
        { at: track.end, net: track.net, layers: [track.layer] },
      ]),
      ...board.vias.map((via) => ({ at: via.at, net: via.net, layers: ['*'] })),
    ]
  }, [board, pads])

  const snap = useCallback(
    (point: Point): { at: Point; anchor: (typeof anchors)[number] | null } => {
      const reach = 8 / Math.max(scale, 0.1)
      let best: (typeof anchors)[number] | null = null
      let distance = reach
      for (const anchor of anchors) {
        const d = Math.hypot(anchor.at.x - point.x, anchor.at.y - point.y)
        if (d < distance) {
          distance = d
          best = anchor
        }
      }
      return best
        ? { at: best.at, anchor: best }
        : { at: { x: snapGrid(point.x), y: snapGrid(point.y) }, anchor: null }
    },
    [anchors, scale],
  )

  /** The net of the copper under a point, if any. */
  const netAt = useCallback(
    (point: Point): { net: string; layers: string[]; pad?: PlacedPad } | null => {
      if (!board) return null
      const pad = pads.find((candidate) => candidate.pad.net && insidePad(candidate, point))
      if (pad) return { net: pad.pad.net, layers: pad.layers, pad }
      const track = board.tracks.find(
        (candidate) =>
          candidate.net &&
          segmentDistance(point, candidate.start, candidate.end) <= candidate.width / 2,
      )
      if (track) return { net: track.net, layers: [track.layer] }
      const via = board.vias.find(
        (candidate) =>
          candidate.net &&
          Math.hypot(point.x - candidate.at.x, point.y - candidate.at.y) <= candidate.size / 2,
      )
      return via ? { net: via.net, layers: ['*'] } : null
    },
    [board, pads],
  )

  const finish = useCallback(
    async (current: Route | null) => {
      setRoute(null)
      if (!current) return
      const runs = current.runs.filter((run) => run.points.length >= 2)
      if (!runs.length && !current.vias.length) return
      await edit([
        { op: 'add_route', net: current.net, width: settings.width, runs, vias: current.vias },
      ])
    },
    [edit, settings.width],
  )

  const start = useCallback(() => {
    setActive(true)
    setRoute(null)
  }, [])
  const stop = useCallback(() => {
    setActive(false)
    void finish(route)
  }, [finish, route])

  /** Returns true when the click was used. */
  const onPointerDown = useCallback(
    (raw: Point, double: boolean): boolean => {
      if (!active) return false
      const { at, anchor } = snap(raw)
      if (!route) {
        const under = netAt(at) ?? (anchor ? { net: anchor.net, layers: anchor.layers } : null)
        if (!under?.net) {
          notify('从焊盘、走线或过孔开始布线（走线会沿用它的网络）')
          return true
        }
        // A single-sided pad or a track end decides the layer the route starts on.
        const padLayers = under.pad?.layers ?? []
        const anchorLayers = anchor && !anchor.layers.includes('*') ? anchor.layers : []
        const layer =
          padLayers.length === 1
            ? padLayers[0]
            : !under.pad && anchorLayers.length === 1
              ? anchorLayers[0]
              : settings.layer
        setRoute({ net: under.net, runs: [{ layer, points: [at] }], vias: [] })
        return true
      }
      const run = route.runs[route.runs.length - 1]
      const last = run.points[run.points.length - 1]
      // Copper the current layer reaches at this point.
      const reaches = (layers: string[]): boolean =>
        layers.includes('*') || layers.includes(run.layer)
      const there = netAt(at)
      if (there && there.net !== route.net && reaches(there.layers)) {
        notify(`这里是网络 ${there.net} 的铜皮，不能接到 ${route.net}`)
        return true
      }
      const next: Route = {
        ...route,
        runs: [
          ...route.runs.slice(0, -1),
          { ...run, points: [...run.points, ...route45(last, at)] },
        ],
      }
      // Ends on copper of the same net that the current layer reaches.
      const endsOnSameNet =
        (anchor && anchor.net === route.net && reaches(anchor.layers)) ||
        (there?.net === route.net && reaches(there.layers))
      if (double || endsOnSameNet) void finish(next)
      else setRoute(next)
      return true
    },
    [active, finish, netAt, notify, route, settings.layer, snap],
  )

  const onPointerMove = useCallback(
    (raw: Point) => {
      if (active) setCursor(snap(raw).at)
    },
    [active, snap],
  )

  const onKey = useCallback(
    (key: string): boolean => {
      if (!active) return false
      if (key === 'Escape') {
        if (route) void finish(route)
        else setActive(false)
        return true
      }
      if (key === 'Enter' && route) {
        void finish(route)
        return true
      }
      if (key === 'Backspace' && route) {
        const run = route.runs[route.runs.length - 1]
        if (run.points.length > 1) {
          setRoute({
            ...route,
            runs: [...route.runs.slice(0, -1), { ...run, points: run.points.slice(0, -1) }],
          })
        } else setRoute(null)
        return true
      }
      if ((key === 'v' || key === 'V') && route) {
        const run = route.runs[route.runs.length - 1]
        const last = run.points[run.points.length - 1]
        const layer = run.layer === 'F.Cu' ? 'B.Cu' : 'F.Cu'
        setRoute({
          ...route,
          vias: [...route.vias, { at: last, size: settings.viaSize, drill: settings.viaDrill }],
          runs: [...route.runs, { layer, points: [last] }],
        })
        return true
      }
      return false
    },
    [active, finish, route, settings.viaDrill, settings.viaSize],
  )

  const line = Math.max(0.05, 1.5 / Math.max(scale, 0.1))
  const overlay = active ? (
    <g pointerEvents="none">
      {route?.runs.map((run, index) => {
        const isLast = index === route.runs.length - 1
        const points =
          isLast && cursor
            ? [...run.points, ...route45(run.points[run.points.length - 1], cursor)]
            : run.points
        return (
          <polyline
            key={index}
            points={points.map((point) => `${point.x},${point.y}`).join(' ')}
            fill="none"
            stroke={layerColor(run.layer)}
            strokeWidth={settings.width}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.8}
          />
        )
      })}
      {route?.vias.map((via, index) => (
        <circle
          key={index}
          cx={via.at.x}
          cy={via.at.y}
          r={via.size / 2}
          fill="#c2c2c2"
          opacity={0.85}
        />
      ))}
      {cursor && (
        <g stroke="#38bdf8" strokeWidth={line * 0.6}>
          <line x1={cursor.x - 0.6} y1={cursor.y} x2={cursor.x + 0.6} y2={cursor.y} />
          <line x1={cursor.x} y1={cursor.y - 0.6} x2={cursor.x} y2={cursor.y + 0.6} />
        </g>
      )}
    </g>
  ) : null

  const currentLayer = route ? route.runs[route.runs.length - 1].layer : settings.layer
  const hint = !active
    ? null
    : route
      ? `布线 ${route.net} · ${currentLayer} · 点击拐点（45°），点到同网络的焊盘/走线结束 · V 打过孔换层 · Backspace 退回 · Esc 结束`
      : `布线 · ${settings.layer} · 点焊盘、走线或过孔开始 · Esc 退出`

  return {
    active,
    start,
    stop,
    onPointerDown,
    onPointerMove,
    onKey,
    overlay,
    hint,
    routing: route !== null,
  }
}
