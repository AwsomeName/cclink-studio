/**
 * Live clearance checks while routing (ADR 0054, P2): the copper a new track or via would add is
 * measured against other nets' tracks, vias and pads on the same layer, the board edge, holes and
 * rule areas, with the clearance KiCad's rules require (`kicad-rules.ts`). Zone fills are not
 * obstacles: KiCad refills zones around new copper. KiCad's DRC after saving stays the authority;
 * `kicad-clearance.test.ts` compares the two on KiCad's own demo board.
 */
import type { KicadBoard, PcbPad } from './kicad-pcb'
import { copperLayers, expandLayers, insidePolygon } from './kicad-pcb-connectivity'
import { footprintToBoard } from './kicad-pcb-geometry'
import { padOutline } from './kicad-pcb-render'
import { circleThrough, rectCorners, segmentDistance } from './kicad-pcb-shapes'
import { clearanceBetween, type BoardRules, type RuleItem } from './kicad-rules'
import type { Point } from './kicad-schematic'

export type ViolationKind = 'clearance' | 'short' | 'edge' | 'hole' | 'keepout' | 'width'

export interface Violation {
  kind: ViolationKind
  /** What the new copper comes too close to ("焊盘 R1.2（GND）"). */
  other: string
  required: number
  actual: number
  /** Where it happens (closest point on the new copper). */
  at: Point
  /** Rule source ("网络类 Default", "规则 hv", "板设置：铜到板边"). */
  source: string
  /** uuid of the other item, when it has one. */
  uuid: string
}

export type ClearanceShape =
  | { kind: 'capsule'; a: Point; b: Point; radius: number }
  | { kind: 'circle'; center: Point; radius: number }
  | { kind: 'polygon'; points: Point[] }
  | { kind: 'polyline'; points: Point[] }

interface Obstacle {
  type: RuleItem['type']
  net: string
  /** Copper layers it is on ('*' for every layer: edges, holes). */
  layers: Set<string> | '*'
  shape: ClearanceShape
  box: { minX: number; minY: number; maxX: number; maxY: number }
  label: string
  uuid: string
  /** Local clearance override (pads). */
  local?: number
  /** Rule areas: only these kinds of new copper are refused. */
  keepout?: { tracks: boolean; vias: boolean }
}

// ---------- geometry ----------

function segmentSegmentDistance(a: Point, b: Point, c: Point, d: Point): number {
  if (segmentsIntersect(a, b, c, d)) return 0
  return Math.min(
    segmentDistance(a, c, d),
    segmentDistance(b, c, d),
    segmentDistance(c, a, b),
    segmentDistance(d, a, b),
  )
}

function orientation(p: Point, q: Point, r: Point): number {
  const value = (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y)
  return Math.abs(value) < 1e-12 ? 0 : value > 0 ? 1 : 2
}

function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const o1 = orientation(a, b, c)
  const o2 = orientation(a, b, d)
  const o3 = orientation(c, d, a)
  const o4 = orientation(c, d, b)
  return o1 !== o2 && o3 !== o4 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0
}

/** Distance from segment a–b (zero width) to the edge of `shape`; 0 when they overlap. */
function distanceTo(shape: ClearanceShape, a: Point, b: Point): number {
  switch (shape.kind) {
    case 'capsule':
      return Math.max(0, segmentSegmentDistance(a, b, shape.a, shape.b) - shape.radius)
    case 'circle':
      return Math.max(0, segmentDistance(shape.center, a, b) - shape.radius)
    case 'polygon': {
      if (insidePolygon(a, shape.points) || insidePolygon(b, shape.points)) return 0
      let best = Infinity
      const points = shape.points
      for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1)
        best = Math.min(best, segmentSegmentDistance(a, b, points[j], points[i]))
      return best
    }
    case 'polyline': {
      let best = Infinity
      for (let i = 1; i < shape.points.length; i += 1)
        best = Math.min(best, segmentSegmentDistance(a, b, shape.points[i - 1], shape.points[i]))
      return best
    }
  }
}

/** Closest point of segment a–b to the shape (for markers). */
function closestOn(shape: ClearanceShape, a: Point, b: Point): Point {
  const target =
    shape.kind === 'circle'
      ? shape.center
      : shape.kind === 'capsule'
        ? { x: (shape.a.x + shape.b.x) / 2, y: (shape.a.y + shape.b.y) / 2 }
        : shape.points.reduce(
            (best, point) =>
              segmentDistance(point, a, b) < segmentDistance(best, a, b) ? point : best,
            shape.points[0],
          )
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t =
    length === 0
      ? 0
      : Math.max(0, Math.min(1, ((target.x - a.x) * dx + (target.y - a.y) * dy) / length))
  return { x: a.x + t * dx, y: a.y + t * dy }
}

