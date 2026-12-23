import { useCallback, useLayoutEffect, useRef } from 'react'
import { create } from 'zustand'
import type { AgentPromptSuggestion } from '@shared/agent-protocol'
import { savedPromptSuggestion } from '@shared/prompt-suggestion'
import { useSettingsStore } from '../../stores/settings-store'

type Turn = Pick<AgentPromptSuggestion, 'workspaceKey' | 'conversationId' | 'runId'> & {
  runtime: string
}
export type SuggestionSource = Turn & { completed: boolean }

// Only the preview is durable. Waiting (undefined) and dismissed (null) are
// process-local so history alone can never open a new delivery window.
type Slot = Turn & { suggestion?: string | null }
const storageKey = 'cclink.composer.suggestions.v1'
const limit = 256
const keyOf = (source: Pick<Turn, 'workspaceKey' | 'conversationId'>) =>
  JSON.stringify([source.workspaceKey, source.conversationId])

function restore() {
  const slots = new Map<string, Slot>()
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(entries)) {
      for (const entry of entries.slice(-limit)) {
        const parsed = savedPromptSuggestion.safeParse(entry)
        if (parsed.success) slots.set(keyOf(parsed.data), parsed.data)
      }
    }
  } catch {
    // An unavailable or damaged preview cache must not block the composer.
  }
  return slots
}

const useSlots = create(restore)
function replace(key: string, slot?: Slot) {
  const slots = new Map(useSlots.getState())
  slots.delete(key)
  if (slot) slots.set(key, slot)
  if (slots.size > limit) slots.delete(slots.keys().next().value!)
  useSlots.setState(slots, true)
}

useSlots.subscribe((slots) => {
  const saved = [...slots.values()].filter((slot) => slot.suggestion)
  try {
    if (saved.length) localStorage.setItem(storageKey, JSON.stringify(saved))
    else localStorage.removeItem(storageKey)
  } catch {
    // Still share suggestions between mounted and background conversations.
  }
})

function clearIfDisabled() {
  if (useSettingsStore.getState().settings.promptSuggestions === false)
    useSlots.setState(new Map(), true)
}
useSettingsStore.subscribe(clearIfDisabled)
clearIfDisabled()

export function deliverPromptSuggestion(event: AgentPromptSuggestion) {
  const key = keyOf(event)
  const slot = useSlots.getState().get(key)
  if (!slot || slot.runId !== event.runId || slot.suggestion !== undefined) return
  const parsed = savedPromptSuggestion.safeParse({ ...slot, suggestion: event.suggestion })
  if (parsed.success) replace(key, parsed.data)
}

export function usePromptSuggestion(source: SuggestionSource | undefined, blocked: boolean) {
  const { conversationId, workspaceKey, runId, runtime, completed } = source ?? {}
  const key = source && keyOf(source)
  const slot = useSlots((slots) => (key ? slots.get(key) : undefined))
  const dismiss = useCallback(() => {
    if (!key) return
    const current = useSlots.getState().get(key)
    if (
      current &&
      current.runId === runId &&
      current.runtime === runtime &&
      current.suggestion !== null
    )
      replace(key, { ...current, suggestion: null })
  }, [key, runId, runtime])

  // A restored panel starts disabled while the role registry loads. Only a
  // transition from an available composer indicates a new conflicting action.
  const available = useRef<typeof dismiss | undefined>(undefined)
  useLayoutEffect(() => {
    const wasAvailable = available.current === dismiss
    available.current = blocked || !key ? undefined : dismiss
    if (!key || !conversationId || !workspaceKey || !runId || !runtime) return
    const current = useSlots.getState().get(key)
    if (current?.runId !== runId || current.runtime !== runtime) {
      if (!completed) replace(key, { conversationId, workspaceKey, runId, runtime })
      else if (current) replace(key)
    }
    if (blocked && (!completed || wasAvailable)) dismiss()
  }, [key, conversationId, workspaceKey, runId, runtime, completed, blocked, dismiss])

  return {
    text:
      completed && !blocked && slot && slot.runId === runId && slot.runtime === runtime
        ? (slot.suggestion ?? undefined)
        : undefined,
    dismiss,
  }
}
