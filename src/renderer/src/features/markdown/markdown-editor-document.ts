import type { Editor, JSONContent } from '@tiptap/core'
import { protectMarkdownHtml } from './markdown-html-blocks'
import {
  prepareMarkdownEditorInput,
  normalizeMarkdownEditorOutput,
  normalizeMarkdownSource,
} from './markdown-codec'
import { maskTableCellBreaks, restoreTableCellBreaks } from './markdown-table-breaks'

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
  // StarterKit appends a cursor paragraph after a final code block or display formula.
  if (
    nativeMath &&
    tail?.type === 'paragraph' &&
    !tail.content?.length &&
    (penultimate?.type === 'displayMath' || penultimate?.type === 'codeBlock')
  ) {
    json = { ...json, content: children.slice(0, -1) }
  }
  function normalize(source: string): string {
    const result = normalizeMarkdownEditorOutput(source, reference, nativeMath)
    if (reference?.includes('\r')) {
      if (normalizeMarkdownSource(reference) === result) return reference
      if (!reference.replaceAll('\r\n', '').match(/[\r\n]/)) return result.replaceAll('\n', '\r\n')
    }
    return result
  }
  if (!editor.markdown || !nativeMath)
    return normalize(editor.markdown ? editor.markdown.serialize(json) : editor.getMarkdown())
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
  const source = editor.markdown.serialize(maskDollars(json))
  return normalize(placeholder ? source.replaceAll(placeholder, '\\$') : source)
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

  const literal = editor.schema.nodes.markdownLiteralBlock ? protectMarkdownHtml(source) : null
  const cellBreaks = maskTableCellBreaks(literal?.source ?? source)
  const parsed = restoreTableCellBreaks(
    editor.markdown.parse(
      prepareMarkdownEditorInput(cellBreaks.source, Boolean(editor.schema.nodes.inlineMath)),
    ),
    cellBreaks.breaks,
    Boolean(editor.schema.nodes.cellBreak),
  )
  if (literal?.blocks.length && parsed.content) {
    parsed.content = parsed.content.map((node) => {
      if (node.type !== 'codeBlock' || node.attrs?.language !== literal.language) return node
      const raw = literal.blocks[Number(node.content?.[0]?.text)]
      if (raw === undefined) throw new Error('HTML 原文块未能还原')
      return { type: 'markdownLiteralBlock', content: [{ type: 'text', text: raw }] }
    })
  }
  const repaired = splitTableCellImages(
    liftParagraphOnlyImages(repairEmptyMarkdownListItems(parsed)),
  )
  // Editors built without the inline image node (some tests, other surfaces) keep block images.
  return editor.schema.nodes.inlineImage ? inlineParagraphImages(repaired) : repaired
}

/**
 * After image-only paragraphs became image blocks and table cells were split, an image still
 * inside a paragraph shares its line with text. A block image there is invalid content and
 * breaks every edit of that paragraph, so it becomes the inline image node, which writes the same
 * Markdown back.
 */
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

/**
 * Images are block nodes, but an image alone in a table cell (or alone on its line) is parsed
 * into a paragraph. That paragraph is invalid content, so any later change to the image, such as
 * a width, throws. A paragraph that holds nothing but images becomes those image blocks; mixed
 * text-and-image paragraphs are left as parsed.
 */
export function liftParagraphOnlyImages(document: JSONContent): JSONContent {
  if (!document.content) return { ...document }
  const content = document.content.flatMap((child): JSONContent[] => {
    const lifted = liftParagraphOnlyImages(child)
    if (lifted.type !== 'paragraph' || !lifted.content?.length) return [lifted]
    const images = lifted.content.filter((item) => item.type === 'image')
    const onlyImages =
      images.length > 0 &&
      lifted.content.every(
        (item) => item.type === 'image' || (item.type === 'text' && !item.text?.trim()),
      )
    return onlyImages ? images : [lifted]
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
