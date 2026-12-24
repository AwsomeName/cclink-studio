import { TERMINAL_SELECTION_LIMIT } from '@shared/terminal'
import { workspaceRefKey } from '@shared/workspace-ref'
import type { Tab } from '../../types'
import type { ContextTarget } from './context-target'

export interface TerminalContextSurface {
  getSelectionText: () => string
  copy: () => void | Promise<void>
  paste: () => void | Promise<void>
  clear: () => void
  focus?: () => void
  moveFind?: (direction: 1 | -1) => void
  openFind: () => void
  closeFind: () => void
}

const surfaces = new Map<string, TerminalContextSurface>()

export function registerTerminalContextSurface(
  sessionId: string,
  surface: TerminalContextSurface,
): () => void {
  surfaces.set(sessionId, surface)
  return () => {
    if (surfaces.get(sessionId) === surface) surfaces.delete(sessionId)
  }
}

export function getTerminalContextSurface(sessionId: string): TerminalContextSurface | null {
  return surfaces.get(sessionId) ?? null
}

export function terminalContextTarget(tab: Tab): Extract<ContextTarget, { kind: 'terminal' }> {
  const terminal = tab.terminal
  const sessionId = terminal?.sessionId ?? ''
  return {
    kind: 'terminal',
    workspaceKey: terminal ? workspaceRefKey(terminal.runtime.workspaceRef) : null,
    tabId: tab.id,
    sessionId,
    selectionText:
      getTerminalContextSurface(sessionId)?.getSelectionText().slice(0, TERMINAL_SELECTION_LIMIT) ??
      '',
    status: terminal?.status ?? 'idle',
  }
}

export async function pasteClipboardToTerminal(
  sessionId: string,
  readClipboard: () => Promise<string> = () => navigator.clipboard.readText(),
): Promise<void> {
  const text = await readClipboard()
  if (!text) return
  const result = await window.cclinkStudio.terminal.writePty({
    terminalSessionId: sessionId,
    data: text,
  })
  if (!result.success) throw new Error(result.error ?? 'Terminal 粘贴失败')
}
