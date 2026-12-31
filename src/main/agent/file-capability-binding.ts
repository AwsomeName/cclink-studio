import { fileCapabilityForConversation } from '../../shared/file-capabilities'
import type { ConversationRunBinding } from './conversation-run-binding'
export function fileCapabilityBinding(video?: {
  begin(id: string, runId: string): void
  finish(runId: string): unknown
}): ConversationRunBinding {
  return {
    async prepareRun({ conversationId, runId }) {
      const definition = fileCapabilityForConversation(conversationId)
      if (!definition) return null
      if (definition.id === 'video-creation') video?.begin(conversationId, runId)
      return {
        kind: 'capability',
        builtin: true,
        capability: { id: definition.id, mode: 'work' },
        contextText: definition.instructions,
      }
    },
    async finishRun({ runId }) {
      void video?.finish(runId)
    },
  }
}
