import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { remoteHostPresence, useCclinkStore } from '../../stores/cclink-store'
import {
  codexHostTabSession,
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
} from '../codexhost-workspace/codexhost-session-store'
import { projectTurns } from '../codexhost-workspace/codexhost-turn-projection'
import { remoteAgentComposerKey } from './remote-message-queue-state'
import { toUnifiedRemoteMessage } from './remote-message-projection'

function readCodexHostCommandMessage(
  ref: RemoteWorkspaceRef,
  conversationId: string,
  messageId: string,
) {
  const state = useCodexHostSessionStore.getState()
  const entry = codexHostWorkspaceEntry(state, ref)
  const link = state.links[ref.endpointId] ?? entry?.data?.link
  if (link !== 'online' || state.localOffline[ref.endpointId]) return
  if (state.restoring[conversationId] || state.viewErrors[conversationId]) return
  const session = codexHostTabSession(state, ref, conversationId)
  const view = state.views[conversationId]
  if (!session || !view || view.removed || view.session.archivedAt) return
  const item = projectTurns(view.turns, conversationId, workspaceRefKey(ref)).find(
    (entry) => entry.kind === 'message' && entry.id === messageId,
  )
  return item?.kind === 'message' ? item.message : undefined
}

// Only resolve a completed text reply from this device, workspace and session.
// Never rebind a projected message to the selected conversation or a local Agent.
export function readRemoteCommandMessage(
  ref: RemoteWorkspaceRef,
  conversationId: string,
  messageId: string,
) {
  if (ref.transport === 'codexhost')
    return readCodexHostCommandMessage(ref, conversationId, messageId)
  const state = useCclinkStore.getState()
  if (!state.session.loggedIn || state.realtime.state !== 'online') return
  const presence = remoteHostPresence(state, ref.endpointId)
  if (presence && presence !== 'online') return
  const session = state.sessions.find(
    (item) => item.id === conversationId && sessionMatchesRemoteWorkspace(item, ref),
  )
  if (session?.status !== 'idle') return
  const key = remoteAgentComposerKey(ref, conversationId)
  const queue = state.remoteMessageQueues[key]
  if (queue?.awaitingCompletion || queue?.dispatchId) return
  const message = state.messages[key]?.find((item) => item.id === messageId)
  return message?.type === 'agentText' ? toUnifiedRemoteMessage(message) : undefined
}

export function observeRemoteCommandSource(ref: RemoteWorkspaceRef, check: () => void) {
  if (ref.transport === 'codexhost') {
    return useCodexHostSessionStore.subscribe((next, prev) => {
      if (
        next.views !== prev.views ||
        next.workspaces !== prev.workspaces ||
        next.links !== prev.links ||
        next.localOffline !== prev.localOffline ||
        next.viewErrors !== prev.viewErrors ||
        next.restoring !== prev.restoring
      )
        check()
    })
  }
  return useCclinkStore.subscribe((next, prev) => {
    if (
      next.messages !== prev.messages ||
      next.sessions !== prev.sessions ||
      next.realtime !== prev.realtime ||
      next.session !== prev.session ||
      next.servers !== prev.servers ||
      next.serversCheckedAt !== prev.serversCheckedAt ||
      next.remoteMessageQueues !== prev.remoteMessageQueues
    )
      check()
  })
}
