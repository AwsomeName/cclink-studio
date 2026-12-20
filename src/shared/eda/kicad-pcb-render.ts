/**
 * Drawing primitives for a KiCad board in board millimetres, per layer, following KiCad's
 * placement rules (footprint children rotated by the footprint orientation; pad and footprint
 * text angles stored absolute; back-side children already mirrored in the file). Colours are
 * KiCad's default PCB theme. Pads draw their copper; drills are cut on top.
 */
import { footprintToBoard, rotatePoint } from './kicad-pcb-geometry'
import type {
  KicadBoard,
  PcbFootprint,
  PcbGraphic,
  PcbPad,
  PcbTrack,
  PcbVia,
  PcbZone,
} from './kicad-pcb'
import type { Point } from './kicad-schematic'

export const PCB_COLORS: Record<string, string> = {
  background: '#001023',
  'F.Cu': '#c83434',
  'B.Cu': '#4d7fc4',
  'In1.Cu': '#7fc87f',
  'In2.Cu': '#ce7d2c',
  'In3.Cu': '#4fcbcb',
  'In4.Cu': '#db628b',
  'F.SilkS': '#f2eda1',
  'B.SilkS': '#e8b2a7',
  'F.Fab': '#afafaf',
  'B.Fab': '#585d84',
  'F.CrtYd': '#ff26e2',
  'B.CrtYd': '#26e9ff',
  'F.Mask': '#d864ff',
  'B.Mask': '#02ffee',
  'F.Paste': '#b4a0a0',
  'B.Paste': '#00c2c2',
  'Edge.Cuts': '#d0d2cd',
  'Dwgs.User': '#c2c2c2',
  'Cmts.User': '#5994dc',
  Margin: '#ff26e2',
  pad: '#c8a23c',
  via: '#c2c2c2',
  hole: '#001023',
  ratsnest: '#f5f5f5',
}

export function layerColor(layer: string): string {
  return PCB_COLORS[layer] ?? (layer.startsWith('In') ? '#7fc87f' : '#c2c2c2')
}

export type BoardPrimitive =
  | { kind: 'line'; points: Point[]; width: number }
  | { kind: 'polygon'; points: Point[]; width: number; fill: boolean }
  | { kind: 'circle'; center: Point; radius: number; width: number; fill: boolean }
  | { kind: 'arc'; start: Point; mid: Point; end: Point; width: number }
  | {
      kind: 'text'
      text: string
      at: Point
      angle: number
      size: number
      mirrored: boolean
    }
  | { kind: 'hole'; center: Point; radius: number }

export interface BoardLayerPrimitive {
  /** Layer it belongs to ('pad' for through-hole copper, 'hole' for drills). */
  layer: string
  primitive: BoardPrimitive
}

export interface BoardDrawnItem {
  uuid: string
  kind: 'footprint' | 'track' | 'via' | 'zone' | 'graphic'
  layer: string
  primitives: BoardLayerPrimitive[]
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
}

