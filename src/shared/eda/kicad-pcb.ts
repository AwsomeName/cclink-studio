/**
 * KiCad board (`.kicad_pcb`) model read from the lossless S-expression tree (ADR 0054, MVP-3).
 *
 * Board coordinates are millimetres with Y growing downwards. Footprint children keep their
 * local (unrotated) positions as in the file; `kicad-pcb-geometry.ts` places them like KiCad
 * does. Pad and footprint text angles are stored absolute in the file. Nets are read in both
 * file styles: KiCad 10 `(net "GND")` and the older `(net 3 "GND")` with a net table.
 */
import {
  commonPrefixLength,
  commonSuffixLength,
  flag,
  list,
  lists,
  num,
  parseSexpr,
  parseSexprItems,
  scanItemRanges,
  shiftNode,
  str,
  type SList,
  type SNode,
} from './sexpr'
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
  drillHeight?: number
  rectDelta?: Point
  layers: string[]
  net: string
  roundrectRatio: number
  chamfer?: { ratio: number; corners: string[] }
  /** Local clearance override (pad, or else its footprint); undefined when none. */
  clearance?: number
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
  /** Rule area (KiCad `keepout`): what may not be placed inside. Null for copper zones. */
  keepout: RuleAreaKeepout | null
  node: SList
}

/** KiCad rule-area flags: true means "not allowed". */
export interface RuleAreaKeepout {
  tracks: boolean
  vias: boolean
  pads: boolean
  copperpour: boolean
  footprints: boolean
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
  const chamfer = list(node, 'chamfer')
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
    ...(str(drill, 1) === 'oval' ? { drillHeight: num(drill, 3) } : {}),
    ...(list(node, 'rect_delta') ? { rectDelta: xy(list(node, 'rect_delta')) } : {}),
    layers: stringList(list(node, 'layers')),
    net: netName(list(node, 'net')),
    roundrectRatio: num(list(node, 'roundrect_rratio'), 1, 0.25),
    ...(chamfer
      ? // KiCad's default for a selected chamfer is 20% of the shorter side.
        {
          chamfer: {
            ratio: num(list(node, 'chamfer_ratio'), 1, 0.2),
            corners: stringList(chamfer),
          },
        }
      : {}),
    ...(list(node, 'clearance') ? { clearance: num(list(node, 'clearance'), 1) } : {}),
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
    // A footprint's own clearance applies to its pads that have none (KiCad's local override).
    pads: lists(node, 'pad').map((pad) => {
      const parsed = parsePad(pad)
      const local = list(node, 'clearance')
      return parsed.clearance === undefined && local
        ? { ...parsed, clearance: num(local, 1) }
        : parsed
    }),
    graphics,
    locked: flag(node, 'locked'),
    node,
  }
}

function keepoutOf(node: SList | undefined): RuleAreaKeepout | null {
  if (!node) return null
  const denied = (name: string): boolean => str(list(node, name), 1) === 'not_allowed'
  return {
    tracks: denied('tracks'),
    vias: denied('vias'),
    pads: denied('pads'),
    copperpour: denied('copperpour'),
    footprints: denied('footprints'),
  }
}

type BoardEntity =
  | { kind: 'footprint'; value: PcbFootprint }
  | { kind: 'track'; value: PcbTrack }
  | { kind: 'via'; value: PcbVia }
  | { kind: 'zone'; value: PcbZone }
  | { kind: 'graphic'; value: PcbGraphic }
  | { kind: 'other' }

