import { useLayoutEffect } from 'react'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { waitForSendAcceptance } from '../agent-conversations/conversation-run-controller'
import { isTransientMount } from '../agent-conversations/payload'
import type { AgentMountedResource } from '../../types'

export function affairReference(affairId: string): AgentMountedResource {
  return {
    id: 'owner-affair:' + affairId,
    kind: 'owner-affair',
    label: '交办引用',
    ref: { type: 'owner-affair', affairId },
  }
}

type Draft = NonNullable<AgentConversationState['deskBaseDraft']>

/** One composer per Bot. Only park unsent, per-message material, never the chat or its runs. */
export function createDeskDrafts() {
  const drafts = new Map<string, Draft>()
  let shown: { desk: string; path: string; affair: string } | undefined
  function swap(desk: string, path: string, from: string, to: string) {
    const key = (affair: string) => JSON.stringify([path, desk, affair])
    const state = useAgentStore.getState()
    const chat = state.conversations[desk]
    const ref = chat?.runtime.workspaceRef
    if (!chat || ref?.kind !== 'local' || ref.path !== path) return false
    const mountedResources = chat.mountedResources.filter(isTransientMount)
    const draft = { input: chat.input, pendingImages: chat.pendingImages, mountedResources }
    if (from && chat.deskBaseDraft) {
      if (
        chat.input ||
        chat.pendingImages?.length ||
        mountedResources.some((r) => r.ref.affairId !== from)
      )
        drafts.set(key(from), draft)
      else drafts.delete(key(from))
    }
    if (!to && !chat.deskBaseDraft) return false
    const next = to ? drafts.get(key(to)) : chat.deskBaseDraft
    drafts.delete(key(to))
    // Respect a reference the user explicitly removed from an unfinished message.
    const mounts = next?.mountedResources ?? (to ? [affairReference(to)] : [])
    const input = next?.input ?? ''
    const updated = {
      ...chat,
      deskBaseDraft: to ? (chat.deskBaseDraft ?? draft) : undefined,
      input,
      pendingImages: next?.pendingImages ?? [],
      mountedResources: [...chat.mountedResources.filter((r) => !isTransientMount(r)), ...mounts],
      updatedAt: Date.now(),
    }
    useAgentStore.setState({
      conversations: { ...state.conversations, [desk]: updated },
      ...(state.activeConversationId === desk ? { input } : {}),
    })
    return true
  }
  let version = 0
  return async (desk: string, path: string, affair?: string) => {
    const request = ++version
    for (const id of new Set([shown?.desk, affair ? desk : undefined])) {
      if (!id) continue
      const sending = waitForSendAcceptance(id)
      if (sending) await sending
      if (request !== version) return
    }
    const same = shown?.desk === desk && shown.path === path
    if (shown && (!same || !affair)) {
      swap(shown.desk, shown.path, shown.affair, '')
      shown = undefined
    }
    if (!affair || shown?.affair === affair) return
    if (swap(desk, path, shown?.affair ?? '', affair)) shown = { desk, path, affair }
  }
}

// Both explicit pending-card actions and tab navigation use the same window's drafts.
export const selectDeskDraft = createDeskDrafts()

export function useDeskDraft(affair?: string) {
  const desk = useAgentStore((s) => s.activeConversationId)
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  useLayoutEffect(() => {
    void selectDeskDraft(desk, workspace.kind === 'local' ? workspace.path : '', affair)
  }, [desk, workspace, affair])
}
