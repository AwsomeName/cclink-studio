/**
 * KiCad board (`.kicad_pcb`) model read from the lossless S-expression tree (ADR 0054, MVP-3).
 *
 * Board coordinates are millimetres with Y growing downwards. Footprint children keep their
 * local (unrotated) positions as in the file; `kicad-pcb-geometry.ts` places them like KiCad
 * does. Pad and footprint text angles are stored absolute in the file. Nets are read in both
 * file styles: KiCad 10 `(net "GND")` and the older `(net 3 "GND")` with a net table.
 */
import { flag, list, lists, num, parseSexpr, str, type SList } from './sexpr'
import type { Point } from './kicad-schematic'

export interface PcbLayer {
  ordinal: number
  name: string
  type: string
  /** The designer's name when given (top_layer, F.Silkscreen). */
  label: string
}

export interface PcbGraphic {
  uuid: string
  kind: 'line' | 'rect' | 'circle' | 'arc' | 'poly' | 'text'
  layer: string
  /** line/rect: start,end; circle: center,end-on-circle; arc: start,mid,end; poly: outline. */
  points: Point[]
  width: number
  filled: boolean
  text?: string
  angle?: number
  size?: number
  hidden?: boolean
  mirrored?: boolean
  node: SList
}

export interface PcbPad {
  number: string
  type: 'thru_hole' | 'smd' | 'connect' | 'np_thru_hole'
  shape: string
  /** Local position (footprint frame, unrotated). */
  at: Point
  /** Absolute pad orientation in degrees. */
  angle: number
  size: { x: number; y: number }
  drill: number
  layers: string[]
  net: string
  roundrectRatio: number
  uuid: string
  node: SList
}

export interface PcbFootprint {
  uuid: string
  libId: string
  layer: 'F.Cu' | 'B.Cu'
  at: Point
  angle: number
  reference: string
  value: string
  /** Schematic symbol path (`/uuid`), links the footprint to its symbol. */
  path: string
  /** Every `(property "Name" "value")` of the footprint. */
  properties: Record<string, string>
  pads: PcbPad[]
  graphics: PcbGraphic[]
  locked: boolean
  node: SList
}

export interface PcbTrack {
  uuid: string
  kind: 'segment' | 'arc'
  start: Point
  mid?: Point
  end: Point
  width: number
  layer: string
  net: string
  node: SList
}

export interface PcbVia {
  uuid: string
  at: Point
  size: number
  drill: number
  layers: string[]
  net: string
  node: SList
}

export interface PcbZone {
  uuid: string
  net: string
  layers: string[]
  outline: Point[]
  filled: Array<{ layer: string; points: Point[] }>
  node: SList
}

export interface KicadBoard {
  version: number
  layers: PcbLayer[]
  footprints: PcbFootprint[]
  tracks: PcbTrack[]
  vias: PcbVia[]
  zones: PcbZone[]
  graphics: PcbGraphic[]
  /** Net names declared in the file (older format) or collected from pads and tracks. */
  nets: string[]
  /** True for the KiCad 10 style `(net "name")` without a net table. */
  namedNets: boolean
  unsupported: string[]
  root: SList
}

const xy = (node: SList | undefined): Point => ({ x: num(node, 1), y: num(node, 2) })

/** Net table of older boards: `(net 3 "GND")` declared at top level, items say `(net 3)`. */
let netTable = new Map<string, string>()

/** Net name of `(net "GND")`, `(net 3 "GND")` or `(net 3)` (looked up in the net table). */
export function netName(node: SList | undefined): string {
  if (!node) return ''
  for (let index = node.items.length - 1; index >= 1; index -= 1) {
    const item = node.items[index]
    if (item.kind === 'atom' && item.quoted) return item.value
  }
  const ordinal = node.items[1]
  return ordinal && ordinal.kind === 'atom' ? (netTable.get(ordinal.value) ?? '') : ''
}

function stringList(node: SList | undefined): string[] {
  return (node?.items.slice(1) ?? []).flatMap((item) => (item.kind === 'atom' ? [item.value] : []))
}

function strokeWidth(node: SList): number {
  return num(list(list(node, 'stroke'), 'width'), 1, num(list(node, 'width'), 1, 0.1))
}

function isFilled(node: SList): boolean {
  const fill = list(node, 'fill')
  if (!fill) return false
  const value = str(fill, 1)
  return value === 'yes' || value === 'solid' || str(list(fill, 'type'), 1) === 'solid'
}

