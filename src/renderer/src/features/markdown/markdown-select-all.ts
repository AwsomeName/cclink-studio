import { AllSelection, Selection, TextSelection, type EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

// A keydown can precede Chromium's selectionchange after a click or drag.
// Reconcile only text ranges inside this editor. Leave node and cell selections
// and the document-wide DOM range to ProseMirror.
export function syncMarkdownTextSelection(view: EditorView): void {
  if (!view.hasFocus()) return
  const range = view.dom.ownerDocument.getSelection()
  if (
    !range?.anchorNode ||
    !range.focusNode ||
    !view.dom.contains(range.anchorNode) ||
    !view.dom.contains(range.focusNode)
  )
    return
  const { state } = view
  if (
    !range.isCollapsed &&
    !(state.selection instanceof TextSelection) &&
    !(state.selection instanceof AllSelection)
  )
    return
  const anchor = view.posAtDOM(range.anchorNode, range.anchorOffset)
  const head = view.posAtDOM(range.focusNode, range.focusOffset)
  if (anchor === state.selection.anchor && head === state.selection.head) return
  const $anchor = state.doc.resolve(anchor)
  const $head = state.doc.resolve(head)
  if (!$anchor.parent.inlineContent || !$head.parent.inlineContent) return
  view.dispatch(
    state.tr.setSelection(new TextSelection($anchor, $head)).setMeta('addToHistory', false),
  )
}

const lists = new Set(['orderedList', 'bulletList', 'taskList'])

/**
 * A text selection spanning a list is still anchored inside one of its items.
 * Use the shared ancestor of both ends so an already selected nested list can
 * go directly to the document without growing through all ancestor lists.
 * null means a first press on an empty paragraph, not a request for the document.
 */
export function nextMarkdownSelection(
  { doc, selection }: EditorState,
  emptyAcknowledged = false,
): Selection | null {
  if (selection instanceof AllSelection) return selection
  if (!(selection instanceof TextSelection)) return new AllSelection(doc)
  const { $from, $to, from, to } = selection
  const depth = $from.sharedDepth(to)
  for (let i = depth; i > 0; i--) {
    const type = $from.node(i).type.name
    if (type === 'table' || type === 'codeBlock') return new AllSelection(doc)
  }

  if ($from.sameParent($to)) {
    const type = $from.parent.type.name
    if (type !== 'paragraph' && type !== 'heading') return new AllSelection(doc)
    const start = $from.start()
    const end = $from.end()
    if (start === end && !emptyAcknowledged) return null
    if (start !== from || end !== to) return TextSelection.create(doc, start, end)
  }

  for (let i = depth; i > 0; i--) {
    if (!lists.has($from.node(i).type.name)) continue
    const first = Selection.findFrom(doc.resolve($from.start(i)), 1, true)
    const last = Selection.findFrom(doc.resolve($from.end(i)), -1, true)
    if (
      first &&
      last &&
      first.from <= from &&
      last.to >= to &&
      (first.from < from || last.to > to)
    ) {
      return TextSelection.create(doc, first.from, last.to)
    }
    // Skip equal steps, including lists with a single text block.
    break
  }
  return new AllSelection(doc)
}
