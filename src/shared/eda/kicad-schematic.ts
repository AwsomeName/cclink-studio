/**
 * KiCad schematic (`.kicad_sch`) model, read from the lossless S-expression tree.
 *
 * Coordinates follow KiCad's file format: millimetres; schematic items use screen orientation
 * (Y grows downwards); library symbol graphics use Y-up coordinates and are transformed by
 * `kicad-transform.ts` exactly as KiCad's TRANSFORM does. Every item keeps the node it came
 * from so `kicad-schematic-edit.ts` can rewrite just that node.
 */
import { atom, flag, list, lists, num, parseSexpr, str, yesNo, type SList } from './sexpr'

export interface Point {
  x: number
  y: number
}

export interface TextEffects {
  /** Glyph height in mm. */
  size: number
  width: number
  bold: boolean
  italic: boolean
  hidden: boolean
  /** Horizontal and vertical justification; KiCad default is centred. */
  hJustify: 'left' | 'center' | 'right'
  vJustify: 'top' | 'center' | 'bottom'
  mirror: boolean
}

export interface Stroke {
  /** 0 means "use the default line width". */
  width: number
  type: string
}

export type FillType = 'none' | 'outline' | 'background' | 'color'

export type LibGraphic =
  | { kind: 'rectangle'; start: Point; end: Point; stroke: Stroke; fill: FillType }
  | { kind: 'polyline'; points: Point[]; stroke: Stroke; fill: FillType }
  | { kind: 'circle'; center: Point; radius: number; stroke: Stroke; fill: FillType }
  | { kind: 'arc'; start: Point; mid: Point; end: Point; stroke: Stroke; fill: FillType }
  | { kind: 'bezier'; points: Point[]; stroke: Stroke; fill: FillType }
  | { kind: 'text'; text: string; at: Point; angle: number; effects: TextEffects }

export interface LibPin {
  number: string
  name: string
  electricalType: string
  shape: string
  /** Connection point, library (Y-up) coordinates. */
  at: Point
  /** 0 = pin extends right from its connection point, 90 up, 180 left, 270 down. */
  angle: number
  length: number
  hidden: boolean
  nameSize: number
  numberSize: number
  unit: number
  bodyStyle: number
}

export interface LibUnitDrawing {
  /** 0 = shared by every unit. */
  unit: number
  /** 0 = shared by both body styles. */
  bodyStyle: number
  graphics: LibGraphic[]
  pins: LibPin[]
}

export interface LibSymbol {
  id: string
  power: boolean
  pinNameOffset: number
  pinNamesHidden: boolean
  pinNumbersHidden: boolean
  drawings: LibUnitDrawing[]
  unitCount: number
}

export interface SchField {
  name: string
  value: string
  /** Absolute schematic position. */
  at: Point
  angle: number
  effects: TextEffects
  node: SList
}

export interface SchSymbol {
  uuid: string
  libId: string
  at: Point
  angle: number
  mirror: 'x' | 'y' | null
  unit: number
  bodyStyle: number
  inBom: boolean
  onBoard: boolean
  dnp: boolean
  fields: SchField[]
  reference: string
  value: string
  footprint: string
  node: SList
}

export interface SchWire {
  uuid: string
  kind: 'wire' | 'bus'
  points: Point[]
  stroke: Stroke
  node: SList
}

export interface SchPoint {
  uuid: string
  at: Point
  node: SList
}

export type LabelKind = 'label' | 'global_label' | 'hierarchical_label'

export interface SchLabel {
  uuid: string
  kind: LabelKind
  text: string
  at: Point
  angle: number
  shape: string
  effects: TextEffects
  node: SList
}

export interface SchText {
  uuid: string
  text: string
  at: Point
  angle: number
  effects: TextEffects
  node: SList
}

export interface SchSheetPin {
  name: string
  shape: string
  at: Point
  angle: number
  effects: TextEffects
}

export interface SchSheet {
  uuid: string
  at: Point
  size: Point
  name: string
  file: string
  nameField?: SchField
  fileField?: SchField
  pins: SchSheetPin[]
  node: SList
}

export interface SchGraphic {
  uuid: string
  kind: 'polyline' | 'rectangle' | 'circle' | 'arc'
  points: Point[]
  radius?: number
  stroke: Stroke
  node: SList
}

export interface KicadSchematic {
  version: number
  generator: string
  uuid: string
  paper: { name: string; width: number; height: number; portrait: boolean }
  title: string
  libSymbols: Map<string, LibSymbol>
  symbols: SchSymbol[]
  busEntries: (SchPoint & { end: Point; stroke: Stroke })[]
  wires: SchWire[]
  junctions: (SchPoint & { diameter: number })[]
  noConnects: SchPoint[]
  labels: SchLabel[]
  texts: SchText[]
  sheets: SchSheet[]
  graphics: SchGraphic[]
  /** Top-level node heads Studio does not draw, so the UI can say what it skipped. */
  unsupported: string[]
  root: SList
}

