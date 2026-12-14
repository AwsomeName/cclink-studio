/** Specctra interchange uses a Y-up coordinate system. Names generated here
 * refer only to the captured board revision and never become KiCad net names. */
import { atom, flag, list, lists, num, parseSexpr, str, type SList } from './sexpr'
import { copperLayers, placedPads } from './kicad-pcb-connectivity'
import { footprintToBoard, rotatePoint } from './kicad-pcb-geometry'
import { padOutline } from './kicad-pcb-render'
import { rectCorners } from './kicad-pcb-shapes'
import { arcPoints, expandViaLayers } from './kicad-clearance'
import { netClassOf, trackWidthFor, type BoardRules } from './kicad-rules'
import type { KicadBoard, PcbGraphic } from './kicad-pcb'
import type { Point } from './kicad-schematic'
import type { BoardEditOp, BoardRouteOp } from './kicad-pcb-edit'

export interface AutorouteOptions {
  scope: 'all' | 'nets' | 'footprints'
  selection: string[]
  layers: string[]
  keep: boolean
}
type ViaSize = { size: number; drill: number; span: string[] }
export interface RoutingDesign {
  dsn: string
  names: Map<string, string>
  selected: Set<string>
  layers: Set<string>
  viaTypes: Map<string, ViaSize>
  remove: string[]
  fixedPaths: FixedCopper
  fixedVias: Set<string>
}
const u = (n: number) => Math.round(n * 1e6) / 1000
const xy = (p: Point) => u(p.x) + ' ' + u(-p.y)
const coordinates = (points: Point[]) => points.map(xy).join(' ')
const close = (points: Point[]) => [...points, points[0]]
const same = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 0.000002
// SES may split or merge collinear protected tracks. Index their projected
// intervals so an overlapping portion never becomes a duplicate KiCad segment.
type Interval = [number, number]
class FixedCopper {
  private lines = new Map<string, Interval[]>()

  private projection(net: string, layer: string, width: number, a: Point, b: Point) {
    const dx = b.x - a.x,
      dy = b.y - a.y
    const byX = Math.abs(dx) >= Math.abs(dy)
    const slope = byX ? dy / dx : dx / dy
    const intercept = byX ? a.y - slope * a.x : a.x - slope * a.y
    const key = JSON.stringify([
      net,
      layer,
      u(width),
      byX,
      Math.round(slope * 1e7),
      Math.round(intercept * 1e4),
    ])
    return { key, from: byX ? a.x : a.y, to: byX ? b.x : b.y }
  }

  add(net: string, layer: string, width: number, a: Point, b: Point) {
    if (same(a, b)) return
    const { key, from, to } = this.projection(net, layer, width, a, b)
    const intervals = this.lines.get(key) ?? []
    intervals.push([Math.min(from, to), Math.max(from, to)])
    this.lines.set(key, intervals)
  }

