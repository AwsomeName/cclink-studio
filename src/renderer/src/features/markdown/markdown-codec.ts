import { isInlineMathBody } from './markdown-math-delimiter'
import { stripCclinkMarkdownMetadata } from '@shared/markdown-document'
import { replaceMarkdownSizedImages } from '@shared/markdown-sized-image'
import { frontmatterEnd, protectMarkdownLiterals, hasLiteralSyntax } from './markdown-html-blocks'
import MarkdownIt from 'markdown-it'
import { withoutTableCellBreaks } from './markdown-table-breaks'
import { marked } from 'marked'

export type MarkdownBlockKind =
  | 'frontmatter'
  | 'mermaid'
  | 'fence'
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'blockquote'
  | 'table'
  | 'html'
  | 'horizontal-rule'

export interface MarkdownSourceBlock {
  kind: MarkdownBlockKind
  startLine: number
  endLine: number
  raw: string
  language?: string
}

export interface MarkdownDiagnostic {
  code:
    | 'unsupported-frontmatter'
    | 'unsupported-html'
    | 'unsupported-mdx'
    | 'unsupported-math'
    | 'unsupported-footnote'
    | 'unsupported-directive'
    | 'catastrophic-roundtrip'
    | 'structural-roundtrip-mismatch'
    | 'parser-runtime-error'
    | 'source-map-mismatch'
  severity: 'info' | 'warning' | 'error'
  message: string
  startLine?: number
  endLine?: number
}

export interface MarkdownAnalysis {
  blocks: MarkdownSourceBlock[]
  diagnostics: MarkdownDiagnostic[]
  safeToEdit: boolean
  safeToSave: boolean
}

export type MarkdownCriticalStructureName =
  | 'headings'
  | 'codeBlocks'
  | 'tableRows'
  | 'tableAlignments'
  | 'blockquotes'
  | 'horizontalRules'
  | 'unorderedItems'
  | 'orderedItems'
  | 'orderedStarts'
  | 'taskItems'
  | 'images'
  | 'imageWidths'
  | 'links'
  | 'mathExpressions'
  | 'inlineMarks'
  | 'textContent'

export interface MarkdownRoundTripDifference {
  key: MarkdownCriticalStructureName
  label: string
  before: unknown
  after: unknown
}

export interface MarkdownRoundTripInspection {
  catastrophic: boolean
  equivalent: boolean
  differences: MarkdownRoundTripDifference[]
}

export type MarkdownSelectionRange =
  | MarkdownSourceRange
  | {
      textOnly: true
      startLine?: never
      endLine?: never
      startColumn?: never
      endColumn?: never
      selectedText: string
      sourceSnapshot: string
    }

export interface MarkdownSourceRange {
  textOnly?: false
  startLine: number
  endLine: number
  startColumn: number
  endColumn: number
  selectedText: string
  sourceSnapshot: string
}

const FENCE_START = /^ {0,3}(`{3,}|~{3,})\s*([^`]*)$/
const HEADING = /^ {0,3}#{1,6}[ \t]+/
const HORIZONTAL_RULE = /^ {0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/
const LIST_ITEM = /^([ \t]*)([-+*]|\d+[.)])[ \t]+/
const TABLE_DELIMITER = /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/
const BLOCKQUOTE = /^ {0,3}>/
const BLOCK_HTML = /^\s*<(?:!--|\/?[A-Za-z][A-Za-z0-9:-]*(?:\s|>|\/))/
const AUTOLINK_START = /^\s*<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^ <>\n]*>/
const RAW_HTML = /(?<!\\)(?:<!--[\s\S]*?-->|<(\/?[A-Za-z][A-Za-z0-9:-]*)(?:\s[^<>]*?)?\s*\/?>)/m
const MDX_IMPORT_EXPORT = /^\s*(?:import|export)\s+.+(?:from\s+)?['"][^'"]+['"]/m
const MDX_COMPONENT = /^\s*<[A-Z][A-Za-z0-9.]*(?:\s|\/?>)/m
const FOOTNOTE = /^\s*\[\^[^\]]+\]:/m
const DIRECTIVE = /^\s*:::{1,}\s*[A-Za-z]/m
const markdownStructureParser = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: false,
})

/**
 * Tiptap joins the blocks of one table cell (text, an image, more text) with U+001F when it writes
 * the row, and nothing reads that character back: it lands on disk as an invisible letter and the
 * next load puts the image block inside a paragraph, which breaks every later edit of that cell.
 * Markdown table cells are one line, so the separator is a space, on the way out and when reading
 * a file an earlier version already wrote that way.
 */
export function replaceTableCellLineSeparators(source: string): string {
  return source.includes('\u001f')
    ? source.replace(/\u001f(?=<br\s*\/?>)/gi, '').replace(/\u001f/g, ' ')
    : source
}

export function normalizeMarkdownSource(source: string): string {
  return source.replace(/\r\n?/g, '\n')
}

// Both Marked and markdown-it trim cell boundaries before parsing inline tokens.
// Numeric entities survive that trim and decode back to real spaces in both parsers.
function encodeCellEdges(cell: string): string {
  const start = cell.length - cell.trimStart().length
  const end = Math.max(start, cell.trimEnd().length)
  const encode = (edge: string) =>
    edge.replace(/[^\S \t\r\n]/g, (space) => `&#${space.charCodeAt(0)};`)
  return encode(cell.slice(0, start)) + cell.slice(start, end) + encode(cell.slice(end))
}

// Use actual table ranges so code samples and ordinary prose are never rewritten.
function preserveTableEdgeSpaces(source: string): string {
  if (!source.includes('|') || !/[^\S \t\r\n]/.test(source)) return source
  const lines = source.split('\n')
  for (const token of markdownStructureParser.parse(source, {})) {
    if (token.type !== 'table_open' || !token.map) continue
    for (let i = token.map[0]; i < token.map[1]; i++) {
      if (!/[^\S \t\r\n]/.test(lines[i])) continue
      lines[i] = lines[i]
        .split(/(?<!\\)\|/)
        .map(encodeCellEdges)
        .join('|')
    }
  }
  return lines.join('\n')
}

export function scanMarkdownBlocks(source: string): MarkdownSourceBlock[] {
  const normalized = normalizeMarkdownSource(stripCclinkMarkdownMetadata(source))
  const lines = normalized.split('\n')
  const blocks: MarkdownSourceBlock[] = []
  let index = 0

  const headerEnd = frontmatterEnd(lines)
  if (headerEnd > 0) {
    blocks.push(makeBlock('frontmatter', lines, 0, headerEnd))
    index = headerEnd + 1
  }

  while (index < lines.length) {
    if (isBlank(lines[index])) {
      index += 1
      continue
    }

    const fence = FENCE_START.exec(lines[index])
    if (fence) {
      const marker = fence[1]
      const language = fence[2].trim().split(/\s+/)[0]?.toLowerCase() || undefined
      const closing = new RegExp(`^ {0,3}${escapeRegExp(marker[0])}{${marker.length},}\\s*$`)
      const end = findLine(lines, index + 1, (line) => closing.test(line))
      const last = end >= 0 ? end : lines.length - 1
      blocks.push(
        makeBlock(language === 'mermaid' ? 'mermaid' : 'fence', lines, index, last, language),
      )
      index = last + 1
      continue
    }

    if (HEADING.test(lines[index])) {
      blocks.push(makeBlock('heading', lines, index, index))
      index += 1
      continue
    }

    if (HORIZONTAL_RULE.test(lines[index])) {
      blocks.push(makeBlock('horizontal-rule', lines, index, index))
      index += 1
      continue
    }

    if (BLOCKQUOTE.test(lines[index])) {
      const end = consumeWhile(lines, index + 1, (line) => isBlank(line) || BLOCKQUOTE.test(line))
      const trimmedEnd = trimTrailingBlankLines(lines, index + 1, end)
      blocks.push(makeBlock('blockquote', lines, index, trimmedEnd - 1))
      index = trimmedEnd
      continue
    }

    if (LIST_ITEM.test(lines[index])) {
      const end = consumeList(lines, index)
      blocks.push(makeBlock('list', lines, index, end - 1))
      index = end
      continue
    }

    if (
      lines[index].includes('|') &&
      index + 1 < lines.length &&
      TABLE_DELIMITER.test(lines[index + 1])
    ) {
      const end = consumeWhile(lines, index + 2, (line) => !isBlank(line) && line.includes('|'))
      blocks.push(makeBlock('table', lines, index, end - 1))
      index = end
      continue
    }

    if (isBlockHtml(lines[index])) {
      const end = consumeWhile(lines, index + 1, (line) => !isBlank(line))
      blocks.push(makeBlock('html', lines, index, end - 1))
      index = end
      continue
    }

    const end = consumeWhile(lines, index + 1, (line, lineIndex) => {
      if (isBlank(line)) return false
      return !startsNewBlock(lines, lineIndex)
    })
    blocks.push(makeBlock('paragraph', lines, index, end - 1))
    index = end
  }

  return blocks
}

