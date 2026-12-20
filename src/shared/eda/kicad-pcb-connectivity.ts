/**
 * Copper connectivity and the ratsnest of a KiCad board, following KiCad's rules: items of the
 * same net connect where their copper overlaps on a shared layer; each filled zone island is its own conductor. Pads
 * of one net in different clusters are joined by ratsnest lines (a minimum spanning tree over
 * the clusters, nearest pads first). Checked against `kicad-cli pcb drc` unconnected items.
 */
import {
  arcContacts,
  copperArc,
  copperContact,
  distanceFromArc,
  contactEpsilon,
  visitCopperCells,
  crossingPoint,
  padShape,
  touches,
  type ClearanceShape,
} from './kicad-copper-geometry'
import { footprintToBoard, rotatePoint } from './kicad-pcb-geometry'
import type { KicadBoard, PcbFootprint, PcbPad, PcbTrack, PcbVia, PcbZone } from './kicad-pcb'
import type { Point } from './kicad-schematic'

export { insidePolygon } from './kicad-copper-geometry'

export interface PlacedPad {
  footprint: PcbFootprint
  pad: PcbPad
  center: Point
  layers: string[]
}

export interface RatsnestLine {
  net: string
  from: Point
  to: Point
  /** Footprint reference and pad number at each end. */
  fromPad: string
  toPad: string
}

export interface BoardConnectivity {
  pads: PlacedPad[]
  ratsnest: RatsnestLine[]
  /** Net of each track / via / zone uuid, and pad key `${footprintUuid}:${number}`. */
  itemNet: Map<string, string>
}

export function copperLayers(board: Pick<KicadBoard, 'layers'>): string[] {
  const named = board.layers
    .filter((layer) => layer.name.endsWith('.Cu'))
    .map((layer) => layer.name)
  return named.length ? named : ['F.Cu', 'B.Cu']
}

export function expandLayers(layers: string[], copper: string[]): string[] {
  const result = new Set<string>()
  for (const layer of layers) {
    if (layer === '*.Cu' || layer === 'F&B.Cu') copper.forEach((name) => result.add(name))
    else if (layer.endsWith('.Cu')) result.add(layer)
  }
  return [...result]
}

export function placedPads(board: KicadBoard): PlacedPad[] {
  const copper = copperLayers(board)
  return board.footprints.flatMap((footprint) =>
    footprint.pads.map((pad) => ({
      footprint,
      pad,
      center: footprintToBoard(footprint, pad.at),
      layers: expandLayers(pad.layers, copper),
    })),
  )
}

const padShapes = new WeakMap<PlacedPad, ReturnType<typeof padShape>>()
function shapeOf(p: PlacedPad) {
  let shape = padShapes.get(p)
  if (!shape) {
    shape = padShape(p.center, p.pad)
    padShapes.set(p, shape)
  }
  return shape
}
export function insidePad(placed: PlacedPad, point: Point, slack = 0): boolean {
  const size = placed.pad.size
  const r =
    (placed.pad.angle ? Math.hypot(size.x, size.y) : Math.max(size.x, size.y)) / 2 +
    slack +
    contactEpsilon
  if (Math.abs(placed.center.x - point.x) > r || Math.abs(placed.center.y - point.y) > r)
    return false
  return touches(shapeOf(placed), point, point, slack)
}

export function expandViaLayers(layers: string[], copper: string[]): string[] {
  // A through via spans every copper layer between its two named layers.
  if (layers.length < 2) return copper
  const first = copper.indexOf(layers[0])
  const last = copper.indexOf(layers[1])
  if (first < 0 || last < 0) return copper
  return copper.slice(Math.min(first, last), Math.max(first, last) + 1)
}