  prepare() {
    for (const [key, spans] of this.lines) {
      const merged: Interval[] = []
      for (const span of spans.sort((a, b) => a[0] - b[0])) {
        const last = merged.at(-1)
        if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1])
        else merged.push(span)
      }
      this.lines.set(key, merged)
    }
  }

  uncovered(net: string, layer: string, width: number, a: Point, b: Point): Point[][] {
    if (same(a, b)) return []
    const { key, from, to } = this.projection(net, layer, width, a, b)
    const spans = this.lines.get(key)
    if (!spans) return [[a, b]]
    let start = Math.min(from, to)
    const end = Math.max(from, to)
    const gaps: Interval[] = []
    let low = 0,
      high = spans.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (spans[mid][1] <= start) low = mid + 1
      else high = mid
    }
    for (let i = low; i < spans.length && spans[i][0] < end && start < end; i++) {
      const [left, right] = spans[i]
      if (left > start) gaps.push([start, left])
      start = Math.max(start, right)
    }
    if (start < end) gaps.push([start, end])
    const at = (v: number): Point => {
      if (v === from) return a
      if (v === to) return b
      const t = (v - from) / (to - from)
      return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }
    }
    if (from > to) gaps.reverse()
    return gaps.map(([left, right]) => (from < to ? [at(left), at(right)] : [at(right), at(left)]))
  }
}
const viaKey = (net: string, p: Point) => JSON.stringify([net, xy(p)])
function edgePaths(g: PcbGraphic): Point[][] {
  const [a, b, c] = g.points
  switch (g.kind) {
    case 'line':
      return [[a, b]]
    case 'rect':
      return [close(rectCorners(a, b))]
    case 'arc':
      return [arcPoints(a, b, c)]
    case 'poly':
      return [close(g.points)]
    case 'circle': {
      const r = Math.hypot(a.x - b.x, a.y - b.y)
      return [
        close(
          Array.from({ length: 96 }, (_, i) => ({
            x: a.x + r * Math.cos((i * Math.PI) / 48),
            y: a.y + r * Math.sin((i * Math.PI) / 48),
          })),
        ),
      ]
    }
    default:
      return []
  }
}
function boundaries(board: KicadBoard) {
  const paths = board.graphics.filter((g) => g.layer === 'Edge.Cuts').flatMap(edgePaths)
  for (const fp of board.footprints)
    for (const g of fp.graphics)
      if (g.layer === 'Edge.Cuts')
        paths.push(...edgePaths(g).map((path) => path.map((p) => footprintToBoard(fp, p))))
  const result: string[] = []
  while (paths.length) {
    const loop = paths.pop()!.slice()
    while (!same(loop[0], loop.at(-1)!)) {
      const j = paths.findIndex((p) => same(loop.at(-1)!, p[0]) || same(loop.at(-1)!, p.at(-1)!))
      if (j < 0) throw new Error('板框未闭合，请先修复 Edge.Cuts')
      const next = paths.splice(j, 1)[0]
      if (!same(loop.at(-1)!, next[0])) next.reverse()
      loop.push(...next.slice(1))
    }
    result.push('(boundary (path pcb 0 ' + coordinates(loop) + '))')
  }
  if (!result.length) throw new Error('自动布线需要闭合板框')
  return result
}

