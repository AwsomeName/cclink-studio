/**
 * Edits to a `.kicad_sch` file, expressed as KiCad operations and applied as minimal text edits:
 * only the atoms an operation changes are rewritten, so the rest of the file stays byte-identical
 * to what KiCad wrote. Placement follows KiCad (SCH_SYMBOL::Rotate / Move): fields keep their
 * offset in the symbol's own frame and are re-projected through the new orientation.
 */
import { applyTransform, multiply, symbolTransform, type Transform } from './kicad-geometry'
import {
  addLabelEdits,
  addBusEntryEdits,
  addNoConnectEdits,
  addWireEdits,
  insertWires,
  placeSymbolEdits,
  type SchematicCreateOp,
} from './kicad-schematic-create'
import {
  addSheetEdits,
  importSheetPinEdits,
  setInstanceEdits,
  setSheetPageEdits,
  type SetSheetPageOp,
  type AddSheetOp,
  type ImportSheetPinsOp,
  type SetInstanceOp,
} from './kicad-schematic-hierarchy'
import { planDrag } from './kicad-schematic-drag'
import { replacementsOf, type TextChange } from './text-change'
import {
  parseKicadSchematic,
  type KicadSchematic,
  type Point,
  type SchSymbol,
} from './kicad-schematic'
import {
  applyEdits,
  atom,
  deletionRange,
  formatNumber,
  lineIndent,
  list,
  lists,
  quote,
  type SList,
  type TextEdit,
} from './sexpr'

export type SchematicEditOp =
  | AddSheetOp
  | ImportSheetPinsOp
  | SetSheetPageOp
  | SetInstanceOp
  | SchematicCreateOp
  | { op: 'set_field'; uuid: string; field: string; value: string }
  | { op: 'move'; uuids: string[]; dx: number; dy: number }
  /** KiCad's Drag (G): like move, and connected wires follow (see `planDrag`). */
  | { op: 'drag'; uuids: string[]; dx: number; dy: number }
  | { op: 'rotate'; uuid: string }
  | { op: 'mirror'; uuid: string; axis: 'x' | 'y' }
  | { op: 'delete'; uuids: string[] }
  | { op: 'set_attributes'; uuid: string; dnp?: boolean; inBom?: boolean; onBoard?: boolean }

export class SchematicEditError extends Error {}

/** Applies `ops` in order and returns the new file text. */
export function applySchematicEdits(text: string, ops: SchematicEditOp[]): string {
  return applySchematicEditsWithChange(text, ops).text
}

/** As `applySchematicEdits`, also giving the pieces each operation replaced. */
export function applySchematicEditsWithChange(
  text: string,
  ops: SchematicEditOp[],
): { text: string; change: TextChange } {
  let current = text
  const change: TextChange = []
  for (let i = 0; i < ops.length; i++) {
    const schematic = parseKicadSchematic(current)
    const op = ops[i]
    const edits = editsFor(current, schematic, op)
    // Each symbol occupies its own byte range. Reparse between occurrences of
    // the same symbol, since its first edit may create the instances container.
    if (op.op === 'set_instance_reference') {
      const symbols = new Map(schematic.symbols.map((s) => [s.uuid, s]))
      const seen = new Set([op.uuid])
      while (i + 1 < ops.length) {
        const next = ops[i + 1]
        if (next.op !== 'set_instance_reference' || seen.has(next.uuid)) break
        const symbol = symbols.get(next.uuid)
        if (!symbol) throw new SchematicEditError('找不到器件 ' + next.uuid)
        edits.push(...setInstanceEdits(symbol, next))
        seen.add(next.uuid)
        i++
      }
    }
    change.push(replacementsOf(current, edits))
    current = applyEdits(current, edits)
  }
  return { text: current, change }
}

