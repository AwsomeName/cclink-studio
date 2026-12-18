import type { RefObject } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import type { AgentConversationState } from './conversation-state'
import type { QueuedMessageListModel } from './queued-message-list'

export function localMessageQueueModel(
  conversation: AgentConversationState,
  inputRef: RefObject<HTMLTextAreaElement | null>,
): QueuedMessageListModel {
  return {
    items: conversation.queuedMessages ?? [],
    pauseReason: conversation.messageQueuePauseReason,
    dispatchId: conversation.queuedMessageDispatchId,
    canEdit: !conversation.input.trim() && !conversation.pendingImages?.length,
    onEdit: (id) => {
      if (useAgentStore.getState().editQueuedMessage(id, conversation.id)) inputRef.current?.focus()
    },
    onRemove: (id) => useAgentStore.getState().removeQueuedMessage(id, conversation.id),
    onResume: () => useAgentStore.getState().setMessageQueuePauseReason(null, conversation.id),
    onPause: () =>
      useAgentStore.getState().setMessageQueuePauseReason('已手动暂停队列', conversation.id),
  }
}
