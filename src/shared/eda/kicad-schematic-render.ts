/**
 * Turns a parsed schematic into drawing primitives in sheet millimetres, following KiCad's
 * drawing rules: library graphics through the symbol transform, pins with names and numbers
 * placed by the pin-name offset, fields justified in the symbol frame and drawn readable
 * (SCH_FIELD::GetDrawRotation), labels anchored at their connection point.
 * Colours are KiCad's default schematic theme.
 */
import { applyTransform, libToSchematic, pinDirection, symbolTransform } from './kicad-geometry'
import {
  drawingsFor,
  type FillType,
  type KicadSchematic,
  type LibGraphic,
  type Point,
  type SchField,
  type SchSymbol,
  type TextEffects,
} from './kicad-schematic'
import { displayReference } from './kicad-connectivity'

export const KICAD_COLORS = {
  background: '#f5f4ef',
  paper: '#ffffff',
  frame: '#840000',
  wire: '#009600',
  bus: '#000084',
  junction: '#009600',
  body: '#840000',
  bodyFill: '#ffffc2',
  pin: '#840000',
  pinName: '#006464',
  pinNumber: '#a90000',
  reference: '#006464',
  value: '#006464',
  field: '#840084',
  label: '#000000',
  globalLabel: '#840000',
  hierLabel: '#725600',
  noConnect: '#000084',
  note: '#0000c2',
  sheet: '#840000',
  sheetName: '#006464',
  sheetFile: '#725600',
} as const

export const DEFAULT_LINE_WIDTH = 0.1524

export type HAlign = 'left' | 'center' | 'right'
export type VAlign = 'top' | 'center' | 'bottom'

export type Primitive =
  | {
      kind: 'polyline'
      points: Point[]
      width: number
      color: string
      fill?: string
      dash?: boolean
    }
  | { kind: 'circle'; center: Point; radius: number; width: number; color: string; fill?: string }
  | {
      kind: 'arc'
      start: Point
      mid: Point
      end: Point
      width: number
      color: string
      fill?: string
    }
  | {
      kind: 'text'
      text: string
      at: Point
      /** 0 = horizontal, 90 = vertical reading bottom-to-top. */
      angle: number
      size: number
      hAlign: HAlign
      vAlign: VAlign
      color: string
      bold?: boolean
      italic?: boolean
    }

