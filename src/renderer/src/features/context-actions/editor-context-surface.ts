import { useTabStore } from '../../stores/tab-store'
import { isElementShown } from '../markdown/markdown-navigation'
import type { ContextTarget } from './context-target'

export type MarkdownEditorAction =
  | 'undo'
  | 'redo'
  | 'bold'
  | 'italic'
  | 'strike'
  | 'inline-code'
  | 'bullet-list'
  | 'ordered-list'
  | 'task-list'
  | 'blockquote'
  | 'code-block'
  | 'hard-break'
  | 'link'
  | 'paragraph'
  | 'heading-1'
  | 'heading-2'
  | 'heading-3'
  | 'heading-4'
  | 'heading-5'
  | 'heading-6'
  | 'indent-list'
  | 'outdent-list'
  | 'insert-date-time'
  | 'insert-time'
  | 'table-add-row-before'
  | 'table-add-row-after'
  | 'table-delete-row'
  | 'table-delete-column'
  | 'table-delete'
  | 'table-add-column-before'
  | 'table-add-column-after'
  | 'table-align-left'
  | 'table-align-center'
  | 'table-align-right'
  | 'table-duplicate-row'
  | 'table-move-row-up'
  | 'table-move-row-down'
  | 'table-move-column-left'
  | 'table-move-column-right'
  | 'table-clear-cells'

/** The single command behind 发送到会话: context menu, selection bar, ⌘L and the palette. */
export const SEND_SELECTION_COMMAND_ID = 'markdown.sendSelectionToConversation'

/** What the editor would pass to the context menu for its current selection. */
export type EditorSelectionTarget = Extract<ContextTarget, { kind: 'editor' }>

export interface EditorSelectionViewportRect {
  left: number
  top: number
  bottom: number
}

export interface EditorContextSurface {
  isFocused?: () => boolean
  /** A selection handled by the workbench fallback menu, e.g. a remote read-only editor. */
  ownsSelection?: (origin: Element) => boolean
  focus?: () => void
  /** The current selection as a context target (⌘L and the command palette use it). */
  getSelectionTarget?: () => EditorSelectionTarget | null
  /** Viewport coordinates of the active selection for anchoring selection-local popovers. */
  getSelectionRect?: () => EditorSelectionViewportRect | null
  /** Markdown-preserving slice text for multi-block selections (lists, headings, code fences). */
  getSelectionRecordMarkdown?: () => string
  getSelectionText: () => string
  cut: () => void | Promise<void>
  copy: () => void | Promise<void>
  paste: () => void | Promise<void>
  selectAll: () => void
  moveFind?: (direction: 1 | -1) => void
  openFind: (query?: string) => void
  closeFind: () => void
  save?: () => boolean | void | Promise<boolean | void>
  supportsMarkdownAction?: (action: MarkdownEditorAction) => boolean
  runMarkdownAction?: (action: MarkdownEditorAction) => boolean
}

interface RegisteredEditor {
  surface: EditorContextSurface
  active: (tabId: string, type: string) => boolean
}

const surfaces = new Map<string, RegisteredEditor>()

export function registerEditorContextSurface(
  tabId: string,
  surface: EditorContextSurface,
  options: { embedded?: boolean; element?: () => HTMLElement | null } = {},
): () => void {
  // Each split has its own WorkbenchContent. A parked home can mount hidden while
  // another tab owns that container, so only bind it while the editor is shown.
  let ownerTabId: string | undefined
  function visibleOwner() {
    const node = options.element?.()
    if (options.element && (!node?.isConnected || !isElementShown(node))) return
    if (!options.embedded) return tabId
    const host = node?.closest<HTMLElement>('[data-workbench-content-tab]')?.dataset
      .workbenchContentTab
    ownerTabId ??= host
    return ownerTabId === host ? host : undefined
  }
  visibleOwner()
  const entry: RegisteredEditor = {
    surface,
    active: (id, type) =>
      (options.embedded || type === 'editor' || type === 'remote-file') && visibleOwner() === id,
  }
  surfaces.set(tabId, entry)
  return () => {
    if (surfaces.get(tabId) === entry) surfaces.delete(tabId)
  }
}

export function getEditorContextSurface(tabId: string): EditorContextSurface | null {
  return surfaces.get(tabId)?.surface ?? null
}

/** Explicit targets never fall through to a different editor. Without a target,
 * the palette and side panel can still address a single visible, blurred editor. */
export function getActiveEditorSurface(tabId?: string): EditorContextSurface | null {
  const tab = useTabStore.getState().getActiveTab()
  if (!tab) return null
  if (tabId !== undefined) {
    const entry = surfaces.get(tabId)
    return entry?.active(tab.id, tab.type) ? entry.surface : null
  }
  const candidates = [...surfaces.values()].filter((entry) => entry.active(tab.id, tab.type))
  if (candidates.length === 1) return candidates[0].surface
  const focused = candidates.filter((entry) => entry.surface.isFocused?.())
  return focused.length === 1 ? focused[0].surface : null
}

export function getFocusedEditorSurface(): EditorContextSurface | null {
  const surface = getActiveEditorSurface()
  return surface?.isFocused?.() ? surface : null
}
