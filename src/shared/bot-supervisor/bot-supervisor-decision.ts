import { z } from 'zod'
import { botAffairMode, botId, botSessionMode } from './bot-supervisor-types'

const instruction = z
  .string()
  .trim()
  .min(1)
  .max(12000)
  .refine((value) => !value.includes('\0'))
// The host resolves paths, sessions, generations and grants. None can be picked by the model.
export const botSupervisorDecisionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('dispatch_session'),
    stepId: botId,
    mode: botSessionMode,
    instruction,
  }),
  z.strictObject({
    action: z.literal('dispatch_affair'),
    stepId: botId,
    mode: botAffairMode,
    instruction,
  }),
  z.strictObject({ action: z.literal('steer_retry'), stepId: botId, instruction }),
  z.strictObject({ action: z.literal('advance_or_complete'), stepId: botId, summary: instruction }),
  z.strictObject({
    action: z.literal('escalate_to_user'),
    stepId: botId.optional(),
    reason: instruction,
    options: z.array(instruction).min(1).max(8),
  }),
])
export type BotDecision = z.infer<typeof botSupervisorDecisionSchema>