export function exportDsn(
  board: KicadBoard,
  rules: BoardRules,
  options: AutorouteOptions,
): RoutingDesign {
  const copper = copperLayers(board)
  const layers = new Set(options.layers)
  if (!layers.size || [...layers].some((l) => !copper.includes(l)))
    throw new Error('请选择有效的可用铜层')
  const names = new Map(board.nets.filter(Boolean).map((net, i) => ['N' + i, net]))
  const ids = new Map([...names].map(([id, net]) => [net, id]))
  const selected = new Set<string>(),
    selection = new Set(options.selection)
  const pads = placedPads(board)
  const components = new Map<string, Set<string>>()
  for (const p of pads)
    if (selection.has(p.footprint.uuid) && p.pad.net) {
      const refs = components.get(p.pad.net) ?? new Set<string>()
      refs.add(p.footprint.uuid)
      components.set(p.pad.net, refs)
    }
  for (const net of ids.keys())
    if (
      options.scope === 'all' ||
      (options.scope === 'nets' ? selection.has(net) : (components.get(net)?.size ?? 0) >= 2)
    )
      selected.add(net)
  if (!selected.size) throw new Error('所选范围没有可布网络')
  const viaTypes = new Map<string, ViaSize>()
  const viaId = (size: number, drill: number, span = copper) => {
    const id =
      'V' +
      Math.round(size * 1e6) +
      'D' +
      Math.round(drill * 1e6) +
      (span.length === copper.length
        ? ''
        : 'L' + copper.indexOf(span[0]) + 'L' + copper.indexOf(span.at(-1)!))
    viaTypes.set(id, { size, drill, span })
    return id
  }
  const outsideScope = new Set(
    options.scope === 'footprints'
      ? pads.filter((p) => !selection.has(p.footprint.uuid)).map((p) => p.pad.net)
      : [],
  )
  const grouped = new Set(
    lists(board.root, 'group').flatMap((g) =>
      (list(g, 'members')?.items ?? []).flatMap((n) => (n.kind === 'atom' ? [n.value] : [])),
    ),
  )
  const mayReplace = (item: { uuid: string; net: string; node: SList }) =>
    !options.keep &&
    selected.has(item.net) &&
    !outsideScope.has(item.net) &&
    !flag(item.node, 'locked') &&
    !grouped.has(item.uuid)
  const remove: string[] = [],
    fixedPaths = new FixedCopper(),
    fixedVias = new Set<string>()
  const structure = boundaries(board)
  for (const l of copper) structure.push('(layer ' + l + ' (type signal))')
  if (layers.size !== copper.length)
    structure.push(
      '(autoroute_settings (autoroute on) (postroute on) (vias ' +
        (layers.size > 1 ? 'on' : 'off') +
        ') ' +
        copper
          .map(
            (l, i) =>
              `(layer_rule ${l} (active ${layers.has(l) ? 'on' : 'off'}) (preferred_direction ${i % 2 ? 'vertical' : 'horizontal'}))`,
          )
          .join(' ') +
        ')',
    )
  const wires: string[] = [],
    stacks: string[] = [],
    images: string[] = [],
    places: string[] = []

  const pins = new Map<string, string[]>()
  for (const [i, p] of pads.entries()) {
    const local = p.pad
    const id = 'U' + i,
      stack = 'P' + i
    const shapes: string[] = []
    for (const l of p.layers) {
      let forms: string[]
      if (local.shape === 'circle') forms = [`(circle ${l} ${u(local.size.x)})`]
      else if (local.shape === 'custom') {
        const root = list(local.node, 'primitives')
        const primitives = root ? lists(root) : []
        if (
          !primitives.length ||
          primitives.some((s) => s.head !== 'gr_poly' || num(list(s, 'width'), 1) !== 0)
        )
          throw new Error('此自定义焊盘包含尚未支持的图元：' + p.footprint.reference)
        forms = primitives.map((g) => {
          const pts = lists(list(g, 'pts')!, 'xy').map((v) =>
            rotatePoint({ x: num(v, 1), y: num(v, 2) }, local.angle),
          )
          return '(polygon ' + l + ' 0 ' + coordinates(pts) + ')'
        })
      } else if (local.shape === 'oval') {
        const radius = Math.min(local.size.x, local.size.y) / 2,
          dx = local.size.x / 2 - radius,
          dy = local.size.y / 2 - radius
        forms = [
          '(path ' +
            l +
            ' ' +
            u(2 * radius) +
            ' ' +
            coordinates([
              rotatePoint({ x: -dx, y: -dy }, local.angle),
              rotatePoint({ x: dx, y: dy }, local.angle),
            ]) +
            ')',
        ]
      } else if (['rect', 'roundrect'].includes(local.shape))
        forms = ['(polygon ' + l + ' 0 ' + coordinates(padOutline({ x: 0, y: 0 }, local)) + ')']
      else throw new Error('暂不支持导出焊盘形状：' + local.shape)
      shapes.push(...forms.map((f) => '(shape ' + f + ')'))
    }
    if (!shapes.length) continue
    stacks.push('(padstack ' + stack + ' ' + shapes.join(' ') + ' (attach off))')
    images.push('(image ' + id + ' (pin ' + stack + ' 1 0 0))')
    places.push('(component ' + id + ' (place ' + id + ' ' + xy(p.center) + ' front 0))')
    if (
      selected.has(local.net) &&
      (options.scope !== 'footprints' || selection.has(p.footprint.uuid))
    ) {
      const group = pins.get(local.net) ?? []
      group.push(id + '-1')
      pins.set(local.net, group)
    }
  }
  const classes: string[] = [],
    netDefs: string[] = []
  const maxClearance = Math.max(
    rules.board.clearance,
    ...rules.classes.map((c) => c.clearance),
    ...rules.custom.flatMap((c) =>
      c.constraints.filter((r) => r.kind === 'clearance').map((r) => r.min ?? 0),
    ),
    pads.reduce((max, p) => Math.max(max, p.pad.clearance ?? 0), 0),
  )
  // Two microns cover DSN polygon and integer coordinate roundoff.
  const clearance = maxClearance + 0.002
  for (const [id, net] of names) {
    const nc = netClassOf(rules, net)
    const width = Math.max(...[...layers].map((l) => trackWidthFor(rules, net, l).width))
    const via = viaId(
      Math.max(rules.board.viaDiameter, nc.viaDiameter),
      Math.max(rules.board.throughHoleDiameter, nc.viaDrill),
    )
    netDefs.push('(net ' + id + ' (pins ' + (pins.get(net) ?? []).join(' ') + '))')
    classes.push(
      `(class C${id} ${id} (circuit (use_via ${via}) (use_layer ${[...layers].join(' ')})) (rule (width ${u(width)}) (clearance ${u(clearance)})))`,
    )
  }
  for (const t of board.tracks) {
    if (mayReplace(t) && layers.has(t.layer)) {
      remove.push(t.uuid)
      continue
    }
    const points = t.mid ? arcPoints(t.start, t.mid, t.end) : [t.start, t.end]
    for (let i = 1; i < points.length; i++)
      fixedPaths.add(t.net, t.layer, t.width, points[i - 1], points[i])
    wires.push(
      `(wire (path ${t.layer} ${u(t.width)} ${coordinates(points)}) ${ids.has(t.net) ? '(net ' + ids.get(t.net) + ')' : ''} (type protect))`,
    )
  }
  fixedPaths.prepare()
  for (const v of board.vias) {
    const span = expandViaLayers(v.layers, copper)
    if (mayReplace(v) && span.every((l) => layers.has(l))) {
      remove.push(v.uuid)
      continue
    }
    const id = viaId(v.size, v.drill, span)
    fixedVias.add(viaKey(v.net, v.at))
    wires.push(
      `(via ${id} ${xy(v.at)} ${ids.has(v.net) ? '(net ' + ids.get(v.net) + ')' : ''} (type protect))`,
    )
  }
  // Existing copper text has no Specctra glyph primitive. Reserve its glyph
  // envelope on its physical layer, including justification and pen thickness.
  const graphics = [
    ...board.graphics.map((g) => ({ g, fp: null })),
    ...board.footprints.flatMap((fp) => fp.graphics.map((g) => ({ g, fp }))),
  ]
  for (const { g, fp } of graphics) {
    if (!copper.includes(g.layer) || g.hidden) continue
    const place = (p: Point) => (fp ? footprintToBoard(fp, p) : p)
    if (g.kind === 'text') {
      const effects = list(g.node, 'effects'),
        font = list(effects, 'font'),
        size = list(font, 'size')
      const pen = num(list(font, 'thickness'), 1, 0.2)
      const height = num(size, 1, 1),
        width = num(size, 2, height)
      const lines = (g.text ?? '').split('\n')
      const span = Math.max(...lines.map((line) => line.length)) * width * 1.35 + pen * 2
      const high = height * 1.8 * lines.length + pen * 2
      const justify =
        list(effects, 'justify')?.items.map((n) => (n.kind === 'atom' ? n.value : '')) ?? []
      const x = justify.includes('left') ? 0 : justify.includes('right') ? -span : -span / 2
      const y = justify.includes('top') ? 0 : justify.includes('bottom') ? -high : -high / 2
      const center = place(g.points[0])
      const points = rectCorners({ x, y }, { x: x + span, y: y + high }).map((p) => {
        const r = rotatePoint(p, g.angle ?? 0)
        return { x: center.x + r.x, y: center.y + r.y }
      })
      structure.push(
        '(keepout Text' +
          structure.length +
          ' (polygon ' +
          g.layer +
          ' 0 ' +
          coordinates(points) +
          '))',
      )
    } else
      for (const path of edgePaths(g)) {
        const points = path.map(place)
        const shape = g.filled ? 'polygon' : 'path'
        structure.push(
          '(keepout Graphic' +
            structure.length +
            ' (' +
            shape +
            ' ' +
            g.layer +
            ' ' +
            u(g.width) +
            ' ' +
            coordinates(points) +
            '))',
        )
      }
  }
  for (const z of board.zones)
    if (z.keepout && (z.keepout.tracks || z.keepout.vias)) {
      const type =
        z.keepout.tracks && z.keepout.vias
          ? 'keepout'
          : z.keepout.tracks
            ? 'wire_keepout'
            : 'via_keepout'
      for (const l of copper.filter((l) => z.layers.includes(l) || z.layers.includes('*.Cu')))
        structure.push(`(${type} (polygon ${l} 0 ${coordinates(z.outline)}))`)
    }
  for (const [id, v] of viaTypes)
    stacks.push(
      '(padstack ' +
        id +
        ' ' +
        v.span.map((l) => `(shape (circle ${l} ${u(v.size)}))`).join(' ') +
        ' (attach off))',
    )
  structure.push(
    '(via ' +
      [...viaTypes]
        .filter(([, v]) => v.span.length === copper.length)
        .map(([id]) => id)
        .join(' ') +
      ')',
    `(rule (width ${u(rules.classes[0].trackWidth)}) (clearance ${u(clearance)}) (clearance ${u(Math.max(clearance, rules.board.copperEdgeClearance))} (type wire_edge)))`,
  )
  const dsn = [
    '(pcb studio (resolution um 10) (unit um)',
    '(structure ' + structure.join('\n') + ')',
    '(placement ' + places.join('\n') + ')',
    '(library ' + [...images, ...stacks].join('\n') + ')',
    '(network ' + [...netDefs, ...classes].join('\n') + ')',
    '(wiring ' + wires.join('\n') + '))',
  ].join('\n')
  return { dsn, names, selected, layers, viaTypes, remove, fixedPaths, fixedVias }
}

