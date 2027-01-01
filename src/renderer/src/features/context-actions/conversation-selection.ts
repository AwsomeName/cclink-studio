import { workspaceRefKey } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { normalizeHttpUrl, resolveBrowserLink } from '../browser/browser-link-navigation'
import { isElementShown } from '../markdown/markdown-navigation'
import type { CommandSource, ContextTarget } from './context-target'
import { getActiveEditorSurface } from './editor-context-surface'
import { terminalContextTarget } from './terminal-context-surface'

type TextSelection = Extract<ContextTarget, { kind: 'conversation-selection' | 'page-selection' }>
const editable = 'input, textarea, select, [contenteditable], [role="textbox"]'
const conversation = '.conversation-copy-surface'
const localControls =
  '[data-agent-landmark="composer"], [role="dialog"], [aria-modal="true"], dialog, .chf'
const page = '[data-workbench-content-tab]'

function element(node: Node | null) {
  return node instanceof Element ? node : node?.parentElement
}

// A streaming message can update or remove an anchor while its menu is open.
// Only the original visible link may be handed to the confirmation dialog.
export function captureConversationLink(
  origin: EventTarget | null,
): (() => string | null) | undefined {
  const link = resolveBrowserLink(origin)
  if (!link) return
  const { anchor, url } = link
  return () =>
    anchor.isConnected &&
    normalizeHttpUrl(anchor.getAttribute('href')) === url &&
    isElementShown(anchor)
      ? url
      : null
}

/** Capture before the menu takes focus. A surviving range in a different pane is not a target. */
export function readTextSelection(origin?: Element): TextSelection | null {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return null
  const anchor = element(selection.anchorNode)
  const focus = element(selection.focusNode)
  if (!anchor || !focus || !isElementShown(anchor) || !isElementShown(focus)) return null
  if (
    [anchor, focus, origin].some((node) =>
      node?.closest(editable + ', [data-terminal-session-id], ' + localControls),
    )
  )
    return null
  if (origin && !selection.getRangeAt(0).intersectsNode(origin)) return null
  const text = selection.toString()
  if (!text.trim()) return null
  const workspaceKey = workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
  const surface = anchor.closest(conversation)
  if (surface !== focus.closest(conversation)) return null
  if (surface) {
    if (origin && origin.closest(conversation) !== surface) return null
    const message = anchor.closest('.agent-message.assistant')
    return {
      kind: 'conversation-selection',
      text,
      workspaceKey,
      ...(message && message === focus.closest('.agent-message.assistant')
        ? { assistant: true }
        : {}),
    }
  }
  const host = anchor.closest<HTMLElement>(page)
  if (!host || host !== focus.closest(page) || (origin && origin.closest(page) !== host))
    return null
  const tab = useTabStore.getState().getActiveTab()
  if (
    !tab ||
    tab.id !== host.dataset.workbenchContentTab ||
    tab.type === 'terminal' ||
    tab.localExternal
  )
    return null
  return { kind: 'page-selection', text, workspaceKey, tabId: tab.id, title: tab.title || '工作台' }
}

/** undefined leaves the key to the control, null requests the empty-selection hint. */
export function resolveConversationSelection(
  origin: EventTarget | null,
  source: CommandSource = 'shortcut',
) {
  const node = origin instanceof Element ? origin : null
  const palette = source === 'palette'
  const menu = source === 'context-menu'
  if (!palette && node?.closest(localControls)) return
  const editor = getActiveEditorSurface()
  if (editor?.isFocused?.() && (!menu || (node && editor.ownsSelection?.(node)))) {
    const target = editor.getSelectionTarget?.()
    return target?.range?.selectedText.trim() ? target : null
  }
  if (menu) return node && readTextSelection(node)
  const terminal = node?.closest<HTMLElement>('[data-terminal-session-id]')
  if (terminal) {
    const tab = useTabStore.getState().getActiveTab()
    if (tab?.type !== 'terminal' || tab.terminal?.sessionId !== terminal.dataset.terminalSessionId)
      return
    const target = terminalContextTarget(tab)
    return target.selectionText.trim() ? target : undefined
  }
  if (!palette && node?.closest(editable)) return
  const selection = readTextSelection()
  if (selection) return selection
  const tab = useTabStore.getState().getActiveTab()
  if (tab?.type === 'terminal' && (palette || node === document.body)) {
    const target = terminalContextTarget(tab)
    if (target.selectionText.trim()) return target
  }
  // Node selections (math, code blocks) can exist without a DOM range or a focused control.
  // Only fall back to the active document after ruling out a newer selection elsewhere.
  if (palette || (node === document.body && tab?.type === 'editor')) {
    const target = editor?.getSelectionTarget?.()
    if (target?.range?.selectedText.trim()) return target
  }
  return null
}
