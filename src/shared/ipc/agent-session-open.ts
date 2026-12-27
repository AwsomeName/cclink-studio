import { AGY_BINDING, OPEN_CODE_BINDING, type AgentRuntimeBinding } from '../agent-runtime'
import { z } from 'zod'
import { isBoundedIpcEventString } from './event-payload'

export const AGENT_OPEN_SESSION_HARNESSES = [
  'codex',
  'claude-code',
  'claude-local',
  'antigravity',
  'opencode',
  'cursor-cli',
] as const

export type AgentOpenSessionHarness = (typeof AGENT_OPEN_SESSION_HARNESSES)[number]

const harnessSet = new Set<string>(AGENT_OPEN_SESSION_HARNESSES)

export const MAX_AGENT_OPEN_SESSION_TITLE_CHARS = 120
export const MAX_AGENT_OPEN_SESSION_PROMPT_CHARS = 32_000

// Display only. Never accept an execution path, revision or permission here.
export const delegationWorktreeSchema = z
  .string()
  .regex(/^delegate\/[a-z0-9][a-z0-9._-]{0,47}$/i)
  .refine((name) => !name.includes('..') && !name.endsWith('.') && !name.endsWith('.lock'))

export interface AgentOpenSessionRequest {
  worktree?: string
  requestId: string
  workspaceKind: 'local' | 'codexhost'
  workspaceKey: string
  sourceConversationId: string
  title?: string
  prompt?: string
  send: boolean
  harness?: AgentOpenSessionHarness
  focus: boolean
}

export type AgentOpenSessionResultCode =
  | 'NO_WORKSPACE'
  | 'WORKSPACE_MISMATCH'
  | 'DRAFT_CONFLICT'
  | 'CREATE_FAILED'
  | 'WINDOW_UNAVAILABLE'
  | 'TIMEOUT'
  | 'INVALID_INPUT'

export interface AgentOpenSessionResult {
  requestId: string
  ok: boolean
  mode?: 'draft' | 'started'
  sessionId?: string | null
  focused?: boolean
  code?: AgentOpenSessionResultCode
  message?: string
}

export function normalizeAgentOpenSessionHarness(
  value: unknown,
): AgentOpenSessionHarness | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toLowerCase()
  if (!normalized) return undefined
  if (normalized === 'agy') return 'antigravity'
  if (normalized === 'claude') return 'claude-code'
  return harnessSet.has(normalized) ? (normalized as AgentOpenSessionHarness) : undefined
}

export function parseAgentOpenSessionRequest(value: unknown): AgentOpenSessionRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (
    (record.worktree !== undefined &&
      (record.workspaceKind !== 'local' ||
        !delegationWorktreeSchema.safeParse(record.worktree).success)) ||
    !isBoundedIpcEventString(record['requestId'], 128) ||
    (record['workspaceKind'] !== 'local' && record['workspaceKind'] !== 'codexhost') ||
    !isBoundedIpcEventString(record['workspaceKey'], 32_768) ||
    !isBoundedIpcEventString(record['sourceConversationId'], 512) ||
    typeof record['send'] !== 'boolean' ||
    typeof record['focus'] !== 'boolean'
  ) {
    return null
  }
  if (
    record['title'] !== undefined &&
    !isBoundedIpcEventString(record['title'], MAX_AGENT_OPEN_SESSION_TITLE_CHARS, {
      allowEmpty: true,
    })
  ) {
    return null
  }
  if (
    record['prompt'] !== undefined &&
    !isBoundedIpcEventString(record['prompt'], MAX_AGENT_OPEN_SESSION_PROMPT_CHARS, {
      allowEmpty: true,
    })
  ) {
    return null
  }
  if (record['harness'] !== undefined && !harnessSet.has(String(record['harness']))) {
    return null
  }
  return {
    ...(typeof record.worktree === 'string' ? { worktree: record.worktree } : {}),
    requestId: record['requestId'] as string,
    workspaceKind: record['workspaceKind'],
    workspaceKey: record['workspaceKey'] as string,
    sourceConversationId: record['sourceConversationId'] as string,
    ...(typeof record['title'] === 'string' && record['title'].trim()
      ? { title: record['title'].trim() }
      : {}),
    ...(typeof record['prompt'] === 'string' && record['prompt'].trim()
      ? { prompt: record['prompt'] }
      : {}),
    send: record['send'],
    ...(record['harness'] !== undefined
      ? { harness: record['harness'] as AgentOpenSessionHarness }
      : {}),
    focus: record['focus'],
  }
}

export const agentOpenSessionResponseSchema = z.strictObject({
  requestId: z.string().trim().min(1).max(128),
  ok: z.boolean(),
  mode: z.enum(['draft', 'started']).optional(),
  sessionId: z.string().min(1).max(512).nullable().optional(),
  focused: z.boolean().optional(),
  code: z
    .enum([
      'NO_WORKSPACE',
      'WORKSPACE_MISMATCH',
      'DRAFT_CONFLICT',
      'CREATE_FAILED',
      'WINDOW_UNAVAILABLE',
      'TIMEOUT',
      'INVALID_INPUT',
    ])
    .optional(),
  message: z.string().max(1_024).optional(),
})

export function toLocalRuntimeBinding(
  harness?: AgentOpenSessionHarness,
): AgentRuntimeBinding | undefined {
  switch (harness) {
    case 'codex':
      return { kind: 'codex' }
    case 'claude-code':
      return { kind: 'claude-code' }
    case 'claude-local':
      return { kind: 'claude-local' }
    case 'antigravity':
      return AGY_BINDING
    case 'opencode':
      return OPEN_CODE_BINDING
    default:
      return undefined
  }
}
