import { useEffect } from 'react'
import { useTerminalStore } from '../stores/terminal-store'
import { useTabStore } from '../stores/tab-store'
import type { TerminalCommandConfirmationRequest } from '../types'
import { terminalExecutionPatch, type TerminalExecutionEvent } from '@shared/terminal'
import {
  createConversationTerminalAttentionObserver,
  refreshTerminalSessions,
} from '../features/terminal/conversation-terminal-command'

export function useTerminalEvents(): void {
  useEffect(() => {
    const observeAttention = createConversationTerminalAttentionObserver()
    void refreshTerminalSessions().catch((error) =>
      console.warn('[Terminal] session 恢复失败:', error),
    )
    const offConfirmation = window.cclinkStudio.terminal.onRequestCommandConfirmation(
      (request: TerminalCommandConfirmationRequest) => {
        useTerminalStore.getState().addPendingConfirmation(request)
      },
    )
    const offExecutionEvent = window.cclinkStudio.terminal.onExecutionEvent(
      (event: TerminalExecutionEvent) => {
        useTerminalStore.getState().appendExecutionEvent(event)
        updateTerminalTabFromExecutionEvent(event)
        // A snapshot repeats old output; it is not new activity.
        if (event.kind === 'output' && !event.reset) observeAttention(event.sessionId, event.data)
      },
    )

    return () => {
      offConfirmation()
      offExecutionEvent()
    }
  }, [])
}

function updateTerminalTabFromExecutionEvent(event: TerminalExecutionEvent): void {
  const tabStore = useTabStore.getState()
  const tab = tabStore.tabs.find((item) => item.terminal?.sessionId === event.sessionId)
  if (!tab?.terminal) return

  const patch = terminalExecutionPatch(event)
  if (patch)
    tabStore.updateTabTerminal(tab.id, {
      ...tab.terminal,
      status: patch.status,
      ...(patch.status === 'running' ? { processId: patch.processId } : {}),
    })
}