export function analyzeMarkdown(source: string, serialized?: string): MarkdownAnalysis {
  const normalized = normalizeMarkdownSource(stripCclinkMarkdownMetadata(source))
  const blocks = scanMarkdownBlocks(normalized)
  const diagnostics: MarkdownDiagnostic[] = []
  // The strict `<img src alt width>` form is a supported image, not raw HTML. Only the syntax
  // checks see it rewritten; the round-trip comparison below keeps the widths.
  const proseSource = replaceMarkdownSizedImages(
    maskInlineCode(maskFencedBlocks(normalized, blocks)),
  ).source

  const frontmatter = blocks.find((block) => block.kind === 'frontmatter')
  if (frontmatter) {
    diagnostics.push({
      code: 'unsupported-frontmatter',
      severity: 'error',
      message: '当前版本不支持编辑包含 Frontmatter 的 Markdown 文件。',
      startLine: frontmatter.startLine,
      endLine: frontmatter.endLine,
    })
  }
  // An angle-delimited link destination may legally contain spaces. Mask only the
  // destination of a complete link, keeping offsets and all adjacent HTML intact.
  const htmlSource = withoutTableCellBreaks(proseSource).replace(
    /(?<!\\)\[[^\]\n]*\]\([ \t]*(<[^<>\n]*>)(?=[ \t]*(?:(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\))[ \t]*)?\))/g,
    (match: string, destination: string) =>
      match.replace(destination, ' '.repeat(destination.length)),
  )
  const htmlMatch = RAW_HTML.exec(htmlSource)
  if (htmlMatch) {
    const htmlLine = proseSource.slice(0, htmlMatch.index).split('\n').length
    // Only report the tag name. Attributes and comment bodies can contain private diary text.
    const tag = htmlMatch[1]
    const syntax = tag
      ? `HTML 标签 <${tag.length > 64 ? tag.slice(0, 64) + '…' : tag}>`
      : 'HTML 注释'
    diagnostics.push({
      code: 'unsupported-html',
      severity: 'error',
      message: `正文第 ${htmlLine} 行含有${syntax}，富文本编辑器暂不支持此语法。`,
      startLine: htmlLine,
      endLine: htmlLine + htmlMatch[0].split('\n').length - 1,
    })
  }
  if (MDX_IMPORT_EXPORT.test(proseSource) || MDX_COMPONENT.test(proseSource)) {
    diagnostics.push({
      code: 'unsupported-mdx',
      severity: 'error',
      message: '当前版本不支持编辑 MDX/JSX 文件。',
    })
  }
  if (FOOTNOTE.test(proseSource)) {
    diagnostics.push({
      code: 'unsupported-footnote',
      severity: 'error',
      message: '当前版本不支持编辑包含脚注的 Markdown 文件。',
    })
  }
  if (DIRECTIVE.test(proseSource)) {
    diagnostics.push({
      code: 'unsupported-directive',
      severity: 'error',
      message: '当前版本不支持编辑包含 directive 的 Markdown 文件。',
    })
  }

  if (serialized !== undefined) {
    const normalizedSerialized = normalizeMarkdownSource(stripCclinkMarkdownMetadata(serialized))
    if (isCatastrophicRoundTrip(normalized, normalizedSerialized)) {
      diagnostics.push({
        code: 'catastrophic-roundtrip',
        severity: 'error',
        message: 'Markdown 解析结果异常缩减，已阻止保存并保留原始缓冲区。',
      })
    } else if (!hasEquivalentCriticalStructure(normalized, normalizedSerialized)) {
      const mismatch = describeCriticalStructureMismatch(normalized, normalizedSerialized)
      diagnostics.push({
        code: 'structural-roundtrip-mismatch',
        severity: 'error',
        message: `Markdown 解析前后的关键结构不一致（${mismatch}），已阻止保存并保留原始缓冲区。`,
      })
    }
  }

  const safeToEdit = !diagnostics.some((item) => item.severity === 'error')
  return { blocks, diagnostics, safeToEdit, safeToSave: safeToEdit }
}

/** Only supported literal nodes are masked. Different bytes receive different ids on
 * each side, so losing, changing or reordering a fragment still fails the save guard. */
export function analyzeEditableMarkdown(source: string, serialized?: string): MarkdownAnalysis {
  if (!hasLiteralSyntax(source) && !(serialized && hasLiteralSyntax(serialized)))
    return analyzeMarkdown(source, serialized)
  const literal = protectMarkdownLiterals(source, serialized)
  if (!literal.blocks.length) return analyzeMarkdown(source, serialized)
  const checked = analyzeMarkdown(literal.source, literal.reference)
  return { ...checked, blocks: scanMarkdownBlocks(source) }
}

function maskFencedBlocks(source: string, blocks: MarkdownSourceBlock[]): string {
  const lines = source.split('\n')
  for (const block of blocks) {
    if (block.kind !== 'fence' && block.kind !== 'mermaid') continue
    for (let line = block.startLine - 1; line < block.endLine; line += 1) {
      lines[line] = ' '.repeat(lines[line]?.length ?? 0)
    }
  }
  return lines.join('\n')
}