export interface DrawnItem {
  /** uuid of the schematic item this drawing belongs to. */
  uuid: string
  kind:
    | 'symbol'
    | 'wire'
    | 'bus'
    | 'bus_entry'
    | 'junction'
    | 'no_connect'
    | 'label'
    | 'text'
    | 'sheet'
    | 'graphic'
  primitives: Primitive[]
  /** Axis-aligned bounds for hit-testing and framing. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
}

export function renderSchematic(schematic: KicadSchematic): DrawnItem[] {
  const items: DrawnItem[] = []
  for (const graphic of schematic.graphics) {
    const color = KICAD_COLORS.note
    const width = graphic.stroke.width || DEFAULT_LINE_WIDTH
    const dash = graphic.stroke.type === 'dash' || graphic.stroke.type === 'dot'
    let primitive: Primitive
    if (graphic.kind === 'rectangle') {
      const [a, b] = graphic.points
      primitive = { kind: 'polyline', points: rectPoints(a, b), width, color, dash }
    } else if (graphic.kind === 'circle') {
      primitive = {
        kind: 'circle',
        center: graphic.points[0],
        radius: graphic.radius ?? 0,
        width,
        color,
      }
    } else if (graphic.kind === 'arc') {
      const [start, mid, end] = graphic.points
      primitive = { kind: 'arc', start, mid, end, width, color }
    } else primitive = { kind: 'polyline', points: graphic.points, width, color, dash }
    items.push(item(graphic.uuid, 'graphic', [primitive]))
  }
  for (const wire of schematic.wires) {
    const bus = wire.kind === 'bus'
    items.push(
      item(wire.uuid, bus ? 'bus' : 'wire', [
        {
          kind: 'polyline',
          points: wire.points,
          width: wire.stroke.width || (bus ? DEFAULT_LINE_WIDTH * 2 : DEFAULT_LINE_WIDTH),
          color: bus ? KICAD_COLORS.bus : KICAD_COLORS.wire,
        },
      ]),
    )
  }
  for (const entry of schematic.busEntries) {
    items.push(
      item(entry.uuid, 'bus_entry', [
        {
          kind: 'polyline',
          points: [entry.at, entry.end],
          width: entry.stroke.width || DEFAULT_LINE_WIDTH,
          color: KICAD_COLORS.bus,
        },
      ]),
    )
  }
  for (const junction of schematic.junctions) {
    const diameter = junction.diameter || 0.9144
    items.push(
      item(junction.uuid, 'junction', [
        {
          kind: 'circle',
          center: junction.at,
          radius: diameter / 2,
          width: 0,
          color: KICAD_COLORS.junction,
          fill: KICAD_COLORS.junction,
        },
      ]),
    )
  }
  for (const noConnect of schematic.noConnects) {
    const half = 0.635
    const { x, y } = noConnect.at
    const color = KICAD_COLORS.noConnect
    items.push(
      item(noConnect.uuid, 'no_connect', [
        {
          kind: 'polyline',
          points: [
            { x: x - half, y: y - half },
            { x: x + half, y: y + half },
          ],
          width: DEFAULT_LINE_WIDTH,
          color,
        },
        {
          kind: 'polyline',
          points: [
            { x: x - half, y: y + half },
            { x: x + half, y: y - half },
          ],
          width: DEFAULT_LINE_WIDTH,
          color,
        },
      ]),
    )
  }
  for (const label of schematic.labels) items.push(renderLabel(label))
  for (const text of schematic.texts) {
    if (text.effects.hidden) continue
    items.push(
      item(text.uuid, 'text', [
        textPrimitive(
          overbar(text.text),
          text.at,
          text.angle % 180,
          text.effects,
          KICAD_COLORS.note,
        ),
      ]),
    )
  }
  for (const sheet of schematic.sheets) {
    const { x, y } = sheet.at
    const primitives: Primitive[] = [
      {
        kind: 'polyline',
        points: rectPoints(sheet.at, { x: x + sheet.size.x, y: y + sheet.size.y }),
        width: DEFAULT_LINE_WIDTH,
        color: KICAD_COLORS.sheet,
      },
    ]
    if (sheet.nameField && !sheet.nameField.effects.hidden) {
      primitives.push(fieldTextAbsolute(sheet.nameField, KICAD_COLORS.sheetName))
    }
    if (sheet.fileField && !sheet.fileField.effects.hidden) {
      primitives.push(
        fieldTextAbsolute(
          { ...sheet.fileField, value: `文件：${sheet.fileField.value}` },
          KICAD_COLORS.sheetFile,
        ),
      )
    }
    for (const pin of sheet.pins) {
      const pointsInward = pin.angle === 180 ? 1 : pin.angle === 0 ? -1 : 0
      primitives.push(
        textPrimitive(
          overbar(pin.name),
          { x: pin.at.x + pointsInward * pin.effects.size * 0.6, y: pin.at.y },
          pin.angle % 180 === 0 ? 0 : 90,
          pin.effects,
          KICAD_COLORS.sheet,
        ),
      )
    }
    items.push(item(sheet.uuid, 'sheet', primitives))
  }
  for (const symbol of schematic.symbols) items.push(renderSymbol(schematic, symbol))
  return items
}

// ---------- symbols ----------

function renderSymbol(schematic: KicadSchematic, symbol: SchSymbol): DrawnItem {
  const lib = schematic.libSymbols.get(symbol.libId)
  const primitives: Primitive[] = []
  if (!lib) {
    // Missing library symbol: KiCad draws a "??" box; do the same so the part stays visible.
    primitives.push({
      kind: 'polyline',
      points: rectPoints(
        { x: symbol.at.x - 2.54, y: symbol.at.y - 2.54 },
        { x: symbol.at.x + 2.54, y: symbol.at.y + 2.54 },
      ),
      width: DEFAULT_LINE_WIDTH,
      color: KICAD_COLORS.body,
    })
    primitives.push(textPrimitive('??', symbol.at, 0, defaultEffects(1.27), KICAD_COLORS.body))
  } else {
    const drawings = drawingsFor(lib, symbol.unit, symbol.bodyStyle)
    // Background fills first, like KiCad, so outlines and pins stay on top.
    for (const drawing of drawings) {
      for (const graphic of drawing.graphics) {
        if (graphic.kind !== 'text' && graphic.fill === 'background') {
          primitives.push(libGraphic(symbol, graphic, true))
        }
      }
    }
    for (const drawing of drawings) {
      for (const graphic of drawing.graphics) {
        if (graphic.kind === 'text') {
          if (graphic.effects.hidden) continue
          const at = libToSchematic(symbol, graphic.at)
          const rotated = symbolTransform(symbol.angle, symbol.mirror).y1 !== 0
          const angle = (graphic.angle % 180 === 0) !== rotated ? 0 : 90
          primitives.push(
            textPrimitive(overbar(graphic.text), at, angle, graphic.effects, KICAD_COLORS.body),
          )
        } else primitives.push(libGraphic(symbol, graphic, false))
      }
    }
    for (const drawing of drawings) {
      for (const pin of drawing.pins) {
        if (pin.hidden) continue
        const start = libToSchematic(symbol, pin.at)
        const direction = pinDirection(symbol, pin)
        const end = { x: start.x + direction.x * pin.length, y: start.y + direction.y * pin.length }
        primitives.push({
          kind: 'polyline',
          points: [start, end],
          width: DEFAULT_LINE_WIDTH,
          color: KICAD_COLORS.pin,
        })
        pinDecoration(primitives, pin.shape, end, direction)
        pinTexts(primitives, lib, pin, start, end, direction)
      }
    }
  }
  const reference = displayReference(schematic, symbol)
  for (const field of symbol.fields) {
    if (field.effects.hidden || field.value === '' || field.value === '~') continue
    const color =
      field.name === 'Reference'
        ? KICAD_COLORS.reference
        : field.name === 'Value'
          ? KICAD_COLORS.value
          : KICAD_COLORS.field
    const text = field.name === 'Reference' ? reference : field.value
    primitives.push(symbolFieldText(symbol, field, overbar(text), color))
  }
  return item(symbol.uuid, 'symbol', primitives)
}

function libGraphic(
  symbol: SchSymbol,
  graphic: Exclude<LibGraphic, { kind: 'text' }>,
  fillOnly: boolean,
): Primitive {
  const width = graphic.stroke.width || DEFAULT_LINE_WIDTH
  const color = KICAD_COLORS.body
  const fill = fillColor(graphic.fill)
  const map = (point: Point): Point => libToSchematic(symbol, point)
  const filled = fillOnly
    ? { width: 0, color: 'none', fill }
    : { width, color, fill: graphic.fill === 'background' ? undefined : fill }
  switch (graphic.kind) {
    case 'rectangle':
      return {
        kind: 'polyline',
        points: rectPoints(graphic.start, graphic.end).map(map),
        ...filled,
      }
    case 'polyline':
    case 'bezier':
      return { kind: 'polyline', points: graphic.points.map(map), ...filled }
    case 'circle': {
      const center = map(graphic.center)
      return { kind: 'circle', center, radius: graphic.radius, ...filled }
    }
    case 'arc':
      return {
        kind: 'arc',
        start: map(graphic.start),
        mid: map(graphic.mid),
        end: map(graphic.end),
        ...filled,
      }
  }
}

function fillColor(fill: FillType): string | undefined {
  if (fill === 'background') return KICAD_COLORS.bodyFill
  if (fill === 'outline' || fill === 'color') return KICAD_COLORS.body
  return undefined
}

function pinDecoration(primitives: Primitive[], shape: string, end: Point, direction: Point): void {
  const radius = 0.635
  if (shape === 'inverted' || shape === 'inverted_clock') {
    primitives.push({
      kind: 'circle',
      center: { x: end.x - direction.x * radius, y: end.y - direction.y * radius },
      radius,
      width: DEFAULT_LINE_WIDTH,
      color: KICAD_COLORS.pin,
    })
  }
  if (shape === 'clock' || shape === 'inverted_clock' || shape === 'clock_low') {
    // Small triangle inside the body edge.
    const normal = { x: -direction.y, y: direction.x }
    primitives.push({
      kind: 'polyline',
      points: [
        { x: end.x + normal.x * radius, y: end.y + normal.y * radius },
        { x: end.x + direction.x * radius * 1.4, y: end.y + direction.y * radius * 1.4 },
        { x: end.x - normal.x * radius, y: end.y - normal.y * radius },
      ],
      width: DEFAULT_LINE_WIDTH,
      color: KICAD_COLORS.pin,
    })
  }
}

/** Pin name and number placement (SCH_PAINTER::draw(SCH_PIN)). */
function pinTexts(
  primitives: Primitive[],
  lib: { pinNameOffset: number; pinNamesHidden: boolean; pinNumbersHidden: boolean },
  pin: { name: string; number: string; nameSize: number; numberSize: number },
  start: Point,
  end: Point,
  direction: Point,
): void {
  const horizontal = direction.y === 0
  const angle = horizontal ? 0 : 90
  const showName = !lib.pinNamesHidden && pin.name !== '' && pin.name !== '~'
  const showNumber = !lib.pinNumbersHidden && pin.number !== ''
  const gap = 0.2032 // KiCad's PIN_TEXT_MARGIN (8 mil)
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
  // "Above" the pin on screen: up for horizontal pins, left for vertical ones (text reads upward).
  const above = horizontal ? { x: 0, y: -1 } : { x: -1, y: 0 }
  const offsetText = (at: Point, distance: number, sign: number): Point => ({
    x: at.x + above.x * distance * sign,
    y: at.y + above.y * distance * sign,
  })
  if (lib.pinNameOffset > 0) {
    if (showName) {
      // Inside the body: start past the pin's inner end, justified away from the pin.
      const at = {
        x: end.x + direction.x * lib.pinNameOffset,
        y: end.y + direction.y * lib.pinNameOffset,
      }
      const towardsPositive = horizontal ? direction.x > 0 : direction.y < 0
      primitives.push({
        kind: 'text',
        text: overbar(pin.name),
        at,
        angle,
        size: pin.nameSize,
        hAlign: towardsPositive ? 'left' : 'right',
        vAlign: 'center',
        color: KICAD_COLORS.pinName,
      })
    }
    if (showNumber) {
      primitives.push({
        kind: 'text',
        text: pin.number,
        at: offsetText(mid, gap, 1),
        angle,
        size: pin.numberSize,
        hAlign: 'center',
        vAlign: 'bottom',
        color: KICAD_COLORS.pinNumber,
      })
    }
    return
  }
  if (showName) {
    primitives.push({
      kind: 'text',
      text: overbar(pin.name),
      at: offsetText(mid, gap, 1),
      angle,
      size: pin.nameSize,
      hAlign: 'center',
      vAlign: 'bottom',
      color: KICAD_COLORS.pinName,
    })
  }
  if (showNumber) {
    primitives.push({
      kind: 'text',
      text: pin.number,
      at: offsetText(mid, gap, -1),
      angle,
      size: pin.numberSize,
      hAlign: 'center',
      vAlign: 'top',
      color: KICAD_COLORS.pinNumber,
    })
  }
}

const KICAD_ESCAPES: Record<string, string> = {
  slash: '/',
  backslash: '\\',
  lt: '<',
  gt: '>',
  colon: ':',
  dblquote: '"',
  quote: "'",
  tab: '\t',
  return: '\n',
  space: ' ',
  comma: ',',
}

const COMBINING_OVERLINE = String.fromCharCode(0x0305)

/** KiCad's escaped characters (`{slash}`, `{colon}`…) as the user typed them. */
export function unescapeKicad(text: string): string {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => KICAD_ESCAPES[name] ?? match)
}

