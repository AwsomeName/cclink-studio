/**
 * Interactive routing on the board (ADR 0054, MVP-4, P2): start on a pad, track or via (the
 * route takes its net), draw 45°/90° tracks that snap to pad centres, press V to drop a via and
 * switch layer, and finish on copper of the same net. The result is one `add_route` edit.
 *
 * P2, KiCad's "highlight collisions" mode: track width and via size come from the net's class
 * (KiCad's rules), the segment under the cursor turns red when it breaks a clearance and says
 * which rule, and such segments and vias are refused unless "allow violations" is on.
 */
import { useCallback, useMemo, useState } from 'react'
import type { KicadRequestOp } from '@shared/ipc/eda'
import type { KicadBoard } from '@shared/eda/kicad-pcb'
import { ClearanceIndex, describeViolation, type Violation } from '@shared/eda/kicad-clearance'
import {
  copperLayers,
  insidePad,
  placedPads,
  type PlacedPad,
} from '@shared/eda/kicad-pcb-connectivity'
import { netClassOf, trackWidthFor, type BoardRules } from '@shared/eda/kicad-rules'
import { layerColor } from '@shared/eda/kicad-pcb-render'
import type { Point } from '@shared/eda/kicad-schematic'

const GRID = 0.05
const snapGrid = (value: number): number => Math.round(Math.round(value / GRID) * GRID * 1e4) / 1e4

export interface RouteSettings {
  layer: string
  /** Used when `netclassWidth` is off (or there are no rules). */
  width: number
  viaSize: number
  viaDrill: number
  /** Track width and via size from the net's class (KiCad's default). */
  netclassWidth: boolean
  /** KiCad's "allow DRC violations": conflicts are shown but not refused. */
  allowViolations: boolean
}

interface Route {
  net: string
  width: number
  via: { size: number; drill: number }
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
  rules,
  scale,
  settings,
  edit,
  notify,
}: {
  board: KicadBoard | null
  rules: BoardRules | null
  scale: number
  settings: RouteSettings
  edit: (ops: KicadRequestOp[]) => Promise<void>
  notify: (message: string) => void
}) {
  const [active, setActive] = useState(false)
  const [route, setRoute] = useState<Route | null>(null)
  const [cursor, setCursor] = useState<Point | null>(null)

  const pads = useMemo(() => (board ? placedPads(board) : []), [board])
  // Built when routing starts (a large board takes a moment), rebuilt after each edit.
  const index = useMemo(
    () => (active && board && rules ? new ClearanceIndex(board, rules) : null),
    [active, board, rules],
  )
  const copper = useMemo(() => (board ? copperLayers(board) : []), [board])

  /** Conflicts of new segments through `points` on `layer` (none without rules). */
  const conflicts = useCallback(
    (current: Route, layer: string, points: Point[]): Violation[] => {
      if (!index) return []
      const found: Violation[] = []
      for (let at = 1; at < points.length; at += 1) {
        found.push(
          ...index.check({
            type: 'track',
            net: current.net,
            layers: [layer],
            a: points[at - 1],
            b: points[at],
            radius: current.width / 2,
          }),
        )
      }
      return found
    },
    [index],
  )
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
        { op: 'add_route', net: current.net, width: current.width, runs, vias: current.vias },
      ])
    },
    [edit],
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
        const sizes = (layer: string) => {
          if (!settings.netclassWidth || !rules)
            return {
              width: settings.width,
              via: { size: settings.viaSize, drill: settings.viaDrill },
            }
          const netclass = netClassOf(rules, under.net)
          return {
            width: trackWidthFor(rules, under.net, layer).width,
            via: { size: netclass.viaDiameter, drill: netclass.viaDrill },
          }
        }
        const anchorLayers = anchor && !anchor.layers.includes('*') ? anchor.layers : []
        const layer =
          padLayers.length === 1
            ? padLayers[0]
            : !under.pad && anchorLayers.length === 1
              ? anchorLayers[0]
              : settings.layer
        setRoute({ net: under.net, ...sizes(layer), runs: [{ layer, points: [at] }], vias: [] })
        return true
      }
      const run = route.runs[route.runs.length - 1]
      const last = run.points[run.points.length - 1]
      // Copper the current layer reaches at this point.
      const reaches = (layers: string[]): boolean =>
        layers.includes('*') || layers.includes(run.layer)
      const there = netAt(at)
      if (there && there.net !== route.net && reaches(there.layers) && !settings.allowViolations) {
        notify(`这里是网络 ${there.net} 的铜皮，不能接到 ${route.net}`)
        return true
      }
      const added = route45(last, at)
      const problems = conflicts(route, run.layer, [last, ...added])
      if (problems.length && !settings.allowViolations) {
        notify(`不能放下这一段：${describeViolation(problems[0])}`)
        return true
      }
      const next: Route = {
        ...route,
        runs: [...route.runs.slice(0, -1), { ...run, points: [...run.points, ...added] }],
      }
      // Ends on copper of the same net that the current layer reaches.
      const endsOnSameNet =
        (anchor && anchor.net === route.net && reaches(anchor.layers)) ||
        (there?.net === route.net && reaches(there.layers))
      if (double || endsOnSameNet) void finish(next)
      else setRoute(next)
      return true
    },
    [active, conflicts, finish, netAt, notify, route, rules, settings, snap],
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
        const problems = index
          ? index.check({
              type: 'via',
              net: route.net,
              layers: copper,
              a: last,
              b: last,
              radius: route.via.size / 2,
              drill: route.via.drill / 2,
            })
          : []
        if (problems.length && !settings.allowViolations) {
          notify(`不能在这里打过孔：${describeViolation(problems[0])}`)
          return true
        }
        setRoute({
          ...route,
          vias: [...route.vias, { at: last, ...route.via }],
          runs: [...route.runs, { layer, points: [last] }],
        })
        return true
      }
      return false
    },
    [active, copper, finish, index, notify, route, settings.allowViolations],
  )

  /** Conflicts of the segment(s) to the cursor, shown while moving. */
  const pending = useMemo((): Violation[] => {
    if (!route || !cursor) return []
    const run = route.runs[route.runs.length - 1]
    const last = run.points[run.points.length - 1]
    return conflicts(route, run.layer, [last, ...route45(last, cursor)])
  }, [conflicts, cursor, route])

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
            stroke={isLast && pending.length ? '#ff4d4f' : layerColor(run.layer)}
            strokeWidth={route.width}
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
      {pending.slice(0, 6).map((violation, index) => (
        <circle
          key={`conflict-${index}`}
          data-testid="route-conflict"
          cx={violation.at.x}
          cy={violation.at.y}
          r={Math.max(0.3, line * 4)}
          fill="none"
          stroke="#ff4d4f"
          strokeWidth={line * 1.2}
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
      ? pending.length
        ? `冲突：${describeViolation(pending[0])}${settings.allowViolations ? '（已允许违规）' : ' · 换个位置再点'}`
        : `布线 ${route.net} · ${currentLayer} · 线宽 ${route.width} mm · 点击拐点（45°），点到同网络的焊盘/走线结束 · V 打过孔换层 · Backspace 退回 · Esc 结束`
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
    /** Conflicts of the segment to the cursor (for tests and the status line). */
    conflicts: pending,
  }
}
