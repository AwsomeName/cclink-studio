import { useAgentStore } from '../../stores/agent-store'
import type { AgentConversationState } from './conversation-state'
import type { ConversationRunController } from './conversation-run-controller'
import { queuedEditBlock } from './product-composer'
import { queuedSendReason } from './follow-up-actions'
import { boundTabFor } from './bound-tab-context'
import { queueGate } from './conversation-queue'
import type { QueueFacts } from './queued-message-list'

export function localMessageQueueModel(
  conversation: AgentConversationState,
  controller: ConversationRunController,
  onError: (error: string) => void,
): QueueFacts {
  const phase = boundTabFor(conversation.id)?.phase
  return {
    conversationId: conversation.id,
    items: conversation.queuedMessages ?? [],
    ...queueGate({
      pauseReason: conversation.messageQueuePauseReason,
      checking:
        phase === 'checking' ||
        phase === 'rechecking' ||
        conversation.contextCompaction.status === 'compacting',
      running: conversation.loading || !!conversation.remoteReview,
    }),
    dispatchId: conversation.queuedMessageDispatchId,
    sendNow: {
      reason: (id) =>
        queuedSendReason(
          conversation,
          conversation.queuedMessages?.find((item) => item.id === id),
        ),
      async send(id) {
        const result = await controller.sendQueuedNow(id, conversation.activeRunId ?? null)
        if (result.status === 'failed') onError(result.error)
        if (result.status === 'ignored') onError('任务状态已变化，消息未发送，请核对队列')
      },
    },
    onEdit: (id) => {
      const store = useAgentStore.getState()
      const current = store.conversations[conversation.id]
      const item = current?.queuedMessages?.find((entry) => entry.id === id)
      const blocked = item && queuedEditBlock(item.content, current?.productContext)
      if (blocked) onError(blocked)
      return !blocked && store.editQueuedMessage(id, conversation.id)
    },
    onRemove: (id) => useAgentStore.getState().removeQueuedMessage(id, conversation.id),
    onResume: () => useAgentStore.getState().setMessageQueuePauseReason(null, conversation.id),
    onPause: (reason) =>
      useAgentStore.getState().setMessageQueuePauseReason(reason, conversation.id),
  }
}