/**
 * Text as KiCad shows it: escapes resolved, and active-low names written `~{RESET}` drawn with
 * a combining overline.
 */
export function overbar(text: string): string {
  return unescapeKicad(
    text.replace(/~\{([^}]*)\}/g, (_match, inner: string) =>
      [...inner].map((char) => `${char}${COMBINING_OVERLINE}`).join(''),
    ),
  )
}

/**
 * A symbol field: its justification is defined in the symbol's own frame, so map the text's
 * run and "up" directions through the symbol transform and flip the justification when they
 * end up reversed after KiCad turns the text to stay readable.
 */
function symbolFieldText(
  symbol: SchSymbol,
  field: SchField,
  text: string,
  color: string,
): Primitive {
  const transform = symbolTransform(symbol.angle, symbol.mirror)
  const vertical = field.angle % 180 !== 0
  const drawVertical = vertical !== (transform.y1 !== 0)
  const run = vertical ? { x: 0, y: -1 } : { x: 1, y: 0 }
  const up = vertical ? { x: -1, y: 0 } : { x: 0, y: -1 }
  const drawnRun = drawVertical ? { x: 0, y: -1 } : { x: 1, y: 0 }
  const drawnUp = drawVertical ? { x: -1, y: 0 } : { x: 0, y: -1 }
  const mappedRun = applyTransform(transform, run)
  const mappedUp = applyTransform(transform, up)
  const flipH = mappedRun.x * drawnRun.x + mappedRun.y * drawnRun.y < 0
  const flipV = mappedUp.x * drawnUp.x + mappedUp.y * drawnUp.y < 0
  const h = field.effects.hJustify
  const v = field.effects.vJustify
  return {
    kind: 'text',
    text,
    at: field.at,
    angle: drawVertical ? 90 : 0,
    size: field.effects.size,
    hAlign: flipH ? flip(h) : h,
    vAlign: flipV ? (v === 'top' ? 'bottom' : v === 'bottom' ? 'top' : v) : v,
    color,
    bold: field.effects.bold,
    italic: field.effects.italic,
  }
}