const PAPER_SIZES: Record<string, [number, number]> = {
  A5: [210, 148],
  A4: [297, 210],
  A3: [420, 297],
  A2: [594, 420],
  A1: [841, 594],
  A0: [1189, 841],
  A: [279.4, 215.9],
  B: [431.8, 279.4],
  C: [558.8, 431.8],
  D: [863.6, 558.8],
  E: [1117.6, 863.6],
  USLetter: [279.4, 215.9],
  USLegal: [355.6, 215.9],
  USLedger: [431.8, 279.4],
}

const DEFAULT_TEXT_SIZE = 1.27

export function parseKicadSchematic(
  text: string,
  instance?: { project: string; path: string },
): KicadSchematic {
  const root = parseSexpr(text)
  if (root.head !== 'kicad_sch') throw new Error('不是 KiCad 原理图文件（缺少 kicad_sch）')

  const paperNode = list(root, 'paper')
  const paperName = str(paperNode, 1, 'A4')
  let width: number
  let height: number
  if (paperName === 'User') {
    width = num(paperNode, 2, 297)
    height = num(paperNode, 3, 210)
  } else {
    ;[width, height] = PAPER_SIZES[paperName] ?? PAPER_SIZES.A4
  }
  const portrait =
    paperNode?.items.some((item) => item.kind === 'atom' && item.value === 'portrait') ?? false
  if (portrait) [width, height] = [height, width]

  const schematic: KicadSchematic = {
    version: num(list(root, 'version'), 1),
    generator: str(list(root, 'generator'), 1),
    uuid: str(list(root, 'uuid'), 1),
    paper: { name: paperName, width, height, portrait },
    title: str(list(list(root, 'title_block'), 'title'), 1),
    libSymbols: new Map(),
    symbols: [],
    busEntries: [],
    wires: [],
    junctions: [],
    noConnects: [],
    labels: [],
    texts: [],
    sheets: [],
    graphics: [],
    unsupported: [],
    root,
  }

  const libSymbolsNode = list(root, 'lib_symbols')
  for (const libNode of libSymbolsNode ? lists(libSymbolsNode, 'symbol') : []) {
    const lib = parseLibSymbol(libNode)
    schematic.libSymbols.set(lib.id, lib)
  }

  const known = new Set([
    'version',
    'generator',
    'generator_version',
    'uuid',
    'paper',
    'title_block',
    'lib_symbols',
    'sheet_instances',
    'symbol_instances',
    'embedded_fonts',
    'embedded_files',
    'bus_alias',
  ])
  for (const node of lists(root)) {
    switch (node.head) {
      case 'symbol':
        schematic.symbols.push(parseSymbol(node, instance))
        break
      case 'wire':
      case 'bus':
        schematic.wires.push({
          uuid: uuidOf(node),
          kind: node.head,
          points: points(list(node, 'pts')),
          stroke: stroke(node),
          node,
        })
        break
      case 'bus_entry': {
        const start = at(node)
        const size = xy(list(node, 'size'))
        schematic.busEntries.push({
          uuid: uuidOf(node),
          at: start,
          end: { x: start.x + size.x, y: start.y + size.y },
          stroke: stroke(node),
          node,
        })
        break
      }
      case 'junction':
        schematic.junctions.push({
          uuid: uuidOf(node),
          at: at(node),
          diameter: num(list(node, 'diameter'), 1),
          node,
        })
        break
      case 'no_connect':
        schematic.noConnects.push({ uuid: uuidOf(node), at: at(node), node })
        break
      case 'label':
      case 'global_label':
      case 'hierarchical_label':
        schematic.labels.push({
          uuid: uuidOf(node),
          kind: node.head,
          text: str(node, 1),
          at: at(node),
          angle: num(list(node, 'at'), 3),
          shape: str(list(node, 'shape'), 1, node.head === 'label' ? '' : 'passive'),
          effects: effects(node),
          node,
        })
        break
      case 'text':
        schematic.texts.push({
          uuid: uuidOf(node),
          text: str(node, 1),
          at: at(node),
          angle: num(list(node, 'at'), 3),
          effects: effects(node),
          node,
        })
        break
      case 'sheet':
        schematic.sheets.push(parseSheet(node))
        break
      case 'polyline':
      case 'rectangle':
      case 'circle':
      case 'arc':
        schematic.graphics.push(parseSchGraphic(node))
        break
      default:
        if (!known.has(node.head) && !schematic.unsupported.includes(node.head)) {
          schematic.unsupported.push(node.head)
        }
    }
  }
  return schematic
}

