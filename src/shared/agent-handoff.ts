import { fileCapabilityForConversation } from './file-capabilities'
import { z } from 'zod'
import { MAX_AGENT_IMAGES } from './agent-image-limits'
import {
  AGY_BINDING,
  agentRuntimeBindingsEqual,
  isAgy,
  isOpenCode,
  OPEN_CODE_BINDING,
  type AgentRuntimeBinding,
} from './agent-runtime'
import type { ModelSelection } from './model-connections'
import { localSlots as localKinds } from './runtime-order'
import type { WorkspaceRef } from './workspace-ref'

export const localHandoffKindSchema = z.enum(localKinds)
export const handoffKinds = localKinds
export type HandoffKind = (typeof handoffKinds)[number]
export const handoffKindSchema = localHandoffKindSchema
export const handoffOrderSchema = z
  // Older orders may still name CodexHost, or predate agy and OpenCode.
  .array(z.enum([...localKinds, 'codexhost']))
  .max(localKinds.length + 1)
  .transform((order) => order.filter((kind) => kind !== 'codexhost'))
  .transform((order) => (order.includes('agy') ? order : [...order, 'agy' as const]))
  .transform((order) => (order.includes('opencode') ? order : [...order, 'opencode' as const]))
  .refine(
    (order) =>
      new Set(order).size === order.length && localKinds.every((kind) => order.includes(kind)),
  )
export const handoffLabels: Record<HandoffKind, string> = {
  opencode: '本机 OpenCode',
  codex: '本机 Codex',
  'claude-local': '本机 Claude',
  agy: '本机 agy',
  'claude-code': 'Studio API',
}
/** The slot a binding occupies; undefined for a retired runtime. */
export function handoffKindOf(binding?: AgentRuntimeBinding | null): HandoffKind | undefined {
  if (isOpenCode(binding)) return 'opencode'
  if (isAgy(binding)) return 'agy'
  return binding?.kind === 'acp' ? undefined : binding?.kind
}
export function handoffBinding(kind: HandoffKind): AgentRuntimeBinding {
  if (kind === 'opencode') return OPEN_CODE_BINDING
  if (kind === 'agy') return AGY_BINDING
  return { kind }
}
export interface HandoffRequest {
  from: z.infer<typeof localHandoffKindSchema>
  targets: HandoffKind[]
  workspaceRef?: WorkspaceRef
  quotaRunId?: string
  /** A shortcut is still an ordered handoff even when only one target remains. */
  next?: true
  openCode?: { conversationId: string; selection: ModelSelection }
  api?: { provider: string; modelName: string; apiBaseUrl: string }
}
export function openCodeApproved(
  id: string,
  approval: HandoffRequest['openCode'],
  selection?: ModelSelection,
) {
  return (
    !!selection &&
    approval?.conversationId === id &&
    agentRuntimeBindingsEqual(
      { ...OPEN_CODE_BINDING, selection },
      { ...OPEN_CODE_BINDING, selection: approval.selection },
    )
  )
}
export interface HandoffResult {
  target: HandoffKind
  /** Pin the actual account and model for managed sessions, even before their first turn. */
  binding?: AgentRuntimeBinding
  skipped: string[]
}
// Keep this in sync with scopeLegacyConversationId and the two recovery allocators.
// Do not allow arbitrary agent-/codex- prefixes (workflows and Bots are separate).
const threadId = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
const recoveredChat = new RegExp(
  '^(?:agent-' + threadId + '|codex-' + threadId + '(?:-copy)?(?:-(?:[2-9]|[1-9][0-9]+))?)$',
  'i',
)
export function ordinaryAgentChat(id: string): boolean {
  return (
    !!fileCapabilityForConversation(id) ||
    /^agent-(?:default(?:-[a-z0-9]{1,7})?|[0-9]+-[a-z0-9]+)$/.test(id) ||
    recoveredChat.test(id)
  )
}
export const reviewSchema = z
  .object({
    machineId: z.string().uuid(),
    name: z.string().min(1).max(256),
    sessionId: z.string().min(1).max(128),
    turnId: z.string().min(1).max(128).optional(),
    // The optional fields below only appear on receipts left by the removed CodexHost
    // relay. Keep accepting them so an unread remote reply can still be fetched.
    imageCount: z.number().int().min(1).max(MAX_AGENT_IMAGES).optional(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    automatic: z.literal(true).optional(),
    previousTurnId: z.string().min(1).max(128).optional(),
    messageId: z.string().min(1).max(128).optional(),
  })
  .strict()
export type ReviewReceipt = z.infer<typeof reviewSchema>

// A typed runtime failure is required. Display percentages, provider text, transport
// errors, ordinary HTTP 429s and temporary rateLimitExceeded are not dispatch signals.
export function codexUsageLimit(info: unknown) {
  return (
    info === 'usageLimitExceeded' ||
    (!!info &&
      typeof info === 'object' &&
      Object.prototype.hasOwnProperty.call(info, 'usageLimitExceeded'))
  )
}