function maskInlineCode(source: string): string {
  return source.replace(/(`+)([\s\S]*?)\1/g, (match) => match.replace(/[^\n]/g, ' '))
}

function isCatastrophicRoundTrip(before: string, after: string): boolean {
  const beforeTrimmed = before.trim()
  const afterTrimmed = after.trim()
  if (beforeTrimmed.length < 128) return false
  if (afterTrimmed.length >= beforeTrimmed.length * 0.25) return false
  const beforeBlocks = scanMarkdownBlocks(beforeTrimmed)
  const afterBlocks = scanMarkdownBlocks(afterTrimmed)
  return beforeBlocks.length >= 3 && afterBlocks.length <= Math.max(1, beforeBlocks.length * 0.2)
}

function hasEquivalentCriticalStructure(before: string, after: string): boolean {
  return inspectMarkdownRoundTrip(before, after).equivalent
}

interface MarkdownCriticalStructureSignature {
  headings: number[]
  codeBlocks: Array<{ language: string; content: string }>
  tableRows: number[]
  tableAlignments: string[][]
  blockquotes: number
  horizontalRules: number
  unorderedItems: number
  orderedItems: number
  orderedStarts: number[]
  taskItems: string[]
  images: Array<{ source: string; alt: string; title: string }>
  imageWidths: number[]
  links: Array<{ destination: string; title: string; text: string }>
  mathExpressions: Array<{ display: boolean; content: string }>
  inlineMarks: string[]
  textContent: string[]
}

function criticalStructureSignature(source: string): MarkdownCriticalStructureSignature {
  const sized = replaceMarkdownSizedImages(
    replaceTableCellLineSeparators(normalizeMarkdownSource(stripCclinkMarkdownMetadata(source))),
  )
  const normalized = sized.source
  const tokens = markdownStructureParser.parse(preserveTableEdgeSpaces(normalized), {})
  const lines = normalized.split('\n')
  const headings: number[] = []
  const codeBlocks: Array<{ language: string; content: string }> = []
  const tableRows: number[] = []
  const tableAlignments: string[][] = []
  const listStack: Array<'ordered' | 'unordered'> = []
  const listItemTaskStack: boolean[] = []
  const orderedStarts: number[] = []
  const images: Array<{ source: string; alt: string; title: string }> = []
  const links = extractMarkdownLinks(normalized)
  const textContent: string[] = []
  const inlineMarks: string[] = []
  let activeTableRows: number | null = null
  let activeTableAlignments: string[] | null = null
  let blockquotes = 0
  let horizontalRules = 0
  let unorderedItems = 0
  let orderedItems = 0

  for (const token of tokens) {
    if (token.type === 'list_item_open') {
      const lineIndex = token.map?.[0]
      listItemTaskStack.push(
        lineIndex === undefined
          ? false
          : markdownTaskItemState(lines[lineIndex] ?? '') !== undefined,
      )
    } else if (token.type === 'list_item_close') {
      listItemTaskStack.pop()
    }

    if (token.type === 'heading_open') headings.push(Number(token.tag.slice(1)))
    else if (token.type === 'fence' || token.type === 'code_block') {
      codeBlocks.push({
        language:
          token.type === 'fence'
            ? normalizeCodeBlockLanguage(token.info.trim().split(/\s+/)[0] ?? '')
            : '',
        content: normalizeCodeBlockContent(token.content),
      })
    } else if (token.type === 'table_open') {
      activeTableRows = 0
      activeTableAlignments = []
    } else if (token.type === 'th_open' && activeTableAlignments !== null) {
      activeTableAlignments.push(markdownTableAlignment(token.attrGet('style') ?? ''))
    } else if (token.type === 'tr_open' && activeTableRows !== null) activeTableRows += 1
    else if (token.type === 'table_close' && activeTableRows !== null) {
      tableRows.push(activeTableRows)
      tableAlignments.push(activeTableAlignments ?? [])
      activeTableRows = null
      activeTableAlignments = null
    } else if (token.type === 'blockquote_open') blockquotes += 1
    else if (token.type === 'hr') horizontalRules += 1
    else if (token.type === 'bullet_list_open') listStack.push('unordered')
    else if (token.type === 'ordered_list_open') {
      listStack.push('ordered')
      orderedStarts.push(Number(token.attrGet('start') ?? 1))
    } else if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') {
      listStack.pop()
    } else if (token.type === 'list_item_open') {
      if (listStack.at(-1) === 'ordered') orderedItems += 1
      else if (listStack.at(-1) === 'unordered') unorderedItems += 1
    }

    if (token.type === 'inline') {
      const inlineText = markdownInlineText(token.children ?? [])
      const visibleText = listItemTaskStack.at(-1)
        ? stripTaskMarkerFromInlineText(inlineText)
        : inlineText
      // Markdown authors and rich-text editors commonly use NBSP-only paragraphs
      // as visual spacers. Tiptap may merge or drop those paragraphs depending on
      // their neighbours, just as it does ordinary blank lines. They must not make
      // an otherwise lossless document read-only, while whitespace inside real
      // content remains part of the critical signature.
      if (
        visibleText.trim().length > 0 ||
        (activeTableRows !== null && /[^\S \t\r\n]/.test(visibleText))
      )
        textContent.push(visibleText)
      inlineMarks.push(...markdownInlineMarks(token.children ?? []))
    }

    for (const child of token.children ?? []) {
      if (child.type === 'image') {
        images.push({
          source: normalizeMarkdownDestination(child.attrGet('src') ?? ''),
          alt: child.content ?? '',
          title: child.attrGet('title') ?? '',
        })
      }
    }
  }

  return {
    headings,
    codeBlocks,
    tableRows,
    tableAlignments,
    blockquotes,
    horizontalRules,
    unorderedItems,
    orderedItems,
    orderedStarts,
    taskItems: lines
      .map(markdownTaskItemState)
      .filter((value): value is string => value !== undefined),
    images,
    imageWidths: sized.widths,
    links,
    mathExpressions: extractMathExpressions(
      maskInlineCode(maskFencedBlocks(normalized, scanMarkdownBlocks(normalized))),
    ),
    inlineMarks,
    textContent,
  }
}

/**
 * Tiptap's Markdown extension parses with Marked. Link structure must use that
 * same lexer: markdown-it and Marked disagree on autolinks next to CJK
 * punctuation, which previously made an unchanged email address look like a
 * newly inserted link and forced the document into read-only protection.
 */
function extractMarkdownLinks(
  source: string,
): Array<{ destination: string; title: string; text: string }> {
  const links: Array<{ destination: string; title: string; text: string }> = []
  marked.walkTokens(marked.lexer(source), (token) => {
    if (token.type !== 'link') return
    const inline = markdownStructureParser.parseInline(token.text ?? '', {})[0]
    links.push({
      destination: normalizeMarkdownDestination(token.href),
      title: token.title ?? '',
      text: inline ? markdownInlineText(inline.children ?? []) : (token.text ?? ''),
    })
  })
  return links
}

function markdownTableAlignment(style: string): string {
  return /text-align\s*:\s*(left|center|right)/i.exec(style)?.[1]?.toLowerCase() ?? ''
}

function markdownInlineText(tokens: Array<{ type: string; content: string }>): string {
  return tokens
    .map((token) => {
      if (token.type === 'text' || token.type === 'code_inline' || token.type === 'image') {
        return token.content
      }
      if (token.type === 'hardbreak') return '\n'
      if (token.type === 'softbreak') return ' '
      return ''
    })
    .join('')
}

const INLINE_MARKS: Record<string, string> = {
  strong_open: 'strong',
  strong_close: 'strong',
  em_open: 'em',
  em_close: 'em',
  s_open: 'strike',
  s_close: 'strike',
}

/**
 * Bold, italic, strikethrough and inline code with the text each one covers, nesting included
 * (`strong>em:x`). Equivalent spellings (`**x**` / `__x__`) give the same entry; losing or moving
 * a mark does not. Runs of text under the same marks are merged so tokenizer splits do not count.
 */
function markdownInlineMarks(tokens: Array<{ type: string; content: string }>): string[] {
  const runs: Array<[string, string]> = []
  const stack: string[] = []
  for (const token of tokens) {
    const mark = INLINE_MARKS[token.type]
    if (mark && token.type.endsWith('_open')) stack.push(mark)
    else if (mark) {
      const index = stack.lastIndexOf(mark)
      if (index >= 0) stack.splice(index, 1)
    } else if (token.type === 'code_inline') {
      runs.push(['code', token.content])
    } else if (stack.length > 0) {
      const text = token.type === 'text' ? token.content : token.type.endsWith('break') ? ' ' : ''
      if (!text) continue
      const key = stack.join('>')
      const last = runs.at(-1)
      if (last && last[0] === key) last[1] += text
      else runs.push([key, text])
    }
  }
  return runs
    .map(([key, text]) => {
      if (key === 'code') return [key, text] as const
      return [
        key,
        text.replace(/[ \t\r\n]+/g, ' ').replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, ''),
      ] as const
    })
    .filter(([, text]) => text.length > 0)
    .map(([key, text]) => `${key}:${text}`)
}

function stripTaskMarkerFromInlineText(value: string): string {
  return value.replace(/^\[[ xX]\](?:[ \t]+|$)/, '')
}

function markdownTaskItemState(line: string): string | undefined {
  return /^((?:(?: {0,3}>)[ \t]?)*)([ \t]*)[-+*][ \t]+\[([ xX])\](?:[ \t]+|$)/
    .exec(line)?.[3]
    ?.toLowerCase()
}

function normalizeCodeBlockLanguage(value: string): string {
  const language = value.trim().toLowerCase()
  return ['plain', 'plaintext', 'text', 'txt'].includes(language) ? '' : language
}

function normalizeCodeBlockContent(value: string): string {
  return normalizeMarkdownSource(value).replace(/\n$/, '')
}

function normalizeMarkdownDestination(value: string): string {
  try {
    return decodeURI(value)
  } catch {
    return value
  }
}

function describeCriticalStructureMismatch(before: string, after: string): string {
  return (
    inspectMarkdownRoundTrip(before, after)
      .differences.map((difference) => difference.label)
      .join('、') || '未知结构'
  )
}

export function inspectMarkdownRoundTrip(
  before: string,
  after: string,
): MarkdownRoundTripInspection {
  const beforeSignature = criticalStructureSignature(before)
  const afterSignature = criticalStructureSignature(after)
  const labels: Record<MarkdownCriticalStructureName, string> = {
    headings: '标题',
    codeBlocks: '代码块',
    tableRows: '表格',
    tableAlignments: '表格对齐',
    blockquotes: '引用',
    horizontalRules: '分隔线',
    unorderedItems: '无序列表',
    orderedItems: '有序列表',
    orderedStarts: '有序列表起始序号',
    taskItems: '任务列表',
    images: '图片',
    imageWidths: '图片宽度',
    links: '链接',
    mathExpressions: '数学公式',
    inlineMarks: '行内格式',
    textContent: '正文内容',
  }
  const keys = Object.keys(labels) as MarkdownCriticalStructureName[]
  const differences = keys
    .filter((key) => JSON.stringify(beforeSignature[key]) !== JSON.stringify(afterSignature[key]))
    .map((key) => ({
      key,
      label: labels[key],
      before: key === 'codeBlocks' ? diagnosticCodeBlocks(before) : beforeSignature[key],
      after: key === 'codeBlocks' ? diagnosticCodeBlocks(after) : afterSignature[key],
    }))
  return {
    catastrophic: isCatastrophicRoundTrip(before, after),
    equivalent: differences.length === 0,
    differences,
  }
}

function extractMathExpressions(source: string): Array<{ display: boolean; content: string }> {
  return scanMathExpressions(source).map(({ display, content }) => ({
    display,
    content: normalizeMathExpressionContent(content, display),
  }))
}

interface MarkdownMathExpression {
  start: number
  end: number
  contentStart: number
  contentEnd: number
  display: boolean
  content: string
}

function scanMathExpressions(source: string): MarkdownMathExpression[] {
  const expressions: MarkdownMathExpression[] = []
  let index = 0
  while (index < source.length) {
    if (source[index] !== '$' || isEscapedAt(source, index)) {
      index += 1
      continue
    }

    const display = source[index + 1] === '$'
    const delimiterLength = display ? 2 : 1
    const contentStart = index + delimiterLength
    const closing = findMathClosingDelimiter(source, contentStart, delimiterLength)
    if (closing < 0) {
      index += delimiterLength
      continue
    }

    const rawContent = source.slice(contentStart, closing)
    const validInline =
      display ||
      isInlineMathBody(
        rawContent,
        source.slice(closing + delimiterLength, closing + delimiterLength + 1),
      )
    if (validInline && rawContent.trim()) {
      expressions.push({
        start: index,
        end: closing + delimiterLength,
        contentStart,
        contentEnd: closing,
        display,
        content: rawContent,
      })
      index = closing + delimiterLength
      continue
    }
    index += delimiterLength
  }
  return expressions
}

function normalizeMathExpressionContent(content: string, display: boolean): string {
  const unescaped = decodeMarkdownHtmlEntities(content).replace(
    /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g,
    '$1',
  )
  return display ? normalizeMarkdownSource(unescaped).trim().replace(/\s+/g, ' ') : unescaped
}

const MATH_MARKDOWN_PUNCTUATION = new Set([...`!"#%&'()*+,-./:;<=>?@[]^_\`{|}~`])

export function prepareMarkdownEditorInput(source: string, nativeMath = false): string {
  const normalized = normalizeEmptyTaskListItems(
    expandSameLineListHeadings(
      normalizeMarkdownTaskListIndentation(
        preserveTableEdgeSpaces(replaceTableCellLineSeparators(normalizeMarkdownSource(source))),
      ),
    ),
  )
  if (nativeMath) return normalized
  const masked = maskInlineCode(maskFencedBlocks(normalized, scanMarkdownBlocks(normalized)))
  const expressions = scanMathExpressions(masked)
  if (expressions.length === 0) return normalized

  let prepared = ''
  let cursor = 0
  for (const expression of expressions) {
    prepared += normalized.slice(cursor, expression.contentStart)
    const content = normalized.slice(expression.contentStart, expression.contentEnd)
    for (let index = 0; index < content.length; index += 1) {
      const character = content[index]
      if (MATH_MARKDOWN_PUNCTUATION.has(character) && !isEscapedAt(content, index)) {
        prepared += '\\'
      }
      prepared += character
    }
    prepared += normalized.slice(expression.contentEnd, expression.end)
    cursor = expression.end
  }
  prepared += normalized.slice(cursor)
  return prepared
}

/**
 * Tiptap's task-list tokenizer treats the literal number of leading spaces as
 * the nesting level. CommonMark is more permissive: sibling items may use a
 * range of valid indentation widths and still belong to the same list. Feed
 * Tiptap one canonical indentation without changing the source buffer so that
 * valid nested task items are not flattened into escaped paragraph text.
 */
function normalizeMarkdownTaskListIndentation(source: string): string {
  const singleSpaceNormalized = promoteOneSpaceNestedTaskItems(source)
  const lines = singleSpaceNormalized.split('\n')
  const listContexts: Array<'ordered' | 'unordered'> = []
  const tokens = markdownStructureParser.parse(singleSpaceNormalized, {})

  for (const token of tokens) {
    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
      listContexts.push(token.type === 'ordered_list_open' ? 'ordered' : 'unordered')
      continue
    }
    if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') {
      listContexts.pop()
      continue
    }
    if (token.type !== 'list_item_open') continue

    const lineIndex = token.map?.[0]
    if (lineIndex === undefined) continue

    const line = lines[lineIndex] ?? ''
    const match = /^((?:(?: {0,3}>)[ \t]?)*)([ \t]*)([-+*]|\d+[.)])([ \t]+)(.*)$/.exec(line)
    if (!match) continue

    const ordered = token.markup === '.' || token.markup === ')'
    const sourceMarker = match[3]
    const marker = ordered ? sourceMarker.replace(/\)$/, '.') : '-'
    const taskItem = !ordered && /^\[[ xX]\](?:[ \t]+|$)/.test(match[5])
    if (taskItem) {
      // Tiptap's task tokenizer uses two literal spaces per logical list level.
      // Its ordered-list tokenizer removes two spaces rather than the marker's
      // full content indent, so CommonMark's three/four-space children otherwise
      // become one-space pseudo-children and collapse during serialization.
      const tiptapIndent = Math.max(0, listContexts.length - 1) * 2
      lines[lineIndex] = `${match[1]}${' '.repeat(tiptapIndent)}${marker} ${match[5]}`
    }
  }

  return lines.join('\n')
}

