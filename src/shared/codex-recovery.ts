import { z } from 'zod'

export interface RecoveryTextContentBlock {
  type: 'text'
  text: string
}

export interface RecoveryThinkingContentBlock {
  type: 'thinking'
  thinking: string
}

export interface RecoveryToolUseContentBlock {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
  _rawInputJson?: string
}

export interface RecoveryToolResultContentBlock {
  type: 'tool_result'
  tool_use_id: string
  content: string
  is_error?: boolean
}

export type RecoveryContentBlock =
  | RecoveryTextContentBlock
  | RecoveryThinkingContentBlock
  | RecoveryToolUseContentBlock
  | RecoveryToolResultContentBlock

export const codexRecoveryKinds = ['append', 'copy', 'create'] as const
export const codexRecoveryKindSchema = z.enum(codexRecoveryKinds)
export type CodexRecoveryKind = z.infer<typeof codexRecoveryKindSchema>

const boundedId = z.string().trim().min(1).max(256)
const shortText = z.string().trim().min(1).max(200)

/**
 * Summary item returned by Codex recovery scan. Contains display metadata only:
 * never rollout file paths, workspace filesystem paths, or raw conversation bodies.
 */
export const codexRecoveryItemSchema = z
  .object({
    threadId: boundedId,
    conversationId: boundedId.nullable(),
    source: z.enum(['studio', 'codex', 'claude']),
    totalTurns: z.number().int().positive(),
    title: shortText,
    kind: codexRecoveryKindSchema,
    missingTurns: z.number().int().positive().max(1_000_000),
    lastAt: z.number().finite().nonnegative(),
    preselected: z.boolean(),
    busy: z.boolean().optional(),
    note: shortText.optional(),
  })
  .strict()

export type CodexRecoveryItem = z.infer<typeof codexRecoveryItemSchema>

export const codexRecoveryScanResultSchema = z
  .object({
    items: z.array(codexRecoveryItemSchema),
    hiddenCount: z.number().int().nonnegative(),
    failedFiles: z.number().int().nonnegative(),
    message: shortText.optional(),
  })
  .strict()

export type CodexRecoveryScanResult = z.infer<typeof codexRecoveryScanResultSchema>

export const codexRecoveryApplyStatuses = [
  'recovered',
  'up-to-date',
  'busy',
  'not-found',
  'failed',
] as const

export const codexRecoveryApplyStatusSchema = z.enum(codexRecoveryApplyStatuses)
export type CodexRecoveryApplyStatus = z.infer<typeof codexRecoveryApplyStatusSchema>

export const codexRecoveryApplyItemSchema = z
  .object({
    threadId: boundedId,
    ok: z.boolean(),
    status: codexRecoveryApplyStatusSchema,
    kind: codexRecoveryKindSchema.optional(),
    conversationId: boundedId.nullable().optional(),
    recoveredTurns: z.number().int().nonnegative().optional(),
    message: shortText,
  })
  .strict()

export type CodexRecoveryApplyItem = z.infer<typeof codexRecoveryApplyItemSchema>

export const codexRecoveryApplyResultSchema = z.array(codexRecoveryApplyItemSchema)
export type CodexRecoveryApplyResult = z.infer<typeof codexRecoveryApplyResultSchema>
