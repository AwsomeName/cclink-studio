import { Extension, type Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Fragment } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import type { MarkdownEditorAction } from '../context-actions/editor-context-surface'
import {
  clearSelectedMarkdownTableCells,
  duplicateSelectedMarkdownTableRow,
  markdownTableTarget,
  moveMarkdownTableCaretVertically,
  moveSelectedMarkdownTableColumn,
  moveSelectedMarkdownTableRow,
  setMarkdownTableColumnAlign,
  type MarkdownTableTarget,
} from './markdown-table-ops'
import { splitAfterSelectedImage } from './markdown-image-flow'
import { useSettingsStore } from '../../stores/settings-store'

interface MarkdownKeyboardShortcutOptions {
  openLinkEditor: (editor: Editor) => boolean
  tabSize: number
}

export function applyMarkdownLink(editor: Editor, href: string): boolean {
  const chain = editor.chain().focus().extendMarkRange('link')
  return href.trim() ? chain.setLink({ href: href.trim() }).run() : chain.unsetLink().run()
}

export function adjustMarkdownListIndent(editor: Editor, direction: 'indent' | 'outdent'): boolean {
  const itemType = findMarkdownListItemType(editor)
  if (!itemType) return false
  return direction === 'indent'
    ? editor.commands.sinkListItem(itemType)
    : editor.commands.liftListItem(itemType)
}

export function handleMarkdownTabKey(
  editor: Editor,
  direction: 'indent' | 'outdent',
  tabSize = 2,
): boolean {
  // Code blocks already implement Markdown-safe indentation in their own
  // keymap. Returning false lets that keymap receive the untouched event.
  if (editor.isActive('codeBlock')) return false
  if (editor.isActive('table')) return handleMarkdownTableTab(editor, direction)

  const itemType = findMarkdownListItemType(editor)
  if (itemType) {
    // A boundary list item cannot always move, but Tab still belongs to the
    // editor so focus must not escape when the structural command returns false.
    adjustMarkdownListIndent(editor, direction)
    return true
  }

  return adjustMarkdownTextBlockIndent(editor, direction, tabSize)
}

const TASK_INPUT_MARKER = /^(?:\[\s*([xX]?)\]|【\s*([xX]?)\s*】)$/

export function applyMarkdownTaskInputShortcut(editor: Editor): boolean {
  const { selection } = editor.state
  const { $from } = selection
  if (
    !selection.empty ||
    $from.parent.type.name !== 'paragraph' ||
    $from.parentOffset !== $from.parent.content.size
  ) {
    return false
  }

  const match = TASK_INPUT_MARKER.exec($from.parent.textContent)
  if (!match) return false
  const checked = Boolean(match[1] || match[2])
  if ($from.depth > 1) {
    const { tr, schema } = editor.state
    const item = $from.node(-1)
    const list = $from.node(-2)
    if (
      item.type !== schema.nodes.listItem ||
      $from.index(-1) !== 0 ||
      (list.type !== schema.nodes.bulletList && list.type !== schema.nodes.orderedList)
    )
      return false
    const start = $from.before($from.depth - 2)
    const index = $from.index(-2)
    const before = Fragment.fromArray(list.content.content.slice(0, index))
    const after = Fragment.fromArray(list.content.content.slice(index + 1))
    const paragraph = $from.parent.copy(Fragment.empty)
    const task = schema.nodes.taskItem.createChecked(
      { checked },
      Fragment.from(paragraph).append(Fragment.fromArray(item.content.content.slice(1))),
    )
    const replacement = []
    if (before.size) replacement.push(list.copy(before))
    const cursor = start + (replacement[0]?.nodeSize ?? 0) + 3
    replacement.push(schema.nodes.taskList.createChecked(null, task))
    if (after.size) {
      const attrs =
        list.type === schema.nodes.orderedList
          ? { ...list.attrs, start: list.attrs.start + index + 1 }
          : list.attrs
      replacement.push(list.type.create(attrs, after))
    }
    tr.replaceWith(start, start + list.nodeSize, replacement)
    editor.view.dispatch(closeHistory(tr).setSelection(TextSelection.create(tr.doc, cursor)))
    return true
  }
  return editor
    .chain()
    .deleteRange({ from: $from.start(), to: $from.end() })
    .toggleTaskList()
    .updateAttributes('taskItem', { checked })
    .run()
}

