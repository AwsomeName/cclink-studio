import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import type { Entry } from 'yauzl'
import { XMLParser } from 'fast-xml-parser'
import { PPTX_MAX_FILE_BYTES, presentationPreviewSchema } from '../../shared/ipc/fs-schema'
import type { FsRenderResult, FsOfficePreviewBlock } from '../../shared/ipc/fs'
import { buildXlsxPreview, isXlsxPreviewEntry } from './xlsx-preview'
import { openZip, openZipEntryStream } from './zip-reader'

type OfficeResult = Extract<
  FsRenderResult,
  { kind: 'office-preview' | 'spreadsheet-preview' | 'presentation' | 'unsupported' }
>
export class PreviewSizeLimitError extends Error {}

const MAX_OFFICE_PREVIEW_BLOCKS = 400
const MAX_OFFICE_TABLE_ROWS = 80
const MAX_PPTX_SLIDES = 120
const MAX_PPTX_LINES_PER_SLIDE = 80
const MAX_ZIP_TEXT_ENTRY_BYTES = 12 * 1024 * 1024
const OOXML_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  textNodeName: '#text',
  trimValues: false,
})

// A remote display path is metadata only. Read failures must propagate before trying conversion.
export async function previewOffice(
  filePath: string,
  fileName: string,
  source: { kind: 'local' | 'remote'; readBytes: (limit?: number) => Promise<Buffer> },
): Promise<OfficeResult | null> {
  const ext = extname(fileName).toLowerCase()
  const reader =
    ext === '.docx'
      ? renderDocxPreview
      : ext === '.xlsx' || ext === '.xlsm'
        ? renderXlsxPreview
        : null
  if (!reader && ext !== '.pptx') return null
  const input = source.kind === 'remote' ? await source.readBytes() : filePath
  if (Buffer.isBuffer(input) && (input[0] !== 0x50 || input[1] !== 0x4b)) return null
  try {
    if (reader) return await reader(filePath, fileName, input)
    const buffer = typeof input === 'string' ? await source.readBytes(PPTX_MAX_FILE_BYTES) : input
    if (buffer.length <= PPTX_MAX_FILE_BYTES)
      return await renderPptxPreview(filePath, fileName, buffer)
  } catch (error) {
    if (source.kind === 'remote') return null
    if (!(error instanceof PreviewSizeLimitError)) throw error
  }
  return unsupportedOfficePreview(
    filePath,
    fileName,
    'PPTX 超过 32 MB 预览上限，请用系统应用打开。',
  )
}

