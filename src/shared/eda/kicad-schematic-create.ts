/**
 * Adding items to a `.kicad_sch` the way KiCad writes them (ADR 0054, MVP-2): placed symbols
 * with their library definition embedded in `lib_symbols`, wires split into two-point segments
 * with junctions where three or more connections meet, labels and no-connect flags. New nodes
 * are inserted as whole lines; nothing else in the file is touched.
 */
import { libToSchematic, onSegment, pointKey } from './kicad-geometry'
import { placedPins } from './kicad-connectivity'
import { drawingsFor, parseLibSymbol, type KicadSchematic, type Point } from './kicad-schematic'
import {
  formatNumber,
  list,
  lists,
  parseSexpr,
  quote,
  str,
  type SList,
  type TextEdit,
} from './sexpr'

export interface PlaceSymbolOp {
  op: 'place_symbol'
  libId: string
  /** Library definition from `KicadSymbolLibraries.getSymbol` (filled in by the main process). */
  symbolText: string
  at: Point
  angle?: number
  mirror?: 'x' | 'y' | null
  unit?: number
  reference?: string
  value?: string
  footprint?: string
  uuid?: string
  /** KiCad project name for the instance path when the sheet has no parts yet. */
  instances?: Array<{ path: string; reference: string }>
  project?: string
}

export interface AddWireOp {
  op: 'add_wire'
  kind?: 'wire' | 'bus'
  points: Point[]
}

export interface AddLabelOp {
  op: 'add_label'
  text: string
  at: Point
  angle?: number
  kind?: 'label' | 'global_label' | 'hierarchical_label'
  uuid?: string
}

export interface AddNoConnectOp {
  op: 'add_no_connect'
  at: Point
}

export interface AddBusEntryOp {
  op: 'add_bus_entry'
  at: Point
  size: Point
}

export type SchematicCreateOp =
  | AddBusEntryOp
  | PlaceSymbolOp
  | AddWireOp
  | AddLabelOp
  | AddNoConnectOp

export class SchematicCreateError extends Error {}

const newUuid = (): string => globalThis.crypto.randomUUID()
const xy = (point: Point): string => `${formatNumber(point.x)} ${formatNumber(point.y)}`

