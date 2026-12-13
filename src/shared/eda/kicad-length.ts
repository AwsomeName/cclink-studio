/** Board length and coupling measurements. Physical layer distances and endpoint
 * clipping follow KiCad 10.0.8 BOARD_STACKUP and LENGTH_DELAY_CALCULATION. */
import { list, lists, num, str } from './sexpr'
import { copperLayers, insidePad, placedPads } from './kicad-pcb-connectivity'
import { circleThrough } from './kicad-pcb-shapes'
import type { KicadBoard, PcbTrack } from './kicad-pcb'
import type { Point } from './kicad-schematic'
import { netClassOf, netConstraint, pairDimensions, type BoardRules } from './kicad-rules'

export const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)
const key = (p: Point) => Math.round(p.x * 1e6) + ',' + Math.round(p.y * 1e6)
const tau = 2 * Math.PI
function arcGeometry(t: PcbTrack) {
  const c = t.mid && circleThrough(t.start, t.mid, t.end)
  if (!c || !t.mid) return null
  const angle = (p: Point) => Math.atan2(p.y - c.center.y, p.x - c.center.x)
  const start = angle(t.start)
  const span = (angle(t.end) - start + tau) % tau
  const mid = (angle(t.mid) - start + tau) % tau
  return { ...c, start, sweep: mid <= span ? span : span - tau }
}
export function trackLength(t: PcbTrack) {
  const arc = t.kind === 'arc' ? arcGeometry(t) : null
  return arc ? arc.radius * Math.abs(arc.sweep) : distance(t.start, t.end)
}

function layerHeights(board: KicadBoard) {
  const layers = copperLayers(board)
  const copper = [...layers].sort((a, b) => order(a) - order(b))
  function order(name: string) {
    return name === 'F.Cu' ? 0 : name === 'B.Cu' ? Infinity : Number(name.match(/\d+/)?.[0])
  }
  const heights = new Map<string, number>()
  const stackup = list(list(board.root, 'setup') ?? board.root, 'stackup')
  let z = 0
  for (const layer of stackup ? lists(stackup, 'layer') : []) {
    const name = str(layer, 1)
    const metal = layers.includes(name)
    if (
      !metal &&
      str(list(layer, 'type'), 1) !== 'prepreg' &&
      str(list(layer, 'type'), 1) !== 'core'
    )
      continue
    const thickness = lists(layer, 'thickness').reduce((n, item) => n + num(item, 1), 0)
    if (metal)
      heights.set(name, z + (name === 'F.Cu' ? 0 : name === 'B.Cu' ? thickness : thickness / 2))
    z += thickness
  }
  if (heights.size !== layers.length) {
    const general = list(board.root, 'general')
    const thickness = num(general && list(general, 'thickness'), 1) || 1.6
    const count = copper.length
    const mask =
      board.layers.filter((l) => l.name === 'F.Mask' || l.name === 'B.Mask').length * 0.01
    const copperThickness = 0.035
    const dielectric =
      Math.trunc(((thickness - mask - copperThickness * count) * 1e6) / Math.max(1, count - 1)) /
      1e6
    copper.forEach((name, i) =>
      heights.set(
        name,
        i === 0
          ? 0
          : (dielectric + copperThickness) * i +
              (i === count - 1 ? copperThickness : copperThickness / 2),
      ),
    )
  }
  return heights
}

