/** KiRouter, Copyright (C) 2013-2014 CERN, The KiCad Developers.
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Adapted from KiCad 10.0.8 pcbnew/router/pns_diff_pair.cpp (coupled
 * centreline and gateways) and pns_meander.cpp (45-degree meander shapes). */
import { PnsRouter, emptyCopper, posture, type RoutingLine, type RoutingMode } from './kicad-pns'
import { lineLength, simplifyLine } from './kicad-pns-geometry'
import { distance, coupledLength } from './kicad-length'
import { otherPolarity, pairDimensions, type BoardRules } from './kicad-rules'
import type { Point } from './kicad-schematic'
import type { KicadBoard, PcbTrack } from './kicad-pcb'
import { placedPads, type PlacedPad } from './kicad-pcb-connectivity'
import { boardItemLocked, type BoardEditOp } from './kicad-pcb-edit'
import { describeViolation } from './kicad-clearance'

export type PairPort = [Point, Point]
const midpoint = ([a, b]: PairPort) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
const delta = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y })
const shift = (a: Point, d: Point, k: number) => ({ x: a.x + d.x * k, y: a.y + d.y * k })
const unit = (a: Point, b: Point) => {
  const d = delta(b, a),
    n = Math.hypot(d.x, d.y) || 1
  return { x: d.x / n, y: d.y / n }
}
const normal = (p: Point) => ({ x: -p.y, y: p.x })
export function pairPort(pads: PlacedPad[], pad: PlacedPad, layer: string): PairPort | null {
  const mate = otherPolarity(pad.pad.net)
  if (!mate) return null
  const candidates = pads.filter(
    (p) =>
      p.footprint.uuid === pad.footprint.uuid && p.pad.net === mate && p.layers.includes(layer),
  )
  candidates.sort((a, b) => distance(a.center, pad.center) - distance(b.center, pad.center))
  return candidates.length ? [pad.center, candidates[0].center] : null
}
export interface PairLeg {
  layer: string
  end: Point
  via?: boolean
  port?: PairPort
}
export interface PairInput {
  net: string
  start: PairPort
  legs: PairLeg[]
}
export function planPair(
  board: KicadBoard,
  rules: BoardRules,
  input: PairInput,
  mode: RoutingMode = 'shove',
  router = new PnsRouter(board, rules),
) {
  const mate = otherPolarity(input.net)
  if (!mate || !board.nets.includes(mate)) throw new Error('缺少互补网络')
  const nets = [input.net, mate]
  const lines: RoutingLine[][] = [[], []]
  const vias: Array<Array<{ at: Point; size: number; drill: number }>> = [[], []]
  let changes = emptyCopper(),
    port = input.start
  for (const leg of input.legs) {
    const dim = pairDimensions(rules, input.net, leg.layer)
    const from = midpoint(port),
      to = leg.port ? midpoint(leg.port) : leg.end
    const path = posture(from, to)
    if (path.length < 2) continue
    const dirs = path.slice(1).map((p, i) => unit(path[i], p))
    const side = dot(delta(port[0], port[1]), normal(dirs[0])) >= 0 ? 1 : -1
    const half = (dim.width + dim.gap) / 2
    const last = dirs.at(-1)!
    const exitPitch = leg.via ? dim.viaSize + dim.viaGap : 2 * half
    const end = leg.port ?? [
      shift(to, normal(last), (side * exitPitch) / 2),
      shift(to, normal(last), (-side * exitPitch) / 2),
    ]
    const local: RoutingLine[] = []
    for (const i of [0, 1]) {
      const offset = side * (i === 0 ? 1 : -1) * half
      const p = path.map((pt, j) => {
        const n = normal(dirs[Math.min(j, dirs.length - 1)])
        if (j === 0 || j === path.length - 1) return shift(pt, n, offset)
        const prev = normal(dirs[j - 1]),
          bisector = { x: n.x + prev.x, y: n.y + prev.y }
        return shift(pt, bisector, offset / (1 + dot(n, prev)))
      })
      // Converge from the pad/via pitch over a 45° gateway on either end.
      const head = distance(port[i], p[0]),
        tail = distance(end[i], p.at(-1)!)
      if (head + tail > lineLength(path)) throw new Error('空间不足以展开差分对')
      p[0] = shift(p[0], dirs[0], head)
      p[p.length - 1] = shift(p.at(-1)!, last, -tail)
      const line = {
        net: nets[i],
        layer: leg.layer,
        width: dim.width,
        points: simplifyLine([port[i], ...p, end[i]]),
      }
      const result = router.route(line, mode, changes, [...lines.flat(), ...local])
      if (result.problems.length) throw new Error(describeViolation(result.problems[0]))
      changes = result.changes
      local.push({ ...line, points: result.points })
      if (leg.via) {
        const issue = router.checkVia(nets[i], end[i], dim.viaSize, dim.viaDrill, changes)[0]
        if (issue) throw new Error(describeViolation(issue))
        vias[i].push({ at: end[i], size: dim.viaSize, drill: dim.viaDrill })
      }
    }
    local.forEach((line, i) => lines[i].push(line))
    port = end as PairPort
  }
  const violation = router.checkCoupled(
    lines.flat(),
    vias.flatMap((items, i) => items.map((v) => ({ ...v, net: nets[i] }))),
    changes,
  )
  if (violation) throw new Error(describeViolation(violation))
  const ops: Extract<BoardEditOp, { op: 'add_route' | 'reshape_copper' }>[] = []
  if (changes.tracks.length || changes.vias.length) ops.push({ op: 'reshape_copper', ...changes })
  lines.forEach((runs, i) =>
    runs.forEach((run, j) =>
      ops.push({
        op: 'add_route',
        net: run.net,
        width: run.width,
        runs: [{ layer: run.layer, points: run.points }],
        vias: j === 0 ? vias[i] : [],
      }),
    ),
  )
  const segments = lines.map((runs) =>
    runs.flatMap((r) => r.points.slice(1).map((end, j) => ({ ...r, start: r.points[j], end }))),
  )
  const lengths = lines.map((runs) => runs.reduce((n, r) => n + lineLength(r.points), 0))
  const coupled = coupledLength(segments[0], segments[1], rules, input.net)
  return {
    ops,
    lines,
    vias,
    coupled,
    uncoupled: Math.max(...lengths) - coupled,
    skew: Math.abs(lengths[0] - lengths[1]),
    port,
  }
}