/** Points of a pad outline in board coordinates (rect, roundrect, oval, circle as polygon). */
export function padOutline(
  center: Point,
  pad: PcbPad,
  roundedCorner?: (a: Point, m: Point, b: Point) => void,
): Point[] {
  const placed = (point: Point) => {
    const rotated = rotatePoint(point, pad.angle)
    return { x: center.x + rotated.x, y: center.y + rotated.y }
  }
  const hx = pad.size.x / 2
  const hy = pad.size.y / 2
  let local: Point[]
  if (pad.shape === 'circle') {
    local = Array.from({ length: 24 }, (_, index) => {
      const angle = (index / 24) * Math.PI * 2
      return { x: Math.cos(angle) * hx, y: Math.sin(angle) * hx }
    })
  } else if (pad.shape === 'trapezoid' && pad.rectDelta) {
    // KiCad rect_delta.x changes the two vertical sides, .y the horizontal ones.
    const dx = pad.rectDelta.x / 2,
      dy = pad.rectDelta.y / 2
    local = [
      { x: -hx + dy, y: -hy - dx },
      { x: hx - dy, y: -hy + dx },
      { x: hx + dy, y: hy - dx },
      { x: -hx - dy, y: hy + dx },
    ]
  } else if (pad.shape === 'oval' || pad.shape === 'roundrect') {
    const radius =
      pad.shape === 'oval' ? Math.min(hx, hy) : Math.min(hx, hy) * 2 * pad.roundrectRatio
    const cx = hx - radius
    const cy = hy - radius
    local = []
    const corners: Array<[number, number, number, string]> = [
      [cx, cy, 0, 'bottom_right'],
      [-cx, cy, 90, 'bottom_left'],
      [-cx, -cy, 180, 'top_left'],
      [cx, -cy, 270, 'top_right'],
    ]
    const cut = Math.min(hx, hy) * 2 * Math.max(0, pad.chamfer?.ratio ?? 0)
    for (const [x, y, start, name] of corners) {
      if (cut && pad.chamfer?.corners.includes(name)) {
        const sx = name.endsWith('right') ? 1 : -1,
          sy = name.startsWith('bottom') ? 1 : -1
        const side = { x: sx * hx, y: sy * (hy - cut) },
          cap = { x: sx * (hx - cut), y: sy * hy }
        if (sx === sy) local.push(side, cap)
        else local.push(cap, side)
        continue
      }
      const first = local.length
      for (let step = 0; step <= 6; step += 1) {
        const angle = ((start + step * 15) * Math.PI) / 180
        local.push({ x: x + Math.cos(angle) * radius, y: y + Math.sin(angle) * radius })
      }
      if (radius && roundedCorner)
        roundedCorner(placed(local[first]), placed(local[first + 3]), placed(local[first + 6]))
    }
  } else {
    local = [
      { x: -hx, y: -hy },
      { x: hx, y: -hy },
      { x: hx, y: hy },
      { x: -hx, y: hy },
    ]
  }
  return local.map(placed)
}

/** Text stays readable, as KiCad's default "keep upright". */
function upright(angle: number): number {
  const normalized = ((angle % 360) + 360) % 360
  return normalized > 90 && normalized <= 270 ? normalized - 180 : normalized
}

function graphicPrimitive(
  graphic: PcbGraphic,
  map: (point: Point) => Point,
  angleOffset = 0,
): BoardPrimitive | null {
  const width = graphic.width || 0.1
  switch (graphic.kind) {
    case 'line':
      return { kind: 'line', points: graphic.points.map(map), width }
    case 'rect': {
      const [a, b] = graphic.points
      const corners = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }].map(map)
      return { kind: 'polygon', points: corners, width, fill: graphic.filled }
    }
    case 'circle': {
      const [center, edge] = graphic.points
      return {
        kind: 'circle',
        center: map(center),
        radius: Math.hypot(edge.x - center.x, edge.y - center.y),
        width,
        fill: graphic.filled,
      }
    }
    case 'arc': {
      const [start, mid, end] = graphic.points.map(map)
      return { kind: 'arc', start, mid, end, width }
    }
    case 'poly':
      return {
        kind: 'polygon',
        points: graphic.points.map(map),
        width,
        fill: graphic.filled || width === 0,
      }
    case 'text':
      if (graphic.hidden || !graphic.text) return null
      return {
        kind: 'text',
        text: graphic.text,
        at: map(graphic.points[0]),
        angle: upright((graphic.angle ?? 0) + angleOffset),
        size: graphic.size ?? 1,
        mirrored: graphic.mirrored ?? false,
      }
  }
}

/**
 * Everything the primitives paint (pick bounds use the courtyard instead): text is counted
 * with its full width in any direction, since it may be rotated.
 */
export function paintBounds(primitives: BoardLayerPrimitive[]): BoardDrawnItem['bounds'] {
  const box = boundsOf(primitives)
  for (const { primitive } of primitives) {
    if (primitive.kind === 'arc') {
      // An arc bulges past its three points: count its whole circle.
      const { start: a, mid: b, end: c } = primitive
      const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y))
      if (Math.abs(d) < 1e-12) continue
      const sa = a.x * a.x + a.y * a.y
      const sb = b.x * b.x + b.y * b.y
      const sc = c.x * c.x + c.y * c.y
      const cx = (sa * (b.y - c.y) + sb * (c.y - a.y) + sc * (a.y - b.y)) / d
      const cy = (sa * (c.x - b.x) + sb * (a.x - c.x) + sc * (b.x - a.x)) / d
      const r = Math.hypot(a.x - cx, a.y - cy) + primitive.width / 2
      box.minX = Math.min(box.minX, cx - r)
      box.minY = Math.min(box.minY, cy - r)
      box.maxX = Math.max(box.maxX, cx + r)
      box.maxY = Math.max(box.maxY, cy + r)
      continue
    }
    if (primitive.kind !== 'text') continue
    const reach = Math.max(primitive.size, primitive.text.length * primitive.size * 0.75)
    box.minX = Math.min(box.minX, primitive.at.x - reach)
    box.minY = Math.min(box.minY, primitive.at.y - reach)
    box.maxX = Math.max(box.maxX, primitive.at.x + reach)
    box.maxY = Math.max(box.maxY, primitive.at.y + reach)
  }
  return box
}