export interface NetLength {
  net: string
  group: string
  trace: number
  via: number
  die: number
  total: number
  target: number | null
  min?: number
  max?: number
  source?: string
  at?: Point
}
export function measureLengths(board: KicadBoard, rules: BoardRules): Map<string, NetLength> {
  const nets = new Map<string, NetLength>()
  const heights = layerHeights(board)
  const ensure = (net: string, layer: string, at?: Point) => {
    let row = nets.get(net)
    if (!row) {
      const constraint = netConstraint(rules, net, layer, 'length')
      const min = constraint?.min,
        max = constraint?.max
      const target =
        constraint?.opt ??
        (min !== undefined && max !== undefined ? (min + max) / 2 : (min ?? max ?? null))
      row = {
        net,
        group: netClassOf(rules, net).name,
        trace: 0,
        via: 0,
        die: 0,
        total: 0,
        target,
        min,
        max,
        source: constraint?.source,
        at,
      }
      nets.set(net, row)
    }
    return row
  }
  const byAnchor = new Map<string, PcbTrack[]>()
  const anchor = (net: string, p: Point) => net + '\x00' + key(p)
  const bins = new Map<string, Array<{ p: Point; t: PcbTrack }>>()
  const bin = (net: string, x: number, y: number) => net + '\0' + x + ',' + y
  for (const t of board.tracks) {
    if (!t.net) continue
    ensure(t.net, t.layer, t.start).trace += trackLength(t)
    for (const p of [t.start, t.end]) {
      if (board.vias.length) {
        const id = bin(t.net, Math.floor(p.x), Math.floor(p.y)),
          list = bins.get(id)
        if (list) list.push({ p, t })
        else bins.set(id, [{ p, t }])
      }
      const k = anchor(t.net, p)
      const found = byAnchor.get(k)
      if (found) found.push(t)
      else byAnchor.set(k, [t])
    }
  }
  const clipped = new Set<string>()
  function clip(
    row: NetLength,
    initial: PcbTrack,
    at: Point,
    center: Point,
    contains: (p: Point) => boolean,
  ) {
    const tag = initial.uuid + ':' + key(at)
    if (clipped.has(tag)) return
    let t: PcbTrack | undefined = initial,
      p = at,
      inside = 0
    const seen = new Set<PcbTrack>()
    while (t && !seen.has(t)) {
      seen.add(t)
      const forward = key(p) === key(t.start),
        end = forward ? t.end : t.start
      const arc = t.mid && arcGeometry(t),
        length = trackLength(t)
      const lerp = arc
        ? (f: number) => {
            const angle = arc.start + (forward ? f : 1 - f) * arc.sweep
            return {
              x: arc.center.x + arc.radius * Math.cos(angle),
              y: arc.center.y + arc.radius * Math.sin(angle),
            }
          }
        : (f: number) => ({ x: p.x + (end.x - p.x) * f, y: p.y + (end.y - p.y) * f })
      const steps = arc ? Math.max(2, Math.ceil(Math.abs(arc.sweep) * 12)) : 1
      for (let step = 1; step <= steps; step++) {
        if (contains(lerp(step / steps))) continue
        let lo = (step - 1) / steps,
          hi = step / steps
        for (let i = 0; i < 24; i++) {
          const mid = (lo + hi) / 2
          if (contains(lerp(mid))) lo = mid
          else hi = mid
        }
        row.trace += distance(center, lerp(lo)) - inside - length * lo
        clipped.add(tag)
        return
      }
      inside += length
      p = end
      const links: PcbTrack[] = (byAnchor.get(anchor(initial.net, end)) ?? []).filter(
        (link) => link.layer === initial.layer && link.width === initial.width,
      )
      t = links.length === 2 ? links.find((link) => link !== t) : undefined
    }
  }
  const pads = placedPads(board)
  const padSides = new Map<string, string>()
  for (const pad of pads) {
    if (!pad.pad.net) continue
    const row = ensure(pad.pad.net, pad.layers[0], pad.center)
    row.die += num(list(pad.pad.node, 'die_length'), 1)
    const k = anchor(pad.pad.net, pad.center)
    padSides.set(
      k,
      pad.pad.type === 'smd' || pad.pad.type === 'connect' ? pad.layers[0] : pad.footprint.layer,
    )
    for (const t of byAnchor.get(k) ?? [])
      if (pad.layers.includes(t.layer))
        clip(row, t, pad.center, pad.center, (p) => insidePad(pad, p, 0))
  }
  for (const via of board.vias) {
    if (!via.net) continue
    const row = ensure(via.net, via.layers[0], via.at),
      radius = via.size / 2
    const span = via.layers.map((l) => heights.get(l)).filter((h): h is number => h !== undefined)
    const layers = new Set<string>()
    const side = padSides.get(anchor(via.net, via.at))
    if (side) layers.add(side)
    // A sparse or malformed large via should never cause a board-sized scan
    // over empty grid cells. Switch to filtering existing endpoints in that case.
    const candidates: Array<{ t: PcbTrack; p: Point }> = []
    if (radius <= 8) {
      for (let x = Math.floor(via.at.x - radius); x <= Math.floor(via.at.x + radius); x++)
        for (let y = Math.floor(via.at.y - radius); y <= Math.floor(via.at.y + radius); y++)
          for (const item of bins.get(bin(via.net, x, y)) ?? []) candidates.push(item)
    } else {
      for (const items of bins.values())
        for (const item of items) if (item.t.net === via.net) candidates.push(item)
    }
    for (const { t, p } of candidates) {
      if (distance(p, via.at) > radius + 1e-7) continue
      layers.add(t.layer)
      const degree = (byAnchor.get(anchor(via.net, p)) ?? []).filter(
        (l) => l.layer === t.layer && l.width === t.width,
      ).length
      if (degree === 1) clip(row, t, p, via.at, (q) => distance(q, via.at) <= radius)
    }
    const connected = [...layers]
      .map((l) => heights.get(l))
      .filter(
        (h): h is number => h !== undefined && h >= Math.min(...span) && h <= Math.max(...span),
      )
    if (rules.useViaHeight !== false && connected.length > 1)
      row.via += Math.max(...connected) - Math.min(...connected)
  }
  for (const row of nets.values()) row.total = row.trace + row.via + row.die
  return nets
}

export interface PairSegment {
  start: Point
  end: Point
  width: number
  layer: string
}
export function coupledLength(
  first: PairSegment[],
  second: PairSegment[],
  rules: BoardRules,
  net: string,
) {
  let total = 0
  for (const a of first) {
    const length = distance(a.start, a.end)
    if (!length) continue
    const x = (a.end.x - a.start.x) / length,
      y = (a.end.y - a.start.y) / length
    const along = (p: Point) => (p.x - a.start.x) * x + (p.y - a.start.y) * y
    const cross = (p: Point) => (p.y - a.start.y) * x - (p.x - a.start.x) * y
    const gap = pairDimensions(rules, net, a.layer).gap
    const intervals: Array<[number, number]> = []
    for (const b of second) {
      if (b.layer !== a.layer || Math.abs(cross(b.start) - cross(b.end)) > 0.002) continue
      const edge = Math.abs(cross(b.start)) - (a.width + b.width) / 2
      if (edge < -0.001 || edge > gap + 0.005) continue
      const p = along(b.start),
        q = along(b.end)
      intervals.push([Math.max(0, Math.min(p, q)), Math.min(length, Math.max(p, q))])
    }
    let last = 0
    for (const [from, to] of intervals.sort((p, q) => p[0] - q[0])) {
      total += Math.max(0, to - Math.max(last, from))
      last = Math.max(last, to)
    }
  }
  return total
}
