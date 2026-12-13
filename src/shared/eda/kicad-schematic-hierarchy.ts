import { insertTopLevel } from './kicad-schematic-create'
import type { KicadSchematic, Point, SchSheet, SchSymbol } from './kicad-schematic'
import { atom, formatNumber, list, lists, quote, str, type SList, type TextEdit } from './sexpr'

export interface SheetInstance {
  project: string
  path: string
}

export interface AddSheetOp {
  op: 'add_sheet'
  name: string
  file: string
  at: Point
  size: Point
  project: string
  pages: Array<{ parent: string; page: number }>
  uuid: string
}

export interface ImportSheetPinsOp {
  op: 'import_sheet_pins'
  uuid: string
  labels: Array<{ text: string; shape: string }>
}

export interface SetSheetPageOp extends SheetInstance {
  op: 'set_sheet_page'
  uuid: string
  page: number
}

export interface SetInstanceOp extends SheetInstance {
  op: 'set_instance_reference'
  uuid: string
  reference: string
  /** Reference property is the default/first instance. */
  primary: boolean
}

export function instanceNode(node: SList, instance: SheetInstance): SList | undefined {
  const project = lists(list(node, 'instances') ?? node, 'project').find(
    (p) => str(p, 1) === instance.project,
  )
  return project && lists(project, 'path').find((p) => str(p, 1) === instance.path)
}

const xy = (point: Point): string => `${formatNumber(point.x)} ${formatNumber(point.y)}`
const font = '(font (size 1.27 1.27))'

export function addSheetEdits(text: string, schematic: KicadSchematic, op: AddSheetOp): TextEdit[] {
  if (!op.name.trim() || op.name.includes('/') || schematic.sheets.some((s) => s.name === op.name))
    throw new Error('子图名称为空、重复或含有 /')
  if (op.size.x < 5.08 || op.size.y < 5.08) throw new Error('子图框宽高至少为 5.08 mm')
  const property = (name: string, value: string, y: number, align: string) =>
    `(property ${quote(name)} ${quote(value)} (at ${xy({ x: op.at.x, y })} 0) (effects ${font} (justify left ${align})))`
  const node = [
    `(sheet (at ${xy(op.at)}) (size ${xy(op.size)})`,
    '(stroke (width 0) (type solid)) (fill (color 0 0 0 0))',
    `(uuid ${quote(op.uuid)})`,
    property('Sheetname', op.name, op.at.y - 0.762, 'bottom'),
    property('Sheetfile', op.file, op.at.y + op.size.y + 0.762, 'top'),
    `(instances (project ${quote(op.project)} ${op.pages.map((p) => `(path ${quote(p.parent)} (page ${quote(String(p.page))}))`).join(' ')})))`,
  ].join('\n')
  return [insertTopLevel(text, schematic, [node])]
}

export function missingSheetPins(
  sheet: SchSheet,
  labels: ImportSheetPinsOp['labels'],
): ImportSheetPinsOp['labels'] {
  const known = new Set(sheet.pins.map((pin) => pin.name))
  return labels.filter((label) => {
    if (known.has(label.text)) return false
    known.add(label.text)
    return true
  })
}

export function importSheetPinEdits(schematic: KicadSchematic, op: ImportSheetPinsOp): TextEdit[] {
  const sheet = schematic.sheets.find((s) => s.uuid === op.uuid)
  if (!sheet) throw new Error('子图框已被移除')
  const missing = missingSheetPins(sheet, op.labels)
  if (!missing.length) return []
  let y = Math.ceil((sheet.at.y + 2.54) / 1.27 - 1e-6) * 1.27
  const pins = missing.map((label) => {
    while (
      sheet.pins.some((p) => Math.abs(p.at.x - sheet.at.x) < 0.01 && Math.abs(p.at.y - y) < 1.269)
    )
      y += 2.54
    const at = { x: sheet.at.x, y }
    y += 2.54
    const shape = ['input', 'output', 'bidirectional', 'tri_state', 'passive'].includes(label.shape)
      ? label.shape
      : 'passive'
    return `(pin ${quote(label.text)} ${shape} (at ${xy(at)} 180) (uuid ${quote(crypto.randomUUID())}) (effects ${font} (justify left)))`
  })
  const end = sheet.node.end - 1
  const edits = [{ start: end, end, text: '\n\t\t' + pins.join('\n\t\t') + '\n\t' }]
  const height = atom(list(sheet.node, 'size'), 2)
  if (height && y - sheet.at.y > sheet.size.y) {
    // Moving an occupied bottom edge would disconnect its pins.
    if (sheet.pins.some((p) => Math.abs(p.at.y - sheet.at.y - sheet.size.y) < 0.001))
      throw new Error('底边已有引脚，子图框高度不足')
    edits.push({ start: height.start, end: height.end, text: formatNumber(y - sheet.at.y) })
  }
  return edits
}

export function setInstanceEdits(symbol: SchSymbol, op: SetInstanceOp): TextEdit[] {
  const edits: TextEdit[] = []
  const replace = (node: SList | undefined, index: number) => {
    const value = atom(node, index)
    if (value && value.value !== op.reference)
      edits.push({ start: value.start, end: value.end, text: quote(op.reference) })
  }
  if (op.primary) replace(symbol.fields.find((f) => f.name === 'Reference')?.node, 2)
  const path = instanceNode(symbol.node, op)
  if (path) replace(list(path, 'reference'), 1)
  else {
    edits.push(
      insertInstance(symbol.node, op, `(reference ${quote(op.reference)}) (unit ${symbol.unit})`),
    )
  }
  return edits
}

function insertInstance(node: SList, instance: SheetInstance, fields: string): TextEdit {
  const instances = list(node, 'instances')
  const project =
    instances && lists(instances, 'project').find((p) => str(p, 1) === instance.project)
  let text = `(path ${quote(instance.path)} ${fields})`
  if (!project) text = `(project ${quote(instance.project)} ${text})`
  if (!instances) text = `(instances ${text})`
  const end = (project ?? instances ?? node).end - 1
  return { start: end, end, text: ' ' + text }
}

export function setSheetPageEdits(model: KicadSchematic, op: SetSheetPageOp): TextEdit[] {
  const sheet = model.sheets.find((s) => s.uuid === op.uuid)
  if (!sheet) throw new Error('子图框已被移除')
  if (instanceNode(sheet.node, op)) return []
  return [insertInstance(sheet.node, op, `(page ${quote(String(op.page))})`)]
}
