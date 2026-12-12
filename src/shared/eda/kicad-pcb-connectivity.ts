/**
 * Copper connectivity and the ratsnest of a KiCad board, following KiCad's rules: items of the
 * same net connect where a track or via anchor (track end, via centre, pad centre) lies inside
 * another item's copper on a shared layer; each filled zone island is its own conductor. Pads
 * of one net in different clusters are joined by ratsnest lines (a minimum spanning tree over
 * the clusters, nearest pads first). Checked against `kicad-cli pcb drc` unconnected items.
 */
import { footprintToBoard, rotatePoint } from './kicad-pcb-geometry'
import type { KicadBoard, PcbFootprint, PcbPad } from './kicad-pcb'
import type { Point } from './kicad-schematic'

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

export function copperLayers(board: KicadBoard): string[] {
  const named = board.layers
    .filter((layer) => layer.name.endsWith('.Cu'))
    .map((layer) => layer.name)
  return named.length ? named : ['F.Cu', 'B.Cu']
}

function expandLayers(layers: string[], copper: string[]): string[] {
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

/** True when `point` lies on the pad's copper (rotated rectangle, circle or oval). */
export function insidePad(placed: PlacedPad, point: Point, slack = 1e-3): boolean {
  const local = rotatePoint(
    { x: point.x - placed.center.x, y: point.y - placed.center.y },
    -placed.pad.angle,
  )
  const hx = placed.pad.size.x / 2 + slack
  const hy = placed.pad.size.y / 2 + slack
  if (placed.pad.shape === 'circle') return Math.hypot(local.x, local.y) <= hx
  if (placed.pad.shape === 'oval') {
    const radius = Math.min(hx, hy)
    const along = Math.max(
      0,
      (hx > hy ? Math.abs(local.x) : Math.abs(local.y)) - (Math.max(hx, hy) - radius),
    )
    const across = hx > hy ? Math.abs(local.y) : Math.abs(local.x)
    return Math.hypot(along, across) <= radius
  }
  return Math.abs(local.x) <= hx && Math.abs(local.y) <= hy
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

/**
 * Point-in-polygon for large zone fills: edges are bucketed into horizontal bands, so a test
 * only looks at the edges its horizontal ray can cross.
 */
function polygonIndex(polygon: Point[]): (point: Point) => boolean {
  const band = 0.5
  let minY = Infinity
  for (const point of polygon) minY = Math.min(minY, point.y)
  const bands = new Map<number, Array<[Point, Point]>>()
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i]
    const b = polygon[j]
    const from = Math.floor((Math.min(a.y, b.y) - minY) / band)
    const to = Math.floor((Math.max(a.y, b.y) - minY) / band)
    for (let index = from; index <= to; index += 1) {
      const bucket = bands.get(index)
      if (bucket) bucket.push([a, b])
      else bands.set(index, [[a, b]])
    }
  }
  return (point) => {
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
}

export function insidePolygon(point: Point, polygon: Point[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i]
    const b = polygon[j]
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside
    }
  }
  return inside
}

class UnionFind {
  private readonly parent = new Map<string, string>()
  find(key: string): string {
    let root = this.parent.get(key)
    if (root === undefined) {
      this.parent.set(key, key)
      return key
    }
    if (root !== key) {
      root = this.find(root)
      this.parent.set(key, root)
    }
    return root
  }
  union(a: string, b: string): void {
    const ra = this.find(a)
    const rb = this.find(b)
    if (ra !== rb) this.parent.set(ra, rb)
  }
}