// A branch can touch the flank of a trace without its endpoint being on the
// centreline. Keep the projection as a joint; never move the branch to snap it.
export function interiorJoints(
  board: Pick<KicadBoard, 'tracks' | 'vias' | 'layers'>,
  track: PcbTrack,
  pads: PlacedPad[],
  moving?: ReadonlySet<Point>,
  translating?: ReadonlySet<PcbTrack>,
  pin?: (other: PcbTrack) => void,
): Point[] {
  const { start, end, width, layer, net } = track
  const dx = end.x - start.x,
    dy = end.y - start.y
  const length2 = dx * dx + dy * dy
  if (!length2 || track.mid || !net) return []
  const left = Math.min(start.x, end.x) - width / 2 - contactEpsilon,
    right = Math.max(start.x, end.x) + width / 2 + contactEpsilon
  const top = Math.min(start.y, end.y) - width / 2 - contactEpsilon,
    bottom = Math.max(start.y, end.y) + width / 2 + contactEpsilon
  const near = (a: Point, r: number, b = a) =>
    Math.max(a.x, b.x) + r >= left &&
    Math.min(a.x, b.x) - r <= right &&
    Math.max(a.y, b.y) + r >= top &&
    Math.min(a.y, b.y) - r <= bottom
  const anchors = new Map<string, Point>()
  function add(point: Point, reach: number, pad?: PlacedPad) {
    if (moving?.has(point)) return
    const fraction = ((point.x - start.x) * dx + (point.y - start.y) * dy) / length2
    if (fraction <= 0 || fraction >= 1) return
    const x = Math.round((start.x + fraction * dx) * 1e6) / 1e6
    const y = Math.round((start.y + fraction * dy) * 1e6) / 1e6
    if ((x === start.x && y === start.y) || (x === end.x && y === end.y)) return
    if (
      pad
        ? insidePad(pad, { x, y }, width / 2)
        : Math.hypot(x - point.x, y - point.y) <= width / 2 + reach + contactEpsilon
    ) {
      anchors.set(x + ',' + y, { x, y })
      return true
    }
  }
  for (const other of board.tracks) {
    if (other.uuid === track.uuid || other.net !== net || other.layer !== layer) continue
    if (!other.mid && !near(other.start, other.width / 2, other.end)) continue
    // A crossing has no endpoint identity of its own. It travels only
    // when both complete spans translate without a stationary anchor.
    const travel = translating?.has(track) && translating.has(other)
    if (travel && !pin) continue
    add(other.start, other.width / 2)
    add(other.end, other.width / 2)
    function crossing(p: Point) {
      if (travel) pin?.(other)
      add(p, 0)
    }
    const arc = other.mid && copperArc(other.start, other.mid, other.end, other.width / 2)
    if (arc) {
      for (const p of arcContacts(arc, start, end)) if (touches(arc, p, p, width / 2)) crossing(p)
    } else {
      const cross = crossingPoint(start, end, other.start, other.end)
      if (cross) crossing(cross)
    }
  }
  const copper = copperLayers(board)
  for (const via of board.vias)
    if (
      via.net === net &&
      near(via.at, via.size / 2) &&
      expandViaLayers(via.layers, copper).includes(layer)
    )
      add(via.at, via.size / 2)
  for (const pad of pads) {
    if (
      pad.pad.type === 'np_thru_hole' ||
      pad.pad.net !== net ||
      !pad.layers.includes(layer) ||
      moving?.has(pad.center)
    )
      continue
    if (!near(pad.center, (pad.pad.size.x + pad.pad.size.y) / 2)) continue
    if (
      (!moving?.has(start) && insidePad(pad, start, width / 2)) ||
      (!moving?.has(end) && insidePad(pad, end, width / 2))
    )
      continue
    const shape = shapeOf(pad)
    if (!touches(shape, start, end, width / 2)) continue
    if (add(pad.center, 0, pad) || shape.kind !== 'polygon') continue
    // The perpendicular from a rotated pad centre may miss the part
    // actually contacted. Keep a point on the contacting edge instead.
    for (let i = 0; i < shape.points.length; i++) {
      const v = shape.points[i]
      const cross = crossingPoint(start, end, v, shape.points[(i + 1) % shape.points.length])
      if (add(cross ?? v, 0, pad)) break
    }
  }
  return [...anchors.values()].sort((a, b) => (a.x - b.x) * dx + (a.y - b.y) * dy)
}