/**
 * A task marker indented by one space after a top-level bullet item is a common
 * hand-written attempt at nesting. Tiptap instead treats it as paragraph text
 * inside the preceding task and drops the bullet on serialization. Promote
 * only that evidenced compatibility case to the canonical two-space nesting;
 * leave standalone indented markers, ordered-list children, code blocks, and
 * already-valid indentation to the regular Markdown parser.
 */
function promoteOneSpaceNestedTaskItems(source: string): string {
  const lines = source.split('\n')
  const codeLines = markdownCodeLineIndexes(source)
  let activeQuotePrefix: string | null = null
  let hasTopLevelBulletParent = false

  return lines
    .map((line, index) => {
      if (codeLines.has(index)) {
        activeQuotePrefix = null
        hasTopLevelBulletParent = false
        return line
      }

      const match = /^((?:(?: {0,3}>)[ \t]?)*)( *)([-+*])([ \t]+)(.*)$/.exec(line)
      if (match) {
        const [, quotePrefix, indent, marker, separator, content] = match
        if (indent.length === 0) {
          activeQuotePrefix = quotePrefix
          hasTopLevelBulletParent = true
          return line
        }
        if (
          indent === ' ' &&
          hasTopLevelBulletParent &&
          quotePrefix === activeQuotePrefix &&
          /^\[[ xX]\](?:[ \t]+|$)/.test(content)
        ) {
          return `${quotePrefix}  ${marker}${separator}${content}`
        }
        return line
      }

      if (isBlank(line)) return line
      activeQuotePrefix = null
      hasTopLevelBulletParent = false
      return line
    })
    .join('\n')
}

function markdownCodeLineIndexes(source: string): Set<number> {
  const codeLines = new Set<number>()
  for (const token of markdownStructureParser.parse(source, {})) {
    if ((token.type !== 'fence' && token.type !== 'code_block') || !token.map) continue
    for (let line = token.map[0]; line < token.map[1]; line += 1) {
      codeLines.add(line)
    }
  }
  return codeLines
}

function normalizeEmptyTaskListItems(source: string): string {
  const lines = source.split('\n')
  const codeLines = markdownCodeLineIndexes(source)

  return lines
    .map((line, index) => {
      if (codeLines.has(index)) return line
      return /^([ \t]*[-+*][ \t]+\[[ xX]\])$/.test(line) ? `${line} ` : line
    })
    .join('\n')
}

