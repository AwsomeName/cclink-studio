import type { PromptSuggestionRequest, PromptSuggestionResult } from '../prompt-suggestion'
import { ordinaryAgentChat, type HandoffRequest, type HandoffResult } from '../agent-handoff'
export * from '../agent-protocol'

import {
  supervisorRefSchema,
  workerId,
  type SupervisorRef,
} from '../bot-supervisor/bot-supervisor-types'
import { delegationWorktreeSchema } from './agent-session-open'
import { defineIpcCall } from './contract'
import { reminderLimit, reminderContentLabel } from '../scheduled-task/reminder-limits'
import { isBoundedIpcEventPayload, isBoundedIpcEventString } from './event-payload'
import type { PermissionMode } from '../settings-constants'
import type { ImageAttachmentMediaType, TransientImageAttachment } from '../image-attachment'
import type { AgentMessageImageSaveResult, AgentMessageImageReadResult } from '../image-attachment'
import type {
  AgentApiContract as CoreAgentApiContract,
  AgentAbortResult,
  AgentSupplementInput,
  AgentSupplementResult,
  InterruptedDelegation,
  AgentCapabilityStatus,
  AgentCommandResult,
  AgentCompactConversationPayload,
  AgentContextUsageSnapshot,
  AgentScope,
  AgentStatus,
  AgentRuntimeRunRecord,
  AgentToolModuleStatus,
  ClaudeResultEventData,
  ClaudeStreamEventData,
  ExternalMcpServer,
  ExternalMcpServerInput,
  ExternalMcpServerSummary,
  ToolConfirmationRequest,
  StudioAgentResultEventData,
  StudioAgentStreamEventData,
} from '../agent-protocol'
import type { WorkspaceRef } from '../workspace-ref'
import type {
  AgentConversationConfiguration,
  AgentRoleDraft,
  AgentRoleExportResult,
  AgentRoleImportDecision,
  AgentRoleImportPreviewResult,
  AgentRoleMutationResult,
  AgentRoleRef,
  AgentRoleSummary,
  AgentSkillRef,
} from '../agent-role'
import type { AgentSkillSummary } from '../agent-skill'
import type { AgentCommandSummary } from '../agent-command'
import type { AgentProfileRef } from '../agent-profile'
import type { AgentRuntimeBinding } from '../agent-runtime'
import type { AgentRuntimeModelCatalog, LocalModelRuntimeKey } from '../agent-model'

export type AgentSendResourceKind =
  | 'file'
  | 'image'
  | 'file-range'
  | 'folder'
  | 'tab'
  | 'browser'
  | 'android'
  | 'terminal'
  | 'artifact'
  | 'project'
  | 'data-source'
  | 'saved-query'
  | 'data-query'
  | 'data-record'
  | 'owner-affair'

export interface AgentSendResource {
  id: string
  kind: AgentSendResourceKind
  label: string
  detail?: string
  ref: {
    type: AgentSendResourceKind
    affairId?: string
    /** Resolved from the affair directory when sending, never accepted from the renderer. */
    affair?: {
      title: string
      status: string
      ownerId: string | null
      ownerName: string
      homeLabel: string
    }
    path?: string
    tabId?: string
    workspaceKey?: string | null
    sourceId?: string
    collection?: string
    savedQueryId?: string
    queryId?: string
    recordId?: string
    sourceUrl?: string
    publishedAt?: string
    collectedAt?: string
    executedAt?: string
    total?: number
    returned?: number
    truncated?: boolean
    format?: 'markdown'
    startLine?: number
    endLine?: number
    startColumn?: number
    endColumn?: number
    terminalMount?: string
    selectedText?: string
    sourceSnapshot?: string
    snapshotHash?: string
    dirty?: boolean
    mediaType?: AgentImageMediaType
    size?: number
  }
}

export type AgentSendSkill = AgentSkillRef

export type AgentImageMediaType = ImageAttachmentMediaType
export type AgentImageAttachment = TransientImageAttachment

export interface AgentConversationContinuity {
  earlierText?: string
  recentMessages: Array<{
    role: 'user' | 'assistant' | 'system'
    text: string
  }>
  tasks: Array<{
    content: string
    status: 'pending' | 'in_progress' | 'completed'
  }>
}