/**
 * Point-in-polygon for large zone fills: edges are bucketed into horizontal bands, so a test
 * only looks at the edges its horizontal ray can cross.
 */
function polygonIndex(polygon: Point[]) {
  const band = 0.5
  let minY = Infinity
  for (const point of polygon) minY = Math.min(minY, point.y)
  const bands = new Map<number, Array<[Point, Point]>>()
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i]
    const b = polygon[j]
    const edge: [Point, Point] = [a, b]
    const from = Math.floor((Math.min(a.y, b.y) - minY) / band)
    const to = Math.floor((Math.max(a.y, b.y) - minY) / band)
    for (let index = from; index <= to; index += 1) {
      const bucket = bands.get(index)
      if (bucket) bucket.push(edge)
      else bands.set(index, [edge])
    }
  }
  const inside = (point: Point) => {
    const edges = bands.get(Math.floor((point.y - minY) / band))
    if (!edges) return false
    let inside = false
    for (const [a, b] of edges) {
      if (
        a.y > point.y !== b.y > point.y &&
        point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
      ) {
        inside = !inside
      }
    }
    return inside
  }
  // A narrow spoke can cross a straight pad side between all its vertices.
  // Test the actual fill boundary, reusing the point index for nearby edges.
  const hitsPad = (pad: Conductor) => {
    if (inside(pad.anchors[0])) return true
    const { minX, maxX, minY: top, maxY: bottom } = pad.box
    // Every band crossed by a long edge references the same pair. Test
    // that edge only once, even for a pad spanning hundreds of bands.
    const first = Math.floor((top - minY - contactEpsilon) / band)
    const last = Math.floor((bottom - minY + contactEpsilon) / band)
    const seen = new Set<[Point, Point]>()
    for (let i = first; i <= last; i++) {
      for (const edge of bands.get(i) ?? []) {
        if (seen.has(edge)) continue
        seen.add(edge)
        const [a, b] = edge
        if (
          Math.min(a.x, b.x) > maxX + contactEpsilon ||
          Math.max(a.x, b.x) < minX - contactEpsilon
        )
          continue
        if (touches(pad.shape!, a, b, 0)) return true
      }
    }
    return false
  }
  return { inside, hitsPad }
}

interface Conductor {
  /**
   * Identity as KiCad items are told apart here: items with the same key (pads with the same
   * number and no uuid, tracks without uuid) count as one conductor.
   */
  key: string
  net: string
  zone: boolean
  layers: string[]
  /** Anchors that connect to whatever copper they touch. */
  anchors: Point[]
  /** Each non-zone conductor has one analytic shape. */
  shape: ClearanceShape | null
  /**
   * Points on the item's own edge: a zone fill reaches a pad or via through thermal spokes,
   * which touch its edge, not its centre.
   */
  edge?: Point[]
  placed?: PlacedPad
  contains?: (point: Point) => boolean
  hitsPad?: (pad: Conductor) => boolean
  box: { minX: number; minY: number; maxX: number; maxY: number }
}

/**
 * Keeps the conductors built for each board item model (zone fill indexes are the costly
 * part), so after an edit read by `IncrementalBoardParser` only changed items are rebuilt.
 */
export interface BoardConnectivityCache {
  copper: string
  parts: WeakMap<object, { conductors: Conductor[]; placed?: PlacedPad[] }>
  /** The zone fill conductors `zoneHits` was found against. */
  zones: Conductor[]
  /** Zone fills each conductor touches (point-in-fill tests are the costly part). */
  zoneHits: WeakMap<Conductor, Conductor[]>
}

