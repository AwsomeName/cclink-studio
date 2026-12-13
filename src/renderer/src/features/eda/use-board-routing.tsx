/**
 * Interactive routing on the board (ADR 0054, MVP-4, P2): start on a pad, track or via (the
 * route takes its net), draw 45°/90° tracks that snap to pad centres, press V to drop a via and
 * switch layer, and finish on copper of the same net. The result is one `add_route` edit.
 *
 * P2, KiCad's "highlight collisions" mode: track width and via size come from the net's class
 * (KiCad's rules), the segment under the cursor turns red when it breaks a clearance and says
 * which rule, and such segments and vias are refused unless "allow violations" is on.
 */
import { usePairRouting } from './use-pair-routing'
import { useCallback, useMemo, useState } from 'react'
import type { KicadRequestOp } from '@shared/ipc/eda'
import { PnsRouter, emptyCopper, posture, type RoutingMode } from '@shared/eda/kicad-pns'
import type { CopperChanges } from '@shared/eda/kicad-pcb-edit'
import type { KicadBoard } from '@shared/eda/kicad-pcb'
import {
  ClearanceIndex,
  describeViolation,
  expandViaLayers,
  type Violation,
} from '@shared/eda/kicad-clearance'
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
  mode: RoutingMode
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
  source: KicadBoard
  changes: CopperChanges
  previous?: Route
  net: string
  width: number
  via: { size: number; drill: number }
  runs: Array<{ layer: string; points: Point[] }>
  vias: Array<{ at: Point; size: number; drill: number }>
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

  const router = useMemo(
    () => (board && rules && index ? new PnsRouter(board, rules, index) : null),
    [board, rules, index],
  )
  const pair = usePairRouting(board, rules, router, pads, settings.mode, edit, notify)
  const [pairOnly, setPairOnly] = useState(false)
  const plan = useCallback(
    (current: Route, at: Point) => {
      const run = current.runs.at(-1)!
      const points = posture(run.points.at(-1)!, at)
      const guards = current.runs
        .filter((r) => r.points.length > 1)
        .map((r) => ({ ...r, net: current.net, width: current.width }))
      return (
        router?.route(
          { net: current.net, width: current.width, layer: run.layer, points },
          settings.mode,
          current.changes,
          guards,
        ) ?? { points, changes: current.changes, problems: [] }
      )
    },
    [router, settings.mode],
  )
  const allowViolations = settings.mode === 'highlight' && settings.allowViolations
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

  const copper = useMemo(() => (board ? copperLayers(board) : []), [board])
  const snap = useCallback(
    (point: Point): { at: Point; anchor: (typeof anchors)[number] | null } => {
      const reach = 8 / Math.max(scale, 0.1)
      let best: (typeof anchors)[number] | null = null
      let distance = reach
      const layer = route?.runs.at(-1)?.layer ?? settings.layer
      for (const anchor of anchors) {
        const d = Math.hypot(anchor.at.x - point.x, anchor.at.y - point.y)
        if (
          d < distance ||
          (best &&
            Math.abs(d - distance) < 1e-7 &&
            anchor.layers.includes(layer) &&
            !best.layers.includes(layer))
        ) {
          distance = d
          best = anchor
        }
      }
      return best
        ? { at: best.at, anchor: best }
        : { at: { x: snapGrid(point.x), y: snapGrid(point.y) }, anchor: null }
    },
    [anchors, scale, settings.layer, route],
  )

  /** The net of the copper under a point, if any. */
  const netAt = useCallback(
    (point: Point, layer?: string): { net: string; layers: string[]; pad?: PlacedPad } | null => {
      if (!board) return null
      const pad = pads.find(
        (candidate) =>
          candidate.pad.net &&
          (!layer || candidate.layers.includes(layer)) &&
          insidePad(candidate, point),
      )
      if (pad) return { net: pad.pad.net, layers: pad.layers, pad }
      const track = board.tracks.find(
        (candidate) =>
          candidate.net &&
          (!layer || candidate.layer === layer) &&
          segmentDistance(point, candidate.start, candidate.end) <= candidate.width / 2,
      )
      if (track) return { net: track.net, layers: [track.layer] }
      const via = board.vias.find(
        (candidate) =>
          candidate.net &&
          Math.hypot(point.x - candidate.at.x, point.y - candidate.at.y) <= candidate.size / 2,
      )
      return via ? { net: via.net, layers: expandViaLayers(via.layers, copper) } : null
    },
    [board, pads, copper],
  )

  const finish = useCallback(
    async (current: Route | null) => {
      if (!current) return
      if (current.source !== board) {
        setRoute(null)
        notify('电路板已变化，请重新开始布线')
        return
      }
      for (const via of current.vias) {
        if (
          router?.checkVia(current.net, via.at, via.size, via.drill, current.changes).length &&
          !allowViolations
        ) {
          notify('推挤后的铜线与已放置的过孔冲突，请撤回上一段')
          return
        }
      }
      setRoute(null)
      const runs = current.runs.filter((run) => run.points.length >= 2)
      if (!runs.length && !current.vias.length) return
      await edit([
        ...(current.changes.tracks.length || current.changes.vias.length
          ? [{ op: 'reshape_copper' as const, ...current.changes }]
          : []),
        { op: 'add_route', net: current.net, width: current.width, runs, vias: current.vias },
      ])
    },
    [edit, router, board, notify, allowViolations],
  )

  const start = useCallback(
    (onlyPair = false) => {
      setPairOnly(onlyPair)
      pair.stop()
      setActive(true)
      setRoute(null)
    },
    [pair],
  )
  const stop = useCallback(() => {
    pair.stop()
    setActive(false)
    void finish(route)
  }, [finish, route, pair])

  /** Returns true when the click was used. */
  const onPointerDown = useCallback(
    (raw: Point, double: boolean): boolean => {
      if (!active) return false
      if (!board || !router) {
        notify('正在读取电路板设计规则，请稍候')
        return true
      }
      if (route && route.source !== board) {
        setRoute(null)
        notify('电路板已变化，请重新开始布线')
        return true
      }
      if (pair.active) return pair.click(raw, double)
      const { at, anchor } = snap(raw)
      if (!route) {
        const under =
          netAt(at, settings.layer) ??
          netAt(at) ??
          (anchor ? { net: anchor.net, layers: anchor.layers } : null)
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
        const layer =
          under.layers.includes(settings.layer) || under.layers.includes('*')
            ? settings.layer
            : (padLayers[0] ?? under.layers[0] ?? settings.layer)
        if (under.pad && pair.begin(under.pad, layer)) return true
        if (pairOnly) {
          notify('请选择差分对焊盘')
          return true
        }
        setRoute({
          source: board,
          changes: emptyCopper(),
          net: under.net,
          ...sizes(layer),
          runs: [{ layer, points: [at] }],
          vias: [],
        })
        return true
      }
      const run = route.runs[route.runs.length - 1]
      // Copper the current layer reaches at this point.
      const reaches = (layers: string[]): boolean =>
        layers.includes('*') || layers.includes(run.layer)
      const there = netAt(at, run.layer)
      if (
        there &&
        there.net !== route.net &&
        reaches(there.layers) &&
        settings.mode !== 'shove' &&
        !allowViolations
      ) {
        notify(`这里是网络 ${there.net} 的铜皮，不能接到 ${route.net}`)
        return true
      }
      const { points, problems, changes } = plan(route, at)
      const added = points.slice(1)
      if (problems.length && !allowViolations) {
        notify(`不能放下这一段：${describeViolation(problems[0])}`)
        return true
      }
      const next: Route = {
        ...route,
        changes,
        previous: route,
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
    [
      active,
      allowViolations,
      board,
      plan,
      router,
      finish,
      netAt,
      notify,
      route,
      rules,
      settings,
      pair,
      pairOnly,
      snap,
    ],
  )

  const onPointerMove = useCallback(
    (raw: Point) => {
      if (pair.active) pair.move(raw)
      else if (active) setCursor(snap(raw).at)
    },
    [active, snap, pair],
  )

  const onKey = useCallback(
    (key: string): boolean => {
      if (!active) return false
      if (pair.key(key)) return true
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
        setRoute(route.previous ?? null)
        return true
      }
      if ((key === 'v' || key === 'V') && route) {
        const run = route.runs[route.runs.length - 1]
        const last = run.points[run.points.length - 1]
        const layer = run.layer === 'F.Cu' ? 'B.Cu' : 'F.Cu'
        const problems =
          router?.checkVia(route.net, last, route.via.size, route.via.drill, route.changes) ?? []
        if (problems.length && !allowViolations) {
          notify(`不能在这里打过孔：${describeViolation(problems[0])}`)
          return true
        }
        setRoute({
          ...route,
          previous: route,
          vias: [...route.vias, { at: last, ...route.via }],
          runs: [...route.runs, { layer, points: [last] }],
        })
        return true
      }
      return false
    },
    [active, allowViolations, finish, router, notify, route, pair],
  )

  /** Conflicts of the segment(s) to the cursor, shown while moving. */
  const preview = useMemo(
    () => (route && cursor ? plan(route, cursor) : null),
    [plan, route, cursor],
  )
  const pending: Violation[] = preview?.problems ?? []
  const changes = preview?.changes ?? route?.changes
  const line = Math.max(0.05, 1.5 / Math.max(scale, 0.1))
  const overlay = active ? (
    <g pointerEvents="none">
      {changes?.tracks.map((t) => (
        <polyline
          data-testid="route-shoved-track"
          key={t.uuid}
          points={t.points.map((p) => p.x + ',' + p.y).join(' ')}
          fill="none"
          stroke="#f2be4a"
          strokeWidth={board?.tracks.find((o) => o.uuid === t.uuid)?.width ?? 0.25}
        />
      ))}
      {changes?.vias.map((v) => (
        <circle
          data-testid="route-shoved-via"
          key={v.uuid}
          cx={v.at.x}
          cy={v.at.y}
          r={(board?.vias.find((o) => o.uuid === v.uuid)?.size ?? 0.6) / 2}
          fill="#f2be4a"
        />
      ))}
      {route?.runs.map((run, index) => {
        const isLast = index === route.runs.length - 1
        const points = isLast && preview ? [...run.points, ...preview.points.slice(1)] : run.points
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
        ? `冲突：${describeViolation(pending[0])}${allowViolations ? '（已允许违规）' : ' · 保持最后合规位置，请换个位置'}`
        : `布线 ${route.net} · ${currentLayer} · 线宽 ${route.width} mm · 点击拐点（45°），点到同网络的焊盘/走线结束 · V 打过孔换层 · Backspace 退回 · Esc 结束`
      : `布线 · ${settings.layer} · 点焊盘、走线或过孔开始 · Esc 退出`

  return {
    active,
    start,
    stop,
    onPointerDown,
    onPointerMove,
    onKey,
    overlay: pair.active ? pair.overlay : overlay,
    hint: pair.hint ?? hint,
    routing: route !== null || pair.active,
    /** Conflicts of the segment to the cursor (for tests and the status line). */
    conflicts: pending,
  }
}