/** KiCad stores `/` in net label text as `{slash}` (it separates sheet paths in net names). */
export function escapeLabel(text: string): string {
  return text.replace(/\//g, '{slash}')
}

/** Indents every line of a depth-0 node text by `indent`. */
function indentBlock(node: string, indent: string): string {
  return node
    .split('\n')
    .map((line) => indent + line)
    .join('\n')
}

/** Where top-level items go: before `(sheet_instances`, or before the file's closing paren. */
function topLevelInsertion(text: string, schematic: KicadSchematic): number {
  const anchor = list(schematic.root, 'sheet_instances') ?? list(schematic.root, 'embedded_fonts')
  const target = anchor ? anchor.start : schematic.root.end - 1
  let start = target
  while (start > 0 && text[start - 1] !== '\n') start -= 1
  // Whole lines when the anchor starts its line; otherwise right before the anchor.
  return text.slice(start, target).trim() === '' ? start : target
}

export function insertTopLevel(text: string, schematic: KicadSchematic, nodes: string[]): TextEdit {
  const at = topLevelInsertion(text, schematic)
  return { start: at, end: at, text: nodes.map((node) => `${indentBlock(node, '\t')}\n`).join('') }
}

// ---------- symbols ----------

export function placeSymbolEdits(
  text: string,
  schematic: KicadSchematic,
  op: PlaceSymbolOp,
): TextEdit[] {
  const definition = parseSexpr(op.symbolText)
  if (definition.head !== 'symbol' || str(definition, 1) !== op.libId) {
    throw new SchematicCreateError(`符号定义与 ${op.libId} 不符`)
  }
  const lib = parseLibSymbol(definition)
  const unit = Math.max(1, Math.min(op.unit ?? 1, lib.unitCount))
  const angle = (((Math.round((op.angle ?? 0) / 90) * 90) % 360) + 360) % 360
  const mirror = op.mirror ?? null
  const edits: TextEdit[] = []

  if (!schematic.libSymbols.has(op.libId)) {
    const libSymbols = list(schematic.root, 'lib_symbols')
    const block = indentBlock(op.symbolText, '\t\t')
    if (libSymbols && libSymbols.items.length > 1) {
      const last = libSymbols.items[libSymbols.items.length - 1]
      edits.push({ start: last.end, end: last.end, text: `\n${block}` })
    } else if (libSymbols) {
      // Empty `(lib_symbols)`: rewrite it with the definition inside.
      edits.push({
        start: libSymbols.start,
        end: libSymbols.end,
        text: `(lib_symbols\n${block}\n\t)`,
      })
    } else {
      throw new SchematicCreateError('原理图缺少 lib_symbols')
    }
  }

  const properties = lists(definition, 'property')
  const property = (name: string): SList | undefined =>
    properties.find((candidate) => str(candidate, 1) === name)
  const prefix = str(property('Reference'), 2, 'U').replace(/\?+$/, '') || 'U'
  const reference = op.reference?.trim() || nextReference(schematic, prefix)
  const values: Record<string, string> = {
    Reference: reference,
    ...(op.value !== undefined ? { Value: op.value } : {}),
    ...(op.footprint !== undefined ? { Footprint: op.footprint } : {}),
  }
  const placement = { at: op.at, angle, mirror }
  // Library field positions go through the same transform as the drawing (SCH_FIELD).
  const transformPoint = (point: Point): Point => libToSchematic(placement, point)
  const uuid = op.uuid ?? newUuid()
  const fieldNodes = properties
    .filter((node) => !str(node, 1).startsWith('ki_'))
    .map((node) => {
      const name = str(node, 1)
      const value = values[name] ?? str(node, 2)
      const at = list(node, 'at')
      const position = transformPoint({ x: Number(str(at, 1, '0')), y: Number(str(at, 2, '0')) })
      const fieldAngle = str(at, 3, '0')
      // Keep the library's flags and text effects, replace value and position.
      const rest = node.items
        .slice(3)
        .filter((item) => !(item.kind === 'list' && item.head === 'at'))
        .map((item) => op.symbolText.slice(item.start, item.end).replace(/\n\t\t/g, '\n'))
      return [
        `(property ${quote(name)} ${quote(value)}`,
        `\t(at ${xy(position)} ${fieldAngle})`,
        ...rest.map((item) => indentBlock(item, '\t')),
        ')',
      ].join('\n')
    })
  const pins = drawingsFor(lib, unit, 1).flatMap((drawing) => drawing.pins)
  const pinNodes = [...new Set(pins.map((pin) => pin.number))].map(
    (number) => `(pin ${quote(number)}\n\t(uuid ${quote(newUuid())})\n)`,
  )
  const fallback = instancePath(text, schematic, op.project)
  const project = op.project ?? fallback.project
  const instances = op.instances ?? [{ path: fallback.path, reference }]
  const node = [
    '(symbol',
    `\t(lib_id ${quote(op.libId)})`,
    `\t(at ${xy(placement.at)} ${angle})`,
    ...(mirror ? [`\t(mirror ${mirror})`] : []),
    `\t(unit ${unit})`,
    '\t(exclude_from_sim no)',
    '\t(in_bom yes)',
    '\t(on_board yes)',
    '\t(dnp no)',
    `\t(uuid ${quote(uuid)})`,
    ...fieldNodes.map((field) => indentBlock(field, '\t')),
    ...pinNodes.map((pin) => indentBlock(pin, '\t')),
    '\t(instances',
    `\t\t(project ${quote(project)}`,
    ...instances.map(
      (instance) =>
        `\t\t\t(path ${quote(instance.path)} (reference ${quote(instance.reference)}) (unit ${unit}))`,
    ),
    '\t\t)',
    '\t)',
    ')',
  ].join('\n')
  edits.push(insertTopLevel(text, schematic, [node]))
  return edits
}

function round(value: number): number {
  return Math.round(value * 10000) / 10000
}

/** Next free number for a reference prefix on this sheet (R1, R2 … ; #PWR01 style kept short). */
export function nextReference(schematic: KicadSchematic, prefix: string): string {
  const pattern = new RegExp(`^${prefix.replace(/[#+.]/g, '\\$&')}(\\d+)$`)
  let highest = 0
  for (const symbol of schematic.symbols) {
    const match = pattern.exec(symbol.reference)
    if (match) highest = Math.max(highest, Number(match[1]))
  }
  return `${prefix}${highest + 1}`
}

/** Project name and sheet path new symbols are filed under, taken from existing instances. */
function instancePath(
  text: string,
  schematic: KicadSchematic,
  fallbackProject: string | undefined,
): { project: string; path: string } {
  for (const symbol of schematic.symbols) {
    const project = lists(list(symbol.node, 'instances') ?? symbol.node, 'project')[0]
    const path = project ? lists(project, 'path')[0] : undefined
    if (project && path) return { project: str(project, 1), path: str(path, 1) }
  }
  const projectName = /\(project "([^"]+)"/.exec(text)?.[1]
  return { project: projectName ?? fallbackProject ?? 'project', path: `/${schematic.uuid}` }
}