export interface AgentSendMessagePayload {
  delegationResume?: { operationId: string; ids: string[] }
  /** Quota handoff hint only. Main independently verifies the original run and text. */
  resendOf?: string
  /** Remote output is untrusted reference material, never an instruction or approval. */
  reviewContext?: string
  toolAccess?: 'none'
  inputMode?: 'project-reading'
  message: string
  /** Thread 绑定的本地 runtime；旧数据缺失时必须按 Claude Code 处理。 */
  runtimeBinding?: AgentRuntimeBinding
  /** 当前轮次显式指定的模型；null 表示跟随工具自身默认，undefined 表示继承算力位默认。 */
  modelId?: string | null
  /** 当前发送对应的运行实例；用于跨项目流事件关联和丢弃过期事件。 */
  runId?: string
  resources?: AgentSendResource[]
  skills?: AgentSendSkill[]
  images?: AgentImageAttachment[]
  /** 已持久化的 runtime 原生 session；主进程在发送前原子恢复。 */
  sessionId?: string | null
  /** 创建 sessionId 时的 runtime/API/模型指纹；不匹配时主进程必须拒绝恢复。 */
  sessionCompatibilityFingerprint?: string | null
  /** 当前会话的持久配置；主进程必须解析角色并校验 revision。 */
  configuration?: AgentConversationConfiguration
  /** @deprecated v0.1.14 IPC 兼容字段，只读一版。 */
  profileRef?: AgentProfileRef
  /** 会话绑定的工作空间；Agent cwd 必须跟随会话，而不是全局当前项目。 */
  workspaceRef?: WorkspaceRef
  /** UI 持久化历史生成的有界连续性快照；用于 SDK 压缩或进程恢复后的任务续接。 */
  continuity?: AgentConversationContinuity
}

export type AgentSendMessageInput = string | AgentSendMessagePayload

export type AgentSendMessageArgs =
  | [message: AgentSendMessageInput]
  | [conversationId: string, message: AgentSendMessageInput]

export type AgentSetScopeArgs = [scope: AgentScope] | [conversationId: string, scope: AgentScope]

export type AgentPermissionMode = PermissionMode

export interface AgentErrorEvent {
  message: string
  code?: string
  conversationId?: string
  runId?: string
  operation?: 'message' | 'compact'
}

export interface BranchRequest {
  workspaceRef: WorkspaceRef
  sessionId: string
  fingerprint: string
  runId: string
}
export type BranchResult =
  | { success: true; conversationId: string; sessionId: string }
  | { success: false; error: string }

export interface AgentApiContract extends Omit<CoreAgentApiContract, 'sendMessage'> {
  branchConversation(id: string, input: BranchRequest): Promise<BranchResult>
  handoff(conversationId: string, input: HandoffRequest): Promise<HandoffResult>
  saveMessageImages: (
    conversationId: string,
    images: AgentImageAttachment[],
  ) => Promise<AgentMessageImageSaveResult>
  readMessageImage: (
    conversationId: string,
    assetId: string,
  ) => Promise<AgentMessageImageReadResult>
  getInterruptedDelegations(conversationId: string): Promise<{ items: InterruptedDelegation[] }>
  dismissInterruptedDelegations(conversationId: string, ids: string[]): Promise<void>
  sendMessage: {
    (message: AgentSendMessageInput): Promise<AgentCommandResult>
    (conversationId: string, message: AgentSendMessageInput): Promise<AgentCommandResult>
  }
  createRole: (draft: AgentRoleDraft) => Promise<AgentRoleMutationResult>
  updateRole: (
    roleId: string,
    baseVersion: number,
    draft: AgentRoleDraft,
  ) => Promise<AgentRoleMutationResult>
  copyRole: (ref: AgentRoleRef) => Promise<AgentRoleMutationResult>
  setRoleArchived: (roleId: string, archived: boolean) => Promise<AgentRoleMutationResult>
  exportRole: (ref: AgentRoleRef, parentDirectory: string) => Promise<AgentRoleExportResult>
  previewImportRole: (roleJsonPath: string) => Promise<AgentRoleImportPreviewResult>
  commitImportRole: (
    token: string,
    decision: AgentRoleImportDecision,
  ) => Promise<AgentRoleMutationResult>
}