export function createBoardConnectivityCache(): BoardConnectivityCache {
  return { copper: '', parts: new WeakMap(), zones: [], zoneHits: new WeakMap() }
}

const CELL = 2

function ringPoints(center: Point, radius: number): Point[] {
  return Array.from({ length: 8 }, (_, index) => {
    const angle = (index * Math.PI) / 4
    return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius }
  })
}

function boxOf(points: Point[], pad: number): Conductor['box'] {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of points) {
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad }
}

/**
 * Points just outside the pad outline (side midpoints and corners, or a ring): a zone reaches
 * a pad through thermal spokes that start at its edge; a pad kept clear of the zone has a
 * clearance gap there instead.
 */
function padEdge(placed: PlacedPad): Point[] {
  const hx = placed.pad.size.x / 2 + 0.02
  const hy = placed.pad.size.y / 2 + 0.02
  if (placed.pad.shape === 'circle') return ringPoints(placed.center, hx)
  if (placed.pad.chamfer) return [] // Exact fill contact in zoneHits.
  const inset = placed.pad.shape === 'oval' || placed.pad.shape === 'roundrect' ? 0.7 : 1
  const local = [
    { x: hx, y: 0 },
    { x: -hx, y: 0 },
    { x: 0, y: hy },
    { x: 0, y: -hy },
    { x: hx * inset, y: hy * inset },
    { x: -hx * inset, y: hy * inset },
    { x: hx * inset, y: -hy * inset },
    { x: -hx * inset, y: -hy * inset },
  ]
  return local.map((point) => {
    const rotated = rotatePoint(point, placed.pad.angle)
    return { x: placed.center.x + rotated.x, y: placed.center.y + rotated.y }
  })
}

function padConductors(footprint: PcbFootprint, copper: string[]) {
  const placed = footprint.pads.map((pad) => ({
    footprint,
    pad,
    center: footprintToBoard(footprint, pad.at),
    layers: expandLayers(pad.layers, copper),
  }))
  const conductors: Conductor[] = []
  for (const item of placed) {
    if (!item.pad.net || item.pad.type === 'np_thru_hole') continue
    const reach = Math.hypot(item.pad.size.x, item.pad.size.y) / 2
    const shape = shapeOf(item)
    // A diagonal-sized square for a long, thin pad visits remote islands.
    // Include the true extrema of the remaining rounded corners as well.
    const box =
      shape.kind === 'polygon' && shape.corners
        ? boxOf([...shape.points, ...shape.corners.flatMap((arc) => arc.points)], 0)
        : {
            minX: item.center.x - reach,
            minY: item.center.y - reach,
            maxX: item.center.x + reach,
            maxY: item.center.y + reach,
          }
    conductors.push({
      key: `pad:${footprint.uuid}:${item.pad.number}:${item.pad.uuid}`,
      net: item.pad.net,
      zone: false,
      layers: item.layers,
      anchors: [item.center],
      shape,
      edge: padEdge(item),
      placed: item,
      box,
    })
  }
  return { conductors, placed }
}

function trackConductors(track: PcbTrack): Conductor[] {
  if (!track.net) return []
  const half = track.width / 2
  const arc = track.mid && copperArc(track.start, track.mid, track.end, half)
  const points = arc ? arc.points : [track.start, track.end]
  return [
    {
      key: `track:${track.uuid}`,
      net: track.net,
      zone: false,
      layers: [track.layer],
      anchors: [track.start, track.end],
      shape: arc || { kind: 'capsule', a: track.start, b: track.end, radius: half },
      box: boxOf(points, half),
    },
  ]
}

