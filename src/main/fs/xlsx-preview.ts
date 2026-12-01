import { XMLParser } from 'fast-xml-parser'
import type { FsSpreadsheetCell, FsSpreadsheetMerge, FsSpreadsheetSheet } from '../../shared/ipc/fs'

export const MAX_XLSX_SHEETS = 60
export const MAX_XLSX_PREVIEW_ROWS = 1000
export const MAX_XLSX_PREVIEW_COLUMNS = 64

/** 需要从 xlsx 压缩包中读取的条目。 */
export function isXlsxPreviewEntry(entryName: string): boolean {
  return (
    entryName === 'xl/workbook.xml' ||
    entryName === 'xl/_rels/workbook.xml.rels' ||
    entryName === 'xl/sharedStrings.xml' ||
    entryName === 'xl/styles.xml' ||
    /^xl\/worksheets\/[^/]+\.xml$/.test(entryName)
  )
}

// 单元格文本必须原样保留（例如 "00123"），因此关闭标签值的类型推断。
const XLSX_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  textNodeName: '#text',
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
})

type XmlRecord = Record<string, unknown>

interface SheetRef {
  name: string
  hidden: boolean
  entry: string
}

type NumberFormatKind =
  | { kind: 'general' }
  | { kind: 'date'; date: boolean; time: boolean; seconds: boolean }
  | { kind: 'percent'; decimals: number }
  | { kind: 'fixed'; decimals: number; grouping: boolean }

export interface XlsxPreviewBuildResult {
  sheets: FsSpreadsheetSheet[]
  sheetsTruncated: boolean
  error?: string
}

/**
 * 从已读出的 xlsx 条目构建只读数据视图：显示单元格缓存值，
 * 不计算公式、不还原样式、图表与条件格式。
 */
