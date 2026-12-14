import type { Editor, JSONContent } from '@tiptap/core'
import type { Node, Slice } from '@tiptap/pm/model'
import { inspectMarkdownRoundTrip, renderedBlockKey } from './markdown-codec'
import { serializeMarkdownEditorDocument } from './markdown-editor-document'
import { formatMarkdownImageReference } from './markdown-image-source'
import { markdownImageLeafText } from './markdown-image-clipboard'
import { formatMarkdownLinkHref } from './markdown-link'

export function markdownLeafText(node: Node): string {
  return node.type.spec.leafText?.(node) ?? markdownImageLeafText(node)
}

/** A whole diagram copies as a Markdown fence. A partial code selection copies its text. */
export function markdownSelectionText(
  slice: Slice,
  separator = '\n',
  leafText = markdownLeafText,
): string {
  let text = ''
  let firstBlock = true
  slice.content.descendants((node, pos) => {
    const leaf = node.isLeaf && !node.isText ? leafText(node) : ''
    if (node.isTextblock || (node.isBlock && leaf)) {
      if (!firstBlock) text += separator
      firstBlock = false
    }
    if (
      node.type.name === 'codeBlock' &&
      node.attrs.language?.toLowerCase() === 'mermaid' &&
      pos >= slice.openStart &&
      pos + node.nodeSize <= slice.content.size - slice.openEnd
    ) {
      const body = node.textContent
      const longest = (body.match(/^ {0,3}`+/gm) ?? []).reduce(
        (n, run) => Math.max(n, run.trim().length),
        2,
      )
      const fence = '`'.repeat(longest + 1)
      text += fence + node.attrs.language + '\n' + body + '\n' + fence
      return false
    }
    text += node.text ?? leaf
  })
  return text
}

/** The text-only menu clipboard must carry enough syntax to recreate mixed images. */
export function markdownMenuClipboardText(slice: Slice): string {
  return markdownSelectionText(slice, '\n\n', (node) =>
    node.type.name === 'image' || node.type.name === 'inlineImage'
      ? formatMarkdownImageReference(node.attrs)
      : markdownLeafText(node),
  )
}

/**
 * Extract Markdown for "记到主页…": what reads as plain text in the diary must still read as plain
 * text in the plan, so the selection is serialized and only redundant escapes are dropped.
 */
export function selectionRecordMarkdown(editor: Editor): string {
  const { selection } = editor.state
  if (selection.empty) return ''
  const slice = selection.content()
  if (!editor.markdown) return markdownSelectionText(slice)

  if (selection.$from.sameParent(selection.$to) && selection.$from.parent.isTextblock) {
    const parent = selection.$from.parent
    if (parent.type.name === 'codeBlock') {
      return markdownSelectionText(slice)
    }
    const inlineFragment = parent.slice(
      selection.$from.parentOffset,
      selection.$to.parentOffset,
    ).content
    const serialized = trySerializeSelectionDoc(editor, {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: inlineFragment.toJSON() as JSONContent[],
        },
      ],
    })
    const text = markdownSelectionText(slice)
    return serialized === null || readsTheSame(serialized, text) ? text : serialized
  }

  const rawContent = slice.content.toJSON() as JSONContent[] | null
  if (!rawContent || rawContent.length === 0) {
    return markdownSelectionText(slice)
  }

  const normalizedBlocks = normalizeTopLevelSelectionBlocks(rawContent)
  const serialized = trySerializeSelectionDoc(editor, {
    type: 'doc',
    content: normalizedBlocks,
  })
  if (serialized !== null) return serialized
  return markdownSelectionText(slice)
}

function normalizeTopLevelSelectionBlocks(blocks: JSONContent[]): JSONContent[] {
  if (blocks.every((block) => block.type === 'tableRow')) {
    return [{ type: 'table', content: blocks }]
  }
  if (
    blocks.length === 1 &&
    (blocks[0].type === 'tableCell' || blocks[0].type === 'tableHeader') &&
    blocks[0].content?.length
  ) {
    return blocks[0].content
  }
  return blocks
}

function trySerializeSelectionDoc(editor: Editor, docJson: JSONContent): string | null {
  try {
    const serialized = stripRedundantEscapes(
      serializeMarkdownEditorDocument(editor, undefined, wrapJsonLinkHrefs(docJson)),
    )
    return serialized.trim() ? serialized : null
  } catch {
    return null
  }
}

/** The serializer escapes every `_`, `[`, `&` …; undo that when nothing reads differently. */
function stripRedundantEscapes(source: string): string {
  const plain = source
    .replace(/\\(\\|[_*[\]~`$#+\-.)])/g, (pair, char: string) => (char === '\\' ? pair : char))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
  return readsTheSame(source, plain) ? plain : source
}

function readsTheSame(left: string, right: string): boolean {
  return (
    left === right ||
    (renderedBlockKey(left) === renderedBlockKey(right) &&
      inspectMarkdownRoundTrip(left, right).equivalent)
  )
}

function wrapJsonLinkHrefs(node: JSONContent): JSONContent {
  let nextMarks = node.marks
  if (node.marks?.some((mark) => mark.type === 'link')) {
    nextMarks = node.marks.map((mark) => {
      if (mark.type !== 'link' || typeof mark.attrs?.href !== 'string') return mark
      const formatted = formatMarkdownLinkHref(mark.attrs.href)
      if (formatted === mark.attrs.href) return mark
      return {
        ...mark,
        attrs: {
          ...mark.attrs,
          href: formatted,
        },
      }
    })
  }
  const nextContent = node.content?.map(wrapJsonLinkHrefs)
  if (nextMarks === node.marks && nextContent === node.content) return node
  return {
    ...node,
    ...(nextMarks ? { marks: nextMarks } : {}),
    ...(nextContent ? { content: nextContent } : {}),
  }
}