function expandSameLineListHeadings(source: string): string {
  const lines = source.split('\n')
  let activeFence: { marker: string; length: number } | null = null

  return lines
    .map((line) => {
      if (activeFence) {
        const closing = new RegExp(
          `^ {0,3}${escapeRegExp(activeFence.marker)}{${activeFence.length},}\\s*$`,
        )
        if (closing.test(line)) activeFence = null
        return line
      }

      const fence = FENCE_START.exec(line)
      if (fence) {
        activeFence = { marker: fence[1][0], length: fence[1].length }
        return line
      }

      const match = /^([ \t]*)([-+*]|\d+[.)])([ \t]+)(#{1,6})([ \t]+)(.*)$/.exec(line)
      if (!match) return line
      const [, indent, marker, separator, heading, headingSeparator, content] = match
      const continuationIndent = indent + ' '.repeat(marker.length + separator.length)
      return `${indent}${marker}\n${continuationIndent}${heading}${headingSeparator}${content}`
    })
    .join('\n')
}

export function normalizeMarkdownEditorOutput(
  source: string,
  referenceSource?: string,
  nativeMath = false,
): string {
  if (hasLiteralSyntax(source) || (referenceSource && hasLiteralSyntax(referenceSource))) {
    const literal = protectMarkdownLiterals(source, referenceSource)
    if (literal.blocks.length) {
      return literal.restore(
        normalizeProtectedMarkdown(literal.source, literal.reference, nativeMath),
      )
    }
  }
  return normalizeProtectedMarkdown(source, referenceSource, nativeMath)
}

function normalizeProtectedMarkdown(
  source: string,
  referenceSource: string | undefined,
  nativeMath: boolean,
): string {
  if (nativeMath && (source.includes('$') || referenceSource?.includes('$'))) {
    // Keep exact TeX bytes outside the legacy text-node escape and blank-line repairs.
    let prefix = 'CCLINKMATHEXPR'
    while (source.includes(prefix) || referenceSource?.includes(prefix)) prefix += 'X'
    const originals: string[] = []
    const ids = new Map<string, number>()
    const mask = (value: string): string => {
      const ranges = scanMathExpressions(
        maskInlineCode(maskFencedBlocks(value, scanMarkdownBlocks(value))),
      )
      let cursor = 0
      let result = ''
      for (const range of ranges) {
        const raw = value.slice(range.start, range.end)
        const id = ids.get(raw) ?? originals.length
        if (!ids.has(raw)) {
          ids.set(raw, id)
          originals.push(raw)
        }
        result += value.slice(cursor, range.start) + prefix + id + 'END'
        cursor = range.end
      }
      return result + value.slice(cursor)
    }
    const masked = mask(normalizeMarkdownSource(source))
    const reference =
      referenceSource === undefined ? undefined : mask(normalizeMarkdownSource(referenceSource))
    if (originals.length) {
      return normalizeEditorOutput(masked, reference, true).replace(
        new RegExp(prefix + '(\\d+)END', 'g'),
        (_, id: string) => originals[Number(id)],
      )
    }
  }
  return normalizeEditorOutput(source, referenceSource, nativeMath)
}

function normalizeEditorOutput(
  source: string,
  referenceSource?: string,
  nativeMath = false,
): string {
  const body = normalizeEditorOutputBody(source, referenceSource, nativeMath)
  const output =
    referenceSource === undefined
      ? body
      : restoreUntouchedMarkdownBlocks(body, referenceSource, nativeMath)
  // The serializer never ends with a newline; a file that had one keeps it, so saving an edit
  // does not also rewrite the last line.
  return referenceSource?.endsWith('\n') && output !== '' && !output.endsWith('\n')
    ? `${output}\n`
    : output
}

function normalizeEditorOutputBody(
  source: string,
  referenceSource?: string,
  nativeMath = false,
): string {
  const normalized = restoreUntouchedMarkdownTables(
    collapseSerializerBlankLines(replaceTableCellLineSeparators(normalizeMarkdownSource(source))),
    referenceSource === undefined ? undefined : normalizeMarkdownSource(referenceSource),
  )
  // This pass only restores math and escapes literal dollars. Most documents need neither.
  if (nativeMath || !normalized.includes('$')) return normalized
  const masked = maskInlineCode(maskFencedBlocks(normalized, scanMarkdownBlocks(normalized)))
  const expressions = scanMathExpressions(masked)
  const normalizedReference =
    referenceSource === undefined ? null : normalizeMarkdownSource(referenceSource)
  const referenceExpressions =
    normalizedReference === null
      ? []
      : scanMathExpressions(
          maskInlineCode(
            maskFencedBlocks(normalizedReference, scanMarkdownBlocks(normalizedReference)),
          ),
        )

  let restored = ''
  let cursor = 0
  for (let index = 0; index < expressions.length; index += 1) {
    const expression = expressions[index]
    restored += restorePlainMarkdownDollars(normalized, masked, cursor, expression.start)
    restored += normalized.slice(expression.start, expression.contentStart)
    const content = normalized.slice(expression.contentStart, expression.contentEnd)
    const referenceExpression = referenceExpressions[index]
    const referenceContent =
      normalizedReference && referenceExpression
        ? normalizedReference.slice(
            referenceExpression.contentStart,
            referenceExpression.contentEnd,
          )
        : null
    const canReuseReference =
      referenceContent !== null &&
      hasEquivalentMathExpressionContent(
        content,
        referenceContent,
        expression.display,
        referenceExpression.display,
      )
    const restoredContent = canReuseReference
      ? referenceContent
      : decodeMarkdownHtmlEntities(content).replace(
          /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g,
          '$1',
        )
    restored += restoredContent
    restored += normalized.slice(expression.contentEnd, expression.end)
    cursor = expression.end
  }
  restored += restorePlainMarkdownDollars(normalized, masked, cursor, normalized.length)
  return restored
}

export function hasMarkdownClipboardBlock(source: string): boolean {
  return markdownStructureParser
    .parse(source, {})
    .some((token) =>
      ['heading_open', 'fence', 'table_open', 'bullet_list_open', 'ordered_list_open'].includes(
        token.type,
      ),
    )
}

/**
 * Top-level block line ranges as the Markdown parser itself sees them (a list with lazy
 * continuation lines is one block), 1-based and inclusive, trailing blank lines excluded.
 */
export function topLevelMarkdownBlocks(
  source: string,
): Array<{ startLine: number; endLine: number }> {
  const lines = source.split('\n')
  const blocks: Array<{ startLine: number; endLine: number }> = []
  for (const token of markdownStructureParser.parse(source, {})) {
    if (token.level !== 0 || !token.map || token.nesting === -1) continue
    let end = token.map[1]
    // An unclosed fence owns every remaining line, including trailing blank lines.
    if (token.type !== 'fence') {
      while (end > token.map[0] && /^[ \t]*$/.test(lines[end - 1])) end -= 1
    }
    if (end > token.map[0]) blocks.push({ startLine: token.map[0] + 1, endLine: end })
  }
  return blocks
}

/** One blank line separates Markdown blocks. Each additional line is an editable
 * paragraph. Only consider gaps between blocks, never the contents of a list or fence. */
export function markdownEditorBlocks(source: string) {
  let structure = source
  if (source.includes('$$')) {
    // markdown-it doesn't know the editor's display formulas. Hide their contents
    // while retaining line numbers, including blank lines inside a formula.
    const masked = maskInlineCode(maskFencedBlocks(source, scanMarkdownBlocks(source)))
    const parts: string[] = []
    let cursor = 0
    for (const { start, end, display } of scanMathExpressions(masked)) {
      if (!display) continue
      parts.push(
        source.slice(cursor, start),
        source.slice(start, end).split('\n').fill('X').join('\n'),
      )
      cursor = end
    }
    structure = parts.join('') + source.slice(cursor)
  }
  return withMarkdownSpacers(source, topLevelMarkdownBlocks(structure))
}

export function markdownRecoveryBlocks(source: string) {
  const normalized = normalizeMarkdownSource(stripCclinkMarkdownMetadata(source))
  return withMarkdownSpacers(normalized, scanMarkdownBlocks(normalized))
}

function withMarkdownSpacers<T extends { startLine: number; endLine: number }>(
  source: string,
  blocks: T[],
) {
  const lines = source.split('\n')
  const result: Array<
    (T & { spacer?: false }) | { startLine: number; endLine: number; spacer: true }
  > = []
  let previous = 0
  function addSpacers(end: number, trailing = false) {
    // markdown-it omits link definitions. Their preceding whitespace is already
    // restored with the reference, so only count the uninterrupted final gap.
    let start = end
    while (start > previous && /^[ \t]*$/.test(lines[start - 1])) start--
    if (start > 0 && !trailing) start++ // standard block separator
    for (let i = start; i < end; i++) {
      result.push({ startLine: i + 1, endLine: i + 1, spacer: true })
    }
  }
  for (const block of blocks) {
    addSpacers(block.startLine - 1)
    result.push(block)
    previous = block.endLine
  }
  if (/^[ \t]*$/.test(lines[lines.length - 1])) addSpacers(lines.length - 1, true)
  return result
}