export function parseLibSymbol(node: SList): LibSymbol {
  const id = str(node, 1)
  const pinNames = list(node, 'pin_names')
  const pinNumbers = list(node, 'pin_numbers')
  const lib: LibSymbol = {
    id,
    power: list(node, 'power') !== undefined,
    pinNameOffset: pinNames ? num(list(pinNames, 'offset'), 1, 0.508) : 0.508,
    pinNamesHidden: flag(pinNames, 'hide'),
    pinNumbersHidden: flag(pinNumbers, 'hide'),
    drawings: [],
    unitCount: 1,
  }
  // Units are nested `(symbol "Name_U_B" …)`; graphics directly under the root count as unit 0.
  const own = drawingFrom(node, 0, 0)
  if (own.graphics.length || own.pins.length) lib.drawings.push(own)
  for (const unitNode of lists(node, 'symbol')) {
    const match = /_(\d+)_(\d+)$/.exec(str(unitNode, 1))
    const unit = match ? Number(match[1]) : 0
    const bodyStyle = match ? Number(match[2]) : 0
    lib.drawings.push(drawingFrom(unitNode, unit, bodyStyle))
    lib.unitCount = Math.max(lib.unitCount, unit)
  }
  return lib
}

function drawingFrom(node: SList, unit: number, bodyStyle: number): LibUnitDrawing {
  const graphics: LibGraphic[] = []
  const pins: LibPin[] = []
  for (const item of lists(node)) {
    switch (item.head) {
      case 'rectangle':
        graphics.push({
          kind: 'rectangle',
          start: xy(list(item, 'start')),
          end: xy(list(item, 'end')),
          stroke: stroke(item),
          fill: fill(item),
        })
        break
      case 'polyline':
        graphics.push({
          kind: 'polyline',
          points: points(list(item, 'pts')),
          stroke: stroke(item),
          fill: fill(item),
        })
        break
      case 'bezier':
        graphics.push({
          kind: 'bezier',
          points: points(list(item, 'pts')),
          stroke: stroke(item),
          fill: fill(item),
        })
        break
      case 'circle':
        graphics.push({
          kind: 'circle',
          center: xy(list(item, 'center')),
          radius: num(list(item, 'radius'), 1),
          stroke: stroke(item),
          fill: fill(item),
        })
        break
      case 'arc':
        graphics.push({
          kind: 'arc',
          start: xy(list(item, 'start')),
          mid: xy(list(item, 'mid')),
          end: xy(list(item, 'end')),
          stroke: stroke(item),
          fill: fill(item),
        })
        break
      case 'text':
        graphics.push({
          kind: 'text',
          text: str(item, 1),
          at: xy(list(item, 'at')),
          // Old files wrote library text angles in tenths of a degree.
          angle:
            num(list(item, 'at'), 3) > 360
              ? num(list(item, 'at'), 3) / 10
              : num(list(item, 'at'), 3),
          effects: effects(item),
        })
        break
      case 'pin': {
        const nameNode = list(item, 'name')
        const numberNode = list(item, 'number')
        pins.push({
          electricalType: str(item, 1),
          shape: str(item, 2, 'line'),
          at: xy(list(item, 'at')),
          angle: num(list(item, 'at'), 3),
          length: num(list(item, 'length'), 1, 2.54),
          hidden: flag(item, 'hide'),
          name: str(nameNode, 1),
          number: str(numberNode, 1),
          nameSize: effects(nameNode).size,
          numberSize: effects(numberNode).size,
          unit,
          bodyStyle,
        })
        break
      }
    }
  }
  return { unit, bodyStyle, graphics, pins }
}

function parseSymbol(node: SList, instance?: { project: string; path: string }): SchSymbol {
  const fields = lists(node, 'property').map(parseField)
  const fieldValue = (name: string): string =>
    fields.find((field) => field.name === name)?.value ?? ''
  const mirrorNode = list(node, 'mirror')
  const mirror = str(mirrorNode, 1)
  // KiCad 7+ keeps the reference shown on each sheet instance under (instances (project (path …))).
  const paths = lists(list(node, 'instances') ?? node, 'project')
    .filter((p) => !instance || str(p, 1) === instance.project)
    .flatMap((p) => lists(p, 'path'))
  const instancePath = instance ? paths.find((p) => str(p, 1) === instance.path) : paths[0]
  const instanceReference = str(list(instancePath, 'reference'), 1)
  return {
    uuid: uuidOf(node),
    libId: str(list(node, 'lib_name'), 1) || str(list(node, 'lib_id'), 1),
    at: at(node),
    angle: num(list(node, 'at'), 3),
    mirror: mirror === 'x' || mirror === 'y' ? mirror : null,
    unit: num(list(instancePath, 'unit') ?? list(node, 'unit'), 1, 1),
    bodyStyle: num(list(node, 'body_style') ?? list(node, 'convert'), 1, 1),
    inBom: yesNo(node, 'in_bom', true),
    onBoard: yesNo(node, 'on_board', true),
    dnp: yesNo(node, 'dnp', false),
    fields,
    reference: instanceReference || fieldValue('Reference'),
    value: fieldValue('Value'),
    footprint: fieldValue('Footprint'),
    node,
  }
}