interface Conductor {
  key: string
  net: string
  layers: string[]
  /** Anchors that connect to whatever copper they touch. */
  anchors: Point[]
  /** Copper around each anchor: a track end reaches as far as half its width. */
  reach: number
  /**
   * Points on the item's own edge: a zone fill reaches a pad or via through thermal spokes,
   * which touch its edge, not its centre.
   */
  edge?: Point[]
  placed?: PlacedPad
  contains: (point: Point, slack: number) => boolean
  box: { minX: number; minY: number; maxX: number; maxY: number }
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

export function computeBoardConnectivity(board: KicadBoard): BoardConnectivity {
  const copper = copperLayers(board)
  const pads = placedPads(board)
  const conductors: Conductor[] = []
  const itemNet = new Map<string, string>()

  for (const placed of pads) {
    if (!placed.pad.net) continue
    const key = `pad:${placed.footprint.uuid}:${placed.pad.number}:${placed.pad.uuid}`
    itemNet.set(`${placed.footprint.uuid}:${placed.pad.number}`, placed.pad.net)
    const reach = Math.max(placed.pad.size.x, placed.pad.size.y) / 2
    conductors.push({
      key,
      net: placed.pad.net,
      layers: placed.layers,
      anchors: [placed.center],
      reach: 0,
      edge: padEdge(placed),
      placed,
      contains: (point, slack) => insidePad(placed, point, slack + 1e-3),
      box: {
        minX: placed.center.x - reach,
        minY: placed.center.y - reach,
        maxX: placed.center.x + reach,
        maxY: placed.center.y + reach,
      },
    })
  }
  for (const track of board.tracks) {
    if (!track.net) continue
    itemNet.set(track.uuid, track.net)
    const half = track.width / 2
    const points = track.mid ? [track.start, track.mid, track.end] : [track.start, track.end]
    conductors.push({
      key: `track:${track.uuid}`,
      net: track.net,
      layers: [track.layer],
      anchors: [track.start, track.end],
      reach: half,
      contains: (point, slack) =>
        points
          .slice(1)
          .some((end, index) => segmentDistance(point, points[index], end) <= half + slack + 1e-3),
      box: boxOf(points, half),
    })
  }
  for (const via of board.vias) {
    if (!via.net) continue
    itemNet.set(via.uuid, via.net)
    const half = via.size / 2
    conductors.push({
      key: `via:${via.uuid}`,
      net: via.net,
      layers: copper,
      anchors: [via.at],
      reach: 0,
      edge: ringPoints(via.at, half + 0.02),
      contains: (point, slack) =>
        Math.hypot(point.x - via.at.x, point.y - via.at.y) <= half + slack + 1e-3,
      box: {
        minX: via.at.x - half,
        minY: via.at.y - half,
        maxX: via.at.x + half,
        maxY: via.at.y + half,
      },
    })
  }
  for (const zone of board.zones) {
    if (!zone.net) continue
    itemNet.set(zone.uuid, zone.net)
    zone.filled.forEach((island, index) => {
      if (island.points.length < 3) return
      const inside = polygonIndex(island.points)
      conductors.push({
        key: `zone:${zone.uuid}:${index}`,
        net: zone.net,
        layers: [island.layer],
        anchors: [],
        reach: 0,
        contains: (point) => inside(point),
        box: boxOf(island.points, 0),
      })
    })
  }

  // Spatial index per layer so large boards stay fast.
  const grid = new Map<string, Conductor[]>()
  const cellKey = (layer: string, cx: number, cy: number): string => `${layer}|${cx}|${cy}`
  for (const conductor of conductors) {
    for (const layer of conductor.layers) {
      for (
        let cx = Math.floor(conductor.box.minX / CELL);
        cx <= Math.floor(conductor.box.maxX / CELL);
        cx += 1
      ) {
        for (
          let cy = Math.floor(conductor.box.minY / CELL);
          cy <= Math.floor(conductor.box.maxY / CELL);
          cy += 1
        ) {
          const key = cellKey(layer, cx, cy)
          const bucket = grid.get(key)
          if (bucket) bucket.push(conductor)
          else grid.set(key, [conductor])
        }
      }
    }
  }

  const sets = new UnionFind()
  for (const conductor of conductors) {
    sets.find(conductor.key)
    for (const anchor of conductor.anchors) {
      for (const layer of conductor.layers) {
        const bucket = grid.get(
          cellKey(layer, Math.floor(anchor.x / CELL), Math.floor(anchor.y / CELL)),
        )
        for (const other of bucket ?? []) {
          if (other === conductor || other.net !== conductor.net) continue
          if (other.contains(anchor, other.key.startsWith('zone:') ? 0 : conductor.reach)) {
            sets.union(conductor.key, other.key)
          }
        }
      }
    }
    for (const point of conductor.edge ?? []) {
      for (const layer of conductor.layers) {
        const bucket = grid.get(
          cellKey(layer, Math.floor(point.x / CELL), Math.floor(point.y / CELL)),
        )
        for (const other of bucket ?? []) {
          if (
            other.key.startsWith('zone:') &&
            other.net === conductor.net &&
            other.contains(point, 0)
          ) {
            sets.union(conductor.key, other.key)
          }
        }
      }
    }
  }

  // Ratsnest: per net, join pad clusters by nearest pads (Prim's algorithm on clusters).
  const byNet = new Map<string, Map<string, PlacedPad[]>>()
  for (const conductor of conductors) {
    const placed = conductor.placed
    if (!placed) continue
    const clusters = byNet.get(conductor.net) ?? new Map<string, PlacedPad[]>()
    const root = sets.find(conductor.key)
    clusters.set(root, [...(clusters.get(root) ?? []), placed])
    byNet.set(conductor.net, clusters)
  }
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
