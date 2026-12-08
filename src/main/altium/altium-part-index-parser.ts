import {
  AltiumBinaryPcbDoc,
  AltiumPcbDoc,
  AltiumPrjPcb,
  AltiumSchDoc,
  parseAltiumFile,
  validateAltiumDocument,
} from 'altiumts'
import {
  ALTIUM_MAX_BOARD_COMPONENTS,
  ALTIUM_MAX_FILE_BYTES,
} from '../../shared/altium-preview'
import type { AltiumIndexedPart } from '../../shared/ipc/altium'

const MAX_SHEET_PIN_NAMES = 2_000

export interface AltiumPartIndexJob {
  mode: 'index-parts'
  bytes: Uint8Array
  fileName: string
  path: string
}

export type ParsedAltiumPartIndex =
  | {
      kind: 'drawing-parts'
      documentKind: 'schematic' | 'pcb'
      parts: AltiumIndexedPart[]
      pinNames: string[]
    }
  | {
      kind: 'project-references'
      references: string[]
    }

type SheetRecord = AltiumSchDoc['records'][number]

function decodedTextOf(record: SheetRecord | undefined, key = 'TEXT'): string | undefined {
  if (!record) return undefined
  const decoded =
    typeof (record as { getDecoded?: (name: string) => string | undefined }).getDecoded ===
    'function'
      ? (record as { getDecoded: (name: string) => string | undefined }).getDecoded(key)
      : record.getCaseInsensitive(key)
  const text = decoded?.trim()
  return text && text !== '*' ? text : undefined
}

export function stripAltiumPinNegation(raw: string): string {
  // Altium active-low pin names place a backslash after negated characters (e.g. R\S\T\ or \CS).
  return raw.replace(/\\/g, '').trim()
}

export function extractSheetPinNames(document: AltiumSchDoc): string[] {
  const pinNames = new Set<string>()
  for (const record of document.records) {
    if (record.getCaseInsensitive('RECORD') !== '2') continue
    const raw = decodedTextOf(record, 'NAME')
    if (!raw) continue
    const cleaned = stripAltiumPinNegation(raw)
    if (!cleaned || cleaned === '*') continue
    pinNames.add(cleaned.slice(0, 64))
    if (pinNames.size >= MAX_SHEET_PIN_NAMES) break
  }
  return [...pinNames]
}

/**
 * Pure read-only lightweight part index parser.
 * Runs inside the disposable Altium worker without generating SVG or accessing the filesystem.
 */
export function parseAltiumPartIndex(
  job: Omit<AltiumPartIndexJob, 'mode'>,
): ParsedAltiumPartIndex {
  if (job.bytes.byteLength > ALTIUM_MAX_FILE_BYTES) {
    throw new Error('Altium 文件超过 32 MB 索引上限')
  }
  const { document } = parseAltiumFile(job.bytes, {
    maxFileSize: ALTIUM_MAX_FILE_BYTES,
    maxDirectoryEntries: 16_384,
    maxChainLength: 65_536,
    maxRecordLength: 4 * 1024 * 1024,
    maxPrimitiveRecordLength: 4 * 1024 * 1024,
    maxPropertyRecordLength: 4 * 1024 * 1024,
    maxLineCount: 100_000,
    maxLineLength: 1024 * 1024,
    redactSourceText: true,
  })
  const extension = job.fileName.split('.').pop()?.toLowerCase()
  if (document instanceof AltiumPrjPcb && extension === 'prjpcb') {
    if (document.documents.length > 256) throw new Error('工程引用超过 256 项')
    return {
      kind: 'project-references',
      references: document.documents.map((entry) => entry.path),
    }
  }

  const schematic = document instanceof AltiumSchDoc
  const pcb = document instanceof AltiumBinaryPcbDoc || document instanceof AltiumPcbDoc
  if ((!schematic || extension !== 'schdoc') && (!pcb || extension !== 'pcbdoc')) {
    throw new Error('文件内容与 Altium 扩展名不匹配，或格式尚不支持')
  }
  if (!schematic && !pcb) throw new Error('不支持此 Altium 文件')
  if (document.records.length > 100_000) throw new Error('图纸对象超过 100,000 项')

  const validation = validateAltiumDocument(document, { maxIssues: 10 })
  if (validation.summary.fatals > 0) throw new Error('图纸结构损坏')

  const parts: AltiumIndexedPart[] = []
  if (schematic) {
    for (const component of document.components) {
      if (parts.length >= ALTIUM_MAX_BOARD_COMPONENTS) break
      const owned = document.getOwnedRecords(component)
      const named = (name: string): SheetRecord | undefined =>
        owned.find((record) => record.getCaseInsensitive('NAME')?.toLowerCase() === name)
      const designator =
        decodedTextOf(owned.find((record) => record.getCaseInsensitive('RECORD') === '34')) ??
        decodedTextOf(named('designator'))
      if (!designator) continue
      const comment = decodedTextOf(named('comment'))
      const footprint =
        owned
          .filter((record) => record.getCaseInsensitive('MODELTYPE') === 'PCBLIB')
          .map((record) => record.getCaseInsensitive('MODELNAME')?.trim())
          .find(Boolean) ??
        decodedTextOf(named('pcb footprint')) ??
        decodedTextOf(named('supplier footprint')) ??
        decodedTextOf(named('footprint'))
      // Single-unit sample symbols also declare PARTCOUNT=2. Only create suffix
      // aliases for units actually evidenced by the symbol or its owned records.
      const partId = component.currentPartId ?? 1
      const partCount = owned.reduce((highest, record) => {
        const id = Number(record.getCaseInsensitive('OWNERPARTID'))
        return Number.isInteger(id) && id <= 256 ? Math.max(highest, id) : highest
      }, partId)
      parts.push({
        designator: designator.slice(0, 64),
        ...(comment ? { comment: comment.slice(0, 200) } : {}),
        ...(footprint ? { footprint: footprint.slice(0, 200) } : {}),
        side: 'unknown',
        ...(partCount > 1 && partId >= 1 && partId <= 256 ? { partId, partCount } : {}),
      })
    }
    return {
      kind: 'drawing-parts',
      documentKind: 'schematic',
      parts,
      pinNames: extractSheetPinNames(document),
    }
  }

  for (const component of document.components) {
    if (parts.length >= ALTIUM_MAX_BOARD_COMPONENTS) break
    const designator = component.designator?.trim()
    if (!designator || !component.position) continue
    parts.push({
      designator: designator.slice(0, 64),
      ...(component.comment ? { comment: component.comment.slice(0, 200) } : {}),
      ...(component.footprint ? { footprint: component.footprint.slice(0, 200) } : {}),
      side: component.side,
    })
  }
  return {
    kind: 'drawing-parts',
    documentKind: 'pcb',
    parts,
    pinNames: [],
  }
}