function viaConductors(via: PcbVia, copper: string[]): Conductor[] {
  if (!via.net) return []
  const half = via.size / 2
  return [
    {
      key: `via:${via.uuid}`,
      net: via.net,
      zone: false,
      layers: expandViaLayers(via.layers, copper),
      anchors: [via.at],
      shape: { kind: 'circle', center: via.at, radius: half },
      edge: ringPoints(via.at, half + 0.02),
      box: {
        minX: via.at.x - half,
        minY: via.at.y - half,
        maxX: via.at.x + half,
        maxY: via.at.y + half,
      },
    },
  ]
}

function zoneConductors(zone: PcbZone): Conductor[] {
  if (!zone.net) return []
  const conductors: Conductor[] = []
  zone.filled.forEach((island, index) => {
    if (island.points.length < 3) return
    const { inside, hitsPad } = polygonIndex(island.points)
    conductors.push({
      key: `zone:${zone.uuid}:${index}`,
      net: zone.net,
      zone: true,
      layers: [island.layer],
      anchors: [],
      shape: null,
      contains: inside,
      hitsPad,
      box: boxOf(island.points, 0),
    })
  })
  return conductors
}

function overlap(a: ClearanceShape, b: ClearanceShape): boolean {
  if (a.kind === 'arc') return copperContact(b, distanceFromArc(a, b), a.radius)
  if (b.kind === 'arc') return overlap(b, a)
  if (a.kind === 'capsule') return touches(b, a.a, a.b, a.radius)
  if (a.kind === 'circle') return touches(b, a.center, a.center, a.radius)
  if (b.kind === 'capsule' || b.kind === 'circle') return overlap(b, a)
  if (a.kind === 'polygon' && a.corners?.some((arc) => overlap(arc, b))) return true
  if (touches(a, b.points[0], b.points[0], b.kind === 'polygon' ? (b.radius ?? 0) : 0)) return true
  return a.points.some((p, i) =>
    touches(b, p, a.points[(i + 1) % a.points.length], a.kind === 'polygon' ? (a.radius ?? 0) : 0),
  )
}

