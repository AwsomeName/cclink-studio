import { z } from 'zod'
import {
  agentContinuitySchema,
  agentConversationConfigurationSchema,
  agentRuntimeBindingSchema,
  agentSkillRefsSchema,
} from './agent-schema'
import { ordinaryAgentChat } from '../agent-handoff'

export const sessionViewRequestSchema = z.strictObject({
  requestId: z.string().uuid(),
  conversationId: z.string().max(512).refine(ordinaryAgentChat),
  workspacePath: z.string().min(1).max(32768),
})
export const sessionViewResponseSchema = z.strictObject({
  requestId: z.string().uuid(),
  view: z
    .strictObject({
      runtimeBinding: agentRuntimeBindingSchema,
      skills: agentSkillRefsSchema.optional(),
      configuration: agentConversationConfigurationSchema,
      modelId: z.string().max(512).nullable().optional(),
      lastRunId: z.string().max(512).optional(),
      /** Same history snapshot a manual send carries, for a target without a native session. */
      continuity: agentContinuitySchema.optional(),
      busy: z.boolean(),
      turnCount: z.number().int().nonnegative(),
      reply: z.string().max(24001),
      waiting: z.enum(['waiting_question', 'waiting_approval']).optional(),
    })
    .nullable(),
})
export type SessionViewRequest = z.infer<typeof sessionViewRequestSchema>
export type SessionViewResponse = z.infer<typeof sessionViewResponseSchema>
