import { botSettings } from './overrides'
import { workspaceHome } from './affair'
import { z } from 'zod'

/**
 * Owner profiles (ADR 0038). An Owner is a long-lived responsible party: created at any time, any
 * number of them, no built-in default. A fixed role makes it an "employee"; the role itself stays
 * in the role registry and is only referenced by version here.
 */
/**
 * A role reference (same shape as AgentRoleRef). Defined here rather than imported from the agent
 * IPC schema because that module pulls in Node path helpers, which the sandboxed preload cannot load.
 */
const roleRef = z
  .object({
    roleId: z.string().trim().min(1).max(256),
    version: z.number().int().positive().max(1_000_000),
  })
  .strict()
export const MAX_DESCRIPTION_BYTES = 64 * 1024
export interface OwnerDescriptionSnapshot {
  content: string
  hash: string
}
export type OwnerDescriptionSaveResult =
  | { status: 'saved'; hash: string }
  | { status: 'conflict'; current: OwnerDescriptionSnapshot }

export const OWNER_LEVELS = ['full', 'delegate', 'edits', 'ask'] as const
export const ownerLevel = z.enum(OWNER_LEVELS)
export type OwnerLevel = z.infer<typeof ownerLevel>
/** User-managed levels applied by the main-process authorization broker (ADR 0041). */
export const OWNER_LEVEL_LABELS: Record<OwnerLevel, string> = {
  full: '完全访问',
  delegate: 'Bot 代批',
  edits: '写入时确认',
  ask: '逐项确认',
}
export const OWNER_COLORS = ['blue', 'amber', 'green', 'purple', 'gray'] as const
export const ownerAvatar = z.object({
  glyph: z.string().trim().min(1).max(2),
  color: z.enum(OWNER_COLORS),
})
const name = z
  .string()
  .trim()
  .min(1, '请填写名字')
  .max(40)
  .refine((v) => !/[/\\:*?"<>|\0]/.test(v) && v !== '.' && v !== '..', '名字不能包含路径字符')
export const ownerProfileInput = z.object({
  name,
  avatar: ownerAvatar,
  roleRef: roleRef.nullable(),
  duty: z.string().trim().max(300),
  level: ownerLevel,
})
export type OwnerProfileInput = z.infer<typeof ownerProfileInput>
export const ownerCreateInput = ownerProfileInput.extend({ workspaceHome })
export type OwnerCreateInput = z.infer<typeof ownerCreateInput>
export const ownerProfile = ownerCreateInput.extend({
  ...botSettings.shape,
  id: z.string().uuid(),
  status: z.enum(['active', 'disabled']),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** Folder name under 我的空间/Owner holding 描述.md (and later 记忆.md). */
  folder: z.string().min(1).max(80),
})
export type OwnerProfile = z.infer<typeof ownerProfile>
export const ownerProfileList = z.object({
  items: z.array(ownerProfile).max(200),
  deletedNames: z.record(z.string().uuid(), name).optional(),
  /** Present when the profiles file exists but cannot be read; nothing is overwritten then. */
  error: z.string().optional(),
})
export type OwnerProfileList = z.infer<typeof ownerProfileList>

/** The "总台" conversation of an Owner: talk to it directly, not about one affair. */
export const ownerDeskConversation = (ownerId: string) => 'owner-desk-' + ownerId

/**
 * Bot desks belong to the profile's project. Affair coordination and execution sessions keep
 * their existing scope. Both have dedicated navigation outside ordinary project sessions.
 */
export const isOwnerConversationId = (id: string | null | undefined) => !!id?.startsWith('owner-')

// owner-desk-<ownerId> is an Owner's 总台, not an affair conversation.
const OWNER_CONVERSATION = /^owner-(?!desk-)(.+)-(main|chat|[a-z])$/
/** The affair and session a conversation id belongs to, if it is an Owner conversation. */
export function parseOwnerConversation(
  id: string | null | undefined,
): { affairId: string; mode: string } | null {
  const match = id ? OWNER_CONVERSATION.exec(id) : null
  return match ? { affairId: match[1], mode: match[2] } : null
}

export interface DeletedOwner {
  id: string
  name: string
  workspaceHome: OwnerProfile['workspaceHome']
  deletedAt: number
  projectPath?: string
  expiresAt: number
}
export type OwnerDeletion =
  | {
      status: 'blocked'
      affairs: Array<{ id: string; title: string; revision: number }>
      candidates: Array<{ id: string; name: string }>
    }
  | { status: 'ready' | 'deleted' }