function editsFor(text: string, schematic: KicadSchematic, op: SchematicEditOp): TextEdit[] {
  switch (op.op) {
    case 'set_sheet_page':
      return setSheetPageEdits(schematic, op)
    case 'add_sheet':
      return addSheetEdits(text, schematic, op)
    case 'import_sheet_pins':
      return importSheetPinEdits(schematic, op)
    case 'set_instance_reference':
      return setInstanceEdits(requireSymbol(schematic, op.uuid), op)
    case 'set_field':
      return setField(text, requireSymbol(schematic, op.uuid), op.field, op.value)
    case 'move':
      return [...new Set(op.uuids)].flatMap((uuid) => moveItem(schematic, uuid, op.dx, op.dy))
    case 'drag':
      return dragItems(text, schematic, [...new Set(op.uuids)], op.dx, op.dy)
    case 'rotate':
      return reorient(text, schematic, op.uuid, ROTATE_SCREEN_CCW)
    case 'mirror':
      return reorient(text, schematic, op.uuid, op.axis === 'x' ? MIRROR_X : MIRROR_Y)
    case 'delete':
      return deleteItems(text, schematic, op.uuids)
    case 'set_attributes':
      return setAttributes(text, requireSymbol(schematic, op.uuid), op)
    case 'place_symbol':
      return placeSymbolEdits(text, schematic, op)
    case 'add_wire':
      return addWireEdits(text, schematic, op)
    case 'add_bus_entry':
      return addBusEntryEdits(text, schematic, op)
    case 'add_label':
      return addLabelEdits(text, schematic, op)
    case 'add_no_connect':
      return addNoConnectEdits(text, schematic, op)
  }
}

function requireSymbol(schematic: KicadSchematic, uuid: string): SchSymbol {
  const symbol = schematic.symbols.find((candidate) => candidate.uuid === uuid)
  if (!symbol) throw new SchematicEditError(`找不到器件 ${uuid}`)
  return symbol
}

// ---------- fields ----------