function adjustMarkdownTextBlockIndent(
  editor: Editor,
  direction: 'indent' | 'outdent',
  requestedTabSize: number,
): boolean {
  const tabSize = Math.min(16, Math.max(1, Math.trunc(requestedTabSize) || 2))

  return editor.commands.command(({ state, tr, dispatch }) => {
    const { from, to, empty } = state.selection
    const targets: Array<{ start: number; leadingSpaces: number }> = []
    let containsSelectedTextBlock = false

    state.doc.descendants((node, position) => {
      if (!node.isTextblock) return true

      const start = position + 1
      const end = start + node.content.size
      const selected = empty ? from >= start && from <= end : from <= end && to >= start
      if (selected) {
        containsSelectedTextBlock = true
        // Heading marker spacing is normalized by Markdown parsers, so writing
        // spaces into a heading would appear to work and then disappear on reopen.
        if (node.type.name !== 'paragraph') return false
        const leadingSpaces = node
          .textBetween(0, node.content.size, '\n', '\n')
          .match(/^ */)?.[0].length
        targets.push({ start, leadingSpaces: leadingSpaces ?? 0 })
      }
      return false
    })

    if (targets.length === 0) return containsSelectedTextBlock
    if (!dispatch) return true

    for (const target of targets.sort((left, right) => right.start - left.start)) {
      if (direction === 'indent') {
        tr.insertText(' '.repeat(tabSize), target.start)
        continue
      }

      const spacesToRemove = Math.min(target.leadingSpaces, tabSize)
      if (spacesToRemove > 0) tr.delete(target.start, target.start + spacesToRemove)
    }
    return true
  })
}

/** Where the selection sits in a Markdown table, or null outside one. */
export function markdownTableContext(editor: Editor): MarkdownTableTarget | null {
  return markdownTableTarget(editor.state)
}

/**
 * Backspace/Delete on whole selected body rows deletes those rows, and on whole selected columns
 * deletes those columns; prosemirror-tables would only clear their cells. A range of cells is
 * only cleared, as in Feishu.
 */
export function deleteSelectedMarkdownTableRows(editor: Editor): boolean {
  const { selection } = editor.state
  if (!(selection instanceof CellSelection)) return false
  const target = markdownTableTarget(editor.state)
  if (target?.scope === 'row' && !target.headerRow) return editor.chain().focus().deleteRow().run()
  if (target?.scope === 'column') return editor.chain().focus().deleteColumn().run()
  return false
}

/**
 * Option+Enter in a table cell starts a new line inside the cell, written as `<br>`. A plain hard
 * break there would be flattened into a space when the one-line table row is written.
 */
export function insertMarkdownTableCellBreak(editor: Editor): boolean {
  if (!editor.schema.nodes.cellBreak || !markdownTableContext(editor)) return false
  return editor.chain().focus().insertContent({ type: 'cellBreak' }).run()
}

function handleMarkdownTableTab(editor: Editor, direction: 'indent' | 'outdent'): boolean {
  if (direction === 'outdent') {
    // Keep focus in the first cell even when there is no previous cell.
    editor.commands.goToPreviousCell()
    return true
  }

  if (editor.commands.goToNextCell()) return true
  if (editor.can().addRowAfter()) {
    editor.chain().addRowAfter().goToNextCell().run()
  }
  // Keep focus in the table when it cannot grow further.
  return true
}

function findMarkdownListItemType(editor: Editor): 'listItem' | 'taskItem' | null {
  const { $from } = editor.state.selection
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name
    if (name === 'listItem' || name === 'taskItem') return name
  }
  return null
}