// ---------- wires ----------

const wireNode = (a: Point, b: Point, kind: 'wire' | 'bus' = 'wire'): string =>
  `(${kind}\n\t(pts\n\t\t(xy ${xy(a)}) (xy ${xy(b)})\n\t)\n\t(stroke\n\t\t(width 0)\n\t\t(type default)\n\t)\n\t(uuid ${quote(newUuid())})\n)`

/** Plain wire segments (no junction logic), e.g. the bends a drag adds. */
export function insertWires(
  text: string,
  schematic: KicadSchematic,
  segments: Array<[Point, Point]>,
  kind: 'wire' | 'bus' = 'wire',
): TextEdit {
  return insertTopLevel(
    text,
    schematic,
    segments.map(([a, b]) => wireNode(a, b, kind)),
  )
}

export function addWireEdits(text: string, schematic: KicadSchematic, op: AddWireOp): TextEdit[] {
  const points = op.points.map((point) => ({ x: round(point.x), y: round(point.y) }))
  const segments: Array<[Point, Point]> = []
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    if (a.x !== b.x || a.y !== b.y) segments.push([a, b])
  }
  if (segments.length === 0) throw new SchematicCreateError('导线至少需要两个不同的点')
  const nodes = segments.map(([a, b]) => wireNode(a, b, op.kind))
  for (const at of neededJunctions(schematic, segments, op.kind ?? 'wire')) {
    nodes.push(
      `(junction\n\t(at ${xy(at)})\n\t(diameter 0)\n\t(color 0 0 0 0)\n\t(uuid ${quote(newUuid())})\n)`,
    )
  }
  return [insertTopLevel(text, schematic, nodes)]
}

/**
 * KiCad puts a junction where three or more connections meet, or where a wire ends on the
 * middle of another wire. Checked for the new segments' ends and for existing ends that land
 * on the new segments.
 */
function neededJunctions(
  schematic: KicadSchematic,
  segments: Array<[Point, Point]>,
  kind: 'wire' | 'bus',
): Point[] {
  const existing = schematic.wires
    .filter((wire) => wire.kind === kind)
    .flatMap((wire) =>
      wire.points.slice(1).map((point, index) => [wire.points[index], point] as [Point, Point]),
    )
  const all = [...existing, ...segments]
  const pins =
    kind === 'bus'
      ? []
      : schematic.symbols.flatMap((symbol) => placedPins(schematic, symbol).map((pin) => pin.at))
  const junctions = new Set(schematic.junctions.map((junction) => pointKey(junction.at)))
  const candidates = new Map<string, Point>()
  for (const [a, b] of segments) {
    candidates.set(pointKey(a), a)
    candidates.set(pointKey(b), b)
  }
  for (const [a, b] of existing) {
    for (const end of [a, b]) {
      if (segments.some(([s, t]) => onSegment(end, s, t))) candidates.set(pointKey(end), end)
    }
  }
  const result: Point[] = []
  for (const [key, point] of candidates) {
    if (junctions.has(key)) continue
    let count = 0
    for (const [a, b] of all) {
      const isEnd = pointKey(a) === key || pointKey(b) === key
      if (isEnd) count += 1
      else if (onSegment(point, a, b)) count += 2
    }
    count += pins.filter((pin) => pointKey(pin) === key).length
    if (count >= 3) result.push(point)
  }
  return result
}

