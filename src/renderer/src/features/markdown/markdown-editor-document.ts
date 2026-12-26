import type { Editor, JSONContent } from '@tiptap/core'
import { protectMarkdownLiterals } from './markdown-html-blocks'
import {
  analyzeEditableMarkdown,
  decodeMarkdownEntity,
  markdownEditorBlocks,
  markdownRecoveryBlocks,
  type MarkdownDiagnostic,
  prepareMarkdownEditorBlock,
  prepareMarkdownEditorInput,
  normalizeMarkdownEditorOutput,
  normalizeMarkdownSource,
} from './markdown-codec'
import { maskTableCellBreaks, restoreTableCellBreaks } from './markdown-table-breaks'

function spacerMarker(source: string, reference?: string): string {
  let marker = 'CCLINKEMPTYPARAGRAPH'
  while (source.includes(marker) || reference?.includes(marker)) marker += 'X'
  return marker
}

function emptyParagraph(node: JSONContent) {
  return node.type === 'paragraph' && !node.content?.length
}

const EMPHASIS_MARK_TYPES = new Set(['bold', 'italic', 'strike'])

function shouldProtectSerializedUnicodeSpace(node: JSONContent): boolean {
  if (!node.text || !/[^\S \t\r\n]/.test(node.text)) return false
  const marks = node.marks ?? []
  if (!marks.length) return true
  if (marks.some((mark) => mark.type === 'code')) return true
  return !marks.some((mark) => EMPHASIS_MARK_TYPES.has(mark.type))
}

function serializeWithProtectedUnicodeSpaces(
  editor: Editor,
  json: JSONContent,
  reference?: string,
): string {
  const unicodeSpaces: string[] = []
  let prefix: string | undefined
  function maskUnicodeSpaces(node: JSONContent): JSONContent {
    if (editor.schema.nodes[node.type ?? '']?.spec.code) return node
    if (shouldProtectSerializedUnicodeSpace(node)) {
      if (!prefix) {
        prefix = 'CCLINKUSPACE'
        const serialized = JSON.stringify(json)
        while (serialized.includes(prefix) || reference?.includes(prefix)) prefix += 'X'
      }
      const next = node.text!.replace(/[^\S \t\r\n]/g, (space) => {
        const index = unicodeSpaces.length
        unicodeSpaces.push(space)
        return `${prefix}${index}E`
      })
      return next === node.text ? node : { ...node, text: next }
    }
    if (!node.content) return node
    const content = node.content.map(maskUnicodeSpaces)
    return content.some((child, i) => child !== node.content![i]) ? { ...node, content } : node
  }
  const masked = maskUnicodeSpaces(json)
  const source = editor.markdown!.serialize(masked)
  if (!prefix || !unicodeSpaces.length) return source
  return source.replace(
    new RegExp(`${prefix}(\\d+)E`, 'g'),
    (_, index: string) => unicodeSpaces[Number(index)] ?? _,
  )
}

/** Serialize literal dollars as text and TeX as TeX, including after an unrelated edit.
 * Tiptap's Markdown writer escapes inline Markdown punctuation but does not escape dollars. */