export function toggleMarkdownBlockquote(editor: Editor): boolean {
  const domPosition = getDomBlockquoteSelectionPosition(editor)
  if (!editor.isActive('blockquote') && domPosition === null) {
    return editor.commands.setBlockquote()
  }
  const chain = editor.chain().focus()
  if (!editor.isActive('blockquote') && domPosition !== null) {
    chain.setTextSelection(domPosition)
  }
  return chain.unsetBlockquote().run()
}

/**
 * The text a timestamp shortcut inserts, on the same wall clock as the status bar: the Studio
 * time zone setting (`system` = the OS time zone).
 */
export function formatInsertedTimestamp(
  date: Date,
  action: 'insert-time' | 'insert-date-time',
  timeZone: string,
): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone === 'system' ? undefined : timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value]),
  )
  const time = `${parts.hour}:${parts.minute}`
  return action === 'insert-time'
    ? time
    : `${parts.year}-${parts.month}-${parts.day} ${time}:${parts.second}`
}

export function runMarkdownEditorAction(
  editor: Editor,
  action: MarkdownEditorAction,
  openLinkEditor: (editor: Editor) => boolean,
): boolean {
  if (!editor.isEditable) return false
  switch (action) {
    case 'insert-date-time':
    case 'insert-time': {
      const text = formatInsertedTimestamp(
        new Date(),
        action,
        useSettingsStore.getState().settings.clockTimeZone,
      )
      const inserted = editor
        .chain()
        .focus()
        .command(({ tr }) => {
          // Keep a timestamp insertion separate from preceding typing or document hydration.
          closeHistory(tr)
          return true
        })
        .insertContent({ type: 'text', text })
        .run()
      if (inserted) {
        // A separate transaction also separates subsequent typing from this insertion.
        editor.commands.command(({ tr }) => {
          closeHistory(tr)
          return true
        })
      }
      return inserted
    }
    case 'undo':
      return editor.chain().focus().undo().run()
    case 'redo':
      return editor.chain().focus().redo().run()
    case 'bold':
      return editor.chain().focus().toggleBold().run()
    case 'italic':
      return editor.chain().focus().toggleItalic().run()
    case 'strike':
      return editor.chain().focus().toggleStrike().run()
    case 'inline-code':
      return editor.chain().focus().toggleCode().run()
    case 'bullet-list':
      return editor.chain().focus().toggleBulletList().run()
    case 'ordered-list':
      return editor.chain().focus().toggleOrderedList().run()
    case 'task-list':
      return editor.chain().focus().toggleTaskList().run()
    case 'blockquote':
      return toggleMarkdownBlockquote(editor)
    case 'code-block':
      return editor.chain().focus().toggleCodeBlock().run()
    case 'hard-break':
      return editor.chain().focus().setHardBreak().run()
    case 'link':
      return openLinkEditor(editor)
    case 'paragraph':
      return editor.chain().focus().setParagraph().run()
    case 'table-add-row-before':
      return editor.chain().focus().addRowBefore().run()
    case 'table-add-row-after':
      return editor.chain().focus().addRowAfter().run()
    case 'table-delete-row':
      // GFM tables need their header row; only the whole table can go with it.
      if (markdownTableContext(editor)?.headerRow !== false) return false
      return editor.chain().focus().deleteRow().run()
    case 'table-delete-column':
      return editor.chain().focus().deleteColumn().run()
    case 'table-delete':
      return editor.chain().focus().deleteTable().run()
    case 'table-add-column-before':
      return editor.chain().focus().addColumnBefore().run()
    case 'table-add-column-after':
      return editor.chain().focus().addColumnAfter().run()
    case 'table-align-left':
      return setMarkdownTableColumnAlign(editor, 'left')
    case 'table-align-center':
      return setMarkdownTableColumnAlign(editor, 'center')
    case 'table-align-right':
      return setMarkdownTableColumnAlign(editor, 'right')
    case 'table-duplicate-row':
      return duplicateSelectedMarkdownTableRow(editor)
    case 'table-move-row-up':
      return moveSelectedMarkdownTableRow(editor, -1)
    case 'table-move-row-down':
      return moveSelectedMarkdownTableRow(editor, 1)
    case 'table-move-column-left':
      return moveSelectedMarkdownTableColumn(editor, -1)
    case 'table-move-column-right':
      return moveSelectedMarkdownTableColumn(editor, 1)
    case 'table-clear-cells':
      return clearSelectedMarkdownTableCells(editor)
    case 'indent-list':
      return adjustMarkdownListIndent(editor, 'indent')
    case 'outdent-list':
      return adjustMarkdownListIndent(editor, 'outdent')
    default: {
      const match = /^heading-([1-6])$/.exec(action)
      if (!match) return false
      return editor
        .chain()
        .focus()
        .toggleHeading({ level: Number(match[1]) as 1 | 2 | 3 | 4 | 5 | 6 })
        .run()
    }
  }
}

