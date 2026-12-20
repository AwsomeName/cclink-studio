import type { Editor, EditorEvents } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import type { Node as PMNode } from '@tiptap/pm/model'
import {
  NodeSelection,
  TextSelection,
  type EditorState,
  type Selection,
  type Transaction,
} from '@tiptap/pm/state'
import { canSplit } from '@tiptap/pm/transform'
import { resolveMarkdownImageSource } from './markdown-image-source'

const IMAGE_INSERTION = 'markdownImageInsertion'

/** Follow the paste through document edits, not the user's subsequent cursor movements. */
export function trackMarkdownImageInsertion(editor: Editor) {
  let anchor: Selection | null = editor.state.selection
  const map = (tr: Transaction) => {
    if (!anchor || !tr.docChanged) return
    const inserted = tr.getMeta(IMAGE_INSERTION) as { at: Selection; next: Selection } | undefined
    // Multiple files or consecutive paste events at the same anchor stay in input order.
    if (inserted && anchor.eq(inserted.at)) {
      anchor = inserted.next
      return
    }
    if (tr.getMeta('preventUpdate')) {
      anchor = null
      return
    }
    if (anchor.empty) {
      // Typing at the pending position belongs after the image.
      const { pos, deletedAcross } = tr.mapping.mapResult(anchor.from, -1)
      anchor =
        !deletedAcross && tr.doc.resolve(pos).parent.inlineContent
          ? TextSelection.create(tr.doc, pos)
          : null
    } else {
      const mapped = anchor.map(tr.doc, tr.mapping)
      // Never overwrite new content in a range that was edited during the import.
      anchor = anchor.content().eq(mapped.content()) ? mapped : null
    }
  }
  const update = ({ transaction, appendedTransactions }: EditorEvents['transaction']) => {
    map(transaction)
    appendedTransactions.forEach(map)
  }
  editor.on('transaction', update)
  return {
    insert: (path: string, relativePath: string) =>
      !!anchor &&
      anchor.$from.doc === editor.state.doc &&
      insertMarkdownImage(editor, path, relativePath, anchor),
    dispose: () => editor.off('transaction', update),
  }
}

/** A clicked picture is an insertion anchor, never a range to overwrite on the next paste. */
export function insertMarkdownImage(
  editor: Editor,
  path: string,
  relativePath: string,
  selection = editor.state.selection,
): boolean {
  const { schema, selection: live, tr } = editor.state
  const finish = (transaction: Transaction) => {
    transaction.setMeta(IMAGE_INSERTION, { at: selection, next: transaction.selection })
    if (!live.eq(selection)) {
      transaction.setSelection(live.map(transaction.doc, transaction.mapping))
    } else transaction.scrollIntoView()
    return true
  }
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
    $from.parent.type.spec.tableRole ||
    ($from.depth > 0 && $from.node(-1).type.spec.tableRole) ||
    !$from.sameParent($to) ||
    ($from.parent.type !== schema.nodes.paragraph && selected?.type !== schema.nodes.image)
  ) {
    return editor
      .chain()
      .command(({ tr }) => {
        tr.setSelection(selection)
        return true
      })
      .insertContent({ type: 'image', attrs })
      .command(({ tr }) => finish(tr))
      .run()
  }

  tr.setSelection(selection)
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
  finish(tr)
  editor.view.dispatch(tr)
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

/** Positions are relative to one immutable document, not file names (which can repeat). */
function bodyImage(doc: PMNode, pos: number) {
  if (pos < 0 || pos >= doc.content.size) return null
  const at = doc.resolve(pos)
  const node = at.nodeAfter
  if (!node || !['image', 'inlineImage'].includes(node.type.name)) return null
  if (node.isInline && at.parent.type.name !== 'paragraph') return null
  for (let depth = at.depth; depth > 0; depth--) {
    if (at.node(depth).type.spec.tableRole) return null
  }
  return { at, node }
}

/** Move one existing reference, changing only the two affected locations in one undo step. */
export function moveMarkdownImage(
  state: EditorState,
  from: number,
  target: number,
  after: boolean,
): Transaction | null {
  const { doc, schema } = state
  const source = bodyImage(doc, from)
  const dest = bodyImage(doc, target)
  const inline = schema.nodes.inlineImage
  if (!source || !dest || !inline || from === target) return null
  const { at, node } = source
  const tr = closeHistory(state.tr)
  const siblings = at.parent.children
  const sameRow = at.sameParent(dest.at)
  const onlyPictures =
    node.isInline &&
    siblings.every((n) => n.type === inline || (n.isText && /^[ \t]+$/.test(n.text ?? '')))
  const slots = onlyPictures ? siblings.flatMap((n, i) => (n.type === inline ? [i] : [])) : []
  if (onlyPictures && sameRow) {
    // Keep the source separators in their original slots, including for a no-op drop.
    const index = slots.indexOf(at.index())
    const to = slots.indexOf(dest.at.index())
    const insert = to + Number(after) - Number(index < to)
    if (insert === index) return null
    const order = slots.map((i) => siblings[i])
    order.splice(index, 1)
    order.splice(insert, 0, node)
    const content = [...siblings]
    slots.forEach((i, j) => {
      content[i] = order[j]
    })
    const position = at.posAtIndex(slots[insert])
    tr.replaceWith(at.start(), at.end(), content)
    if (tr.doc.eq(doc)) return null
    return tr.setSelection(NodeSelection.create(tr.doc, position)).scrollIntoView()
  }
  // After moving one image out of a pair, restore the same standalone figure that
  // hydration would create. A lone inline picture must not leave an empty row behind.
  const single = slots.length === 2 ? siblings[slots[0] === at.index() ? slots[1] : slots[0]] : null
  if (
    single &&
    at.node(-1).canReplaceWith(at.index(-1), at.index(-1) + 1, schema.nodes.image, single.marks)
  ) {
    tr.replaceWith(
      at.before(),
      at.after(),
      schema.nodes.image.create(single.attrs, null, single.marks),
    )
  } else {
    let start = from
    let end = from + node.nodeSize
    if (onlyPictures) {
      const next = siblings[at.index() + 1]
      const prev = siblings[at.index() - 1]
      if (slots.length === 1) {
        start = at.before()
        end = at.after()
      } else if (next?.isText) end += next.nodeSize
      else if (prev?.isText) start -= prev.nodeSize
    }
    const before = doc.resolve(start)
    if (!before.parent.canReplace(before.index(), doc.resolve(end).index())) return null
    tr.delete(start, end)
  }
  const mapped = tr.mapping.map(target)
  const moved = inline.create(node.attrs, null, node.marks)
  let position = mapped
  if (dest.node.isInline) {
    if (after) position += dest.node.nodeSize
    tr.insert(position, moved)
  } else {
    const other = inline.create(dest.node.attrs, null, dest.node.marks)
    const row = schema.nodes.paragraph.createChecked(null, after ? [other, moved] : [moved, other])
    tr.replaceWith(mapped, mapped + dest.node.nodeSize, row)
    position += after ? 2 : 1
  }
  if (tr.doc.eq(doc)) return null
  return tr.setSelection(NodeSelection.create(tr.doc, position)).scrollIntoView()
}
