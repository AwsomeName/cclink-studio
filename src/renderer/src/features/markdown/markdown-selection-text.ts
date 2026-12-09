import type { Node, Slice } from '@tiptap/pm/model'
import { formatMarkdownImageReference } from './markdown-image-source'
import { markdownImageLeafText } from './markdown-image-clipboard'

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