function boundsOf(primitives: BoardLayerPrimitive[]): BoardDrawnItem['bounds'] {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const add = (point: Point, pad = 0): void => {
    minX = Math.min(minX, point.x - pad)
    minY = Math.min(minY, point.y - pad)
    maxX = Math.max(maxX, point.x + pad)
    maxY = Math.max(maxY, point.y + pad)
  }
  for (const { primitive } of primitives) {
    switch (primitive.kind) {
      case 'line':
      case 'polygon':
        primitive.points.forEach((point) => add(point, primitive.width / 2))
        break
      case 'circle':
        add(primitive.center, primitive.radius)
        break
      case 'arc':
        ;[primitive.start, primitive.mid, primitive.end].forEach((point) =>
          add(point, primitive.width / 2),
        )
        break
      case 'text':
        add(primitive.at, primitive.size)
        break
      case 'hole':
        add(primitive.center, primitive.radius)
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  return { minX, minY, maxX, maxY }
}

function renderFootprint(footprint: PcbFootprint): BoardDrawnItem {
  const primitives: BoardLayerPrimitive[] = []
  const map = (point: Point): Point => footprintToBoard(footprint, point)
  for (const graphic of footprint.graphics) {
    const primitive =
      graphic.kind === 'text' ? graphicPrimitive(graphic, map) : graphicPrimitive(graphic, map)
    if (primitive) primitives.push({ layer: graphic.layer, primitive })
  }
  for (const pad of footprint.pads) {
    const center = map(pad.at)
    const copper = pad.layers.filter((layer) => layer.endsWith('.Cu'))
    const throughHole = pad.type === 'thru_hole' || copper.some((layer) => layer.startsWith('*'))
    if (pad.type !== 'np_thru_hole') {
      const outline = padOutline(center, pad)
      if (throughHole)
        primitives.push({
          layer: 'pad',
          primitive: { kind: 'polygon', points: outline, width: 0, fill: true },
        })
      else
        for (const layer of copper)
          primitives.push({
            layer,
            primitive: { kind: 'polygon', points: outline, width: 0, fill: true },
          })
    }
    if (pad.drillHeight && pad.drillHeight !== pad.drill)
      primitives.push({
        layer: 'hole',
        primitive: {
          kind: 'polygon',
          points: padOutline(center, {
            ...pad,
            shape: 'oval',
            size: { x: pad.drill, y: pad.drillHeight },
          }),
          width: 0,
          fill: true,
        },
      })
    else if (pad.drill > 0)
      primitives.push({ layer: 'hole', primitive: { kind: 'hole', center, radius: pad.drill / 2 } })
  }
  // Courtyard (or the parts drawn) frames the footprint for picking.
  const courtyard = primitives.filter((item) => item.layer.endsWith('CrtYd'))
  return {
    uuid: footprint.uuid,
    kind: 'footprint',
    layer: footprint.layer,
    primitives,
    bounds: boundsOf(
      courtyard.length
        ? courtyard
        : primitives.filter((item) => item.layer !== 'F.Fab' && item.layer !== 'B.Fab'),
    ),
  }
}

/**
 * Drawn items of the board. `cache` keeps the drawing of each board item model; with an
 * `IncrementalBoardParser` the models of unchanged items are kept, so only edited items are
 * drawn again.
 */
export function renderBoard(
  board: KicadBoard,
  cache?: WeakMap<object, BoardDrawnItem>,
): BoardDrawnItem[] {
  const items: BoardDrawnItem[] = []
  const add = <T extends object>(model: T, draw: (model: T) => BoardDrawnItem | null): void => {
    let item = cache?.get(model)
    if (!item) {
      const drawn = draw(model)
      if (!drawn) return
      item = drawn
      cache?.set(model, item)
    }
    items.push(item)
  }
  for (const zone of board.zones) add(zone, renderZone)
  for (const graphic of board.graphics) add(graphic, renderGraphic)
  for (const track of board.tracks) add(track, renderTrack)
  for (const via of board.vias) add(via, renderVia)
  for (const footprint of board.footprints) add(footprint, renderFootprint)
  return items
}

/**
 * 45° hatch lines inside a polygon (how KiCad draws rule areas): each line x − y = c is cut by
 * the polygon's edges and the inside pieces are kept.
 */
export function hatchLines(polygon: Point[], spacing: number): Array<[Point, Point]> {
  if (polygon.length < 3) return []
  let low = Infinity
  let high = -Infinity
  for (const point of polygon) {
    low = Math.min(low, point.x - point.y)
    high = Math.max(high, point.x - point.y)
  }
  const lines: Array<[Point, Point]> = []
  for (let c = Math.ceil(low / spacing) * spacing; c <= high && lines.length < 4000; c += spacing) {
    // Points on the line are (t + c, t); find t where each edge crosses it.
    const crossings: number[] = []
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
      const a = polygon[j]
      const b = polygon[i]
      const fa = a.x - a.y - c
      const fb = b.x - b.y - c
      if (fa > 0 === fb > 0) continue
      const t = fa / (fa - fb)
      crossings.push(a.y + (b.y - a.y) * t)
    }
    crossings.sort((p, q) => p - q)
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const [y0, y1] = [crossings[k], crossings[k + 1]]
      lines.push([
        { x: y0 + c, y: y0 },
        { x: y1 + c, y: y1 },
      ])
    }
  }
  return lines
}