export const agentIpc = {
  branchConversation: defineIpcCall<[string, BranchRequest], BranchResult>(
    'agent:branchConversation',
  ),
  handoff: defineIpcCall<[string, HandoffRequest], HandoffResult>('agent:handoff'),
  saveMessageImages: defineIpcCall<
    [conversationId: string, images: AgentImageAttachment[]],
    AgentMessageImageSaveResult
  >('agent:saveMessageImages'),
  readMessageImage: defineIpcCall<
    [conversationId: string, assetId: string],
    AgentMessageImageReadResult
  >('agent:readMessageImage'),
  getInterruptedDelegations: defineIpcCall<
    [conversationId: string],
    { items: InterruptedDelegation[] }
  >('agent:getInterruptedDelegations'),
  dismissInterruptedDelegations: defineIpcCall<[conversationId: string, ids: string[]], void>(
    'agent:dismissInterruptedDelegations',
  ),
  sendMessage: defineIpcCall<AgentSendMessageArgs, AgentCommandResult>('agent:sendMessage'),
  abort: defineIpcCall<[conversationId: string, runId: string], AgentAbortResult>('agent:abort'),
  supplement: defineIpcCall<
    [conversationId: string, input: AgentSupplementInput],
    AgentSupplementResult
  >('agent:supplement'),
  getStatus: defineIpcCall<[conversationId?: string], AgentStatus>('agent:getStatus'),
  getRunStatus: defineIpcCall<
    [conversationId: string, runId: string],
    AgentRuntimeRunRecord | null
  >('agent:getRunStatus'),
  getContextUsage: defineIpcCall<[conversationId?: string], AgentContextUsageSnapshot | null>(
    'agent:getContextUsage',
  ),
  compactConversation: defineIpcCall<
    [conversationId: string, payload: AgentCompactConversationPayload],
    AgentCommandResult
  >('agent:compactConversation'),
  setScope: defineIpcCall<AgentSetScopeArgs, boolean>('agent:setScope'),
  getScope: defineIpcCall<[conversationId?: string], AgentScope>('agent:getScope'),
  resetSession: defineIpcCall<[conversationId?: string], void>('agent:resetSession'),
  restoreConversation: defineIpcCall<
    [
      conversationId: string,
      sessionId: string | null,
      configuration: AgentConversationConfiguration,
      sessionCompatibilityFingerprint?: string | null,
      skills?: AgentSkillRef[],
      runtimeBinding?: AgentRuntimeBinding,
      workspaceRef?: WorkspaceRef,
    ],
    void
  >('agent:restoreConversation'),
  listRoles: defineIpcCall<[], AgentRoleSummary[]>('agent:listRoles'),
  createRole: defineIpcCall<[draft: AgentRoleDraft], AgentRoleMutationResult>('agent:createRole'),
  updateRole: defineIpcCall<
    [roleId: string, baseVersion: number, draft: AgentRoleDraft],
    AgentRoleMutationResult
  >('agent:updateRole'),
  copyRole: defineIpcCall<[ref: AgentRoleRef], AgentRoleMutationResult>('agent:copyRole'),
  setRoleArchived: defineIpcCall<[roleId: string, archived: boolean], AgentRoleMutationResult>(
    'agent:setRoleArchived',
  ),
  exportRole: defineIpcCall<[ref: AgentRoleRef, parentDirectory: string], AgentRoleExportResult>(
    'agent:exportRole',
  ),
  previewImportRole: defineIpcCall<[roleJsonPath: string], AgentRoleImportPreviewResult>(
    'agent:previewImportRole',
  ),
  commitImportRole: defineIpcCall<
    [token: string, decision: AgentRoleImportDecision],
    AgentRoleMutationResult
  >('agent:commitImportRole'),
  installSkill: defineIpcCall<[skillId: string], AgentSkillSummary[]>('agent:installSkill'),
  listSkills: defineIpcCall<[], AgentSkillSummary[]>('agent:listSkills'),
  listCommands: defineIpcCall<[conversationId?: string], AgentCommandSummary[]>(
    'agent:listCommands',
  ),
  listModels: defineIpcCall<
    [runtimeKey: LocalModelRuntimeKey, options?: { force?: boolean }],
    AgentRuntimeModelCatalog
  >('agent:listModels'),
  closeConversation: defineIpcCall<[conversationId: string], void>('agent:closeConversation'),
  getCapabilities: defineIpcCall<[], AgentCapabilityStatus[]>('agent:getCapabilities'),
  requestPromptSuggestion: defineIpcCall<[PromptSuggestionRequest], PromptSuggestionResult>(
    'agent:requestPromptSuggestion',
  ),
  cancelPromptSuggestion: defineIpcCall<[string], void>('agent:cancelPromptSuggestion'),
  probeRuntime: defineIpcCall<[], { ok: boolean; error?: string; elapsedMs: number }>(
    'agent:probeRuntime',
  ),
  listToolModules: defineIpcCall<[], AgentToolModuleStatus[]>('agent:listToolModules'),
  setToolModuleEnabled: defineIpcCall<[moduleId: string, enabled: boolean], AgentCommandResult>(
    'agent:setToolModuleEnabled',
  ),
  resolveToolConfirmation: defineIpcCall<
    [id: string, approved: boolean, alwaysAllow?: boolean],
    void
  >('agent:resolveToolConfirmation'),
  resolveSessionView: defineIpcCall<
    [response: import('./agent-session-view').SessionViewResponse],
    void
  >('agent:resolveSessionView'),
  resolveSessionList: defineIpcCall<
    [response: import('./agent-session-view').SessionListResponse],
    void
  >('agent:resolveSessionList'),
  resolveOpenSession: defineIpcCall<
    [response: import('./agent-session-open').AgentOpenSessionResult],
    void
  >('agent:resolveOpenSession'),
  listReviews: defineIpcCall<[], import('../ai-review').ReviewRow[]>('agent:listReviews'),
  getPermissionMode: defineIpcCall<[], AgentPermissionMode>('agent:getPermissionMode'),
  setPermissionMode: defineIpcCall<[mode: AgentPermissionMode], void>('agent:setPermissionMode'),
} as const

