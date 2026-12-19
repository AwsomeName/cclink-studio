import { useAgentStore } from '../../stores/agent-store'
import type { AgentConversationState } from './conversation-state'
import type { QueueFacts } from './queued-message-list'

export function localMessageQueueModel(conversation: AgentConversationState): QueueFacts {
  return {
    items: conversation.queuedMessages ?? [],
    pauseReason: conversation.messageQueuePauseReason,
    dispatchId: conversation.queuedMessageDispatchId,
    onEdit: (id) => useAgentStore.getState().editQueuedMessage(id, conversation.id),
    onRemove: (id) => useAgentStore.getState().removeQueuedMessage(id, conversation.id),
    onResume: () => useAgentStore.getState().setMessageQueuePauseReason(null, conversation.id),
    onPause: (reason) =>
      useAgentStore.getState().setMessageQueuePauseReason(reason, conversation.id),
  }
}