async function renderDocxPreview(
  filePath: string,
  fileName: string,
  source: string | Buffer,
): Promise<OfficeResult> {
  const entries = await readZipTextEntries(source, (entryName) => entryName === 'word/document.xml')
  const documentXml = entries.get('word/document.xml')
  if (!documentXml) {
    return unsupportedOfficePreview(
      filePath,
      fileName,
      'docx 文件缺少 word/document.xml，无法生成预览。',
    )
  }

  try {
    const parsed = OOXML_PARSER.parse(documentXml)
    const body = parsed?.document?.body
    const children = objectChildren(body).filter(
      (child) => child.key === 'p' || child.key === 'tbl',
    )
    const blocks: FsOfficePreviewBlock[] = []
    let truncated = false

    for (const child of children) {
      if (blocks.length >= MAX_OFFICE_PREVIEW_BLOCKS) {
        truncated = true
        break
      }

      if (child.key === 'p') {
        const block = docxParagraphToBlock(child.value)
        if (block) blocks.push(block)
        continue
      }

      if (child.key === 'tbl') {
        const table = docxTableToBlock(child.value)
        if (table) blocks.push(table)
      }
    }

    return {
      kind: 'office-preview',
      officeKind: 'word',
      blocks,
      truncated,
      warning: '这是 docx 只读内容预览，不代表最终 S 级所见即所得保真效果。',
      fileName,
      path: filePath,
    }
  } catch (error) {
    return unsupportedOfficePreview(
      filePath,
      fileName,
      `docx XML 解析失败: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

async function renderPptxPreview(
  filePath: string,
  fileName: string,
  buffer: Buffer,
): Promise<OfficeResult> {
  const result = {
    kind: 'presentation' as const,
    digest: createHash('sha256').update(buffer).digest('hex'),
    path: filePath,
    fileName,
    size: buffer.length,
    bytes: new Uint8Array(buffer),
  }
  let slideEntries: Map<string, string>
  try {
    slideEntries = await readZipTextEntries(
      buffer,
      (name) => /^ppt\/slides\/slide\d+\.xml$/.test(name),
      MAX_PPTX_SLIDES,
    )
  } catch {
    return presentationPreviewSchema.parse({
      ...result,
      blocks: [],
      truncated: false,
      warning: '无法抽取幻灯片文字。',
    })
  }
  const blocks: Extract<FsOfficePreviewBlock, { type: 'slide' }>[] = []
  let truncated = false
  const sortedSlides = [...slideEntries.entries()].sort(
    ([a], [b]) => slideIndexFromEntry(a) - slideIndexFromEntry(b),
  )

  for (const [entryName, xml] of sortedSlides) {
    if (blocks.length >= MAX_OFFICE_PREVIEW_BLOCKS) {
      truncated = true
      break
    }

    try {
      const parsed = OOXML_PARSER.parse(xml)
      const extracted = extractPptxTextLines(parsed)
      if (extracted.length > MAX_PPTX_LINES_PER_SLIDE) truncated = true
      const lines = extracted.slice(0, MAX_PPTX_LINES_PER_SLIDE)
      if (lines.length === 0) continue
      const title = lines[0] ?? `幻灯片 ${slideIndexFromEntry(entryName)}`
      blocks.push({
        type: 'slide',
        index: slideIndexFromEntry(entryName),
        title,
        lines: lines.slice(1),
      })
    } catch {
      blocks.push({
        type: 'slide',
        index: slideIndexFromEntry(entryName),
        title: `幻灯片 ${slideIndexFromEntry(entryName)}`,
        lines: ['该页 XML 解析失败，已跳过内容抽取。'],
      })
    }
  }

  return presentationPreviewSchema.parse({
    ...result,
    blocks,
    truncated: truncated || slideEntries.size >= MAX_PPTX_SLIDES,
  })
}

async function renderXlsxPreview(
  filePath: string,
  fileName: string,
  source: string | Buffer,
): Promise<OfficeResult> {
  const oversized = new Set<string>()
  let entries: Map<string, string>
  try {
    entries = await readZipTextEntries(
      source,
      isXlsxPreviewEntry,
      Number.POSITIVE_INFINITY,
      oversized,
    )
  } catch (error) {
    return unsupportedOfficePreview(
      filePath,
      fileName,
      `xlsx 文件无法读取: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const preview = buildXlsxPreview(entries, oversized)
  if (preview.error) return unsupportedOfficePreview(filePath, fileName, preview.error)

  return {
    kind: 'spreadsheet-preview',
    sheets: preview.sheets,
    sheetsTruncated: preview.sheetsTruncated,
    warning: '只读数据视图：显示单元格的值和公式缓存结果，不还原字体、颜色、图表与条件格式。',
    fileName,
    path: filePath,
  }
}

function unsupportedOfficePreview(
  filePath: string,
  fileName: string,
  reason: string,
): OfficeResult {
  return {
    kind: 'unsupported',
    reason,
    fileName,
    path: filePath,
  }
}

function docxParagraphToBlock(paragraph: unknown): FsOfficePreviewBlock | null {
  const text = normalizePreviewText(collectText(paragraph))
  if (!text) return null

  const paragraphRecord = firstRecord(paragraph)
  const pPr = childRecord(paragraphRecord, 'pPr')
  const pStyle = childRecord(pPr, 'pStyle')
  const style = stringValue(pStyle?.val)
  const headingMatch = /^Heading([1-6])$/i.exec(style)
  if (headingMatch) {
    return {
      type: 'heading',
      level: Number(headingMatch[1]),
      text,
    }
  }

  if (hasNode(pPr, 'numPr') || /ListParagraph/i.test(style)) {
    return {
      type: 'list-item',
      text,
    }
  }

  return {
    type: 'paragraph',
    text,
  }
}

function docxTableToBlock(table: unknown): FsOfficePreviewBlock | null {
  const tableRecord = firstRecord(table)
  const rows = asArray(tableRecord?.tr)
    .slice(0, MAX_OFFICE_TABLE_ROWS)
    .map((row) =>
      asArray(firstRecord(row)?.tc)
        .map((cell) => normalizePreviewText(collectText(cell)))
        .filter((text) => text.length > 0),
    )
    .filter((row) => row.length > 0)

  if (rows.length === 0) return null
  return { type: 'table', rows }
}

function extractPptxTextLines(parsed: unknown): string[] {
  const txBodies = collectNodesByKey(parsed, 'txBody')
  const lines: string[] = []

  for (const txBody of txBodies) {
    for (const paragraph of asArray(firstRecord(txBody)?.p)) {
      const text = normalizePreviewText(collectText(paragraph))
      if (text) lines.push(text)
    }
  }

  return lines
}

async function readZipTextEntries(
  filePath: string | Buffer,
  shouldRead: (entryName: string) => boolean,
  maxEntries = Number.POSITIVE_INFINITY,
  oversizedEntries?: Set<string>,
): Promise<Map<string, string>> {
  const zipFile = await openZip(filePath)
  return new Promise((resolveEntries, rejectEntries) => {
    const results = new Map<string, string>()
    let settled = false

    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      zipFile.close()
      rejectEntries(error)
    }

    const finish = (): void => {
      if (settled) return
      settled = true
      zipFile.close()
      resolveEntries(results)
    }

    let remainingBytes = typeof filePath === 'string' ? Infinity : MAX_ZIP_TEXT_ENTRY_BYTES
    zipFile.on('entry', (entry: Entry) => {
      if (!shouldRead(entry.fileName) || results.size >= maxEntries) {
        zipFile.readEntry()
        return
      }

      void openZipEntryStream(zipFile, entry)
        .then((stream) =>
          readStreamToBuffer(stream, Math.min(remainingBytes, MAX_ZIP_TEXT_ENTRY_BYTES)),
        )
        .then((buffer) => {
          remainingBytes -= buffer.byteLength
          results.set(entry.fileName, buffer.toString('utf-8'))
          zipFile.readEntry()
        })
        .catch((error: unknown) => {
          if (oversizedEntries && error instanceof ZipEntryTooLargeError) {
            oversizedEntries.add(entry.fileName)
            zipFile.readEntry()
            return
          }
          fail(error instanceof Error ? error : new Error(String(error)))
        })
    })
    zipFile.on('end', finish)
    zipFile.on('error', fail)
    zipFile.readEntry()
  })
}

class ZipEntryTooLargeError extends Error {}

function readStreamToBuffer(stream: NodeJS.ReadableStream, maxBytes: number): Promise<Buffer> {
  return new Promise((resolveBuffer, rejectBuffer) => {
    const chunks: Buffer[] = []
    let size = 0

    stream.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > maxBytes) {
        const destroyable = stream as NodeJS.ReadableStream & { destroy?: (error?: Error) => void }
        destroyable.destroy?.(
          new ZipEntryTooLargeError(`zip entry 超过预览大小限制: ${maxBytes} bytes`),
        )
        return
      }
      chunks.push(buffer)
    })
    stream.on('end', () => resolveBuffer(Buffer.concat(chunks)))
    stream.on('error', rejectBuffer)
  })
}