const FIELD_NAME = /^[^\n"]{1,64}$/

function setField(text: string, symbol: SchSymbol, name: string, value: string): TextEdit[] {
  if (!FIELD_NAME.test(name)) throw new SchematicEditError(`字段名不合法：${name}`)
  if (value.length > 4096) throw new SchematicEditError('字段内容过长')
  if (name === 'Reference' && !/^[A-Za-z#][\w#+\-.]*$/.test(value)) {
    throw new SchematicEditError(`位号不合法：${value}`)
  }
  const edits: TextEdit[] = []
  const field = symbol.fields.find((candidate) => candidate.name === name)
  if (field) {
    const valueAtom = atom(field.node, 2)
    if (!valueAtom) throw new SchematicEditError(`字段 ${name} 结构异常`)
    edits.push({ start: valueAtom.start, end: valueAtom.end, text: quote(value) })
  } else {
    // New fields are hidden, placed on the symbol, like KiCad's "add field" default.
    const last = symbol.fields[symbol.fields.length - 1]?.node ?? list(symbol.node, 'uuid')
    if (!last) throw new SchematicEditError('器件结构异常，无法添加字段')
    const indent = lineIndent(text, last.start)
    const inner = `${indent}\t`
    const node =
      `\n${indent}(property ${quote(name)} ${quote(value)}\n` +
      `${inner}(at ${formatNumber(symbol.at.x)} ${formatNumber(symbol.at.y)} 0)\n` +
      `${inner}(hide yes)\n` +
      `${inner}(effects\n${inner}\t(font\n${inner}\t\t(size 1.27 1.27)\n${inner}\t)\n${inner})\n` +
      `${indent})`
    edits.push({ start: last.end, end: last.end, text: node })
  }
  if (name === 'Reference') {
    // KiCad 7+ shows the reference stored per sheet instance.
    for (const project of lists(list(symbol.node, 'instances') ?? symbol.node, 'project')) {
      for (const path of lists(project, 'path')) {
        const referenceAtom = atom(list(path, 'reference'), 1)
        if (referenceAtom) {
          edits.push({ start: referenceAtom.start, end: referenceAtom.end, text: quote(value) })
        }
      }
    }
  }
  return edits
}

function setAttributes(
  text: string,
  symbol: SchSymbol,
  op: { dnp?: boolean; inBom?: boolean; onBoard?: boolean },
): TextEdit[] {
  const edits: TextEdit[] = []
  const wanted: Array<[string, boolean | undefined]> = [
    ['dnp', op.dnp],
    ['in_bom', op.inBom],
    ['on_board', op.onBoard],
  ]
  for (const [name, value] of wanted) {
    if (value === undefined) continue
    const node = list(symbol.node, name)
    const flagAtom = atom(node, 1)
    if (flagAtom) {
      edits.push({ start: flagAtom.start, end: flagAtom.end, text: value ? 'yes' : 'no' })
      continue
    }
    const anchor = list(symbol.node, 'uuid') ?? list(symbol.node, 'unit')
    if (!anchor) throw new SchematicEditError('器件结构异常，无法设置属性')
    const indent = lineIndent(text, anchor.start)
    edits.push({
      start: anchor.start,
      end: anchor.start,
      text: `(${name} ${value ? 'yes' : 'no'})\n${indent}`,
    })
  }
  return edits
}

// ---------- placement ----------

function setPoint(node: SList | undefined, point: Point): TextEdit[] {
  const x = atom(node, 1)
  const y = atom(node, 2)
  if (!x || !y) return []
  return [
    { start: x.start, end: x.end, text: formatNumber(point.x) },
    { start: y.start, end: y.end, text: formatNumber(point.y) },
  ]
}

function shiftPoint(node: SList | undefined, dx: number, dy: number): TextEdit[] {
  if (!node) return []
  return setPoint(node, {
    x: Number(atom(node, 1)?.value) + dx,
    y: Number(atom(node, 2)?.value) + dy,
  })
}

function moveItem(schematic: KicadSchematic, uuid: string, dx: number, dy: number): TextEdit[] {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new SchematicEditError('移动距离不合法')
  const symbol = schematic.symbols.find((candidate) => candidate.uuid === uuid)
  if (symbol) {
    return [
      ...shiftPoint(list(symbol.node, 'at'), dx, dy),
      ...symbol.fields.flatMap((field) => shiftPoint(list(field.node, 'at'), dx, dy)),
    ]
  }
  const wire = schematic.wires.find((candidate) => candidate.uuid === uuid)
  if (wire) return lists(list(wire.node, 'pts')!, 'xy').flatMap((xy) => shiftPoint(xy, dx, dy))
  const sheet = schematic.sheets.find((candidate) => candidate.uuid === uuid)
  if (sheet) {
    return [
      ...shiftPoint(list(sheet.node, 'at'), dx, dy),
      ...lists(sheet.node, 'property').flatMap((field) => shiftPoint(list(field, 'at'), dx, dy)),
      ...lists(sheet.node, 'pin').flatMap((pin) => shiftPoint(list(pin, 'at'), dx, dy)),
    ]
  }
  const other = [
    ...schematic.busEntries,
    ...schematic.labels,
    ...schematic.junctions,
    ...schematic.noConnects,
    ...schematic.texts,
  ].find((candidate) => candidate.uuid === uuid)
  if (other) {
    return [
      ...shiftPoint(list(other.node, 'at'), dx, dy),
      ...lists(other.node, 'property').flatMap((field) => shiftPoint(list(field, 'at'), dx, dy)),
    ]
  }
  throw new SchematicEditError(`找不到要移动的对象 ${uuid}`)
}

function dragItems(
  text: string,
  schematic: KicadSchematic,
  uuids: string[],
  dx: number,
  dy: number,
): TextEdit[] {
  const edits = uuids.flatMap((uuid) => moveItem(schematic, uuid, dx, dy))
  const plan = planDrag(schematic, uuids, dx, dy)
  for (const uuid of [...plan.moved, ...plan.junctions])
    edits.push(...moveItem(schematic, uuid, dx, dy))
  const added = { wire: [] as Array<[Point, Point]>, bus: [] as Array<[Point, Point]> }
  for (const change of plan.stretched) {
    const wire = schematic.wires.find((candidate) => candidate.uuid === change.uuid)!
    const xys = lists(list(wire.node, 'pts')!, 'xy')
    edits.push(...setPoint(xys[0], change.points[0]))
    edits.push(...setPoint(xys[xys.length - 1], change.points[1]))
    if (change.added) added[wire.kind].push(change.added)
  }
  added.wire.push(...plan.added)
  // One insertion holds both kinds (two edits at the same offset would overlap).
  const inserts = (['wire', 'bus'] as const)
    .filter((kind) => added[kind].length)
    .map((kind) => insertWires(text, schematic, added[kind], kind))
  if (inserts.length)
    edits.push({ ...inserts[0], text: inserts.map((insert) => insert.text).join('') })
  return edits
}

const ROTATE_SCREEN_CCW: Transform = { x1: 0, y1: 1, x2: -1, y2: 0 }
const MIRROR_X: Transform = { x1: 1, y1: 0, x2: 0, y2: -1 }
const MIRROR_Y: Transform = { x1: -1, y1: 0, x2: 0, y2: 1 }

function invert(transform: Transform): Transform {
  // Orthogonal integer matrices: the inverse is the transpose.
  return { x1: transform.x1, y1: transform.x2, x2: transform.y1, y2: transform.y2 }
}

function same(a: Transform, b: Transform): boolean {
  return a.x1 === b.x1 && a.y1 === b.y1 && a.x2 === b.x2 && a.y2 === b.y2
}

/** File angle + mirror for a transform, in the order KiCad's GetOrientation() tries them. */
const KICAD_ORIENTATIONS: ReadonlyArray<{ angle: number; mirror: 'x' | 'y' | null }> = [
  { angle: 0, mirror: null },
  { angle: 90, mirror: null },
  { angle: 180, mirror: null },
  { angle: 270, mirror: null },
  { angle: 0, mirror: 'x' },
  { angle: 90, mirror: 'x' },
  { angle: 270, mirror: 'x' },
  { angle: 0, mirror: 'y' },
  { angle: 90, mirror: 'y' },
  { angle: 180, mirror: 'y' },
  { angle: 270, mirror: 'y' },
]

export function orientationOf(transform: Transform): { angle: number; mirror: 'x' | 'y' | null } {
  return (
    KICAD_ORIENTATIONS.find(({ angle, mirror }) =>
      same(symbolTransform(angle, mirror), transform),
    ) ?? KICAD_ORIENTATIONS[0]
  )
}

function reorient(
  text: string,
  schematic: KicadSchematic,
  uuid: string,
  step: Transform,
): TextEdit[] {
  const symbol = schematic.symbols.find((candidate) => candidate.uuid === uuid)
  if (symbol) return reorientSymbol(text, symbol, step)
  const label = [...schematic.labels, ...schematic.texts].find(
    (candidate) => candidate.uuid === uuid,
  )
  if (label) {
    if (!same(step, ROTATE_SCREEN_CCW)) throw new SchematicEditError('标签和文字只能旋转')
    const at = list(label.node, 'at')
    const angleAtom = atom(at, 3)
    if (!angleAtom) throw new SchematicEditError('标签结构异常')
    return [
      { start: angleAtom.start, end: angleAtom.end, text: formatNumber((label.angle + 90) % 360) },
    ]
  }
  throw new SchematicEditError(`只能旋转或镜像器件、标签和文字（${uuid}）`)
}

function reorientSymbol(text: string, symbol: SchSymbol, step: Transform): TextEdit[] {
  const before = symbolTransform(symbol.angle, symbol.mirror)
  const after = multiply(step, before)
  const { angle, mirror } = orientationOf(after)
  const edits: TextEdit[] = []
  const at = list(symbol.node, 'at')
  const angleAtom = atom(at, 3)
  if (!angleAtom) throw new SchematicEditError('器件结构异常（缺少角度）')
  edits.push({ start: angleAtom.start, end: angleAtom.end, text: String(angle) })

  const mirrorNode = list(symbol.node, 'mirror')
  if (mirrorNode && mirror) {
    const axis = atom(mirrorNode, 1)!
    edits.push({ start: axis.start, end: axis.end, text: mirror })
  } else if (mirrorNode && !mirror) {
    edits.push(deletionRange(text, mirrorNode))
  } else if (!mirrorNode && mirror) {
    // KiCad writes (mirror …) on its own line right after (at …).
    edits.push({
      start: at!.end,
      end: at!.end,
      text: `\n${lineIndent(text, at!.start)}(mirror ${mirror})`,
    })
  }

  // Fields keep their offset in the symbol's own frame (SCH_FIELD::GetPosition()).
  const back = invert(before)
  for (const field of symbol.fields) {
    const offset = { x: field.at.x - symbol.at.x, y: field.at.y - symbol.at.y }
    const local = applyTransform(back, offset)
    const moved = applyTransform(after, local)
    edits.push(
      ...setPoint(list(field.node, 'at'), { x: symbol.at.x + moved.x, y: symbol.at.y + moved.y }),
    )
  }
  return edits
}

// ---------- delete ----------

function deleteItems(text: string, schematic: KicadSchematic, uuids: string[]): TextEdit[] {
  const nodes = new Map<string, SList>()
  for (const item of [
    ...schematic.symbols,
    ...schematic.wires,
    ...schematic.junctions,
    ...schematic.noConnects,
    ...schematic.busEntries,
    ...schematic.labels,
    ...schematic.texts,
    ...schematic.sheets,
    ...schematic.graphics,
  ]) {
    if (item.uuid) nodes.set(item.uuid, item.node)
  }
  const edits: TextEdit[] = []
  for (const uuid of new Set(uuids)) {
    const node = nodes.get(uuid)
    if (!node) throw new SchematicEditError(`找不到要删除的对象 ${uuid}`)
    edits.push(deletionRange(text, node))
  }
  return edits
}