export function serializeMarkdownEditorDocument(
  editor: Editor,
  reference?: string,
  document?: JSONContent,
): string {
  const nativeMath = Boolean(editor.schema.nodes.inlineMath)
  let json = document ?? editor.getJSON()
  const children = json.content ?? []
  const penultimate = children.at(-2)
  const tail = children.at(-1)
  // StarterKit appends a cursor paragraph after a final non-paragraph block.
  if (
    nativeMath &&
    tail?.type === 'paragraph' &&
    !tail.content?.length &&
    penultimate &&
    penultimate.type !== 'paragraph' &&
    !/\r?\n[ \t]*\r?\n$/.test(reference ?? '')
  ) {
    json = { ...json, content: children.slice(0, -1) }
  }
  // Tiptap otherwise writes consecutive empty paragraphs as &nbsp;. Keep their
  // positions through table padding cleanup, then give each one a single line.
  let marker: string | undefined
  if (editor.markdown && json.content?.some(emptyParagraph)) {
    marker = spacerMarker(JSON.stringify(json), reference)
    json = {
      ...json,
      content: json.content.map((node) =>
        emptyParagraph(node) ? { ...node, content: [{ type: 'text', text: marker }] } : node,
      ),
    }
  }
  function normalize(source: string): string {
    // Tiptap emits an empty string for a document made of a single NBSP paragraph.
    if (
      !source &&
      children.length === 1 &&
      tail?.type === 'paragraph' &&
      tail.content?.length === 1
    ) {
      const only: JSONContent = tail.content[0]
      if (!only.marks?.length && only.text && /^[^\S\r\n]+$/.test(only.text)) source = only.text
    }
    let result = normalizeMarkdownEditorOutput(source, reference, nativeMath)
    if (marker) result = result.replaceAll(marker + '\n', '').replaceAll(marker, '')
    if (reference?.includes('\r')) {
      if (normalizeMarkdownSource(reference) === result) return reference
      if (!reference.replaceAll('\r\n', '').match(/[\r\n]/)) return result.replaceAll('\n', '\r\n')
    }
    return result
  }
  if (!editor.markdown) return normalize(editor.getMarkdown())
  if (!nativeMath) return normalize(serializeWithProtectedUnicodeSpaces(editor, json, reference))
  let placeholder: string | undefined
  function maskDollars(node: JSONContent): JSONContent {
    if (
      editor.schema.nodes[node.type ?? '']?.spec.code ||
      node.marks?.some((mark) => mark.type === 'code')
    )
      return node
    if (node.marks?.some((mark) => mark.type === 'markdownRawDollar')) {
      return { ...node, marks: node.marks.filter((mark) => mark.type !== 'markdownRawDollar') }
    }
    if (node.text?.includes('$')) {
      if (!placeholder) {
        placeholder = 'CCLINKLITERALDOLLAR'
        const original = JSON.stringify(json)
        while (original.includes(placeholder)) placeholder += 'X'
      }
      return { ...node, text: node.text.replaceAll('$', placeholder) }
    }
    if (!node.content) return node
    const content = node.content.map(maskDollars)
    return content.some((child, i) => child !== node.content![i]) ? { ...node, content } : node
  }
  const source = serializeWithProtectedUnicodeSpaces(editor, maskDollars(json), reference)
  return normalize(placeholder ? source.replaceAll(placeholder, '\\$') : source)
}

/** Never hydrate an editable view with a lossy conversion. Check before setContent,
 * including schema normalization; a failed parse is retried one source block at a time.
 * The save guard deliberately uses the strict parser, never this recovery path. */
export function editableMarkdownDocument(editor: Editor, source: string) {
  function checked(text: string) {
    const doc = parseMarkdownEditorDocument(editor, text)
    const node = editor.schema.nodeFromJSON(doc)
    node.check()
    const serialized = serializeMarkdownEditorDocument(editor, text, node.toJSON())
    const analysis = analyzeEditableMarkdown(text, serialized)
    return analysis.safeToSave ? doc : null
  }
  try {
    const doc = checked(source)
    if (doc) return { doc, diagnostics: [] as MarkdownDiagnostic[] }
  } catch {
    // Recover from the original buffer below, never from a partially converted document.
  }
  const content: JSONContent[] = []
  const diagnostics: MarkdownDiagnostic[] = []
  for (const block of markdownRecoveryBlocks(source)) {
    if (block.spacer) {
      content.push({ type: 'paragraph' })
      continue
    }
    let threw = false
    try {
      const parsed = checked(block.raw)
      if (parsed?.content?.length) {
        content.push(...parsed.content)
        continue
      }
    } catch {
      threw = true
    }
    content.push({
      type: 'markdownLiteralBlock',
      attrs: { kind: 'recovery' },
      content: [{ type: 'text', text: block.raw }],
    })
    diagnostics.push({
      code: threw ? 'parser-runtime-error' : 'structural-roundtrip-mismatch',
      severity: 'warning',
      startLine: block.startLine,
      endLine: block.endLine,
      message: '此处按原文编辑，保存时会重新核对内容。',
    })
  }
  const doc: JSONContent = {
    type: 'doc',
    content: content.length ? content : [{ type: 'paragraph' }],
  }
  if (!diagnostics.length)
    diagnostics.push({
      code: 'structural-roundtrip-mismatch',
      severity: 'warning',
      message: '已按段落恢复正文，保存时会重新核对内容。',
    })
  return { doc, diagnostics }
}