function parseField(node: SList): SchField {
  const fieldEffects = effects(node)
  if (flag(node, 'hide')) fieldEffects.hidden = true
  return {
    name: str(node, 1),
    value: str(node, 2),
    at: at(node),
    angle: num(list(node, 'at'), 3),
    effects: fieldEffects,
    node,
  }
}

function parseSheet(node: SList): SchSheet {
  const fields = lists(node, 'property').map(parseField)
  const nameField = fields.find(
    (field) => field.name === 'Sheetname' || field.name === 'Sheet name',
  )
  const fileField = fields.find(
    (field) => field.name === 'Sheetfile' || field.name === 'Sheet file',
  )
  return {
    uuid: uuidOf(node),
    at: at(node),
    size: xy(list(node, 'size')),
    name: nameField?.value ?? '',
    file: fileField?.value ?? '',
    nameField,
    fileField,
    pins: lists(node, 'pin').map((pin) => ({
      name: str(pin, 1),
      shape: str(pin, 2, 'passive'),
      at: at(pin),
      angle: num(list(pin, 'at'), 3),
      effects: effects(pin),
    })),
    node,
  }
}

function parseSchGraphic(node: SList): SchGraphic {
  const kind = node.head as SchGraphic['kind']
  let pts: Point[] = []
  let radius: number | undefined
  if (kind === 'polyline') pts = points(list(node, 'pts'))
  else if (kind === 'rectangle') pts = [xy(list(node, 'start')), xy(list(node, 'end'))]
  else if (kind === 'circle') {
    pts = [xy(list(node, 'center'))]
    radius = num(list(node, 'radius'), 1)
  } else pts = [xy(list(node, 'start')), xy(list(node, 'mid')), xy(list(node, 'end'))]
  return { uuid: uuidOf(node), kind, points: pts, radius, stroke: stroke(node), node }
}

// ---------- shared pieces ----------

function uuidOf(node: SList): string {
  return str(list(node, 'uuid'), 1)
}

function xy(node: SList | undefined): Point {
  return { x: num(node, 1), y: num(node, 2) }
}

function at(node: SList): Point {
  return xy(list(node, 'at'))
}

function points(node: SList | undefined): Point[] {
  if (!node) return []
  return lists(node, 'xy').map(xy)
}

function stroke(node: SList): Stroke {
  const strokeNode = list(node, 'stroke')
  return {
    width: num(list(strokeNode, 'width'), 1, 0),
    type: str(list(strokeNode, 'type'), 1, 'default'),
  }
}

function fill(node: SList): FillType {
  const type = str(list(list(node, 'fill'), 'type'), 1, 'none')
  return type === 'outline' || type === 'background' || type === 'color' ? type : 'none'
}

export function effects(node: SList | undefined): TextEffects {
  const effectsNode = list(node, 'effects')
  const font = list(effectsNode, 'font')
  const size = list(font, 'size')
  const justify = list(effectsNode, 'justify')
  const justifyWords = new Set(
    (justify?.items.slice(1) ?? []).flatMap((item) => (item.kind === 'atom' ? [item.value] : [])),
  )
  return {
    size: num(size, 1, DEFAULT_TEXT_SIZE),
    width: num(size, 2, DEFAULT_TEXT_SIZE),
    bold: flag(font, 'bold'),
    italic: flag(font, 'italic'),
    hidden: flag(effectsNode, 'hide'),
    hJustify: justifyWords.has('left') ? 'left' : justifyWords.has('right') ? 'right' : 'center',
    vJustify: justifyWords.has('top') ? 'top' : justifyWords.has('bottom') ? 'bottom' : 'center',
    mirror: justifyWords.has('mirror'),
  }
}

/** Library drawings for one placed unit and body style. */
export function drawingsFor(lib: LibSymbol, unit: number, bodyStyle: number): LibUnitDrawing[] {
  return lib.drawings.filter(
    (drawing) =>
      (drawing.unit === 0 || drawing.unit === unit) &&
      (drawing.bodyStyle === 0 || drawing.bodyStyle === bodyStyle),
  )
}

/** Unit letter KiCad appends to multi-unit references (U1A, U1B…). */
export function unitSuffix(unit: number): string {
  let value = unit
  let suffix = ''
  while (value > 0) {
    const index = (value - 1) % 26
    suffix = String.fromCharCode(65 + index) + suffix
    value = Math.floor((value - 1) / 26)
  }
  return suffix
}

export { atom }