export function resolvePairStart(board: KicadBoard, net: string, at: Point, layer: string) {
  const pads = placedPads(board)
  const pad = pads.find(
    (p) => p.pad.net === net && p.layers.includes(layer) && distance(p.center, at) < 0.001,
  )
  const port = pad && pairPort(pads, pad, layer)
  if (!port) throw new Error('请指定同一封装内有互补引脚的差分焊盘')
  return port
}

export function meander(
  board: KicadBoard,
  rules: BoardRules,
  track: PcbTrack,
  cursor: Point,
  current: number,
  target: number | null,
  router = new PnsRouter(board, rules),
) {
  if (boardItemLocked(board, track)) throw new Error('走线或所在组已锁定')
  if (track.kind !== 'segment') throw new Error('请选择未锁定的直线段')
  const u = unit(track.start, track.end),
    n = normal(u),
    v = delta(cursor, track.start)
  const length = distance(track.start, track.end)
  const pitch = Math.max(
    1,
    track.width * 4,
    pairDimensions(rules, track.net, track.layer).gap + 2 * track.width,
  )
  // Each span starts and ends on the original conductor. A short span
  // stays straight even when there is enough room to tune its neighbours.
  const joints = router.jointsOf(track)
  const spans = joints.slice(1).map((end, i) => {
    const start = joints[i],
      span = distance(start, end)
    return { start, end, span, count: Math.floor(span / (pitch * 3)) }
  })
  const cells = spans.reduce((sum, span) => sum + span.count, 0)
  if (!cells) throw new Error('线段太短，无法放置蛇形线')
  if (cells > 32) {
    let used = 0
    for (const span of spans) {
      const end = used + span.count
      span.count = Math.floor((end * 32) / cells) - Math.floor((used * 32) / cells)
      used = end
    }
  }
  const shape = (amplitude: number) => {
    const points = [track.start],
      sign = dot(n, v) >= 0 ? 1 : -1
    for (const { start, end, span, count: repeats } of spans) {
      for (let i = 0; i < repeats; i++) {
        const cell = span / repeats
        const along = i * cell,
          bevel = Math.min(cell / 8, amplitude / 2)
        const pt = (x: number, y: number) => shift(shift(start, u, along + x), n, sign * y)
        points.push(
          pt(cell / 4 - bevel, 0),
          pt(cell / 4, bevel),
          pt(cell / 4, Math.max(bevel, amplitude - bevel)),
          pt(cell / 4 + bevel, amplitude),
          pt((3 * cell) / 4 - bevel, amplitude),
          pt((3 * cell) / 4, Math.max(bevel, amplitude - bevel)),
          pt((3 * cell) / 4, bevel),
          pt((3 * cell) / 4 + bevel, 0),
        )
      }
      points.push(end)
    }
    return simplifyLine(points)
  }
  let amplitude = Math.abs(dot(v, n))
  if (target !== null && current + lineLength(shape(amplitude)) - length > target) {
    let lo = 0,
      hi = amplitude
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2
      if (current + lineLength(shape(mid)) - length > target) hi = mid
      else lo = mid
    }
    amplitude = lo
  }
  const points = shape(amplitude)
  const check = router.route(
    { net: track.net, width: track.width, layer: track.layer, points },
    'highlight',
  )
  if (check.problems.length) throw new Error(describeViolation(check.problems[0]))
  return {
    points,
    total: current + lineLength(points) - length,
    op: { op: 'reshape_copper' as const, tracks: [{ uuid: track.uuid, points }], vias: [] },
  }
}