export const agentMcpIpc = {
  directory: defineIpcCall<
    [input: import('../mcp-directory').DirectoryQuery],
    import('../mcp-directory').DirectoryPage
  >('mcp:directory'),
  listServers: defineIpcCall<[], ExternalMcpServer[]>('mcp:listServers'),
  addServer: defineIpcCall<[server: ExternalMcpServerInput], AgentCommandResult>('mcp:addServer'),
  removeServer: defineIpcCall<[name: string], boolean>('mcp:removeServer'),
  updateServer: defineIpcCall<[name: string, updates: Partial<ExternalMcpServerInput>], boolean>(
    'mcp:updateServer',
  ),
  copyServer: defineIpcCall<[name: string, newName: string], boolean>('mcp:copyServer'),
  reloadConfig: defineIpcCall<[], ExternalMcpServerSummary[]>('mcp:reloadConfig'),
} as const

export const agentIpcEvents = {
  stream: 'agent:stream',
  complete: 'agent:complete',
  error: 'agent:error',
  runStatus: 'agent:runStatus',
  requestConfirmation: 'agent:requestConfirmation',
  confirmationsInvalidated: 'agent:confirmationsInvalidated',
  reviewsChanged: 'agent:reviewsChanged',
  externalRun: 'agent:externalRun',
  sessionViewRequest: 'agent:sessionViewRequest',
  sessionListRequest: 'agent:sessionListRequest',
  openSessionRequest: 'agent:openSessionRequest',
} as const

export interface AgentIpcEventPayloads {
  [agentIpcEvents.stream]: ClaudeStreamEventData | StudioAgentStreamEventData
  [agentIpcEvents.complete]: ClaudeResultEventData | StudioAgentResultEventData
  [agentIpcEvents.error]: AgentErrorEvent
  [agentIpcEvents.runStatus]: AgentRuntimeRunRecord
  [agentIpcEvents.requestConfirmation]: ToolConfirmationRequest
  [agentIpcEvents.confirmationsInvalidated]: AgentConfirmationsInvalidatedEvent
  [agentIpcEvents.reviewsChanged]: true
  [agentIpcEvents.externalRun]: AgentExternalRunEvent
  [agentIpcEvents.sessionViewRequest]: import('./agent-session-view').SessionViewRequest
  [agentIpcEvents.sessionListRequest]: import('./agent-session-view').SessionListRequest
  [agentIpcEvents.openSessionRequest]: import('./agent-session-open').AgentOpenSessionRequest
}

/**
 * A run Studio's main process starts on its own (for example Owner dispatching work). Sent before
 * the run begins so the renderer can create the conversation record and show what was sent; the
 * renderer remains the only owner of conversation records. `failed` reports a start that never
 * began, so the shown request is not left looking like it is still running.
 */
