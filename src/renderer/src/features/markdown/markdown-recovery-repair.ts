import type { Editor, JSONContent } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import {
  analyzeEditableMarkdown,
  inspectMarkdownRoundTrip,
  type MarkdownRoundTripDifference,
} from './markdown-codec'
import {
  parseMarkdownEditorDocument,
  serializeMarkdownEditorDocument,
} from './markdown-editor-document'

export type MarkdownLiteralBlockKind = 'preserved' | 'recovery'

export interface InvisibleWhitespaceInfo {
  codePoint: string
  label: string
  count: number
}

export interface LiteralBlockRecoveryState {
  status: 'ready' | 'auto-fixable' | 'manual'
  reason: string
  invisibleChars: InvisibleWhitespaceInfo[]
  mismatchLabels: string[]
  parsedDoc?: JSONContent
  fixedMarkdown?: string
  fixedDoc?: JSONContent
  fixSummary?: string
  beforePreview?: string
  afterPreview?: string
}

const INVISIBLE_CHAR_LABELS: Record<number, string> = {
  0x00a0: '不换行空格',
  0x1680: 'Ogham 空格',
  0x2000: '全角半格空格',
  0x2001: '全角空格',
  0x2002: '半角空格',
  0x2003: '全角空格',
  0x2004: '三分之一空格',
  0x2005: '四分之一空格',
  0x2006: '六分之一空格',
  0x2007: '数字空格',
  0x2008: '标点空格',
  0x2009: '窄空格',
  0x200a: '极窄空格',
  0x200b: '零宽空格',
  0x200c: '零宽非连接符',
  0x200d: '零宽连接符',
  0x202f: '窄不换行空格',
  0x205f: '数学空格',
  0x2060: '词连接符',
  0x3000: '全角空格',
  0xfeff: '零宽无断空格(BOM)',
}

const SUSPICIOUS_INVISIBLE_PATTERN = /[^\S \t\r\n]|[\u200b-\u200d\u2060\ufeff]/g
const ZERO_WIDTH_PATTERN = /[\u200b-\u200d\u2060\ufeff]/g
const NON_ASCII_SPACE_PATTERN = /[^\S \t\r\n]/g

export function describeInvisibleWhitespace(text: string): InvisibleWhitespaceInfo[] {
  const counts = new Map<number, number>()
  for (const match of text.matchAll(SUSPICIOUS_INVISIBLE_PATTERN)) {
    const code = match[0].charCodeAt(0)
    counts.set(code, (counts.get(code) ?? 0) + 1)
  }
  return Array.from(counts.entries()).map(([code, count]) => ({
    codePoint: 'U+' + code.toString(16).toUpperCase().padStart(4, '0'),
    label: INVISIBLE_CHAR_LABELS[code] ?? '异常空白字符',
    count,
  }))
}

export function formatInvisibleWhitespaceSummary(chars: InvisibleWhitespaceInfo[]): string {
  return chars
    .map((item) => `${item.codePoint} ${item.label}${item.count > 1 ? ` ×${item.count}` : ''}`)
    .join('、')
}

export function inferPreservedLiteralLabel(raw: string): string {
  const trimmed = raw.trimStart()
  if (trimmed.startsWith('---')) return '原文保留 · Frontmatter'
  if (trimmed.startsWith(':::')) return '原文保留 · 指令块'
  if (trimmed.startsWith('<!--')) return '原文保留 · HTML 注释'
  if (trimmed.startsWith('<')) return '原文保留 · HTML'
  return '原文保留'
}