const blockRenderCache = new Map<string, string>()
const BLOCK_RENDER_CACHE_LIMIT = 4000

/** Tiptap drops gaps in ordered lists and turns long gaps in bullet lists into
 * literal &nbsp; items. Only compact flat, single-line items for parsing and
 * comparison. An unchanged list gets its original source back on save. */
function compactFlatList(text: string): string {
  if (!LIST_ITEM.test(text) || !/\n[ \t]*\n/.test(text)) return text
  const items = text.split('\n').filter((line) => !/^[ \t]*$/.test(line))
  return items.every((line) => /^(?:[-+*]|\d{1,9}[.)])[ \t]+\S/.test(line))
    ? items.join('\n')
    : text
}

function maskMathExpressions(source: string, masked: string): string {
  const expressions = scanMathExpressions(masked)
  if (!expressions.length) return masked
  let result = ''
  let cursor = 0
  for (const { start, end } of expressions) {
    result += masked.slice(cursor, start)
    result += source.slice(start, end).replace(/[^\n]/g, ' ')
    cursor = end
  }
  return result + masked.slice(cursor)
}

function encodeUnicodeSpaceRun(line: string, maskLine: string, start: number, end: number): string {
  let out = ''
  for (let i = start; i < end; i++) {
    const ch = line[i]
    if (/[^\S \t\r\n]/.test(ch) && /[^\S \t\r\n]/.test(maskLine[i])) {
      // A literal backslash right before a non-ASCII space would escape `&` once encoded.
      if (isEscapedAt(line, i)) out += '\\'
      out += `&#${ch.charCodeAt(0)};`
    } else {
      out += ch
    }
  }
  return out
}

function blockProseStart(line: string, isAtxHeading: boolean): number {
  let pos = 0
  while (pos < line.length) {
    const rest = line.slice(pos)
    const quote = /^ {0,3}>[ \t]?/.exec(rest)
    if (quote) {
      pos += quote[0].length
      continue
    }
    const list = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\](?:[ \t]+|$))?/.exec(rest)
    if (list) {
      pos += list[0].length
      continue
    }
    if (isAtxHeading) {
      const heading = /^ {0,3}#{1,6}[ \t]+/.exec(rest)
      if (heading) {
        pos += heading[0].length
        break
      }
    }
    break
  }
  while (pos < line.length && (line[pos] === ' ' || line[pos] === '\t')) pos++
  return pos
}