/**
 * Tiptap extensions ship their own fixed Mod shortcuts. The window-level router owns all
 * configurable application chords, so a migrated legacy chord reaching ProseMirror means the
 * user removed or changed that binding and the old built-in behavior must be suppressed.
 */
export const MarkdownMigratedShortcutBoundary = Extension.create({
  name: 'markdownMigratedShortcutBoundary',
  priority: 10_000,
  addKeyboardShortcuts() {
    const block = (): boolean => true
    return {
      'Mod-z': block,
      'Mod-Shift-z': block,
      'Mod-y': block,
      'Mod-b': block,
      'Mod-i': block,
      'Mod-Shift-s': block,
      'Mod-Shift-x': block,
      'Mod-e': block,
      'Mod-Shift-7': block,
      'Mod-Shift-8': block,
      'Mod-Shift-9': block,
      'Mod-Shift-b': block,
      'Mod-Alt-c': block,
      'Mod-Enter': block,
      'Mod-k': block,
      'Mod-Alt-0': block,
      'Mod-Alt-1': block,
      'Mod-Alt-2': block,
      'Mod-Alt-3': block,
      'Mod-Alt-4': block,
      'Mod-Alt-5': block,
      'Mod-Alt-6': block,
      'Mod-]': block,
      'Mod-[': block,
    }
  },
})

function getDomBlockquoteSelectionPosition(editor: Editor): number | null {
  if (typeof window === 'undefined') return null
  const selection = window.getSelection()
  const anchor = selection?.anchorNode
  if (!anchor) return null
  const element = anchor instanceof Element ? anchor : anchor.parentElement
  if (!element?.closest('blockquote')) return null
  try {
    return editor.view.posAtDOM(anchor, selection?.anchorOffset ?? 0)
  } catch {
    return null
  }
}

export const MarkdownKeyboardShortcuts = Extension.create<MarkdownKeyboardShortcutOptions>({
  name: 'markdownKeyboardShortcuts',
  priority: 1_000,

  addOptions() {
    return {
      openLinkEditor: () => false,
      tabSize: 2,
    }
  },

  addKeyboardShortcuts() {
    return {
      Space: () => applyMarkdownTaskInputShortcut(this.editor),
      Tab: () => handleMarkdownTabKey(this.editor, 'indent', this.options.tabSize),
      'Shift-Tab': () => handleMarkdownTabKey(this.editor, 'outdent', this.options.tabSize),
      // Like Excel: Option+Enter starts a new line inside the cell (Enter/Shift+Enter move cells).
      'Alt-Enter': () => insertMarkdownTableCellBreak(this.editor),
      Backspace: () => deleteSelectedMarkdownTableRows(this.editor),
      Delete: () => deleteSelectedMarkdownTableRows(this.editor),
      Enter: () =>
        moveMarkdownTableCaretVertically(this.editor, 1) || splitAfterSelectedImage(this.editor),
      'Shift-Enter': () => moveMarkdownTableCaretVertically(this.editor, -1),
      'Alt-ArrowUp': () => moveSelectedMarkdownTableRow(this.editor, -1),
      'Alt-ArrowDown': () => moveSelectedMarkdownTableRow(this.editor, 1),
    }
  },
})