function boxOf(points: Point[], pad: number): Obstacle['box'] {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of points) {
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad }
}

/** An arc start → mid → end as a polyline (KiCad's max error is 5 µm; 32 pieces is finer). */
export function arcPoints(start: Point, mid: Point, end: Point): Point[] {
  const circle = circleThrough(start, mid, end)
  if (!circle) return [start, end]
  const angle = (p: Point): number => Math.atan2(p.y - circle.center.y, p.x - circle.center.x)
  const from = angle(start)
  const turn = (value: number): number =>
    (((value - from) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
  const to = turn(angle(end))
  const sweep = turn(angle(mid)) <= to ? to : to - Math.PI * 2
  return Array.from({ length: 33 }, (_, index) => ({
    x: circle.center.x + Math.cos(from + (sweep * index) / 32) * circle.radius,
    y: circle.center.y + Math.sin(from + (sweep * index) / 32) * circle.radius,
  }))
}

// ---------- the index ----------

const CELL = 2

export interface NewCopper {
  type: 'track' | 'via'
  net: string
  /** track: one copper layer; via: every copper layer it spans. */
  layers: string[]
  /** track: start/end; via: centre twice. */
  a: Point
  b: Point
  /** Half the track width, or the via radius. */
  radius: number
  /** Via drill radius (hole clearances). */
  drill?: number
}

export class ClearanceIndex {
  private readonly obstacles: Obstacle[] = []
  private readonly grid = new Map<string, number[]>()
  private readonly maxClearance: number

  constructor(
    board: KicadBoard,
    private readonly rules: BoardRules,
    /** Items left out (e.g. tracks being dragged). */
    skip: ReadonlySet<string> = new Set(),
  ) {
    const copper = copperLayers(board)
    for (const footprint of board.footprints) {
      for (const pad of footprint.pads) {
        if (skip.has(footprint.uuid)) continue
        const center = footprintToBoard(footprint, pad.at)
        const layers = new Set(expandLayers(pad.layers, copper))
        const label = `焊盘 ${footprint.reference}.${pad.number}${pad.net ? `（${pad.net}）` : ''}`
        if (layers.size && pad.type !== 'np_thru_hole') {
          this.add({
            type: 'pad',
            net: pad.net,
            layers,
            shape: padShape(center, pad),
            box: boxOf([center], Math.max(pad.size.x, pad.size.y) / 2 + 0.01),
            label,
            uuid: pad.uuid,
            ...(pad.clearance !== undefined && pad.clearance > 0 ? { local: pad.clearance } : {}),
          })
        }
        if (pad.drill > 0) {
          this.add({
            type: 'hole',
            net: pad.type === 'np_thru_hole' ? '' : pad.net,
            layers: '*',
            shape: { kind: 'circle', center, radius: pad.drill / 2 },
            box: boxOf([center], pad.drill / 2),
            label: `孔 ${footprint.reference}.${pad.number || '（安装孔）'}`,
            uuid: pad.uuid,
          })
        }
      }
    }
    for (const track of board.tracks) {
      if (skip.has(track.uuid)) continue
      const points = track.mid
        ? arcPoints(track.start, track.mid, track.end)
        : [track.start, track.end]
      for (let index = 1; index < points.length; index += 1) {
        this.add({
          type: 'track',
          net: track.net,
          layers: new Set([track.layer]),
          shape: {
            kind: 'capsule',
            a: points[index - 1],
            b: points[index],
            radius: track.width / 2,
          },
          box: boxOf([points[index - 1], points[index]], track.width / 2),
          label: `走线${track.net ? `（${track.net}）` : ''}`,
          uuid: track.uuid,
        })
      }
    }
    for (const via of board.vias) {
      if (skip.has(via.uuid)) continue
      this.add({
        type: 'via',
        net: via.net,
        layers: new Set(expandViaLayers(via.layers, copper)),
        shape: { kind: 'circle', center: via.at, radius: via.size / 2 },
        box: boxOf([via.at], via.size / 2),
        label: `过孔${via.net ? `（${via.net}）` : ''}`,
        uuid: via.uuid,
      })
      this.add({
        type: 'hole',
        net: via.net,
        layers: '*',
        shape: { kind: 'circle', center: via.at, radius: via.drill / 2 },
        box: boxOf([via.at], via.drill / 2),
        label: `过孔孔${via.net ? `（${via.net}）` : ''}`,
        uuid: via.uuid,
      })
    }
    for (const graphic of board.graphics) {
      if (graphic.layer !== 'Edge.Cuts' || graphic.kind === 'text') continue
      const [a, b, c] = graphic.points
      const points =
        graphic.kind === 'line'
          ? [a, b]
          : graphic.kind === 'rect'
            ? [...rectCorners(a, b), a]
            : graphic.kind === 'arc'
              ? arcPoints(a, b, c)
              : graphic.kind === 'circle'
                ? Array.from({ length: 65 }, (_, index) => {
                    const radius = Math.hypot(b.x - a.x, b.y - a.y)
                    const angle = (index / 64) * Math.PI * 2
                    return { x: a.x + Math.cos(angle) * radius, y: a.y + Math.sin(angle) * radius }
                  })
                : [...graphic.points, graphic.points[0]]
      for (let index = 1; index < points.length; index += 1) {
        this.add({
          type: 'edge',
          net: '',
          layers: '*',
          shape: { kind: 'polyline', points: [points[index - 1], points[index]] },
          box: boxOf([points[index - 1], points[index]], 0),
          label: '板框',
          uuid: graphic.uuid,
        })
      }
    }
    for (const zone of board.zones) {
      if (!zone.keepout || (!zone.keepout.tracks && !zone.keepout.vias) || zone.outline.length < 3)
        continue
      this.add({
        type: 'zone',
        net: '',
        layers: new Set(zone.layers.flatMap((layer) => (layer.includes('*') ? copper : [layer]))),
        shape: { kind: 'polygon', points: zone.outline },
        box: boxOf(zone.outline, 0),
        label: '禁布区',
        uuid: zone.uuid,
        keepout: { tracks: zone.keepout.tracks, vias: zone.keepout.vias },
      })
    }
    this.maxClearance = Math.max(
      rules.board.clearance,
      rules.board.copperEdgeClearance,
      rules.board.holeClearance,
      rules.board.holeToHole,
      ...rules.classes.map((item) => item.clearance),
      ...rules.custom.flatMap((rule) => rule.constraints.map((constraint) => constraint.min ?? 0)),
      ...this.obstacles.map((obstacle) => obstacle.local ?? 0),
    )
  }

  private add(obstacle: Obstacle): void {
    const index = this.obstacles.length
    this.obstacles.push(obstacle)
    const { minX, minY, maxX, maxY } = obstacle.box
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx += 1) {
      for (let cy = Math.floor(minY / CELL); cy <= Math.floor(maxY / CELL); cy += 1) {
        const key = `${cx},${cy}`
        const bucket = this.grid.get(key)
        if (bucket) bucket.push(index)
        else this.grid.set(key, [index])
      }
    }
  }

  private near(a: Point, b: Point, reach: number): Obstacle[] {
    const seen = new Set<number>()
    const found: Obstacle[] = []
    const x0 = Math.floor((Math.min(a.x, b.x) - reach) / CELL)
    const x1 = Math.floor((Math.max(a.x, b.x) + reach) / CELL)
    const y0 = Math.floor((Math.min(a.y, b.y) - reach) / CELL)
    const y1 = Math.floor((Math.max(a.y, b.y) + reach) / CELL)
    for (let cx = x0; cx <= x1; cx += 1) {
      for (let cy = y0; cy <= y1; cy += 1) {
        for (const index of this.grid.get(`${cx},${cy}`) ?? []) {
          if (seen.has(index)) continue
          seen.add(index)
          found.push(this.obstacles[index])
        }
      }
    }
    return found
  }

  /** Actual colliding obstacle geometry in the same spatial cells used by DRC. */
  obstacleShapes(copper: NewCopper, violation: Violation): ClearanceShape[] {
    return this.near(copper.a, copper.b, copper.radius + this.maxClearance + 0.05)
      .filter(
        (o) =>
          o.uuid === violation.uuid &&
          (o.layers === '*' || copper.layers.some((l) => o.layers !== '*' && o.layers.has(l))) &&
          distanceTo(o.shape, copper.a, copper.b) <= copper.radius + violation.required + 1e-6,
      )
      .map((o) => o.shape)
  }

  /** Every rule the new copper breaks, worst first per other item. */
  check(copper: NewCopper, skip?: ReadonlySet<string>): Violation[] {
    const reach = copper.radius + this.maxClearance + 0.05
    const violations = new Map<string, Violation>()
    const keep = (violation: Violation): void => {
      const key = `${violation.uuid}:${violation.kind}`
      const existing = violations.get(key)
      if (!existing || violation.actual < existing.actual) violations.set(key, violation)
    }
    for (const obstacle of this.near(copper.a, copper.b, reach)) {
      if (skip?.has(obstacle.uuid)) continue
      const sharesLayer =
        obstacle.layers === '*' ||
        copper.layers.some((layer) => (obstacle.layers as Set<string>).has(layer))
      if (!sharesLayer) continue
      const edgeDistance = distanceTo(obstacle.shape, copper.a, copper.b)
      if (obstacle.type === 'zone') {
        const refused = copper.type === 'track' ? obstacle.keepout?.tracks : obstacle.keepout?.vias
        if (refused && edgeDistance - copper.radius <= 0) {
          keep({
            kind: 'keepout',
            other: obstacle.label,
            required: 0,
            actual: 0,
            at: closestOn(obstacle.shape, copper.a, copper.b),
            source: '禁布区',
            uuid: obstacle.uuid,
          })
        }
        continue
      }
      if (obstacle.type === 'edge') {
        const rule = clearanceBetween(this.rules, item(copper), {
          type: 'edge',
          net: '',
          layer: 'Edge.Cuts',
        })
        const actual = edgeDistance - copper.radius
        if (actual < rule.value - 1e-6)
          keep({
            kind: 'edge',
            other: obstacle.label,
            required: rule.value,
            actual: Math.max(0, actual),
            at: closestOn(obstacle.shape, copper.a, copper.b),
            source: rule.source,
            uuid: obstacle.uuid,
          })
        continue
      }
      if (obstacle.type === 'hole') {
        // Copper of the hole's own net may reach it; anything else keeps the hole clearance.
        if (obstacle.net && obstacle.net === copper.net) continue
        const rule = clearanceBetween(this.rules, item(copper), {
          type: 'hole',
          net: obstacle.net,
          layer: '*',
        })
        const actual = edgeDistance - copper.radius
        if (rule.value > 0 && actual < rule.value - 1e-6)
          keep({
            kind: 'hole',
            other: obstacle.label,
            required: rule.value,
            actual: Math.max(0, actual),
            at: closestOn(obstacle.shape, copper.a, copper.b),
            source: rule.source,
            uuid: obstacle.uuid,
          })
        continue
      }
      if (obstacle.net && obstacle.net === copper.net) continue
      const layer =
        copper.layers.find(
          (name) => obstacle.layers === '*' || (obstacle.layers as Set<string>).has(name),
        ) ?? copper.layers[0]
      const rule = clearanceBetween(
        this.rules,
        { ...item(copper), layer },
        { type: obstacle.type, net: obstacle.net, layer },
      )
      const required = Math.max(rule.value, obstacle.local ?? 0)
      const source =
        obstacle.local !== undefined && obstacle.local > rule.value ? '焊盘自身间距' : rule.source
      const actual = edgeDistance - copper.radius
      if (actual <= 1e-9) {
        keep({
          kind: 'short',
          other: obstacle.label,
          required,
          actual: 0,
          at: closestOn(obstacle.shape, copper.a, copper.b),
          source,
          uuid: obstacle.uuid,
        })
      } else if (actual < required - 1e-6) {
        keep({
          kind: 'clearance',
          other: obstacle.label,
          required,
          actual,
          at: closestOn(obstacle.shape, copper.a, copper.b),
          source,
          uuid: obstacle.uuid,
        })
      }
    }
    return [...violations.values()].sort((x, y) => x.actual - y.actual)
  }
}

function item(copper: NewCopper): RuleItem {
  return { type: copper.type, net: copper.net, layer: copper.layers[0] }
}

export function expandViaLayers(layers: string[], copper: string[]): string[] {
  // A through via spans every copper layer between its two named layers.
  if (layers.length < 2) return copper
  const first = copper.indexOf(layers[0])
  const last = copper.indexOf(layers[1])
  if (first < 0 || last < 0) return copper
  return copper.slice(Math.min(first, last), Math.max(first, last) + 1)
}

function padShape(center: Point, pad: PcbPad): ClearanceShape {
  if (pad.shape === 'circle') return { kind: 'circle', center, radius: pad.size.x / 2 }
  return { kind: 'polygon', points: padOutline(center, pad) }
}

/** A message for the first violation, e.g. "与 焊盘 R1.2（GND）间距 0.12 mm < 0.2 mm（网络类 Default）". */
export function describeViolation(violation: Violation): string {
  const mm = (value: number): string => `${Math.round(value * 1000) / 1000} mm`
  switch (violation.kind) {
    case 'short':
      return `碰到 ${violation.other}（短路）`
    case 'keepout':
      return `进入${violation.other}`
    case 'edge':
      return `离板框 ${mm(violation.actual)} < ${mm(violation.required)}（${violation.source}）`
    case 'hole':
      return `离 ${violation.other} ${mm(violation.actual)} < ${mm(violation.required)}（${violation.source}）`
    default:
      return `与 ${violation.other} 间距 ${mm(violation.actual)} < ${mm(violation.required)}（${violation.source}）`
  }
}
