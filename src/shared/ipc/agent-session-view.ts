import { z } from 'zod'
import { ordinaryAgentChat } from '../agent-handoff'

export const sessionViewRequestSchema = z.strictObject({
  requestId: z.string().uuid(),
  sourceConversationId: z.string().max(512).refine(ordinaryAgentChat).optional(),
  conversationId: z.string().max(512).refine(ordinaryAgentChat),
  workspacePath: z.string().min(1).max(32768),
})
export type SessionViewRequest = z.infer<typeof sessionViewRequestSchema>
export const sessionListRequestSchema = sessionViewRequestSchema.omit({ conversationId: true })
export type SessionListRequest = z.infer<typeof sessionListRequestSchema>
// Preload must not load the main process path validators used by the response.
export type { SessionViewResponse, SessionListResponse } from './agent-schema'