function renderZone(zone: PcbZone): BoardDrawnItem {
  if (zone.keepout) {
    const primitives: BoardLayerPrimitive[] = []
    const outline = [...zone.outline, zone.outline[0]].filter(Boolean)
    for (const layer of zone.layers) {
      primitives.push({ layer, primitive: { kind: 'line', points: outline, width: 0.1 } })
      for (const [a, b] of hatchLines(zone.outline, 1))
        primitives.push({ layer, primitive: { kind: 'line', points: [a, b], width: 0.05 } })
    }
    return {
      uuid: zone.uuid,
      kind: 'zone',
      layer: zone.layers[0] ?? '',
      primitives,
      bounds: boundsOf(primitives),
    }
  }
  const primitives: BoardLayerPrimitive[] = zone.filled.map((island) => ({
    layer: island.layer,
    primitive: { kind: 'polygon', points: island.points, width: 0, fill: true },
  }))
  for (const layer of zone.layers) {
    primitives.push({
      layer,
      primitive: {
        kind: 'line',
        points: [...zone.outline, zone.outline[0]].filter(Boolean),
        width: 0.1,
      },
    })
  }
  return {
    uuid: zone.uuid,
    kind: 'zone',
    layer: zone.layers[0] ?? '',
    primitives,
    bounds: boundsOf(primitives),
  }
}

function renderGraphic(graphic: PcbGraphic): BoardDrawnItem | null {
  const primitive = graphicPrimitive(graphic, (point) => point)
  if (!primitive) return null
  const primitives = [{ layer: graphic.layer, primitive }]
  return {
    uuid: graphic.uuid,
    kind: 'graphic',
    layer: graphic.layer,
    primitives,
    bounds: boundsOf(primitives),
  }
}

function renderTrack(track: PcbTrack): BoardDrawnItem {
  const primitive: BoardPrimitive = track.mid
    ? { kind: 'arc', start: track.start, mid: track.mid, end: track.end, width: track.width }
    : { kind: 'line', points: [track.start, track.end], width: track.width }
  const primitives = [{ layer: track.layer, primitive }]
  return {
    uuid: track.uuid,
    kind: 'track',
    layer: track.layer,
    primitives,
    bounds: boundsOf(primitives),
  }
}

function renderVia(via: PcbVia): BoardDrawnItem {
  const primitives: BoardLayerPrimitive[] = [
    {
      layer: 'via',
      primitive: { kind: 'circle', center: via.at, radius: via.size / 2, width: 0, fill: true },
    },
    { layer: 'hole', primitive: { kind: 'hole', center: via.at, radius: via.drill / 2 } },
  ]
  return {
    uuid: via.uuid,
    kind: 'via',
    layer: 'via',
    primitives,
    bounds: boundsOf(primitives),
  }
}