function blockProseEnd(line: string, start: number, isAtxHeading: boolean): number {
  let end = line.length
  if (isAtxHeading) {
    const closing = /[ \t]+#+[ \t]*$/.exec(line.slice(start))
    if (closing) end = start + closing.index
  }
  while (end > start && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--
  return end
}

/**
 * Marked trims heading edges with JS `.trim()` and splits list tails on Unicode `\s`,
 * while CommonMark (and markdown-it) keeps non-ASCII spaces such as NBSP and U+3000.
 * Encode only non-ASCII spaces at prose boundaries of non-code, non-table inline lines
 * so `MarkdownEntity` decodes them back without disturbing code, math, URLs or escapes.
 */
function preserveBlockEdgeUnicodeSpaces(text: string): string {
  if (!/[^\S \t\r\n]/.test(text)) return text
  const tokens = markdownStructureParser.parse(text, {})
  const inlineLines = new Set<number>()
  const atxHeadingLines = new Set<number>()
  let tableDepth = 0
  for (const token of tokens) {
    if (token.type === 'table_open') {
      tableDepth++
      continue
    }
    if (token.type === 'table_close') {
      tableDepth = Math.max(0, tableDepth - 1)
      continue
    }
    if (tableDepth > 0) continue
    if (token.type === 'heading_open' && token.markup.startsWith('#') && token.map) {
      atxHeadingLines.add(token.map[0])
    } else if (token.type === 'inline' && token.map) {
      for (let line = token.map[0]; line < token.map[1]; line++) inlineLines.add(line)
    }
  }
  if (!inlineLines.size) return text
  const codeMasked = maskInlineCode(maskFencedBlocks(text, scanMarkdownBlocks(text)))
  const safeMask = maskMathExpressions(text, codeMasked)
  const lines = text.split('\n')
  const maskLines = safeMask.split('\n')
  let changed = false
  for (const index of inlineLines) {
    const line = lines[index]
    const maskLine = maskLines[index]
    if (!line || !maskLine || !/[^\S \t\r\n]/.test(maskLine)) continue
    const isAtxHeading = atxHeadingLines.has(index)
    const start = blockProseStart(line, isAtxHeading)
    const end = blockProseEnd(line, start, isAtxHeading)
    if (start >= end) continue
    // Marked uses JS `\s` for ATX heading and task-item separators, whereas CommonMark
    // requires ASCII space/tab. Encode non-ASCII whitespace immediately after a literal
    // `#{1,6}` or bullet `[ ]` marker so Marked keeps it as prose rather than promoting it.
    let markerEnd = start
    if (!isAtxHeading) {
      const rest = maskLine.slice(start, end)
      const pseudoHeading = /^#{1,6}(?=[^\S \t\r\n])/.exec(rest)
      if (pseudoHeading) {
        markerEnd = start + pseudoHeading[0].length
      } else if (/(?:^|>)[ \t]*[-+*][ \t]+$/.test(line.slice(0, start))) {
        const pseudoTask = /^\[[ xX]\](?=[^\S \t\r\n])/.exec(rest)
        if (pseudoTask) markerEnd = start + pseudoTask[0].length
      }
    }
    let leadEnd = markerEnd
    while (leadEnd < end && /[^\S\r\n]/.test(maskLine[leadEnd])) leadEnd++
    let trailStart = end
    while (trailStart > leadEnd && /[^\S\r\n]/.test(maskLine[trailStart - 1])) trailStart--
    const hasLead = leadEnd > markerEnd && /[^\S \t\r\n]/.test(maskLine.slice(markerEnd, leadEnd))
    const hasTrail = trailStart < end && /[^\S \t\r\n]/.test(maskLine.slice(trailStart, end))
    if (!hasLead && !hasTrail) continue
    const updated =
      line.slice(0, markerEnd) +
      (hasLead
        ? encodeUnicodeSpaceRun(line, maskLine, markerEnd, leadEnd)
        : line.slice(markerEnd, leadEnd)) +
      line.slice(leadEnd, trailStart) +
      (hasTrail
        ? encodeUnicodeSpaceRun(line, maskLine, trailStart, end)
        : line.slice(trailStart, end)) +
      line.slice(end)
    if (updated !== line) {
      lines[index] = updated
      changed = true
    }
  }
  return changed ? lines.join('\n') : text
}

export function prepareMarkdownEditorBlock(text: string, supportsEntities: boolean): string {
  // Whitespace such as NBSP is paragraph content. Tiptap trims it unless encoded.
  if (supportsEntities && /^[^\S\r\n]+$/.test(text)) return encodeCellEdges(text)
  const protectedText = supportsEntities ? preserveBlockEdgeUnicodeSpaces(text) : text
  // Keep editable paragraphs wherever Tiptap can represent them without artifacts.
  return /^[-+*] /.test(protectedText) && /\n(?:[ \t]*\n){4}/.test(protectedText)
    ? compactFlatList(protectedText)
    : protectedText
}

/** Compare rendered markup without discarding edits to whitespace (memoized on every edit). */
export function renderedBlockKey(text: string): string {
  const cached = blockRenderCache.get(text)
  if (cached !== undefined) return cached
  const html = markdownStructureParser.render(preserveTableEdgeSpaces(text))
  // Markdown ignores up to three leading spaces in a paragraph, but Tab edits them in Studio.
  const indent = html.startsWith('<p>') ? (text.match(/^[ \t]+/)?.[0] ?? '') : ''
  const key = indent + html
  if (blockRenderCache.size >= BLOCK_RENDER_CACHE_LIMIT) blockRenderCache.clear()
  blockRenderCache.set(text, key)
  return key
}

/** Tiptap escapes even inactive inline punctuation, e.g. the tilde in $5~$10. When
 * editing prose, reuse the spelling of corresponding delimiters from the reference.
 * Verify the result with the block parser before accepting any substituted escapes.
 * TeX, fenced code and preserved HTML have their own lossless serialization paths. */
function preserveTextEscapes(text: string, reference: string, key: string): string {
  if (!/\\[`*_\[\]~]/.test(text)) return text
  const punctuation = /\\[\\`*_\[\]~]|[`*_\[\]~]/g
  const old = Array.from(reference.matchAll(punctuation))
  const next = Array.from(text.matchAll(punctuation))
  const character = (match: RegExpMatchArray) => match[0].at(-1)
  let left = 0
  while (left < old.length && left < next.length && character(old[left]) === character(next[left]))
    left++
  let right = 0
  while (
    right < old.length - left &&
    right < next.length - left &&
    character(old[old.length - right - 1]) === character(next[next.length - right - 1])
  )
    right++
  let index = 0
  const candidate = text.replace(punctuation, (raw) => {
    const i = index++
    if (i < left) return old[i][0]
    if (i >= next.length - right) return old[old.length - next.length + i][0]
    return raw
  })
  return candidate !== text && renderedBlockKey(candidate) === key ? candidate : text
}

/**
 * The serializer writes its own spelling for everything it touches: `__x__` becomes `**x**`,
 * `*` bullets become `-`, Setext headings become `#`. A top-level block that renders exactly as
 * a block of the document on disk keeps that block's original text, in document order, so saving
 * one edit leaves every block the user did not change byte-for-byte as it was.
 */
export function restoreUntouchedMarkdownBlocks(
  markdown: string,
  reference: string,
  preserveInlineEscapes = false,
): string {
  const referenceSource = normalizeMarkdownSource(stripCclinkMarkdownMetadata(reference))
  const referenceLines = referenceSource.split('\n')
  const ranges = topLevelMarkdownBlocks(referenceSource)
  const referenceBlocks = ranges.map((block, index) => {
    let text = referenceLines.slice(block.startLine - 1, block.endLine).join('\n')
    // markdown-it omits definition-only lines from the block map. Include a directly
    // following definition when resolving this block's own explicit reference.
    const next = (ranges[index + 1]?.startLine ?? referenceLines.length + 1) - 1
    if (text.includes('][') && next > block.endLine) {
      const gap = referenceLines.slice(block.endLine, next).join('\n').trimEnd()
      const label = /^\s*\[([^\]\n]+)\]:[^\n]+$/.exec(gap)?.[1]
      if (label && text.includes('][' + label + ']')) text += '\n' + gap
    }
    // The last newline can belong to the code inside an unclosed fence.
    const openFence =
      block.endLine === referenceLines.length - 1 &&
      referenceSource.endsWith('\n') &&
      text.endsWith('\n') &&
      FENCE_START.test(referenceLines[block.startLine - 1])
    if (openFence) text += '\n'
    const compact = compactFlatList(text)
    return {
      text,
      key: renderedBlockKey(text),
      openFence,
      compactKey: compact === text ? undefined : renderedBlockKey(compact),
    }
  })
  if (referenceBlocks.length === 0) return markdown
  const lines = markdown.split('\n')
  const replacements: Array<{ start: number; end: number; text: string }> = []
  let cursor = 0
  const blocks = topLevelMarkdownBlocks(markdown)
  for (const [index, block] of blocks.entries()) {
    const text = lines.slice(block.startLine - 1, block.endLine).join('\n')
    const key = renderedBlockKey(text)
    if (!key) continue
    const match = referenceBlocks.findIndex(
      (candidate, position) =>
        position >= cursor &&
        (!candidate.openFence || index === blocks.length - 1) &&
        (candidate.key === key || candidate.compactKey === key),
    )
    if (match < 0) {
      // Only compare corresponding blocks; a moved or deleted block has no known local source.
      if (preserveInlineEscapes && blocks.length === referenceBlocks.length && index >= cursor) {
        const original = preserveTextEscapes(text, referenceBlocks[index].text, key)
        if (original !== text)
          replacements.push({ start: block.startLine - 1, end: block.endLine, text: original })
      }
      continue
    }
    cursor = match + 1
    if (referenceBlocks[match].text !== text) {
      replacements.push({
        start: block.startLine - 1,
        end: block.endLine,
        text: referenceBlocks[match].text,
      })
    }
  }
  for (const { start, end, text } of replacements.reverse()) {
    lines.splice(start, end - start, ...text.split('\n'))
  }
  return lines.join('\n')
}

const FENCE_PATTERN = /^\s{0,3}(`{3,}|~{3,})/

/**
 * The Tiptap serializer pads blocks such as tables with an extra blank line on each side.
 * User-authored empty paragraphs are masked by serializeMarkdownEditorDocument before
 * this pass, so only the writer's padding should remain here.
 */
export function collapseSerializerBlankLines(markdown: string): string {
  const out: string[] = []
  let fence: string | null = null
  for (const line of markdown.split('\n')) {
    const marker = FENCE_PATTERN.exec(line)?.[1]
    if (marker && (fence === null || (marker[0] === fence[0] && marker.length >= fence.length))) {
      fence = fence === null ? marker : null
    }
    // A document that starts with a table is serialized with a leading blank line.
    if (
      fence === null &&
      /^[ \t]*$/.test(line) &&
      (!out.length || /^[ \t]*$/.test(out[out.length - 1]))
    )
      continue
    out.push(line)
  }
  return out.join('\n')
}

interface MarkdownTableBlock {
  start: number
  end: number
  key: string
}

function splitTableCells(line: string): string[] {
  const body = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
  return body.split(/(?<!\\)\|/).map((cell) => encodeCellEdges(cell).trim())
}

function tableAlignment(cell: string): string {
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  return left && right ? 'center' : left ? 'left' : right ? 'right' : 'none'
}

/** Contiguous `|` tables outside fenced code, keyed by their cell text and column alignment. */
function findMarkdownTables(lines: string[]): MarkdownTableBlock[] {
  const tables: MarkdownTableBlock[] = []
  let fence: string | null = null
  let index = 0
  while (index < lines.length) {
    const marker = FENCE_PATTERN.exec(lines[index])?.[1]
    if (marker && (fence === null || (marker[0] === fence[0] && marker.length >= fence.length))) {
      fence = fence === null ? marker : null
      index += 1
      continue
    }
    const isRow = (line: string | undefined): boolean =>
      line !== undefined && line.trim().startsWith('|')
    const delimiter = lines[index + 1]
    if (
      fence === null &&
      isRow(lines[index]) &&
      delimiter !== undefined &&
      /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(delimiter)
    ) {
      let end = index + 2
      while (isRow(lines[end])) end += 1
      const rows = lines.slice(index, end).map(splitTableCells)
      const key = JSON.stringify([rows[0], rows[1].map(tableAlignment), ...rows.slice(2)])
      tables.push({ start: index, end, key })
      index = end
      continue
    }
    index += 1
  }
  return tables
}

/**
 * The serializer re-pads every table and rewrites `:-:` as `:---:`. A table whose cells and
 * alignment are unchanged from the document on disk keeps its original text, so saving one edit
 * elsewhere does not rewrite tables the user never touched.
 */
export function restoreUntouchedMarkdownTables(markdown: string, reference?: string): string {
  if (!reference || !markdown.includes('|')) return markdown
  const referenceLines = reference.split('\n')
  const available = findMarkdownTables(referenceLines)
  if (available.length === 0) return markdown
  const lines = markdown.split('\n')
  const tables = findMarkdownTables(lines)
  for (const table of [...tables].reverse()) {
    const matchIndex = available.findIndex((candidate) => candidate.key === table.key)
    if (matchIndex < 0) continue
    const [match] = available.splice(matchIndex, 1)
    lines.splice(
      table.start,
      table.end - table.start,
      ...referenceLines.slice(match.start, match.end),
    )
  }
  return lines.join('\n')
}

function hasEquivalentMathExpressionContent(
  content: string,
  referenceContent: string,
  display: boolean,
  referenceDisplay: boolean,
): boolean {
  if (display !== referenceDisplay) return false
  const current = normalizeMathExpressionContent(content, display)
  const reference = normalizeMathExpressionContent(referenceContent, referenceDisplay)
  if (current === reference) return true
  if (current.length !== reference.length) return false

  for (let index = 0; index < current.length; index += 1) {
    if (current[index] === reference[index]) continue
    // Tiptap parses TeX subscripts as Markdown emphasis and serializes `_` back as `*`.
    if (current[index] === '*' && reference[index] === '_') continue
    return false
  }
  return true
}

export function decodeMarkdownEntity(raw: string): string {
  return markdownStructureParser.utils.unescapeAll(raw)
}

function decodeMarkdownHtmlEntities(value: string): string {
  return value.replace(
    /&(?:amp|lt|gt|quot|#39|#x27|#(\d+)|#x([0-9a-f]+));/gi,
    (entity, decimal: string | undefined, hexadecimal: string | undefined) => {
      const named: Record<string, string> = {
        '&amp;': '&',
        '&lt;': '<',
        '&gt;': '>',
        '&quot;': '"',
        '&#39;': "'",
        '&#x27;': "'",
      }
      const normalized = entity.toLowerCase()
      if (named[normalized]) return named[normalized]
      const codePoint = decimal
        ? Number.parseInt(decimal, 10)
        : hexadecimal
          ? Number.parseInt(hexadecimal, 16)
          : Number.NaN
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : entity
    },
  )
}

function restorePlainMarkdownDollars(
  source: string,
  masked: string,
  start: number,
  end: number,
): string {
  let restored = ''
  for (let index = start; index < end; index += 1) {
    if (source[index] === '$' && masked[index] === '$' && !isEscapedAt(source, index)) {
      restored += '\\'
    }
    restored += source[index]
  }
  return restored
}

function findMathClosingDelimiter(source: string, start: number, delimiterLength: number): number {
  for (let index = start; index < source.length; index += 1) {
    if (delimiterLength === 1 && source[index] === '\n') return -1
    if (source[index] !== '$' || isEscapedAt(source, index)) continue
    if (delimiterLength === 2) {
      if (source[index + 1] === '$') return index
      continue
    }
    if (source[index + 1] !== '$') return index
  }
  return -1
}

function isEscapedAt(source: string, index: number): boolean {
  let backslashes = 0
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === '\\'; cursor -= 1) {
    backslashes += 1
  }
  return backslashes % 2 === 1
}

function diagnosticCodeBlocks(source: string): Array<Record<string, unknown>> {
  return markdownStructureParser
    .parse(source, {})
    .filter((token) => token.type === 'fence' || token.type === 'code_block')
    .map((token, index) => {
      const content = normalizeCodeBlockContent(token.content)
      return {
        index: index + 1,
        kind: token.type,
        startLine: token.map ? token.map[0] + 1 : null,
        endLine: token.map ? token.map[1] : null,
        language:
          token.type === 'fence'
            ? normalizeCodeBlockLanguage(token.info.trim().split(/\s+/)[0] ?? '')
            : '',
        contentLines: content ? content.split('\n').length : 0,
        contentLength: content.length,
        contentHash: hashMarkdownSnapshot(content),
        preview: diagnosticPreview(content),
      }
    })
}

function diagnosticPreview(value: string): string {
  const normalized = value.replace(/\u0000/g, '\\0')
  return normalized.length <= 240 ? normalized : `${normalized.slice(0, 240)}…`
}

export function mapTopLevelSelectionToSource(
  markdown: string,
  startIndex: number,
  endIndex: number,
  selectedText: string,
  expectedBlockCount?: number,
  selectedBlocks?: () => string,
): { range: MarkdownSelectionRange | null; diagnostics: MarkdownDiagnostic[] } {
  const normalized = normalizeMarkdownSource(markdown)
  const blocks = scanMarkdownBlocks(normalized)
  const start = blocks[startIndex]
  const end = blocks[endIndex]
  const lines = normalized.split('\n')
  const snapshot = start && end ? lines.slice(start.startLine - 1, end.endLine).join('\n') : ''
  if (!snapshot || (expectedBlockCount !== undefined && blocks.length !== expectedBlockCount)) {
    // Compare whole selected editor blocks, not a substring of a neighboring
    // block. Repeated candidates cannot establish the original line numbers.
    const unique = snapshot && normalized.indexOf(snapshot) === normalized.lastIndexOf(snapshot)
    const expected = unique && selectedBlocks ? selectedBlocks() : selectedText
    if (!unique || !expected || renderedBlockKey(snapshot) !== renderedBlockKey(expected)) {
      return {
        range: selectedText.trim()
          ? { textOnly: true, selectedText, sourceSnapshot: selectedText }
          : null,
        diagnostics: [
          {
            code: 'source-map-mismatch',
            severity: 'warning',
            message: `Markdown 源码块数量 ${blocks.length} 与编辑器正文块 ${expectedBlockCount} 不一致，无法核对源码位置，仅附选区文字。`,
          },
        ],
      }
    }
  }
  return {
    range: {
      startLine: start.startLine,
      endLine: end.endLine,
      startColumn: 1,
      endColumn: (lines[end.endLine - 1]?.length ?? 0) + 1,
      selectedText,
      sourceSnapshot: snapshot,
    },
    diagnostics: [],
  }
}

export function sourceRangeFromOffsets(
  source: string,
  anchor: number,
  head: number,
): MarkdownSourceRange | null {
  const normalized = normalizeMarkdownSource(source)
  const startOffset = clamp(Math.min(anchor, head), 0, normalized.length)
  const endOffset = clamp(Math.max(anchor, head), 0, normalized.length)
  if (startOffset === endOffset) return null

  const start = offsetToLineColumn(normalized, startOffset)
  const end = offsetToLineColumn(normalized, endOffset)
  const lines = normalized.split('\n')
  return {
    startLine: start.line,
    endLine: end.line,
    startColumn: start.column,
    endColumn: end.column,
    selectedText: normalized.slice(startOffset, endOffset),
    sourceSnapshot: lines.slice(start.line - 1, end.line).join('\n'),
  }
}

export function hashMarkdownSnapshot(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export async function hashMarkdownSnapshotSha256(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function makeBlock(
  kind: MarkdownBlockKind,
  lines: string[],
  startIndex: number,
  endIndex: number,
  language?: string,
): MarkdownSourceBlock {
  return {
    kind,
    startLine: startIndex + 1,
    endLine: endIndex + 1,
    raw: lines.slice(startIndex, endIndex + 1).join('\n'),
    ...(language ? { language } : {}),
  }
}

function startsNewBlock(lines: string[], index: number): boolean {
  const line = lines[index] ?? ''
  if (
    FENCE_START.test(line) ||
    HEADING.test(line) ||
    HORIZONTAL_RULE.test(line) ||
    BLOCKQUOTE.test(line) ||
    LIST_ITEM.test(line) ||
    isBlockHtml(line)
  ) {
    return true
  }
  return Boolean(
    line.includes('|') && index + 1 < lines.length && TABLE_DELIMITER.test(lines[index + 1]),
  )
}

function isBlockHtml(line: string): boolean {
  return !AUTOLINK_START.test(line) && BLOCK_HTML.test(line)
}

function consumeList(lines: string[], start: number): number {
  let index = start + 1
  while (index < lines.length) {
    const line = lines[index]
    if (LIST_ITEM.test(line) || isBlank(line) || /^[ \t]{2,}\S/.test(line)) {
      index += 1
      continue
    }
    break
  }
  while (index > start + 1 && isBlank(lines[index - 1])) index -= 1
  return index
}

function trimTrailingBlankLines(lines: string[], minimum: number, end: number): number {
  let index = end
  while (index > minimum && isBlank(lines[index - 1])) index -= 1
  return index
}

function consumeWhile(
  lines: string[],
  start: number,
  predicate: (line: string, index: number) => boolean,
): number {
  let index = start
  while (index < lines.length && predicate(lines[index], index)) index += 1
  return index
}

function findLine(lines: string[], start: number, predicate: (line: string) => boolean): number {
  for (let index = start; index < lines.length; index += 1) {
    if (predicate(lines[index])) return index
  }
  return -1
}

function offsetToLineColumn(source: string, offset: number): { line: number; column: number } {
  const before = source.slice(0, offset)
  const line = before.split('\n').length
  const lastBreak = before.lastIndexOf('\n')
  return { line, column: offset - lastBreak }
}

function isBlank(line: string): boolean {
  return /^[ \t]*$/.test(line)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