function flip(align: HAlign): HAlign {
  return align === 'left' ? 'right' : align === 'right' ? 'left' : 'center'
}

function fieldTextAbsolute(field: SchField, color: string): Primitive {
  return textPrimitive(field.value, field.at, field.angle % 180, field.effects, color)
}

// ---------- labels ----------

function renderLabel(label: KicadSchematic['labels'][number]): DrawnItem {
  const color =
    label.kind === 'global_label'
      ? KICAD_COLORS.globalLabel
      : label.kind === 'hierarchical_label'
        ? KICAD_COLORS.hierLabel
        : KICAD_COLORS.label
  const primitives: Primitive[] = []
  const angle = label.angle % 180
  const size = label.effects.size
  if (label.kind === 'label') {
    primitives.push(
      textPrimitive(
        overbar(label.text),
        offsetLabel(label.at, label.angle, size * 0.15),
        angle,
        label.effects,
        color,
      ),
    )
  } else {
    // Arrow outline from the connection point, text inside it (approximate width).
    const direction = directionOf(label.angle)
    const length = estimateWidth(label.text, size) + size * 1.6
    const half = size * 0.75
    const normal = { x: -direction.y, y: direction.x }
    const tip = label.at
    const far = { x: tip.x + direction.x * length, y: tip.y + direction.y * length }
    const nose = size * 0.75
    const base = { x: tip.x + direction.x * nose, y: tip.y + direction.y * nose }
    const shape =
      label.kind === 'global_label'
        ? [
            tip,
            { x: base.x + normal.x * half, y: base.y + normal.y * half },
            { x: far.x + normal.x * half, y: far.y + normal.y * half },
            { x: far.x - normal.x * half, y: far.y - normal.y * half },
            { x: base.x - normal.x * half, y: base.y - normal.y * half },
            tip,
          ]
        : [
            tip,
            { x: base.x + normal.x * half, y: base.y + normal.y * half },
            {
              x: base.x + direction.x * half + normal.x * half,
              y: base.y + direction.y * half + normal.y * half,
            },
            {
              x: base.x + direction.x * half - normal.x * half,
              y: base.y + direction.y * half - normal.y * half,
            },
            { x: base.x - normal.x * half, y: base.y - normal.y * half },
            tip,
          ]
    primitives.push({ kind: 'polyline', points: shape, width: DEFAULT_LINE_WIDTH, color })
    const textStart =
      label.kind === 'global_label'
        ? { x: base.x + direction.x * size * 0.4, y: base.y + direction.y * size * 0.4 }
        : {
            x: base.x + direction.x * (half + size * 0.4),
            y: base.y + direction.y * (half + size * 0.4),
          }
    const towardsPositive = direction.x > 0 || direction.y < 0
    primitives.push({
      kind: 'text',
      text: overbar(label.text),
      at: textStart,
      angle,
      size,
      hAlign: towardsPositive ? 'left' : 'right',
      vAlign: 'center',
      color,
      bold: label.effects.bold,
      italic: label.effects.italic,
    })
  }
  return item(label.uuid, 'label', primitives)
}

