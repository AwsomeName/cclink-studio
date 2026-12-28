import { localHandoffKindSchema } from '../agent-handoff'
import { z } from 'zod'
import type { BotDecision } from './bot-supervisor-decision'

export const botScope = z.enum(['project', 'host'])
export type BotScope = z.infer<typeof botScope>
export const botStatus = z.enum([
  'draft',
  'running',
  'paused_by_user',
  'blocked',
  'waiting_review',
  'done',
  'dropped',
])
export type BotStatus = z.infer<typeof botStatus>
export const botId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/)
export const supervisorRefSchema = z.strictObject({ scope: botScope, taskId: botId, stepId: botId })
export type SupervisorRef = z.infer<typeof supervisorRefSchema>
export const botSessionMode = z.enum(['readonly', 'worktree', 'inplace-locked'])
export const botAffairMode = z.enum(['research', 'code'])
// Keep old steps readable without granting new dispatches.
export const ledgerAffairMode = botAffairMode.or(z.literal('period'))
const sessionId = (prefix: string) =>
  z
    .string()
    .refine((id) => id.startsWith(prefix) && z.uuid().safeParse(id.slice(prefix.length)).success)
export const workerId = sessionId('bot-worker-')
export const decisionId = sessionId('bot-decide-')
export const managedSessionSchema = supervisorRefSchema.extend({
  managedBy: z.literal('bot'),
  mode: botSessionMode,
  worktreePath: z.string().min(1).optional(),
  generation: z.number().int().nonnegative(),
  pausedAt: z.iso.datetime().optional(),
})
export type BotManagedSession = z.infer<typeof managedSessionSchema>
export interface BotStep {
  id: string
  done: boolean
  kind: 'session' | 'affair'
  mode: z.infer<typeof botSessionMode> | z.infer<typeof ledgerAffairMode>
  target: string
  attempts: number
  description: string
}
export interface BotSupervisionDocument {
  id: string
  scope: BotScope
  status: BotStatus
  verify_commands: string[]
  updated: string
  steps: BotStep[]
  log: string[]
  source: string
}
export type BotErrorCode =
  | 'INVALID_LEDGER'
  | 'INVALID_TRANSITION'
  | 'SECRET_DETECTED_IN_DECLARATIVE_FILE'
  | 'PRIVILEGE_ESCALATION_BLOCKED'
  | 'UNSAFE_PATH'
  | 'PROJECT_IDENTITY_MISMATCH'
  | 'TASK_IDENTITY_MISMATCH'
  | 'STALE_REVISION'
  | 'INVALID_STATE'
  | 'NOT_ENABLED'
  | 'SESSION_NOT_MANAGED'
export interface BotIssue {
  code: BotErrorCode
  message: string
  file?: string
  line?: number
}
export type BotTaskSnapshot = { file: string; hash: string } & (
  | { readOnly: false; document: BotSupervisionDocument; canResetBaseline?: boolean }
  | { readOnly: true; preview?: BotSupervisionDocument; taskId?: string; error: BotIssue }
)
export interface BotDiffSnapshot {
  exitCodes?: number[]
  taskId: string
  stepId: string
  files: { path: string; added: number; removed: number }[]
  revision: string
}
export interface BotSupervisorDiagnosticsSnapshot {
  scope: BotScope
  enabledProjectKeys: string[]
  activeTaskIds: string[]
  issues: BotIssue[]
  recentDecisions: {
    taskId?: string
    trigger: 'start' | 'terminal' | 'instruction' | 'resume'
    durationMs: number
    action?: BotDecision['action']
    exitCode?: number
    reason?: 'circuit_broken' | 'interrupted' | 'invalid_decision'
    worktree?: 'ready' | 'missing' | 'conflict'
  }[]
}

export const botSlotsSchema = z.strictObject({
  worker: localHandoffKindSchema,
  decision: z.enum(['codex', 'claude-local', 'claude-code']),
})
export type BotSlots = z.infer<typeof botSlotsSchema>
export interface BotProjectSnapshot {
  slots?: BotSlots
  pendingCount?: number
  projectId: string
  enabled: boolean
  tasks: BotTaskSnapshot[]
  diagnostics: BotSupervisorDiagnosticsSnapshot
  sessions: {
    id: string
    taskId: string
    stepId: string
    managedBy: 'bot'
    paused: boolean
    treeMissing?: boolean
  }[]
  stages: Record<string, 'deciding' | 'monitoring' | 'verifying' | 'merging'>
}
