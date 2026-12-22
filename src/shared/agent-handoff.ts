import { z } from 'zod'
import { MAX_AGENT_IMAGES } from './agent-image-limits'
import type { WorkspaceRef } from './workspace-ref'

const localKinds = ['codex', 'claude-local', 'claude-code'] as const
export const localHandoffKindSchema = z.enum([...localKinds, 'opencode'])
export const handoffKinds = [...localKinds, 'codexhost'] as const
export type HandoffKind = (typeof handoffKinds)[number] | 'opencode'
// Reading turns must retain their selected references and disabled tools. A manual
// local switch keeps the same composer. Quota replay cannot reconstruct that scope.
export function allowsHandoffTarget(reading: boolean, target: HandoffKind, automatic = false) {
  return !reading || (!automatic && target !== 'codexhost' && target !== 'opencode')
}

export const handoffKindSchema = z.enum([...handoffKinds, 'opencode'])
export const handoffOrderSchema = z
  .array(z.enum(handoffKinds))
  .min(3)
  .max(4)
  .refine(
    (order) =>
      new Set(order).size === order.length && localKinds.every((kind) => order.includes(kind)),
  )
  .transform((order) => (order.includes('codexhost') ? order : order.concat('codexhost')))
export const handoffLabels: Record<HandoffKind, string> = {
  opencode: '本机 OpenCode',
  codex: '本机 Codex',
  'claude-local': '本机 Claude',
  'claude-code': 'Studio API',
  codexhost: 'CodexHost',
}
export interface HandoffRequest {
  from: z.infer<typeof localHandoffKindSchema>
  targets: HandoffKind[]
  workspaceRef?: WorkspaceRef
  quotaRunId?: string
  returningFromHost?: true
  api?: { provider: string; modelName: string; apiBaseUrl: string }
}
export interface HandoffResult {
  target: HandoffKind
  /** Pin the actual account and model for managed sessions, even before their first turn. */
  binding?: import('./agent-runtime').AgentRuntimeBinding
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
    /^agent-(?:default(?:-[a-z0-9]{1,7})?|[0-9]+-[a-z0-9]+)$/.test(id) || recoveredChat.test(id)
  )
}
export const reviewSchema = z
  .object({
    machineId: z.string().uuid(),
    name: z.string().min(1).max(256),
    sessionId: z.string().min(1).max(128),
    turnId: z.string().min(1).max(128).optional(),
    imageCount: z.number().int().min(1).max(MAX_AGENT_IMAGES).optional(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    automatic: z.literal(true).optional(),
    previousTurnId: z.string().min(1).max(128).optional(),
    messageId: z.string().min(1).max(128).optional(),
  })
  .strict()
export type ReviewReceipt = z.infer<typeof reviewSchema>

// This subset alone may survive a Studio restart. No draft, paid API approval or pending send.
export const remoteGrantSchema = z
  .object({
    conversationId: z.string().max(128).refine(ordinaryAgentChat),
    // Older grants are text-only. Never widen them on restore.
    images: z.literal(true).optional(),
    // Pre-existing consent is limited to the last six messages.
    history: z.literal(true).optional(),
    imported: z
      .object({ source: z.enum(['codex', 'claude']), sessionId: z.string().min(1).max(200) })
      .strict()
      .optional(),
    // Manual return to local Codex carries only references, never a pending send.
    localImageIds: z.array(z.string().min(1).max(512)).max(MAX_AGENT_IMAGES).optional(),
    workspaceKey: z.string().max(4096).nullable(),
    machine: z
      .object({
        id: z.string().uuid(),
        name: z.string().min(1).max(256),
        originKind: z.enum(['loopback', 'lan', 'tailscale', 'https', 'relay-v2']),
      })
      .strict(),
    active: z
      .object({
        sessionId: z.string().min(1).max(128).optional(),
        lastTurnId: z.string().min(1).max(128).optional(),
        blocked: z.enum(['quota', 'unknown']).optional(),
        // Only references to user attachments actually dispatched to this Host thread.
        imageIds: z.array(z.string().min(1).max(512)).max(MAX_AGENT_IMAGES).optional(),
        exhausted: z.array(handoffKindSchema).max(4),
      })
      .strict()
      .optional(),
  })
  .strict()
export type RemoteGrant = z.infer<typeof remoteGrantSchema>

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
