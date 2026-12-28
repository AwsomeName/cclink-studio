import { boundTabFor, useBoundTab } from './bound-tab-context'
import { dispatchableHead, stopGuard } from './conversation-queue'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  createConversationRunController,
  isConversationSendPending,
} from './conversation-run-controller'

/** One app-level consumer; views only project the conversation-owned queue. */
export function installConversationMessageQueue(
  createController = (conversationId: string) =>
    createConversationRunController({ conversationId }),
): () => void {
  let disposed = false
  let scheduled = false
  let wakeup: ReturnType<typeof setTimeout> | undefined
  const dispatching = new Set<string>()
  const schedule = (): void => {
    if (disposed || scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (disposed) return
      clearTimeout(wakeup)
      wakeup = undefined
      const workspaceKey = workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
      for (const conversation of Object.values(useAgentStore.getState().conversations)) {
        if (
          !conversation.queuedMessages?.length ||
          conversation.archivedAt ||
          conversation.runtime.location !== 'local'
        )
          continue
        const binding = boundTabFor(conversation.id)
        if (binding?.phase === 'checking' || binding?.phase === 'rechecking') continue
        if (binding?.phase === 'failed') {
          if (!conversation.messageQueuePauseReason)
            useAgentStore
              .getState()
              .setMessageQueuePauseReason(binding.error ?? '专属会话不可用', conversation.id)
          continue
        }
        const replacement = conversation.queuedMessages[0].afterCancellation
        const wrongWorkspace = Boolean(
          conversation.runtime.workspaceRef &&
          workspaceRefKey(conversation.runtime.workspaceRef) !== workspaceKey,
        )
        const blocked = stopGuard(conversation.queuedMessages[0]!, wrongWorkspace)
        if (blocked) {
          useAgentStore.getState().setMessageQueuePauseReason(blocked, conversation.id)
          continue
        }
        if (replacement?.phase === 'waiting' && !wakeup)
          wakeup = setTimeout(
            schedule,
            Math.max(1, Math.min(1000, replacement.deadlineAt - Date.now())),
          )
        if (wrongWorkspace) continue
        const item = dispatchableHead(conversation.queuedMessages, {
          paused: conversation.messageQueuePauseReason,
          sending: Boolean(
            conversation.handoff?.switching ||
            conversation.handoff?.pending ||
            conversation.remoteReview ||
            conversation.queuedMessageDispatchId ||
            conversation.loading ||
            conversation.contextCompaction.status === 'compacting' ||
            dispatching.has(conversation.id) ||
            isConversationSendPending(conversation.id),
          ),
        })
        if (!item) continue
        dispatching.add(conversation.id)
        const pauseWaiting = (reason: string) => {
          // A terminal event may already have restored the row and the user removed it.
          const store = useAgentStore.getState()
          if (store.conversations[conversation.id]?.queuedMessages?.length)
            store.setMessageQueuePauseReason(reason, conversation.id)
        }
        void createController(conversation.id)
          .sendQueued(item)
          .then((result) => {
            if (result.status === 'failed') pauseWaiting(result.error)
          })
          .catch((error: unknown) => {
            pauseWaiting(error instanceof Error ? error.message : String(error))
          })
          .finally(() => {
            dispatching.delete(conversation.id)
            schedule()
          })
      }
    })
  }
  const unsubscribeBinding = useBoundTab.subscribe(schedule)
  const unsubscribe = useAgentStore.subscribe(schedule)
  const unsubscribeWorkspace = useWorkspaceStore.subscribe(schedule)
  schedule()
  return () => {
    disposed = true
    clearTimeout(wakeup)
    unsubscribe()
    unsubscribeWorkspace()
    unsubscribeBinding()
  }
}