function tryCheckedBlock(
  editor: Editor,
  source: string,
): {
  doc?: JSONContent
  serialized?: string
  safe: boolean
  differences: MarkdownRoundTripDifference[]
  error?: string
} {
  try {
    const doc = parseMarkdownEditorDocument(editor, source)
    const node = editor.schema.nodeFromJSON(doc)
    node.check()
    const serialized = serializeMarkdownEditorDocument(editor, source, node.toJSON())
    const analysis = analyzeEditableMarkdown(source, serialized)
    const roundTrip = inspectMarkdownRoundTrip(source, serialized)
    return {
      doc: doc.content?.length ? doc : undefined,
      serialized,
      safe: analysis.safeToSave && Boolean(doc.content?.length),
      differences: roundTrip.differences,
    }
  } catch (error) {
    return {
      safe: false,
      differences: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function stripAllWhitespace(value: string): string {
  return value.replace(/\s|[\u200b-\u200d\u2060\ufeff]/g, '')
}

function normalizeCandidateWhitespace(raw: string): string {
  return raw
    .replace(ZERO_WIDTH_PATTERN, '')
    .replace(NON_ASCII_SPACE_PATTERN, ' ')
    .replace(/[ \t]+$/gm, '')
}

function trimPreview(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const compact = value.replace(/\r\n?/g, '\n')
  return compact.length <= 240 ? compact : `${compact.slice(0, 240)}…`
}

export function inspectLiteralBlockRecovery(
  editor: Editor,
  raw: string,
): LiteralBlockRecoveryState {
  const invisibleChars = describeInvisibleWhitespace(raw)
  const initial = tryCheckedBlock(editor, raw)

  if (initial.safe && initial.doc) {
    return {
      status: 'ready',
      reason: '当前内容已通过校验，可还原为排版视图',
      invisibleChars,
      mismatchLabels: [],
      parsedDoc: initial.doc,
    }
  }

  const mismatchLabels = initial.differences.map((diff) => diff.label)

  if (invisibleChars.length > 0) {
    const candidate = normalizeCandidateWhitespace(raw)
    if (candidate !== raw && stripAllWhitespace(candidate) === stripAllWhitespace(raw)) {
      const checked = tryCheckedBlock(editor, candidate)
      if (checked.safe && checked.doc) {
        const summary = formatInvisibleWhitespaceSummary(invisibleChars)
        return {
          status: 'auto-fixable',
          reason: `含异常空白（${summary}），解析前后不一致`,
          invisibleChars,
          mismatchLabels,
          fixedMarkdown: candidate,
          fixedDoc: checked.doc,
          fixSummary: `清理异常空白（${summary}）并还原排版`,
          parsedDoc: initial.doc,
          beforePreview: trimPreview(raw),
          afterPreview: trimPreview(initial.serialized),
        }
      }
    }
  }

  const detail =
    mismatchLabels.length > 0
      ? `往返解析不一致（${mismatchLabels.join('、')}）`
      : initial.error
        ? `解析异常：${initial.error}`
        : '此段暂无法无损转为富文本'
  const extra =
    invisibleChars.length > 0 ? `，检测到 ${formatInvisibleWhitespaceSummary(invisibleChars)}` : ''

  return {
    status: 'manual',
    reason: `${detail}${extra}`,
    invisibleChars,
    mismatchLabels,
    parsedDoc: initial.doc,
    beforePreview: trimPreview(raw),
    afterPreview: trimPreview(initial.serialized),
  }
}

export function replaceLiteralBlockWithDoc(
  editor: Editor,
  pos: number,
  nodeSize: number,
  docJson: JSONContent,
): boolean {
  if (!editor.isEditable || !docJson.content?.length) return false
  try {
    const parsedNode = editor.schema.nodeFromJSON(docJson)
    parsedNode.check()
    if (parsedNode.childCount === 0) return false
    const tr = closeHistory(editor.state.tr.replaceWith(pos, pos + nodeSize, parsedNode.content))
    editor.view.dispatch(tr.scrollIntoView())
    return true
  } catch {
    return false
  }
}

export interface RecoveryBlockMatch {
  pos: number
  nodeSize: number
  raw: string
  state: LiteralBlockRecoveryState
}

export function collectRecoveryBlocks(editor: Editor): RecoveryBlockMatch[] {
  const matches: RecoveryBlockMatch[] = []
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'markdownLiteralBlock' && node.attrs?.kind === 'recovery') {
      const raw = node.textContent
      matches.push({
        pos,
        nodeSize: node.nodeSize,
        raw,
        state: inspectLiteralBlockRecovery(editor, raw),
      })
      return false
    }
    return true
  })
  return matches
}

export function repairAllFixableRecoveryBlocks(editor: Editor): {
  fixedCount: number
  remainingCount: number
} {
  if (!editor.isEditable) return { fixedCount: 0, remainingCount: 0 }
  const blocks = collectRecoveryBlocks(editor)
  let tr = editor.state.tr
  let fixedCount = 0
  let remainingCount = 0

  for (const item of [...blocks].reverse()) {
    const targetDoc =
      item.state.status === 'auto-fixable'
        ? item.state.fixedDoc
        : item.state.status === 'ready'
          ? item.state.parsedDoc
          : undefined
    if (!targetDoc?.content?.length) {
      remainingCount += 1
      continue
    }
    try {
      const parsedNode = editor.schema.nodeFromJSON(targetDoc)
      parsedNode.check()
      if (parsedNode.childCount === 0) {
        remainingCount += 1
        continue
      }
      tr = tr.replaceWith(item.pos, item.pos + item.nodeSize, parsedNode.content)
      fixedCount += 1
    } catch {
      remainingCount += 1
    }
  }

  if (fixedCount > 0) {
    editor.view.dispatch(closeHistory(tr).scrollIntoView())
  }
  return { fixedCount, remainingCount }
}