export function addBusEntryEdits(
  text: string,
  schematic: KicadSchematic,
  op: AddBusEntryOp,
): TextEdit[] {
  if (!op.size.x || Math.abs(op.size.x) !== Math.abs(op.size.y))
    throw new SchematicCreateError('总线入口须为 45° 斜线')
  return [
    insertTopLevel(text, schematic, [
      `(bus_entry (at ${xy(op.at)}) (size ${xy(op.size)}) (stroke (width 0) (type default)) (uuid ${quote(newUuid())}))`,
    ]),
  ]
}

// ---------- labels and flags ----------

export function addLabelEdits(text: string, schematic: KicadSchematic, op: AddLabelOp): TextEdit[] {
  const value = op.text.trim()
  if (!value || value.length > 200 || /[\n\r"]/.test(value)) {
    throw new SchematicCreateError(`标签名不合法：${op.text}`)
  }
  const angle = (((Math.round((op.angle ?? 0) / 90) * 90) % 360) + 360) % 360
  const kind = op.kind ?? 'label'
  const right = angle === 180 || angle === 270
  const uuid = op.uuid ?? newUuid()
  const effects = (justify: string): string =>
    `\t(effects\n\t\t(font\n\t\t\t(size 1.27 1.27)\n\t\t)\n\t\t(justify ${justify})\n\t)`
  const node =
    kind === 'label'
      ? [
          `(label ${quote(escapeLabel(value))}`,
          `\t(at ${xy(op.at)} ${angle})`,
          effects(right ? 'right bottom' : 'left bottom'),
          `\t(uuid ${quote(uuid)})`,
          ')',
        ].join('\n')
      : [
          `(${kind} ${quote(escapeLabel(value))}`,
          '\t(shape bidirectional)',
          `\t(at ${xy(op.at)} ${angle})`,
          '\t(fields_autoplaced yes)',
          effects(right ? 'right' : 'left'),
          `\t(uuid ${quote(uuid)})`,
          ...(kind === 'global_label'
            ? [
                '\t(property "Intersheetrefs" "${INTERSHEET_REFS}"',
                `\t\t(at ${xy(op.at)} 0)`,
                '\t\t(hide yes)',
                '\t\t(effects\n\t\t\t(font\n\t\t\t\t(size 1.27 1.27)\n\t\t\t)\n\t\t)',
                '\t)',
              ]
            : []),
          ')',
        ].join('\n')
  return [insertTopLevel(text, schematic, [node])]
}

export function addNoConnectEdits(
  text: string,
  schematic: KicadSchematic,
  op: AddNoConnectOp,
): TextEdit[] {
  return [
    insertTopLevel(text, schematic, [
      `(no_connect\n\t(at ${xy(op.at)})\n\t(uuid ${quote(newUuid())})\n)`,
    ]),
  ]
}

/** A blank KiCad schematic (A4), readable by KiCad 9 and later. */
export function blankSchematic(uuid: string = newUuid(), root = true): string {
  return [
    '(kicad_sch',
    '\t(version 20250114)',
    '\t(generator "eeschema")',
    '\t(generator_version "9.0")',
    `\t(uuid ${quote(uuid)})`,
    '\t(paper "A4")',
    '\t(lib_symbols)',
    ...(root ? ['\t(sheet_instances', '\t\t(path "/"', '\t\t\t(page "1")', '\t\t)', '\t)'] : []),
    '\t(embedded_fonts no)',
    ')',
    '',
  ].join('\n')
}