export function importSes(text: string, design: RoutingDesign): BoardEditOp[] {
  const session = parseSexpr(text)
  const routes = list(session, 'routes'),
    network = list(routes, 'network_out'),
    res = list(routes, 'resolution')
  const divisor =
    num(res, 2) *
    ({ um: 1000, mm: 1, mil: 1 / 0.0254, inch: 1 / 25.4 } as Record<string, number>)[str(res, 1)]
  if (session.head !== 'session' || !network || !(divisor > 0))
    throw new Error('无效的 SES 网络或单位')
  const val = (node: SList, i: number) => {
    const raw = atom(node, i)?.value,
      n = raw ? Number(raw) / divisor : NaN
    if (!Number.isFinite(n) || Math.abs(n) > 1e6) throw new Error('SES 坐标超出范围')
    return Math.round(n * 1e6) / 1e6
  }
  const ops: BoardRouteOp[] = []
  for (const n of lists(network, 'net')) {
    const id = str(n, 1),
      net = design.names.get(id)
    if (!net) throw new Error('未知 SES 网络：' + id)
    if (!design.selected.has(net)) continue
    const groups = new Map<number, Array<{ layer: string; points: Point[] }>>()
    const vias: Array<{ at: Point; size: number; drill: number }> = []
    for (const w of lists(n, 'wire')) {
      if (str(list(w, 'type'), 1) === 'protect') continue
      const path = list(w, 'path')
      if (!path || path.items.length < 7 || path.items.length % 2 !== 1)
        throw new Error('无效的 SES 走线')
      const layer = str(path, 1),
        width = val(path, 2)
      const runs = groups.get(width) ?? []
      const initialRuns = runs.length
      if (width <= 0) throw new Error('无效的 SES 走线宽度')
      let previous: Point | undefined
      for (let i = 3; i < path.items.length; i += 2) {
        const point = { x: val(path, i), y: -val(path, i + 1) }
        if (previous)
          for (const points of design.fixedPaths.uncovered(net, layer, width, previous, point))
            runs.push({ layer, points })
        previous = point
      }
      if (runs.length > initialRuns && !design.layers.has(layer))
        throw new Error('结果使用了禁止布线的铜层：' + layer)
      groups.set(width, runs)
    }
    for (const v of lists(n, 'via')) {
      const at = { x: val(v, 2), y: -val(v, 3) },
        size = design.viaTypes.get(str(v, 1))
      if (design.fixedVias.has(viaKey(net, at))) continue
      if (!size) throw new Error('未知 SES 过孔类型')
      if (design.layers.size === 1) throw new Error('单层布线结果包含新过孔')
      if (size.span.length < 2 || !size.span.includes('F.Cu') || !size.span.includes('B.Cu'))
        throw new Error('不支持新增盲孔或埋孔')
      vias.push({ at, size: size.size, drill: size.drill })
    }
    if (vias.length && !groups.size) groups.set(0.25, [])
    for (const [width, runs] of groups)
      if (runs.length || vias.length)
        ops.push({ op: 'add_route', net, width, runs, vias: vias.splice(0) })
  }
  if (!ops.length) return []
  const result: BoardEditOp[] = []
  if (design.remove.length) result.push({ op: 'delete_board_items', uuids: design.remove })
  result.push({ op: 'add_routes', routes: ops })
  return result
}
