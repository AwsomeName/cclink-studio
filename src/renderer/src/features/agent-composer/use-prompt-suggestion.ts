import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { AgentPromptSuggestion } from '@shared/agent-protocol'

export type SuggestionSource = Pick<
  AgentPromptSuggestion,
  'workspaceKey' | 'conversationId' | 'runId'
> & {
  completed: boolean
  runtime: string
}

// Only mounted composers that saw the source turn may receive its hint. No replay on restore.
const listeners = new Set<(event: AgentPromptSuggestion) => void>()

export function deliverPromptSuggestion(event: AgentPromptSuggestion) {
  for (const receive of listeners) receive(event)
}

export function usePromptSuggestion(source: SuggestionSource | undefined, blocked: boolean) {
  const [hint, setHint] = useState<AgentPromptSuggestion>()
  const waiting = useRef(false)
  const dismiss = useCallback(() => {
    waiting.current = false
    setHint(undefined)
  }, [])
  const { conversationId, workspaceKey, runId, runtime, completed } = source ?? {}
  useLayoutEffect(() => {
    return dismiss
  }, [conversationId, workspaceKey, runId, runtime, dismiss])

  useLayoutEffect(() => {
    if (!runId || completed) return
    waiting.current = true
  }, [runId, completed])
  useLayoutEffect(() => {
    if (blocked) dismiss()
  }, [blocked, runId, dismiss])
  useLayoutEffect(() => {
    if (!runId) return
    const receive = (event: AgentPromptSuggestion) => {
      if (
        waiting.current &&
        event.runId === runId &&
        event.workspaceKey === workspaceKey &&
        event.conversationId === conversationId
      ) {
        waiting.current = false
        setHint(event)
      }
    }
    listeners.add(receive)
    return () => {
      listeners.delete(receive)
    }
  }, [conversationId, workspaceKey, runId])
  return {
    text: completed && !blocked && hint?.runId === runId ? hint?.suggestion : undefined,
    dismiss,
  }
}