function objectChildren(value: unknown): Array<{ key: string; value: unknown }> {
  if (!isRecord(value)) return []
  const children: Array<{ key: string; value: unknown }> = []
  for (const [key, child] of Object.entries(value)) {
    for (const item of asArray(child)) {
      children.push({ key, value: item })
    }
  }
  return children
}

function collectText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return ''
  if (Array.isArray(value)) return value.map(collectText).join('')
  if (!isRecord(value)) return ''

  const pieces: string[] = []
  if (value.t !== undefined) pieces.push(collectTextValue(value.t))
  if (value.tab !== undefined) pieces.push('\t')
  if (value.br !== undefined || value.cr !== undefined) pieces.push('\n')

  for (const [key, child] of Object.entries(value)) {
    if (key === 't' || key === 'tab' || key === 'br' || key === 'cr') continue
    pieces.push(collectText(child))
  }

  return pieces.join('')
}

function collectTextValue(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(collectTextValue).join('')
  if (!isRecord(value)) return ''
  const directText = value['#text']
  if (typeof directText === 'string' || typeof directText === 'number') return String(directText)
  return Object.values(value).map(collectTextValue).join('')
}

function collectNodesByKey(value: unknown, targetKey: string): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => collectNodesByKey(item, targetKey))
  if (!isRecord(value)) return []

  const nodes: unknown[] = []
  for (const [key, child] of Object.entries(value)) {
    if (key === targetKey) nodes.push(...asArray(child))
    nodes.push(...collectNodesByKey(child, targetKey))
  }
  return nodes
}

function normalizePreviewText(text: string): string {
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

function slideIndexFromEntry(entryName: string): number {
  const match = /slide(\d+)\.xml$/.exec(entryName)
  return match ? Number(match[1]) : 0
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function hasNode(value: unknown, key: string): boolean {
  return isRecord(value) && value[key] !== undefined
}

function stringValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function firstRecord(value: unknown): Record<string, unknown> | null {
  const first = asArray(value)[0]
  return isRecord(first) ? first : null
}

function childRecord(
  parent: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> | null {
  if (!parent) return null
  return firstRecord(parent[key])
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