/**
 * Tiptap 3.25 parses a valid empty ordered item (`1.`) as a listItem without a
 * text block. ProseMirror can display that node, but it has nowhere to place a
 * cursor and Tiptap's Markdown renderer silently drops it. Repair the parser
 * output at the single hydration boundary so the item stays editable and
 * serializes back to an empty Markdown marker.
 */
export function parseMarkdownEditorDocument(editor: Editor, source: string): JSONContent {
  if (!editor.markdown) {
    throw new Error('Markdown 解析器未初始化')
  }

  const literal = editor.schema.nodes.markdownLiteralBlock ? protectMarkdownLiterals(source) : null
  const cellBreaks = maskTableCellBreaks(literal?.source ?? source)
  const input = prepareMarkdownEditorInput(
    cellBreaks.source,
    Boolean(editor.schema.nodes.inlineMath),
  )
  if (input && /^[ \t\n]+$/.test(input)) {
    return { type: 'doc', content: input.split('\n').map(() => ({ type: 'paragraph' })) }
  }
  let text = input
  let marker: string | undefined
  let pendingSpacers = 0
  // Tiptap consumes different amounts of whitespace after headings, tables
  // and paragraphs. Mark only the extra top-level lines before parsing.
  if (/^[ \t]*\n|\n[ \t]*\n(?:[ \t]*\n|$)|[^\S \t\r\n]/.test(input)) {
    const lines = input.split('\n')
    const supportsEntities = editor.extensionManager.extensions.some(
      (ext) => ext.name === 'markdownEntity',
    )
    let trailing = true
    for (const block of markdownEditorBlocks(input).reverse()) {
      if (!block.spacer) {
        trailing = false
        const start = block.startLine - 1
        const raw = lines.slice(start, block.endLine).join('\n')
        const prepared = prepareMarkdownEditorBlock(raw, supportsEntities)
        if (prepared !== raw) lines.splice(start, block.endLine - start, prepared)
        continue
      }
      marker ??= spacerMarker(input, input.includes('&') ? decodeMarkdownEntity(input) : undefined)
      lines[block.startLine - 1] = trailing ? '\n' + marker : marker + '\n'
      pendingSpacers++
    }
    text = lines.join('\n')
  }
  const parsed = restoreTableCellBreaks(
    editor.markdown.parse(text),
    cellBreaks.breaks,
    Boolean(editor.schema.nodes.cellBreak),
  )
  if (marker) {
    parsed.content = parsed.content?.map((node) => {
      if (
        node.type !== 'paragraph' ||
        node.content?.length !== 1 ||
        node.content[0].text !== marker
      )
        return node
      pendingSpacers--
      return { type: 'paragraph' }
    })
    if (pendingSpacers !== 0) throw new Error('空行未能还原')
  }
  if (literal?.blocks.length && parsed.content) {
    parsed.content = parsed.content.map((node) => {
      if (node.type !== 'codeBlock' || node.attrs?.language !== literal.language) return node
      const raw = literal.blocks[Number(node.content?.[0]?.text)]
      if (raw === undefined) throw new Error('原文片段未能还原')
      const note = /^(\[\^([^\]\n]+)\]:[ \t]*)([^\n]*)$/.exec(raw)
      if (note && editor.schema.nodes.markdownFootnote) {
        return {
          type: 'markdownFootnote',
          attrs: { prefix: note[1], label: note[2] },
          content: note[3] ? [{ type: 'text', text: note[3] }] : [],
        }
      }
      return { type: 'markdownLiteralBlock', content: [{ type: 'text', text: raw }] }
    })
  }
  const repaired = splitTableCellImages(
    liftParagraphOnlyImages(
      repairEmptyMarkdownListItems(parsed),
      Boolean(editor.schema.nodes.inlineImage),
    ),
  )
  // Editors built without the inline image node (some tests, other surfaces) keep block images.
  return editor.schema.nodes.inlineImage ? inlineParagraphImages(repaired) : repaired
}