export function parseGraphic(node: SList): PcbGraphic | null {
  const kind = node.head.replace(/^(fp|gr)_/, '')
  const base = {
    uuid: str(list(node, 'uuid'), 1) || str(list(node, 'tstamp'), 1),
    layer: str(list(node, 'layer'), 1),
    width: strokeWidth(node),
    filled: isFilled(node),
    node,
  }
  switch (kind) {
    case 'line':
    case 'rect':
      return { ...base, kind, points: [xy(list(node, 'start')), xy(list(node, 'end'))] }
    case 'circle':
      return { ...base, kind, points: [xy(list(node, 'center')), xy(list(node, 'end'))] }
    case 'arc':
      return {
        ...base,
        kind,
        points: [xy(list(node, 'start')), xy(list(node, 'mid')), xy(list(node, 'end'))],
      }
    case 'poly':
      return { ...base, kind, points: lists(list(node, 'pts') ?? node, 'xy').map(xy) }
    case 'text': {
      const at = list(node, 'at')
      const effects = list(node, 'effects')
      return {
        ...base,
        kind: 'text',
        points: [xy(at)],
        text: node.head === 'property' ? str(node, 2) : str(node, 2) || str(node, 1),
        angle: num(at, 3),
        size: num(list(list(effects, 'font'), 'size'), 1, 1),
        hidden: flag(node, 'hide') || flag(effects, 'hide'),
        mirrored: stringList(list(effects, 'justify')).includes('mirror'),
      }
    }
    default:
      return null
  }
}

function parsePad(node: SList): PcbPad {
  const at = list(node, 'at')
  const size = list(node, 'size')
  const drill = list(node, 'drill')
  // Drill may be `(drill 1.2)` or `(drill oval 1.2 0.8)`.
  const drillSize = drill?.items
    .slice(1)
    .find((item) => item.kind === 'atom' && Number.isFinite(Number(item.value)))
  return {
    number: str(node, 1),
    type: str(node, 2) as PcbPad['type'],
    shape: str(node, 3),
    at: xy(at),
    angle: num(at, 3),
    size: { x: num(size, 1), y: num(size, 2, num(size, 1)) },
    drill: drillSize && drillSize.kind === 'atom' ? Number(drillSize.value) : 0,
    layers: stringList(list(node, 'layers')),
    net: netName(list(node, 'net')),
    roundrectRatio: num(list(node, 'roundrect_rratio'), 1, 0.25),
    uuid: str(list(node, 'uuid'), 1) || str(list(node, 'tstamp'), 1),
    node,
  }
}

function parseFootprint(node: SList): PcbFootprint {
  const at = list(node, 'at')
  const properties = lists(node, 'property')
  const property = (name: string): string =>
    str(
      properties.find((item) => str(item, 1) === name),
      2,
    )
  const texts = lists(node, 'fp_text')
  const legacy = (kind: string): string =>
    str(
      texts.find((item) => str(item, 1) === kind),
      2,
    )
  const graphics: PcbGraphic[] = []
  for (const child of lists(node)) {
    if (child.head.startsWith('fp_')) {
      const graphic = parseGraphic(child)
      if (graphic) graphics.push(graphic)
    } else if (child.head === 'property' && list(child, 'layer')) {
      const graphic = parseGraphic(child)
      if (graphic) graphics.push({ ...graphic, kind: 'text', text: str(child, 2) })
    }
  }
  return {
    uuid: str(list(node, 'uuid'), 1) || str(list(node, 'tstamp'), 1),
    libId: str(node, 1),
    layer: str(list(node, 'layer'), 1) === 'B.Cu' ? 'B.Cu' : 'F.Cu',
    at: xy(at),
    angle: num(at, 3),
    reference: property('Reference') || legacy('reference'),
    value: property('Value') || legacy('value'),
    path: str(list(node, 'path'), 1),
    properties: Object.fromEntries(properties.map((item) => [str(item, 1), str(item, 2)])),
    pads: lists(node, 'pad').map(parsePad),
    graphics,
    locked: flag(node, 'locked'),
    node,
  }
}