/** Direction a label's text runs from its anchor: 0 → right, 90 → up, 180 → left, 270 → down. */
function directionOf(angle: number): Point {
  const normalized = ((Math.round(angle / 90) % 4) + 4) % 4
  return [
    { x: 1, y: 0 },
    { x: 0, y: -1 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
  ][normalized]
}

function offsetLabel(at: Point, angle: number, distance: number): Point {
  // Local labels sit just above (or left of) the wire.
  return angle % 180 === 0 ? { x: at.x, y: at.y - distance } : { x: at.x - distance, y: at.y }
}

// ---------- helpers ----------

function textPrimitive(
  text: string,
  at: Point,
  angle: number,
  effects: TextEffects,
  color: string,
): Primitive {
  return {
    kind: 'text',
    text,
    at,
    angle: angle % 180 === 0 ? 0 : 90,
    size: effects.size,
    hAlign: effects.hJustify,
    vAlign: effects.vJustify,
    color,
    bold: effects.bold,
    italic: effects.italic,
  }
}

function defaultEffects(size: number): TextEffects {
  return {
    size,
    width: size,
    bold: false,
    italic: false,
    hidden: false,
    hJustify: 'center',
    vJustify: 'center',
    mirror: false,
  }
}

function rectPoints(a: Point, b: Point): Point[] {
  return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }, a]
}