function connectedItems(
  board: KicadBoard,
  cache: BoardConnectivityCache = createBoardConnectivityCache(),
) {
  const copper = copperLayers(board)
  const copperKey = copper.join(',')
  if (cache.copper !== copperKey) {
    cache.copper = copperKey
    cache.parts = new WeakMap()
  }
  const part = <T extends object>(
    model: T,
    build: (model: T) => { conductors: Conductor[]; placed?: PlacedPad[] },
  ) => {
    let found = cache.parts.get(model)
    if (!found) {
      found = build(model)
      cache.parts.set(model, found)
    }
    return found
  }
  const pads: PlacedPad[] = []
  const conductors: Conductor[] = []
  const itemNet = new Map<string, string>()

  for (const footprint of board.footprints) {
    const built = part(footprint, (model) => padConductors(model, copper))
    for (const placed of built.placed ?? []) {
      pads.push(placed)
      if (placed.pad.net) itemNet.set(`${footprint.uuid}:${placed.pad.number}`, placed.pad.net)
    }
    for (const conductor of built.conductors) conductors.push(conductor)
  }
  for (const track of board.tracks) {
    if (track.net) itemNet.set(track.uuid, track.net)
    for (const conductor of part(track, (model) => ({ conductors: trackConductors(model) }))
      .conductors)
      conductors.push(conductor)
  }
  for (const via of board.vias) {
    if (via.net) itemNet.set(via.uuid, via.net)
    for (const conductor of part(via, (model) => ({ conductors: viaConductors(model, copper) }))
      .conductors)
      conductors.push(conductor)
  }
  for (const zone of board.zones) {
    if (zone.net) itemNet.set(zone.uuid, zone.net)
    for (const conductor of part(zone, (model) => ({ conductors: zoneConductors(model) }))
      .conductors)
      conductors.push(conductor)
  }

  // Zone hits use anchor points. Track and pad pairs have a separate grid per net below.
  const layerIds = new Map<string, number>()
  const layerId = (layer: string): number => {
    let id = layerIds.get(layer)
    if (id === undefined) {
      id = layerIds.size
      layerIds.set(layer, id)
    }
    return id
  }
  const cellKey = (layer: number, cx: number, cy: number): number =>
    (layer * 65536 + (cx + 32768)) * 65536 + (cy + 32768)
  const grid = new Map<number, number[]>()
  conductors.forEach((conductor, index) => {
    if (!conductor.zone) return
    const x0 = Math.floor(conductor.box.minX / CELL)
    const x1 = Math.floor(conductor.box.maxX / CELL)
    const y0 = Math.floor(conductor.box.minY / CELL)
    const y1 = Math.floor(conductor.box.maxY / CELL)
    for (const layer of conductor.layers) {
      const id = layerId(layer)
      for (let cx = x0; cx <= x1; cx += 1) {
        for (let cy = y0; cy <= y1; cy += 1) {
          const key = cellKey(id, cx, cy)
          const bucket = grid.get(key)
          if (bucket) bucket.push(index)
          else grid.set(key, [index])
        }
      }
    }
  })
  const bucketAt = (layer: string, point: Point): number[] | undefined => {
    const id = layerIds.get(layer)
    return id === undefined
      ? undefined
      : grid.get(cellKey(id, Math.floor(point.x / CELL), Math.floor(point.y / CELL)))
  }

  const parent = new Int32Array(conductors.length)
  for (let index = 0; index < parent.length; index += 1) parent[index] = index
  const find = (index: number): number => {
    let root = index
    while (parent[root] !== root) root = parent[root]
    while (parent[index] !== root) {
      const next = parent[index]
      parent[index] = root
      index = next
    }
    return root
  }
  const union = (a: number, b: number): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[ra] = rb
  }
  const zones = conductors.filter((conductor) => conductor.zone)
  if (
    zones.length !== cache.zones.length ||
    zones.some((zone, index) => zone !== cache.zones[index])
  ) {
    cache.zones = zones
    cache.zoneHits = new WeakMap()
  }
  const zoneIndex = new Map<Conductor, number>()
  conductors.forEach((conductor, index) => {
    if (conductor.zone) zoneIndex.set(conductor, index)
  })
  /** Zone fills of the same net that the conductor's anchors or edge points lie in. */
  const zoneHits = (conductor: Conductor): Conductor[] => {
    let hits = cache.zoneHits.get(conductor)
    if (hits) return hits
    const found = new Set<Conductor>()
    if (conductor.placed?.pad.chamfer) {
      const { minX, minY, maxX, maxY } = conductor.box
      const checked = new Set<number>()
      for (const layer of conductor.layers) {
        const id = layerIds.get(layer)
        if (id === undefined) continue
        for (
          let x = Math.floor((minX - contactEpsilon) / CELL);
          x <= Math.floor((maxX + contactEpsilon) / CELL);
          x++
        )
          for (
            let y = Math.floor((minY - contactEpsilon) / CELL);
            y <= Math.floor((maxY + contactEpsilon) / CELL);
            y++
          )
            for (const index of grid.get(cellKey(id, x, y)) ?? []) {
              if (checked.has(index)) continue
              checked.add(index)
              const zone = conductors[index]
              if (zone.net === conductor.net && zone.hitsPad?.(conductor)) found.add(zone)
            }
      }
    } else
      for (const point of [...conductor.anchors, ...(conductor.edge ?? [])]) {
        for (const layer of conductor.layers) {
          for (const otherIndex of bucketAt(layer, point) ?? []) {
            const other = conductors[otherIndex]
            if (other.zone && other.net === conductor.net && other.contains?.(point))
              found.add(other)
          }
        }
      }
    hits = [...found]
    cache.zoneHits.set(conductor, hits)
    return hits
  }
  const firstWithKey = new Map<string, number>()
  conductors.forEach((conductor, index) => {
    const first = firstWithKey.get(conductor.key)
    if (first === undefined) firstWithKey.set(conductor.key, index)
    else union(index, first)
  })
  // Query and insert together. Each pair is visited at most once even
  // when it spans several layers or a long diagonal crosses many cells.
  const byNet = new Map<string, Map<number, number[]>>()
  const seen = new Int32Array(conductors.length)
  conductors.forEach((conductor, index) => {
    const shape = conductor.shape
    if (!shape) return
    let cells = byNet.get(conductor.net)
    if (!cells) byNet.set(conductor.net, (cells = new Map()))
    const { minX, minY, maxX, maxY } = conductor.box
    const bounds = {
      minX: minX - contactEpsilon,
      minY: minY - contactEpsilon,
      maxX: maxX + contactEpsilon,
      maxY: maxY + contactEpsilon,
    }
    const span =
      shape.kind === 'capsule' || shape.kind === 'arc'
        ? { ...shape, radius: shape.radius + contactEpsilon }
        : undefined
    for (const layer of conductor.layers) {
      const id = layerId(layer)
      visitCopperCells(bounds, span, CELL, (x, y) => {
        const key = cellKey(id, x, y)
        const bucket = cells.get(key)
        if (!bucket) {
          cells.set(key, [index])
          return
        }
        for (const j of bucket) {
          if (seen[j] === index) continue
          seen[j] = index
          const other = conductors[j],
            box = other.box
          if (
            box.maxX < bounds.minX ||
            box.minX > bounds.maxX ||
            box.maxY < bounds.minY ||
            box.minY > bounds.maxY ||
            find(index) === find(j)
          )
            continue
          if (overlap(shape, other.shape!)) union(index, j)
        }
        bucket.push(index)
      })
    }
    for (const zone of zoneHits(conductor)) union(index, zoneIndex.get(zone)!)
  })

  return { pads, itemNet, conductors, find }
}