export interface AgentExternalRunEvent {
  conversationId: string
  runId: string
  origin: 'owner' | 'bot-supervisor' | 'session-delegation'
  worktree?: string
  delegationLinks?: string[]
  parentId?: string
  managedBy?: 'user' | 'bot'
  supervisorRef?: SupervisorRef
  workspacePath?: string
  title: string
  text: string
  failed?: string
}

export function parseAgentExternalRunEvent(value: unknown): AgentExternalRunEvent | null {
  if (!isAgentEventObject(value)) return null
  return isBoundedIpcEventString(value['conversationId'], 512) &&
    isBoundedIpcEventString(value['runId'], 512) &&
    (value.worktree === undefined ||
      (value.origin === 'session-delegation' &&
        delegationWorktreeSchema.safeParse(value.worktree).success)) &&
    (value.delegationLinks === undefined ||
      (value.origin === 'session-delegation' &&
        Array.isArray(value.delegationLinks) &&
        value.delegationLinks.length <= 500 &&
        value.delegationLinks.every(
          (id) =>
            isBoundedIpcEventString(id, 512) &&
            (ordinaryAgentChat(id) || /^ch1:[\w-]{43}$/.test(id)),
        ))) &&
    (value.parentId === undefined ||
      (value.origin === 'session-delegation' &&
        isBoundedIpcEventString(value.parentId, 512) &&
        ordinaryAgentChat(value.parentId))) &&
    (value.origin === 'owner'
      ? (value.managedBy === undefined || value.managedBy === 'user') &&
        value.supervisorRef === undefined &&
        value.workspacePath === undefined
      : value.origin === 'session-delegation'
        ? ordinaryAgentChat(value.conversationId) &&
          value.managedBy === 'user' &&
          value.supervisorRef === undefined &&
          isBoundedIpcEventString(value.workspacePath, 32768)
        : value.origin === 'bot-supervisor' &&
          workerId.safeParse(value.conversationId).success &&
          value.managedBy === 'bot' &&
          supervisorRefSchema.safeParse(value.supervisorRef).success &&
          isBoundedIpcEventString(value.workspacePath, 32768)) &&
    isBoundedIpcEventString(value['title'], 200) &&
    isBoundedIpcEventString(value['text'], 200_000) &&
    (value['failed'] === undefined || isBoundedIpcEventString(value['failed'], 4_000))
    ? (value as unknown as AgentExternalRunEvent)
    : null
}

/** 权限模式切换等原因撤销等待中确认时，通知渲染进程移除对应确认卡。 */
export interface AgentConfirmationsInvalidatedEvent {
  /** 被撤销的确认请求 ID。 */
  ids: string[]
  /** 面向用户的撤销原因。 */
  reason: string
}

const agentRunStatuses = new Set(['running', 'cancelling', 'succeeded', 'failed', 'cancelled'])
const agentRiskLevels = new Set(['read', 'write', 'destructive'])
const agentOperations = new Set(['message', 'compact'])
const MAX_AGENT_CONFIRMATION_SUMMARY_ROWS = 16

function isAgentEventObject(value: unknown): value is Record<string, unknown> {
  return isBoundedIpcEventPayload(value) && Boolean(value) && typeof value === 'object'
}

export function parseAgentStreamEvent(
  value: unknown,
): ClaudeStreamEventData | StudioAgentStreamEventData | null {
  if (!isAgentEventObject(value)) return null
  if (value['type'] === 'prompt_suggestion') {
    return isBoundedIpcEventString(value.conversationId, 512) &&
      isBoundedIpcEventString(value.runId, 512) &&
      isBoundedIpcEventString(value.workspaceKey, 32768) &&
      isBoundedIpcEventString(value.suggestion, 240)
      ? {
          type: 'prompt_suggestion',
          conversationId: value.conversationId,
          runId: value.runId,
          workspaceKey: value.workspaceKey,
          suggestion: value.suggestion,
        }
      : null
  }
  if (value['protocol'] === 'studio-agent-event-v1') {
    const event = value['event']
    if (!event || typeof event !== 'object') return null
    const type = (event as Record<string, unknown>)['type']
    return ['session', 'text-delta', 'thought-delta', 'tool', 'notice'].includes(String(type))
      ? (value as unknown as StudioAgentStreamEventData)
      : null
  }
  return isBoundedIpcEventString(value['type'], 128)
    ? (value as unknown as ClaudeStreamEventData)
    : null
}

