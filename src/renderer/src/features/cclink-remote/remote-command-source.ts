import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { remoteHostPresence, useCclinkStore } from '../../stores/cclink-store'
import { remoteAgentComposerKey } from './remote-message-queue-state'
import { toUnifiedRemoteMessage } from './remote-message-projection'

// Only resolve a completed text reply from this device, workspace and session.
// Never rebind a projected message to the selected conversation or a local Agent.
export function readRemoteCommandMessage(
  ref: RemoteWorkspaceRef,
  conversationId: string,
  messageId: string,
) {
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

export function observeRemoteCommandSource(check: () => void) {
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