export function computeBoardConnectivity(
  board: KicadBoard,
  cache?: BoardConnectivityCache,
): BoardConnectivity {
  const { pads, itemNet, conductors, find } = connectedItems(board, cache)
  // Ratsnest: per net, join pad clusters by nearest pads (Prim's algorithm on clusters).
  const byNet = new Map<string, Map<number, PlacedPad[]>>()
  conductors.forEach((conductor, index) => {
    const placed = conductor.placed
    if (!placed) return
    let clusters = byNet.get(conductor.net)
    if (!clusters) {
      clusters = new Map()
      byNet.set(conductor.net, clusters)
    }
    const root = find(index)
    const cluster = clusters.get(root)
    if (cluster) cluster.push(placed)
    else clusters.set(root, [placed])
  })
  const ratsnest: RatsnestLine[] = []
  for (const [net, clusters] of byNet) {
    const groups = [...clusters.values()]
    if (groups.length < 2) continue
    const joined = new Set<number>([0])
    while (joined.size < groups.length) {
      let best: { distance: number; from: PlacedPad; to: PlacedPad; group: number } | null = null
      for (const index of joined) {
        for (let other = 0; other < groups.length; other += 1) {
          if (joined.has(other)) continue
          for (const a of groups[index]) {
            for (const b of groups[other]) {
              const distance = Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y)
              if (!best || distance < best.distance)
                best = { distance, from: a, to: b, group: other }
            }
          }
        }
      }
      if (!best) break
      joined.add(best.group)
      ratsnest.push({
        net,
        from: best.from.center,
        to: best.to.center,
        fromPad: `${best.from.footprint.reference}.${best.from.pad.number}`,
        toPad: `${best.to.footprint.reference}.${best.to.pad.number}`,
      })
    }
  }
  return { pads, ratsnest, itemNet }
}