export function buildXlsxPreview(
  entries: Map<string, string>,
  oversizedEntries: ReadonlySet<string> = new Set(),
): XlsxPreviewBuildResult {
  const workbook = parseXml(entries.get('xl/workbook.xml'))
  const sheetRefs = resolveSheetRefs(
    workbook,
    parseXml(entries.get('xl/_rels/workbook.xml.rels')),
    entries,
    oversizedEntries,
  )

  if (sheetRefs.length === 0) {
    return { sheets: [], sheetsTruncated: false, error: 'xlsx 文件中没有找到工作表。' }
  }

  const workbookPr = firstRecord(workbookRoot(workbook)?.workbookPr)
  const date1904 = isTruthyXml(workbookPr?.date1904)
  const sharedStrings = parseSharedStrings(parseXml(entries.get('xl/sharedStrings.xml')))
  const styleFormats = parseStyleFormats(parseXml(entries.get('xl/styles.xml')))
  const sharedStringsMissing = oversizedEntries.has('xl/sharedStrings.xml')
    ? '共享字符串表过大，文本单元格无法显示。'
    : undefined

  const sheets: FsSpreadsheetSheet[] = []
  for (const ref of sheetRefs.slice(0, MAX_XLSX_SHEETS)) {
    if (oversizedEntries.has(ref.entry)) {
      sheets.push(emptySheet(ref, '该工作表过大，超出内置预览限制，请用系统应用打开。'))
      continue
    }
    const xml = entries.get(ref.entry)
    if (xml === undefined) {
      sheets.push(emptySheet(ref, '工作表数据缺失，可能是图表页或外部链接。'))
      continue
    }
    try {
      const sheet = buildSheet(ref, XLSX_PARSER.parse(xml), sharedStrings, styleFormats, date1904)
      if (sharedStringsMissing && !sheet.error) sheet.error = sharedStringsMissing
      sheets.push(sheet)
    } catch (error) {
      sheets.push(
        emptySheet(
          ref,
          `工作表 XML 解析失败: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
    }
  }

  return { sheets, sheetsTruncated: sheetRefs.length > MAX_XLSX_SHEETS }
}

function buildSheet(
  ref: SheetRef,
  parsed: unknown,
  sharedStrings: string[],
  styleFormats: NumberFormatKind[],
  date1904: boolean,
): FsSpreadsheetSheet {
  const worksheet = firstRecord(asRecord(parsed)?.worksheet)
  const sheetData = firstRecord(worksheet?.sheetData)
  const cells = new Map<number, Map<number, FsSpreadsheetCell>>()
  let totalRows = 0
  let totalColumns = 0
  let nextRow = 1

  for (const rowNode of asArray(sheetData?.row)) {
    const row = asRecord(rowNode)
    if (!row) continue
    const rowNumber = positiveInt(row.r) ?? nextRow
    nextRow = rowNumber + 1
    let nextColumn = 1

    for (const cellNode of asArray(row.c)) {
      const cell = asRecord(cellNode)
      if (!cell) continue
      const address = parseCellRef(stringValue(cell.r))
      const column = address?.column ?? nextColumn
      nextColumn = column + 1

      const value = readCellValue(cell, sharedStrings, styleFormats, date1904)
      if (!value || value.text === '') continue

      totalRows = Math.max(totalRows, rowNumber)
      totalColumns = Math.max(totalColumns, column)
      if (rowNumber > MAX_XLSX_PREVIEW_ROWS || column > MAX_XLSX_PREVIEW_COLUMNS) continue

      let rowCells = cells.get(rowNumber)
      if (!rowCells) {
        rowCells = new Map()
        cells.set(rowNumber, rowCells)
      }
      rowCells.set(column, value)
    }
  }

  const merges: FsSpreadsheetMerge[] = []
  for (const mergeNode of asArray(firstRecord(worksheet?.mergeCells)?.mergeCell)) {
    const range = parseRange(stringValue(asRecord(mergeNode)?.ref))
    if (!range) continue
    totalRows = Math.max(totalRows, range.endRow)
    totalColumns = Math.max(totalColumns, range.endColumn)
    if (range.startRow > MAX_XLSX_PREVIEW_ROWS || range.startColumn > MAX_XLSX_PREVIEW_COLUMNS) {
      continue
    }
    merges.push({
      row: range.startRow - 1,
      column: range.startColumn - 1,
      rowSpan: Math.min(range.endRow, MAX_XLSX_PREVIEW_ROWS) - range.startRow + 1,
      columnSpan: Math.min(range.endColumn, MAX_XLSX_PREVIEW_COLUMNS) - range.startColumn + 1,
    })
  }

  const shownRows = Math.min(totalRows, MAX_XLSX_PREVIEW_ROWS)
  const shownColumns = Math.min(totalColumns, MAX_XLSX_PREVIEW_COLUMNS)
  const rows: FsSpreadsheetCell[][] = []
  for (let r = 1; r <= shownRows; r += 1) {
    const rowCells = cells.get(r)
    const row: FsSpreadsheetCell[] = []
    for (let c = 1; c <= shownColumns; c += 1) {
      row.push(rowCells?.get(c) ?? null)
    }
    rows.push(row)
  }

  return {
    name: ref.name,
    hidden: ref.hidden,
    rows,
    merges,
    totalRows,
    totalColumns,
    truncated: totalRows > shownRows || totalColumns > shownColumns,
  }
}

function readCellValue(
  cell: XmlRecord,
  sharedStrings: string[],
  styleFormats: NumberFormatKind[],
  date1904: boolean,
): FsSpreadsheetCell {
  const type = stringValue(cell.t) || 'n'
  const raw = textOf(cell.v)

  if (type === 's') {
    const index = Number.parseInt(raw, 10)
    return { text: Number.isFinite(index) ? (sharedStrings[index] ?? '') : '' }
  }
  if (type === 'inlineStr') return { text: richText(cell.is) }
  if (type === 'str') return { text: raw }
  if (type === 'b') return { text: raw === '1' ? 'TRUE' : 'FALSE' }
  if (type === 'e') return { text: raw }

  if (raw === '') {
    const formula = textOf(cell.f)
    return formula ? { text: `=${formula}` } : null
  }

  const number = Number(raw)
  if (!Number.isFinite(number)) return { text: raw }
  const styleIndex = Number.parseInt(stringValue(cell.s), 10)
  const format = Number.isFinite(styleIndex) ? styleFormats[styleIndex] : undefined
  return { text: formatNumber(number, format ?? { kind: 'general' }, date1904), numeric: true }
}

export function formatNumber(value: number, format: NumberFormatKind, date1904: boolean): string {
  switch (format.kind) {
    case 'date':
      return formatSerialDate(value, format, date1904)
    case 'percent':
      return `${(value * 100).toFixed(format.decimals)}%`
    case 'fixed': {
      const fixed = value.toFixed(format.decimals)
      return format.grouping ? groupThousands(fixed) : fixed
    }
    default:
      return formatGeneral(value)
  }
}

function formatGeneral(value: number): string {
  if (Number.isInteger(value)) return String(value)
  return String(Number.parseFloat(value.toPrecision(15)))
}

function groupThousands(fixed: string): string {
  const [integer, fraction] = fixed.split('.')
  const sign = integer.startsWith('-') ? '-' : ''
  const digits = sign ? integer.slice(1) : integer
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${grouped}${fraction !== undefined ? `.${fraction}` : ''}`
}

function formatSerialDate(
  serial: number,
  format: { date: boolean; time: boolean; seconds: boolean },
  date1904: boolean,
): string {
  // 1900 日期系统以 1899-12-30 为零点（兼容 Excel 的 1900 闰年 bug）。
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  const totalSeconds = Math.round(serial * 86400)
  const date = new Date(epoch + totalSeconds * 1000)
  if (Number.isNaN(date.getTime())) return formatGeneral(serial)

  const pad = (n: number): string => String(n).padStart(2, '0')
  const datePart = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
  const timePart =
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}` +
    (format.seconds ? `:${pad(date.getUTCSeconds())}` : '')

  if (format.date && format.time) return `${datePart} ${timePart}`
  if (format.time) return timePart
  return datePart
}

const BUILTIN_NUMBER_FORMATS: Record<number, NumberFormatKind> = {
  1: { kind: 'fixed', decimals: 0, grouping: false },
  2: { kind: 'fixed', decimals: 2, grouping: false },
  3: { kind: 'fixed', decimals: 0, grouping: true },
  4: { kind: 'fixed', decimals: 2, grouping: true },
  9: { kind: 'percent', decimals: 0 },
  10: { kind: 'percent', decimals: 2 },
  14: { kind: 'date', date: true, time: false, seconds: false },
  15: { kind: 'date', date: true, time: false, seconds: false },
  16: { kind: 'date', date: true, time: false, seconds: false },
  17: { kind: 'date', date: true, time: false, seconds: false },
  18: { kind: 'date', date: false, time: true, seconds: false },
  19: { kind: 'date', date: false, time: true, seconds: true },
  20: { kind: 'date', date: false, time: true, seconds: false },
  21: { kind: 'date', date: false, time: true, seconds: true },
  22: { kind: 'date', date: true, time: true, seconds: false },
  // 中文区域内置日期格式
  27: { kind: 'date', date: true, time: false, seconds: false },
  28: { kind: 'date', date: true, time: false, seconds: false },
  29: { kind: 'date', date: true, time: false, seconds: false },
  30: { kind: 'date', date: true, time: false, seconds: false },
  31: { kind: 'date', date: true, time: false, seconds: false },
  32: { kind: 'date', date: false, time: true, seconds: false },
  33: { kind: 'date', date: false, time: true, seconds: true },
  34: { kind: 'date', date: false, time: true, seconds: false },
  35: { kind: 'date', date: false, time: true, seconds: true },
  36: { kind: 'date', date: true, time: false, seconds: false },
  45: { kind: 'date', date: false, time: true, seconds: true },
  46: { kind: 'date', date: false, time: true, seconds: true },
  47: { kind: 'date', date: false, time: true, seconds: true },
  50: { kind: 'date', date: true, time: false, seconds: false },
  51: { kind: 'date', date: true, time: false, seconds: false },
  52: { kind: 'date', date: true, time: false, seconds: false },
  53: { kind: 'date', date: true, time: false, seconds: false },
  54: { kind: 'date', date: true, time: false, seconds: false },
  55: { kind: 'date', date: false, time: true, seconds: false },
  56: { kind: 'date', date: false, time: true, seconds: true },
  57: { kind: 'date', date: true, time: false, seconds: false },
  58: { kind: 'date', date: true, time: false, seconds: false },
}

export function classifyNumberFormat(code: string): NumberFormatKind {
  // 只看第一段（正数格式），去掉引号文字、转义字符和 [颜色]/[区域] 段。
  const section = (code.split(';')[0] ?? '')
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '')
  if (/^general$/i.test(section.trim()) || section.trim() === '') return { kind: 'general' }

  const lower = section.toLowerCase()
  const hasDate = /[yd]/.test(lower) || /[年月日]/.test(code)
  const hasTime = /[hs]/.test(lower) || /[时分秒]/.test(code)
  if (hasDate || hasTime || /m/.test(lower)) {
    return {
      kind: 'date',
      date: hasDate || (!hasTime && /m/.test(lower)),
      time: hasTime,
      seconds: /s/.test(lower),
    }
  }

  const decimals = /\.([0#?]+)/.exec(section)?.[1]?.length ?? 0
  if (section.includes('%')) return { kind: 'percent', decimals }
  if (/[0#?]/.test(section)) {
    return { kind: 'fixed', decimals, grouping: /[0#?],[0#?]/.test(section) }
  }
  return { kind: 'general' }
}

function parseStyleFormats(styles: unknown): NumberFormatKind[] {
  const styleSheet = firstRecord(asRecord(styles)?.styleSheet)
  if (!styleSheet) return []

  const customFormats = new Map<number, NumberFormatKind>()
  for (const numFmt of asArray(firstRecord(styleSheet.numFmts)?.numFmt)) {
    const record = asRecord(numFmt)
    const id = Number.parseInt(stringValue(record?.numFmtId), 10)
    if (!Number.isFinite(id)) continue
    customFormats.set(id, classifyNumberFormat(stringValue(record?.formatCode)))
  }

  return asArray(firstRecord(styleSheet.cellXfs)?.xf).map((xf) => {
    const id = Number.parseInt(stringValue(asRecord(xf)?.numFmtId), 10)
    if (!Number.isFinite(id)) return { kind: 'general' }
    return customFormats.get(id) ?? BUILTIN_NUMBER_FORMATS[id] ?? { kind: 'general' }
  })
}

function parseSharedStrings(parsed: unknown): string[] {
  const sst = firstRecord(asRecord(parsed)?.sst)
  return asArray(sst?.si).map((si) => richText(si))
}

/** 拼接 <t> 与 <r><t> 文本，跳过拼音注音 <rPh>。 */
function richText(node: unknown): string {
  const record = asRecord(Array.isArray(node) ? node[0] : node)
  if (!record) return typeof node === 'string' ? node : ''
  const pieces: string[] = []
  if (record.t !== undefined) pieces.push(textOf(record.t))
  for (const run of asArray(record.r)) {
    pieces.push(textOf(asRecord(run)?.t))
  }
  return pieces.join('')
}

function resolveSheetRefs(
  workbook: unknown,
  rels: unknown,
  entries: Map<string, string>,
  oversizedEntries: ReadonlySet<string>,
): SheetRef[] {
  const relTargets = new Map<string, string>()
  for (const rel of asArray(firstRecord(asRecord(rels)?.Relationships)?.Relationship)) {
    const record = asRecord(rel)
    const id = stringValue(record?.Id)
    const target = stringValue(record?.Target)
    if (id && target) relTargets.set(id, resolveWorkbookTarget(target))
  }

  const refs: SheetRef[] = []
  const sheetNodes = asArray(firstRecord(workbookRoot(workbook)?.sheets)?.sheet)
  for (const [index, sheetNode] of sheetNodes.entries()) {
    const sheet = asRecord(sheetNode)
    if (!sheet) continue
    // removeNSPrefix 会把 r:id 变成 id。
    const relId = stringValue(sheet.id)
    const entry = relTargets.get(relId) ?? `xl/worksheets/sheet${index + 1}.xml`
    const state = stringValue(sheet.state)
    refs.push({
      name: stringValue(sheet.name) || `Sheet${index + 1}`,
      hidden: state === 'hidden' || state === 'veryHidden',
      entry,
    })
  }

  if (refs.length > 0) return refs

  // 没有 workbook.xml 时退回按文件名排序的工作表。
  const worksheetEntries = [...new Set([...entries.keys(), ...oversizedEntries])]
    .filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name))
    .sort((a, b) => sheetNumber(a) - sheetNumber(b))
  return worksheetEntries.map((entry, index) => ({
    name: `Sheet${index + 1}`,
    hidden: false,
    entry,
  }))
}

function resolveWorkbookTarget(target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = ['xl']
  for (const segment of target.split('/')) {
    if (segment === '..') parts.pop()
    else if (segment && segment !== '.') parts.push(segment)
  }
  return parts.join('/')
}

function emptySheet(ref: SheetRef, error: string): FsSpreadsheetSheet {
  return {
    name: ref.name,
    hidden: ref.hidden,
    rows: [],
    merges: [],
    totalRows: 0,
    totalColumns: 0,
    truncated: false,
    error,
  }
}

export function parseCellRef(ref: string): { row: number; column: number } | null {
  const match = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(ref.trim())
  if (!match) return null
  let column = 0
  for (const char of match[1].toUpperCase()) {
    column = column * 26 + (char.charCodeAt(0) - 64)
  }
  return { row: Number(match[2]), column }
}

function parseRange(
  ref: string,
): { startRow: number; startColumn: number; endRow: number; endColumn: number } | null {
  const [startRef, endRef = startRef] = ref.split(':')
  const start = parseCellRef(startRef ?? '')
  const end = parseCellRef(endRef ?? '')
  if (!start || !end) return null
  return {
    startRow: Math.min(start.row, end.row),
    startColumn: Math.min(start.column, end.column),
    endRow: Math.max(start.row, end.row),
    endColumn: Math.max(start.column, end.column),
  }
}

function sheetNumber(entry: string): number {
  const match = /(\d+)\.xml$/.exec(entry)
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER
}

function parseXml(xml: string | undefined): unknown {
  if (!xml) return null
  try {
    return XLSX_PARSER.parse(xml)
  } catch {
    return null
  }
}

function workbookRoot(workbook: unknown): XmlRecord | null {
  return firstRecord(asRecord(workbook)?.workbook)
}

function textOf(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(textOf).join('')
  const record = asRecord(value)
  const text = record?.['#text']
  return typeof text === 'string' || typeof text === 'number' ? String(text) : ''
}

function isTruthyXml(value: unknown): boolean {
  const text = stringValue(value)
  return text === '1' || text === 'true'
}

function positiveInt(value: unknown): number | null {
  const parsed = Number.parseInt(stringValue(value), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function stringValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function asRecord(value: unknown): XmlRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as XmlRecord)
    : null
}

function firstRecord(value: unknown): XmlRecord | null {
  return asRecord(asArray(value)[0])
}
