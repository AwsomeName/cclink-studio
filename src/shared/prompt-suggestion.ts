import { z } from 'zod'
import { agentModelIdSchema, localModelRuntimeKeySchema } from './agent-model'

// Inline suggestions are plain user text. Avoid commands, invisible controls and sensitive actions.
export function safeSuggestion(text: string): boolean {
  return (
    text.length <= 240 &&
    !/^[/@!]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text) &&
    !/发布|推送|删除|付款|支付|转账|授权|批准|确认提交|\b(?:publish|deploy|delete|pay|approve|git push)\b/i.test(
      text,
    )
  )
}

const id = z.string().min(1).max(512)
export const manualTurnLimit = 6
export const manualTextLimit = 4000
export const manualTurnTextLimit = 1200
export const suggestionRequestId = z.string().uuid()
export const promptSuggestionRequest = z
  .object({
    requestId: suggestionRequestId,
    workspaceKey: z.string().min(1).max(8192),
    conversationId: id,
    runId: id,
    // A stale composer may veto dispatch, never select a different backend.
    expectedRuntime: localModelRuntimeKeySchema.optional(),
    modelId: agentModelIdSchema.nullable().optional(),
    recentTurns: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant']),
            text: z.string().max(manualTurnTextLimit).trim().min(1),
          })
          .strict(),
      )
      .min(1)
      .max(manualTurnLimit)
      .refine(
        (turns) =>
          turns.some((turn) => turn.role === 'assistant') &&
          turns.reduce((sum, turn) => sum + turn.text.length, 0) <= manualTextLimit,
      ),
  })
  .strict()
export type PromptSuggestionRequest = z.infer<typeof promptSuggestionRequest>
export type PromptSuggestionResult =
  | { status: 'ok'; suggestion: string }
  | { status: 'empty' | 'filtered' | 'cancelled' | 'timeout' | 'unavailable' | 'disabled' }

export const savedPromptSuggestion = z.object({
  workspaceKey: z.string().min(1).max(8192),
  conversationId: id,
  runId: id,
  runtime: id,
  suggestion: z.string().trim().min(1).refine(safeSuggestion),
})