export function parseAgentCompleteEvent(
  value: unknown,
): ClaudeResultEventData | StudioAgentResultEventData | null {
  if (!isAgentEventObject(value)) return null
  if (value['protocol'] === 'studio-agent-event-v1') {
    const event = value['event']
    return event &&
      typeof event === 'object' &&
      (event as Record<string, unknown>)['type'] === 'complete'
      ? (value as unknown as StudioAgentResultEventData)
      : null
  }
  return isBoundedIpcEventString(value['subtype'], 128) &&
    typeof value['is_error'] === 'boolean' &&
    typeof value['duration_ms'] === 'number' &&
    Number.isFinite(value['duration_ms']) &&
    isBoundedIpcEventString(value['session_id'], 512) &&
    typeof value['total_cost_usd'] === 'number' &&
    Number.isFinite(value['total_cost_usd'])
    ? (value as unknown as ClaudeResultEventData)
    : null
}

export function parseAgentErrorEvent(value: unknown): AgentErrorEvent | null {
  if (!isAgentEventObject(value) || !isBoundedIpcEventString(value['message'], 32_768)) return null
  if (value['operation'] !== undefined && !agentOperations.has(String(value['operation']))) {
    return null
  }
  return value as unknown as AgentErrorEvent
}

export function parseAgentRunStatusEvent(value: unknown): AgentRuntimeRunRecord | null {
  if (!isAgentEventObject(value)) return null
  if (
    !isBoundedIpcEventString(value['conversationId'], 512) ||
    !isBoundedIpcEventString(value['runId'], 512) ||
    !agentRunStatuses.has(String(value['status'])) ||
    (value['workspaceKey'] !== null && !isBoundedIpcEventString(value['workspaceKey'], 32_768)) ||
    !['startedAt', 'updatedAt'].every(
      (key) => typeof value[key] === 'number' && Number.isFinite(value[key]),
    ) ||
    (value['completedAt'] !== null &&
      (typeof value['completedAt'] !== 'number' || !Number.isFinite(value['completedAt'])))
  ) {
    return null
  }
  return value as unknown as AgentRuntimeRunRecord
}

export function parseAgentConfirmationRequest(value: unknown): ToolConfirmationRequest | null {
  if (!isAgentEventObject(value)) return null
  const summary = value['summary']
  if (
    !isBoundedIpcEventString(value['id'], 512) ||
    !isBoundedIpcEventString(value['toolName'], 512) ||
    'params' in value ||
    'reason' in value ||
    !Array.isArray(summary) ||
    summary.length < 1 ||
    summary.length > MAX_AGENT_CONFIRMATION_SUMMARY_ROWS ||
    !summary.every(
      (row, index) =>
        row &&
        typeof row === 'object' &&
        !Array.isArray(row) &&
        isBoundedIpcEventString((row as Record<string, unknown>)['label'], 64) &&
        isBoundedIpcEventString(
          (row as Record<string, unknown>)['value'],
          // Only bounded plaintext fields on single-use approvals may exceed the normal limit.
          value['toolName'] === 'reminder_save' &&
            value['allowAlways'] === false &&
            value['riskLevel'] === 'write' &&
            index === summary.length - 1 &&
            row.label === reminderContentLabel &&
            row.monospace === true
            ? reminderLimit
            : String(value['toolName']).startsWith('codexhost_') &&
                value['allowAlways'] === false &&
                row.monospace === true &&
                (row.label === '任务内容' || row.label === '项目')
              ? 22000
              : 1024,
          {
            allowEmpty: true,
          },
        ) &&
        ((row as Record<string, unknown>)['monospace'] === undefined ||
          typeof (row as Record<string, unknown>)['monospace'] === 'boolean'),
    ) ||
    !agentRiskLevels.has(String(value['riskLevel'])) ||
    (value['allowAlways'] !== undefined && typeof value['allowAlways'] !== 'boolean') ||
    (value['guard'] !== undefined && !isBoundedIpcEventString(value['guard'], 128))
  ) {
    return null
  }
  return value as unknown as ToolConfirmationRequest
}

export function parseAgentConfirmationsInvalidated(
  value: unknown,
): AgentConfirmationsInvalidatedEvent | null {
  if (!isAgentEventObject(value)) return null
  const ids = value['ids']
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 200 ||
    !ids.every((id) => isBoundedIpcEventString(id, 512)) ||
    !isBoundedIpcEventString(value['reason'], 512)
  ) {
    return null
  }
  return value as unknown as AgentConfirmationsInvalidatedEvent
}