/** Text and same-line image runs both require inline nodes inside a paragraph. */
export function inlineParagraphImages(document: JSONContent): JSONContent {
  if (!document.content) return { ...document }
  const content = document.content.map((child) => inlineParagraphImages(child))
  if (document.type !== 'paragraph') return { ...document, content }
  return {
    ...document,
    content: content.map((item) =>
      item.type === 'image' ? { ...item, type: 'inlineImage' } : item,
    ),
  }
}

const TABLE_CELL_TYPES = new Set(['tableCell', 'tableHeader'])

function isBlankText(item: JSONContent): boolean {
  return item.type === 'text' && !item.text?.trim()
}

/**
 * A table cell holds one line of Markdown, so text and an image share one paragraph after
 * parsing — invalid, because images are blocks, and any edit there (deleting the image included)
 * throws. Inside table cells the paragraph becomes its text runs and image blocks; the table
 * serializer writes them back onto one line.
 */
export function splitTableCellImages(document: JSONContent, inCell = false): JSONContent {
  const cell = TABLE_CELL_TYPES.has(document.type ?? '')
  if (!document.content) return { ...document }
  const content = document.content.flatMap((child): JSONContent[] => {
    const next = splitTableCellImages(child, cell || inCell)
    if (!(cell && next.type === 'paragraph' && next.content?.some((i) => i.type === 'image')))
      return [next]
    const blocks: JSONContent[] = []
    let run: JSONContent[] = []
    const flush = (): void => {
      while (run.length && isBlankText(run[0])) run.shift()
      while (run.length && isBlankText(run[run.length - 1])) run.pop()
      // The serializer puts one space between the blocks of a cell; edge spaces would double it.
      if (run[0]?.type === 'text') run[0] = { ...run[0], text: run[0].text?.trimStart() }
      const last = run.length - 1
      if (run[last]?.type === 'text') run[last] = { ...run[last], text: run[last].text?.trimEnd() }
      if (run.length) blocks.push({ ...next, content: run })
      run = []
    }
    for (const item of next.content ?? []) {
      if (item.type === 'image') {
        flush()
        blocks.push(item)
      } else run.push(item)
    }
    flush()
    return blocks.length ? blocks : [{ type: 'paragraph' }]
  })
  return { ...document, content }
}

/** Keep a single image as a figure. A row of images shares one paragraph, even without
 * accompanying text. A soft newline in older files still separates rows. */
export function liftParagraphOnlyImages(document: JSONContent, allowRows = false): JSONContent {
  if (!document.content) return { ...document }
  const content = document.content.flatMap((child): JSONContent[] => {
    const lifted = liftParagraphOnlyImages(child, allowRows)
    if (lifted.type !== 'paragraph' || !lifted.content?.length) return [lifted]
    const images = lifted.content.filter((item) => item.type === 'image')
    if (!images.length) return [lifted]
    // Both figure lifting and cell splitting trim whitespace at image boundaries.
    // Keep significant Unicode spaces with the inline image before either pass can drop them.
    if (allowRows && lifted.content.some((item) => item.text && /[^\S \t\r\n]/.test(item.text)))
      return [inlineParagraphImages(lifted)]
    if (!lifted.content.every((item) => item.type === 'image' || isBlankText(item))) return [lifted]
    if (!allowRows || TABLE_CELL_TYPES.has(document.type ?? '')) return images
    if (images.length === 1) return images

    const rows: JSONContent[] = []
    let line: JSONContent[] = []
    function flush() {
      const pictures = line.filter((item) => item.type === 'image')
      if (pictures.length > 1) rows.push({ ...lifted, content: line })
      else rows.push(...pictures)
      line = []
    }
    for (const item of lifted.content) {
      if (item.text?.includes('\n')) flush()
      else line.push(item)
    }
    flush()
    return rows
  })
  return { ...document, content }
}

export function repairEmptyMarkdownListItems(document: JSONContent): JSONContent {
  const content = document.content?.map(repairEmptyMarkdownListItems)

  if (document.type === 'listItem' && (!content || content.length === 0)) {
    return {
      ...document,
      content: [{ type: 'paragraph' }],
    }
  }

  return content ? { ...document, content } : { ...document }
}