/** Rough width of KiCad's stroke font: ~0.9 × height per character, enough for label boxes. */
export function estimateWidth(text: string, size: number): number {
  return text.length * size * 0.9
}

function item(uuid: string, kind: DrawnItem['kind'], primitives: Primitive[]): DrawnItem {
  return { uuid, kind, primitives, bounds: boundsOf(primitives) }
}

function boundsOf(primitives: Primitive[]): DrawnItem['bounds'] {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const add = (x: number, y: number): void => {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  for (const primitive of primitives) {
    if (primitive.kind === 'polyline') primitive.points.forEach((point) => add(point.x, point.y))
    else if (primitive.kind === 'circle') {
      add(primitive.center.x - primitive.radius, primitive.center.y - primitive.radius)
      add(primitive.center.x + primitive.radius, primitive.center.y + primitive.radius)
    } else if (primitive.kind === 'arc') {
      for (const point of [primitive.start, primitive.mid, primitive.end]) add(point.x, point.y)
    } else {
      // Texts count roughly, so a click on a reference selects its symbol.
      const width = estimateWidth(primitive.text, primitive.size)
      const offset =
        primitive.hAlign === 'left' ? 0 : primitive.hAlign === 'right' ? -width : -width / 2
      if (primitive.angle === 0) {
        add(primitive.at.x + offset, primitive.at.y - primitive.size)
        add(primitive.at.x + offset + width, primitive.at.y + primitive.size)
      } else {
        add(primitive.at.x - primitive.size, primitive.at.y - offset - width)
        add(primitive.at.x + primitive.size, primitive.at.y - offset)
      }
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  return { minX, minY, maxX, maxY }
}

/** SVG path for a circular arc through three points. */
export function arcPath(start: Point, mid: Point, end: Point): string {
  const ax = start.x
  const ay = start.y
  const bx = mid.x
  const by = mid.y
  const cx = end.x
  const cy = end.y
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
  if (Math.abs(d) < 1e-9) return `M${ax} ${ay}L${cx} ${cy}`
  const ux =
    ((ax * ax + ay * ay) * (by - cy) +
      (bx * bx + by * by) * (cy - ay) +
      (cx * cx + cy * cy) * (ay - by)) /
    d
  const uy =
    ((ax * ax + ay * ay) * (cx - bx) +
      (bx * bx + by * by) * (ax - cx) +
      (cx * cx + cy * cy) * (bx - ax)) /
    d
  const radius = Math.hypot(ax - ux, ay - uy)
  // Sweep direction: which side of the chord the mid point lies on.
  const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  const sweep = cross > 0 ? 1 : 0
  const large =
    Math.hypot(bx - ux, by - uy) > 0 && isLargeArc(start, mid, end, { x: ux, y: uy }) ? 1 : 0
  return `M${ax} ${ay}A${radius} ${radius} 0 ${large} ${sweep} ${cx} ${cy}`
}

function isLargeArc(start: Point, mid: Point, end: Point, center: Point): boolean {
  const angle = (point: Point): number => Math.atan2(point.y - center.y, point.x - center.x)
  const a = angle(start)
  const m = angle(mid)
  const e = angle(end)
  const span = (from: number, to: number): number =>
    (((to - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  // Going from start through mid to end in one rotational direction.
  const forward = span(a, e)
  const throughMid = span(a, m) < forward
  const sweepAngle = throughMid ? forward : 2 * Math.PI - forward
  return sweepAngle > Math.PI
}

export { applyTransform }