// Check the identity of each original component, not the total number of opens.
// Exclude stale fills; a refill can change the shape of every island.
export function splitCopperNet(
  board: KicadBoard,
  changes: {
    tracks: Array<{ uuid: string; points: Point[]; mid?: Point }>
    vias: Array<{ uuid: string; at: Point }>
  },
  move?: { uuids: string[]; dx: number; dy: number },
): string | undefined {
  if (!move && !changes.tracks.length && !changes.vias.length) return
  const paths = new Map(changes.tracks.map((t) => [t.uuid, t]))
  const locations = new Map(changes.vias.map((v) => [v.uuid, v.at]))
  // Only an edge incident to a moved item can disappear. Include every
  // possible original neighbour. If an alternate path might leave this
  // window, retry the complete net before rejecting the edit.
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity
  function include(p: Point, r: number) {
    left = Math.min(left, p.x - r)
    top = Math.min(top, p.y - r)
    right = Math.max(right, p.x + r)
    bottom = Math.max(bottom, p.y + r)
  }
  const nets = new Set<string>()
  const moving = new Set(move?.uuids)
  if (move) {
    for (const fp of board.footprints) {
      if (!moving.has(fp.uuid)) continue
      for (const pad of fp.pads)
        if (pad.net) {
          nets.add(pad.net)
          include(footprintToBoard(fp, pad.at), Math.hypot(pad.size.x, pad.size.y) / 2)
        }
    }
  }
  for (const t of board.tracks)
    if (paths.has(t.uuid) && t.net) {
      nets.add(t.net)
      include(t.start, t.width / 2)
      include(t.end, t.width / 2)
      if (t.mid) include(t.mid, Infinity)
    }
  for (const v of board.vias)
    if (locations.has(v.uuid) && v.net) {
      nets.add(v.net)
      include(v.at, v.size / 2)
    }
  if (!nets.size) return
  function check(local: boolean): string | undefined {
    const near = (a: Point, r: number, b = a) =>
      !local ||
      (Math.max(a.x, b.x) + r >= left - 0.01 &&
        Math.min(a.x, b.x) - r <= right + 0.01 &&
        Math.max(a.y, b.y) + r >= top - 0.01 &&
        Math.min(a.y, b.y) - r <= bottom + 0.01)
    const before = {
      ...board,
      zones: [],
      tracks: board.tracks.filter(
        (t) => nets.has(t.net) && (t.mid || near(t.start, t.width / 2, t.end)),
      ),
      vias: board.vias.filter((v) => nets.has(v.net) && near(v.at, v.size / 2)),
      footprints: board.footprints.flatMap((f) => {
        const pads = f.pads.filter(
          (p) =>
            nets.has(p.net) && near(footprintToBoard(f, p.at), Math.hypot(p.size.x, p.size.y) / 2),
        )
        return pads.length ? [{ ...f, pads }] : []
      }),
    }
    const after = {
      ...before,
      footprints: before.footprints.map((f) =>
        move && moving.has(f.uuid) ? { ...f, at: { x: f.at.x + move.dx, y: f.at.y + move.dy } } : f,
      ),
      vias: before.vias.map((v) =>
        locations.has(v.uuid) ? { ...v, at: locations.get(v.uuid)! } : v,
      ),
      tracks: before.tracks.flatMap((t) => {
        const path = paths.get(t.uuid)
        if (!path) return [t]
        // All spans of a replacement are contiguous, so share the original key.
        return path.points
          .slice(1)
          .map((end, i) => ({ ...t, start: path.points[i], end, mid: path.mid }))
      }),
    }
    const cache = createBoardConnectivityCache()
    const original = connectedItems(before, cache)
    const updated = connectedItems(after, cache)
    const roots = new Map(updated.conductors.map((c, i) => [c.key, updated.find(i)]))
    const match = new Map<number, number>()
    for (const [i, c] of original.conductors.entries()) {
      const id = original.find(i),
        now = roots.get(c.key)
      if (now === undefined || (match.has(id) && match.get(id) !== now)) return c.net
      match.set(id, now)
    }
  }
  if (!check(true)) return
  return check(false)
}