export function parseKicadBoard(text: string): KicadBoard {
  const root = parseSexpr(text)
  if (root.head !== 'kicad_pcb') throw new Error('不是 KiCad 电路板文件（缺少 kicad_pcb）')
  netTable = new Map(
    lists(root, 'net').map((declared) => [str(declared, 1), str(declared, 2)] as [string, string]),
  )
  // Layer entries look like `(0 "F.Cu" signal "top_layer")`.
  const layers: PcbLayer[] = (list(root, 'layers')?.items ?? []).flatMap((item) =>
    item.kind === 'list' && Number.isFinite(Number(item.head)) && item.head !== ''
      ? [
          {
            ordinal: Number(item.head),
            name: str(item, 1),
            type: str(item, 2),
            label: str(item, 3) || str(item, 1),
          },
        ]
      : [],
  )
  const board: KicadBoard = {
    version: num(list(root, 'version'), 1),
    layers,
    footprints: [],
    tracks: [],
    vias: [],
    zones: [],
    graphics: [],
    nets: [],
    namedNets: !lists(root, 'net').length,
    unsupported: [],
    root,
  }
  const nets = new Set<string>()
  for (const declared of lists(root, 'net')) {
    const name = netName(declared)
    if (name) nets.add(name)
  }
  const known = new Set([
    'version',
    'generator',
    'generator_version',
    'general',
    'paper',
    'title_block',
    'layers',
    'setup',
    'property',
    'net',
    'embedded_fonts',
    'embedded_files',
    'group',
    'generated',
  ])
  for (const node of lists(root)) {
    switch (node.head) {
      case 'footprint':
      case 'module': {
        const footprint = parseFootprint(node)
        footprint.pads.forEach((pad) => pad.net && nets.add(pad.net))
        board.footprints.push(footprint)
        break
      }
      case 'segment':
      case 'arc': {
        const track: PcbTrack = {
          uuid: str(list(node, 'uuid'), 1) || str(list(node, 'tstamp'), 1),
          kind: node.head === 'arc' ? 'arc' : 'segment',
          start: xy(list(node, 'start')),
          ...(node.head === 'arc' ? { mid: xy(list(node, 'mid')) } : {}),
          end: xy(list(node, 'end')),
          width: num(list(node, 'width'), 1, 0.25),
          layer: str(list(node, 'layer'), 1),
          net: netName(list(node, 'net')),
          node,
        }
        if (track.net) nets.add(track.net)
        board.tracks.push(track)
        break
      }
      case 'via':
        board.vias.push({
          uuid: str(list(node, 'uuid'), 1) || str(list(node, 'tstamp'), 1),
          at: xy(list(node, 'at')),
          size: num(list(node, 'size'), 1, 0.6),
          drill: num(list(node, 'drill'), 1, 0.3),
          layers: stringList(list(node, 'layers')),
          net: netName(list(node, 'net')),
          node,
        })
        break
      case 'zone': {
        const layer = str(list(node, 'layer'), 1)
        board.zones.push({
          uuid: str(list(node, 'uuid'), 1) || str(list(node, 'tstamp'), 1),
          net: netName(list(node, 'net')) || str(list(node, 'net_name'), 1),
          layers: layer ? [layer] : stringList(list(node, 'layers')),
          outline: lists(list(list(node, 'polygon'), 'pts') ?? node, 'xy').map(xy),
          filled: lists(node, 'filled_polygon').map((polygon) => ({
            layer: str(list(polygon, 'layer'), 1) || layer,
            points: lists(list(polygon, 'pts') ?? polygon, 'xy').map(xy),
          })),
          node,
        })
        break
      }
      default:
        if (node.head.startsWith('gr_')) {
          const graphic = parseGraphic(node)
          if (graphic) board.graphics.push(graphic)
        } else if (!known.has(node.head) && !board.unsupported.includes(node.head)) {
          board.unsupported.push(node.head)
        }
    }
  }
  board.nets = [...nets].sort()
  return board
}

/** Board outline segments on Edge.Cuts, for framing and placement. */
export function boardBounds(
  board: KicadBoard,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const points = board.graphics
    .filter((graphic) => graphic.layer === 'Edge.Cuts')
    .flatMap((graphic) => graphic.points)
  if (points.length === 0) return null
  return {
    minX: Math.min(...points.map((point) => point.x)),
    minY: Math.min(...points.map((point) => point.y)),
    maxX: Math.max(...points.map((point) => point.x)),
    maxY: Math.max(...points.map((point) => point.y)),
  }
}
