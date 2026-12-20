import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { canSplit } from '@tiptap/pm/transform'
import { resolveMarkdownImageSource } from './markdown-image-source'

/** A clicked picture is an insertion anchor, never a range to overwrite on the next paste. */
export function insertMarkdownImage(editor: Editor, path: string, relativePath: string): boolean {
  const { schema, selection, tr } = editor.state
  const { $from, $to } = selection
  const attrs = {
    src: resolveMarkdownImageSource(path),
    markdownSrc: relativePath,
    alt: path.split('/').pop() ?? 'image',
  }
  const inline = schema.nodes.inlineImage
  const selected = selection instanceof NodeSelection ? selection.node : null
  if (
    !inline ||
    editor.isActive('table') ||
    !$from.sameParent($to) ||
    ($from.parent.type !== schema.nodes.paragraph && selected?.type !== schema.nodes.image)
  ) {
    return editor.chain().focus().insertContent({ type: 'image', attrs }).run()
  }

  const image = inline.create(attrs)
  if (selected?.type === schema.nodes.image) {
    // A previously saved, standalone figure becomes a row only on explicit insertion.
    const first = inline.create(selected.attrs, null, selected.marks)
    const row = schema.nodes.paragraph.create(null, [first, image])
    tr.replaceWith(selection.from, selection.to, row)
    tr.setSelection(TextSelection.create(tr.doc, selection.from + 1 + row.content.size))
  } else {
    if (selected?.type === inline) tr.setSelection(TextSelection.create(tr.doc, selection.to))
    tr.replaceSelectionWith(image, false)
  }
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

/** Enter after clicking an image must not let the default split command delete the selection. */
export function splitAfterSelectedImage(editor: Editor): boolean {
  const { selection, schema, tr } = editor.state
  if (!(selection instanceof NodeSelection) || editor.isActive('table')) return false
  const { node, to } = selection
  if (node.type === schema.nodes.inlineImage) {
    if (!canSplit(tr.doc, to)) return false
    tr.split(to)
  } else if (node.type === schema.nodes.image) {
    const end = selection.$to
    if (!end.parent.canReplaceWith(end.index(), end.index(), schema.nodes.paragraph)) return false
    tr.insert(to, schema.nodes.paragraph.create())
  } else return false
  const start = node.isInline ? to + 2 : to + 1
  editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start)).scrollIntoView())
  return true
}
