import { z } from 'zod'
import { botAffairMode, botId, botSessionMode } from './bot-supervisor-types'

const instruction = z
  .string()
  .trim()
  .min(1)
  .max(12000)
  .refine((value) => !value.includes('\0'))
const description = instruction.refine((value) => !/[\r\n]/.test(value))
const plan = z
  .array(
    z.discriminatedUnion('kind', [
      z.strictObject({ id: botId, kind: z.literal('session'), mode: botSessionMode, description }),
      z.strictObject({ id: botId, kind: z.literal('affair'), mode: botAffairMode, description }),
    ]),
  )
  .min(1)
  .max(32)
  .optional()
// The host resolves paths, sessions, generations and grants. None can be picked by the model.
export const botSupervisorDecisionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('dispatch_session'),
    stepId: botId,
    mode: botSessionMode,
    instruction,
    plan,
  }),
  z.strictObject({
    action: z.literal('dispatch_affair'),
    stepId: botId,
    mode: botAffairMode,
    instruction,
    plan,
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