const KNOWN_HEADS = new Set([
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

/** The model of one top-level item of the board. */
function boardEntity(node: SList): BoardEntity {
  switch (node.head) {
    case 'footprint':
    case 'module':
      return { kind: 'footprint', value: parseFootprint(node) }
    case 'segment':
    case 'arc':
      return {
        kind: 'track',
        value: {
          uuid: str(list(node, 'uuid'), 1) || str(list(node, 'tstamp'), 1),
          kind: node.head === 'arc' ? 'arc' : 'segment',
          start: xy(list(node, 'start')),
          ...(node.head === 'arc' ? { mid: xy(list(node, 'mid')) } : {}),
          end: xy(list(node, 'end')),
          width: num(list(node, 'width'), 1, 0.25),
          layer: str(list(node, 'layer'), 1),
          net: netName(list(node, 'net')),
          node,
        },
      }
    case 'via':
      return {
        kind: 'via',
        value: {
          uuid: str(list(node, 'uuid'), 1) || str(list(node, 'tstamp'), 1),
          at: xy(list(node, 'at')),
          size: num(list(node, 'size'), 1, 0.6),
          drill: num(list(node, 'drill'), 1, 0.3),
          layers: stringList(list(node, 'layers')),
          net: netName(list(node, 'net')),
          node,
        },
      }
    case 'zone': {
      const layer = str(list(node, 'layer'), 1)
      return {
        kind: 'zone',
        value: {
          uuid: str(list(node, 'uuid'), 1) || str(list(node, 'tstamp'), 1),
          net: netName(list(node, 'net')) || str(list(node, 'net_name'), 1),
          layers: layer ? [layer] : stringList(list(node, 'layers')),
          outline: lists(list(list(node, 'polygon'), 'pts') ?? node, 'xy').map(xy),
          filled: lists(node, 'filled_polygon').map((polygon) => ({
            layer: str(list(polygon, 'layer'), 1) || layer,
            points: lists(list(polygon, 'pts') ?? polygon, 'xy').map(xy),
          })),
          keepout: keepoutOf(list(node, 'keepout')),
          node,
        },
      }
    }
    default: {
      const graphic = node.head.startsWith('gr_') ? parseGraphic(node) : null
      return graphic ? { kind: 'graphic', value: graphic } : { kind: 'other' }
    }
  }
}

/** Builds the board from its tree; `entityOf` may hand back models kept from an earlier read. */
function assembleBoard(root: SList, entityOf: (node: SList) => BoardEntity): KicadBoard {
  if (root.head !== 'kicad_pcb') throw new Error('不是 KiCad 电路板文件（缺少 kicad_pcb）')
  const declaredNets = lists(root, 'net')
  netTable = new Map(
    declaredNets.map((declared) => [str(declared, 1), str(declared, 2)] as [string, string]),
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
    namedNets: !declaredNets.length,
    unsupported: [],
    root,
  }
  const nets = new Set<string>()
  for (const declared of declaredNets) {
    const name = netName(declared)
    if (name) nets.add(name)
  }
  for (const item of root.items) {
    if (item.kind !== 'list') continue
    const entity = entityOf(item)
    switch (entity.kind) {
      case 'footprint':
        for (const pad of entity.value.pads) if (pad.net) nets.add(pad.net)
        board.footprints.push(entity.value)
        break
      case 'track':
        if (entity.value.net) nets.add(entity.value.net)
        board.tracks.push(entity.value)
        break
      case 'via':
        board.vias.push(entity.value)
        break
      case 'zone':
        board.zones.push(entity.value)
        break
      case 'graphic':
        board.graphics.push(entity.value)
        break
      default:
        if (
          !item.head.startsWith('gr_') &&
          !KNOWN_HEADS.has(item.head) &&
          !board.unsupported.includes(item.head)
        ) {
          board.unsupported.push(item.head)
        }
    }
  }
  board.nets = [...nets].sort()
  return board
}

export function parseKicadBoard(text: string): KicadBoard {
  return assembleBoard(parseSexpr(text), boardEntity)
}

/**
 * Re-reads a board after edits by parsing only the top-level items inside the changed range
 * (found by comparing the old and new text from both ends). Items before it are kept as they
 * are; items after it are kept with their offsets moved. Their models are kept too, so an edit
 * to one footprint of a large board costs about that footprint, not the whole file.
 *
 * The parser owns the tree it returns: the next `parse` moves offsets of nodes it keeps, so a
 * board returned earlier only stays valid for the text it was read from until then.
 */
export class IncrementalBoardParser {
  private text = ''
  private board: KicadBoard | null = null
  private entities = new WeakMap<SList, BoardEntity>()
  /** How the last read went, for diagnostics and tests. */
  lastRead: { mode: 'same' | 'full' | 'partial'; reparsed: number } = { mode: 'full', reparsed: 0 }

  parse(text: string): KicadBoard {
    if (this.board && text === this.text) {
      this.lastRead = { mode: 'same', reparsed: 0 }
      return this.board
    }
    const update = this.board ? updateRoot(this.text, this.board.root, text) : null
    let root: SList
    if (update) {
      root = update.root
      // Older boards resolve `(net 3)` through the net table: a changed table changes models.
      if (
        [...update.removed, ...update.added].some(
          (node) => node.kind === 'list' && node.head === 'net',
        )
      )
        this.entities = new WeakMap()
      this.lastRead = { mode: 'partial', reparsed: update.added.length }
    } else {
      root = parseSexpr(text)
      this.entities = new WeakMap()
      this.lastRead = { mode: 'full', reparsed: root.items.length }
    }
    const board = assembleBoard(root, (node) => {
      let entity = this.entities.get(node)
      if (!entity) {
        entity = boardEntity(node)
        this.entities.set(node, entity)
      }
      return entity
    })
    update?.commitOffsets()
    this.text = text
    this.board = board
    return board
  }
}

/** A top-level item whose last character cannot merge with text typed right after it. */
const closed = (node: SNode): boolean => node.kind === 'list' || node.quoted

function updateRoot(
  oldText: string,
  oldRoot: SList,
  text: string,
): { root: SList; removed: SNode[]; added: SNode[]; commitOffsets: () => void } | null {
  const items = oldRoot.items
  const head = items[0]
  if (!head || head.kind !== 'atom') return null
  const prefix = commonPrefixLength(oldText, text)
  const suffix = commonSuffixLength(oldText, text, Math.min(oldText.length, text.length) - prefix)
  const changeEnd = oldText.length - suffix
  const close = oldRoot.end - 1
  // A change in the root's own head or at its closing parenthesis: read the whole file.
  if (prefix <= head.end || changeEnd > close) return null
  const delta = text.length - oldText.length
  let low = 1
  while (
    low < items.length &&
    (items[low].end < prefix || (items[low].end === prefix && closed(items[low])))
  )
    low += 1
  let high = low
  while (
    high < items.length &&
    !(items[high].start > changeEnd || (items[high].start === changeEnd && closed(items[high])))
  )
    high += 1
  const from = low > 1 ? items[low - 1].end : head.end
  const to = (high < items.length ? items[high].start : close) + delta
  // Within the changed range, items whose text did not change (only moved) are kept: an edit
  // that touches a footprint and, far away, the tracks on its pads re-reads just those.
  let ranges: Array<[number, number]>
  try {
    ranges = scanItemRanges(text, from, to)
  } catch {
    return null
  }
  const old = items.slice(low, high)
  const sameText = (node: SNode, [start, end]: [number, number]): boolean =>
    end - start === node.end - node.start &&
    oldText.slice(node.start, node.end) === text.slice(start, end)
  const middle: SNode[] = []
  const added: SNode[] = []
  const removed: SNode[] = []
  const parseRange = (start: number, end: number): SNode[] => {
    // Parse a copy of just this range: atom values are slices of the text they were read
    // from, and slices of the whole new file would keep every old version of a large board
    // alive. `(' ' + range).slice(1)` makes V8 flatten the range into its own string.
    const range = (' ' + text.slice(start, end)).slice(1)
    const nodes = parseSexprItems(range, 0, range.length, 1)
    for (const node of nodes) shiftNode(node, start)
    return nodes
  }
  try {
    // A footprint may move near the beginning while a split track is
    // appended at the end. Try both alignments, verifying every byte. A
    // monotone cursor keeps duplicate items distinct, including on undo.
    const offset = old.length - ranges.length
    let cursor = 0
    ranges.forEach((range, index) => {
      const match = (i: number) => i >= cursor && i < old.length && sameText(old[i], range)
      const keptIndex = match(index) ? index : offset && match(index + offset) ? index + offset : -1
      if (keptIndex >= 0) {
        while (cursor < keptIndex) removed.push(old[cursor++])
        middle.push(old[cursor++])
      } else {
        const [node] = parseRange(range[0], range[1])
        middle.push(node)
        added.push(node)
      }
    })
    while (cursor < old.length) removed.push(old[cursor++])
  } catch {
    return null
  }
  const kept = items.slice(high)
  return {
    // Nothing in the last good tree may move until every changed range
    // and its board entity have parsed. New nodes already have final offsets.
    commitOffsets() {
      for (let i = 0; i < middle.length; i++) {
        const shift = ranges[i][0] - middle[i].start
        if (shift) shiftNode(middle[i], shift)
      }
      if (delta) for (const node of kept) shiftNode(node, delta)
    },
    root: {
      kind: 'list',
      start: oldRoot.start,
      end: oldRoot.end + delta,
      items: [...items.slice(0, low), ...middle, ...kept],
      head: oldRoot.head,
    },
    removed,
    added,
  }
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
