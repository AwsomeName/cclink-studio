import type { PromptSuggestionRequest, PromptSuggestionResult } from './prompt-suggestion'
export interface ClaudeSystemInitEvent {
  type: 'system'
  subtype: 'init'
  session_id: string
  model: string
  tools: string[]
}

export interface ClaudeStreamEvent {
  type: 'stream_event'
  event: {
    type: string
    index?: number
    delta?: {
      type: string
      text?: string
      thinking?: string
      partial_json?: string
    }
    content_block?: {
      type: string
      text?: string
      thinking?: string
      id?: string
      name?: string
      input?: Record<string, unknown>
    }
    message?: { id: string; role: string; content: unknown[] }
  }
  session_id: string
}

export interface ClaudeAssistantEvent {
  type: 'assistant'
  message: {
    id: string
    role: 'assistant'
    content: Array<{
      type: string
      text?: string
      thinking?: string
      id?: string
      name?: string
      input?: unknown
    }>
  }
  session_id: string
}

export interface ClaudeUserEvent {
  type: 'user'
  message: {
    id?: string
    role: 'user'
    content: Array<{
      type: string
      tool_use_id?: string
      content?: unknown
      is_error?: boolean
    }>
  }
  session_id: string
}

export interface ClaudeResultEvent {
  type: 'result'
  subtype: string
  is_error: boolean
  duration_ms: number
  num_turns: number
  result?: string
  session_id: string
  total_cost_usd: number
}

export type ClaudeEvent =
  | ClaudeSystemInitEvent
  | ClaudeStreamEvent
  | ClaudeAssistantEvent
  | ClaudeUserEvent
  | ClaudeResultEvent

export interface AgentPromptSuggestion {
  type: 'prompt_suggestion'
  conversationId: string
  runId: string
  workspaceKey: string
  suggestion: string
}

export interface ClaudeStreamEventData {
  suggestion?: string
  workspaceKey?: string
  /** Actual main-owned binding for this exact run, including automatic task selection. */
  runtimeBinding?: import('./agent-runtime').AgentRuntimeBinding
  supplementSupported?: boolean
  supplementViaRestart?: boolean
  supplementMessageId?: string
  type: string
  conversationId?: string
  runId?: string
  /** Runtime/API/model compatibility identity for safely persisting SDK sessions. */
  sessionCompatibilityFingerprint?: string | null
  operation?: 'message' | 'compact'
  subtype?: string
  recovered?: boolean
  session_id?: string
  status?: 'compacting' | 'requesting' | null
  compact_result?: 'success' | 'failed'
  compact_error?: string
  compact_failure_code?: import('./agent-failure').ContextCompactionFailureCode
  compact_metadata?: {
    trigger: 'manual' | 'auto'
    /** Absent when the runtime does not know the size before compacting. */
    pre_tokens?: number
    post_tokens?: number
  }
  contextUsage?: AgentContextUsageSnapshot
  event?: {
    type: string
    index?: number
    delta?: { type: string; text?: string; thinking?: string; partial_json?: string }
    content_block?: {
      type: string
      text?: string
      thinking?: string
      id?: string
      name?: string
      input?: Record<string, unknown>
    }
    message?: { id: string; role: string; content: unknown[] }
  }
  message?: ClaudeAssistantEvent['message'] | ClaudeUserEvent['message']
}

export interface ClaudeResultEventData {
  conversationId?: string
  runId?: string
  operation?: 'message' | 'compact'
  subtype: string
  is_error: boolean
  duration_ms: number
  result?: string
  session_id: string
  total_cost_usd: number
}

export interface StudioAgentStreamEventData {
  protocol: 'studio-agent-event-v1'
  conversationId?: string
  runId?: string
  sessionCompatibilityFingerprint?: string | null
  event: {
    type: 'session' | 'text-delta' | 'thought-delta' | 'tool' | 'notice'
    [key: string]: unknown
  }
}

export interface StudioAgentResultEventData {
  protocol: 'studio-agent-event-v1'
  conversationId?: string
  runId?: string
  sessionCompatibilityFingerprint?: string | null
  result?: string
  session_id?: string
  is_error?: boolean
  event: {
    type: 'complete'
    [key: string]: unknown
  }
}

export type AgentScope =
  | { kind: 'all' }
  | { kind: 'android' }
  | { kind: 'editor' }
  | { kind: 'browser'; instanceId: string }

export interface ToolConfirmationRequest {
  id: string
  conversationId?: string
  runId?: string
  toolName: string
  summary: ToolConfirmationSummaryRow[]
  riskLevel: 'read' | 'write' | 'destructive'
  /** false 表示该操作每次都必须单独确认。 */
  allowAlways?: boolean
  /** 主进程生成的静态守卫说明（如删除/终止类原因）；不承载工具参数。 */
  guard?: string
}

export interface ToolConfirmationSummaryRow {
  label: string
  value: string
  monospace?: boolean
}

export type AgentCapabilityName =
  | 'cloud-storage'
  | 'agent-backend'
  | 'browser'
  | 'editor'
  | 'terminal'
  | 'android'
  | 'agent-device'
  | 'meshy'
  | 'image-generation'
  | 'data-source'
  | 'hardware'
  | 'cad'
  | 'cclink'
  | 'scheduled-task'
  | 'mcp'

export type AgentCapabilityState = 'ready' | 'degraded' | 'unavailable' | 'failed'

export interface AgentCapabilityStatus {
  name: AgentCapabilityName
  label: string
  state: AgentCapabilityState
  /** 兼容旧 renderer；仅 ready 状态为 true。 */
  available: boolean
  reason?: string
  updatedAt: number
}

export interface InterruptedDelegation {
  id: string
  child: string
  origin: 'local' | 'codexhost'
  at: number
  action: 'ready' | 'review'
  reason?: 'advanced' | 'missing' | 'authorization' | 'offline' | 'unknown'
}

export interface AgentCommandResult {
  /** Allows a second window to recognize a cached receipt for the original Run. */
  resumeOperationId?: string
  reason?: 'unknown' | 'busy'
  invalidAffairIds?: string[]
  success: boolean
  error?: string
  /** Studio Key 通道 Claude 运行时不可用时的错误码，renderer 据此给出启用入口。 */
  runtimeErrorCode?: import('./claude-runtime').ClaudeRuntimeErrorCode
  configurationReceipt?: import('./agent-conversation').AgentRunConfigurationReceipt
}

export const MAX_AGENT_MESSAGE_LENGTH = 1024 * 1024
export const MAX_SUPPLEMENT_LENGTH = 8192
/** Local transport bound: the typed text above plus the page reference sent with it. */
export const MAX_LOCAL_SUPPLEMENT_LENGTH = MAX_SUPPLEMENT_LENGTH + 32 * 1024

export interface AgentSupplementInput {
  runId: string
  messageId: string
  content: string
}

export interface AgentSupplementResult {
  status: 'received' | 'rejected' | 'unknown'
  error?: string
}

export type AgentRuntimeRunStatus = 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled'

export interface AgentContextBoundary {
  runId: string
  startedAt?: number
  workspaceKey: string | null
  runtimeBindingKey?: string
  sessionId: string | null
  sessionCompatibilityFingerprint: string | null
}

/** 主进程持久拥有的单轮运行事实。原生会话只在读取时投影，不写入运行历史。 */
export interface AgentRuntimeRunRecord {
  contextReset?: true
  contextEstablished?: true
  startRejected?: true
  contextBoundary?: AgentContextBoundary | null
  /** Main-issued restriction, never accepted from the incoming message. */
  boardDesign?: true
  /** Main-process permission at run start, absent on historical records. */
  permissionMode?: import('./settings-constants').PermissionMode
  conversationId: string
  runId: string
  status: AgentRuntimeRunStatus
  workspaceKey: string | null
  startedAt: number
  updatedAt: number
  completedAt: number | null
  errorCode?: string
  errorMessage?: string
}

export interface AgentAbortResult {
  accepted: boolean
  run: AgentRuntimeRunRecord | null
  error?: string
}

export interface AgentContextUsageCategory {
  name: string
  tokens: number
  color?: string
  isDeferred?: boolean
}

/** 运行时上报的当前上下文窗口占用快照。 */
export interface AgentContextUsageSnapshot {
  totalTokens: number
  maxTokens: number
  rawMaxTokens: number
  percentage: number
  model: string
  categories: AgentContextUsageCategory[]
  autoCompactThreshold: number | null
  /** null: the runtime does not say whether it compacts by itself. */
  isAutoCompactEnabled: boolean | null
  capturedAt: number
}

export interface AgentCompactConversationPayload {
  runId?: string
  sessionId: string
  sessionCompatibilityFingerprint?: string | null
  configuration: import('./agent-conversation').AgentConversationConfiguration
  workspaceRef?: import('./workspace-ref').WorkspaceRef
  instructions?: string
}

export interface AgentStatus {
  contextBoundary?: AgentContextBoundary | null
  connected: boolean
  /** 当前会话是否仍有一轮 Agent 查询在执行。 */
  busy?: boolean
  /** 当前正在执行的运行实例。 */
  runId?: string | null
  sessionId: string | null
  codexDiagnostic?: import('./codex-runtime').CodexRuntimeDiagnostic
  runtimeBinding?: import('./agent-runtime').AgentRuntimeBinding
  /** Runtime/API/model identity that must match before restoring sessionId. */
  sessionCompatibilityFingerprint?: string | null
  /** Configuration currently bound to this conversation. */
  conversationConfiguration?: import('./agent-conversation').AgentConversationConfiguration
  /** Files the latest run could reach (ADR 0060); absent before the first run. */
  fileScope?: 'machine' | 'workspace'
  permissionMode?: import('./settings-constants').PermissionMode
  /** Safe, path-free facts for status UI and copied diagnostics. */
  runtimeProvenance?: import('./claude-runtime').ClaudeRuntimeProvenance | null
  /** Process-local random reference for redacted diagnostic correlation. */
  sessionRef?: string | null
  ready?: boolean
  /** Claude 原生调度封锁的安全诊断；不包含用户命令或文件正文。 */
  nativeSchedulingPolicy?: {
    enforced: boolean
    policyVersion?: number
    deniedToolCount: number
    loopSkillDisabled: boolean
    sdkSkillOverride: 'off'
    preToolUseGuard: boolean
  }
}

export interface ExternalMcpCredentialInput {
  env?: Record<string, string>
  headers?: Record<string, string>
}

/** Renderer -> main mutation input. Secret values are accepted only on this write path. */
export interface ExternalMcpServerInput {
  name: string
  transport: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  url?: string
  enabled: boolean
  /** undefined preserves an existing revision; null explicitly clears it. */
  credentials?: ExternalMcpCredentialInput | null
}

/** Main -> Renderer projection. It must never contain env/header values or a credentialRef. */
export interface ExternalMcpServer {
  serverId: string
  name: string
  transport: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  url?: string
  enabled: boolean
  credentialConfigured: boolean
  credentialMissing: boolean
  runtimeStatus?: string
  envKeys: string[]
  headerNames: string[]
}

export interface ExternalMcpServerSummary {
  name: string
  transport: 'stdio' | 'http' | 'sse'
  enabled: boolean
}

export type AgentToolRisk = 'read' | 'write' | 'destructive'

export interface AgentToolSummary {
  name: string
  description: string
  risk: AgentToolRisk
}

export interface AgentToolModuleStatus {
  id: string
  label: string
  description: string
  enabled: boolean
  available: boolean
  reason?: string
  toolCount: number
  tools: AgentToolSummary[]
}

export interface AgentApiContract {
  supplement(conversationId: string, input: AgentSupplementInput): Promise<AgentSupplementResult>
  sendMessage: {
    (message: string): Promise<AgentCommandResult>
    (conversationId: string, message: string): Promise<AgentCommandResult>
  }
  abort(conversationId: string, runId: string): Promise<AgentAbortResult>
  getStatus(conversationId?: string): Promise<AgentStatus>
  getRunStatus(conversationId: string, runId: string): Promise<AgentRuntimeRunRecord | null>
  setScope: {
    (scope: AgentScope): Promise<boolean>
    (conversationId: string, scope: AgentScope): Promise<boolean>
  }
  getScope(conversationId?: string): Promise<AgentScope>
  resetSession(conversationId?: string): Promise<void>
  restoreConversation(
    conversationId: string,
    sessionId: string | null,
    configuration: import('./agent-conversation').AgentConversationConfiguration,
    sessionCompatibilityFingerprint?: string | null,
    skills?: import('./agent-skill').AgentSkillRef[],
    runtimeBinding?: import('./agent-runtime').AgentRuntimeBinding,
    workspaceRef?: import('./workspace-ref').WorkspaceRef,
  ): Promise<void>
  installSkill(skillId: string): Promise<import('./agent-skill').AgentSkillSummary[]>
  listSkills(): Promise<import('./agent-skill').AgentSkillSummary[]>
  /** 当前会话可透传的后端原生 “/” 命令（ADR 0032）。 */
  listCommands(conversationId?: string): Promise<import('./agent-command').AgentCommandSummary[]>
  /** 查询指定本机算力位的真实可用模型目录。 */
  listModels(
    runtimeKey: import('./agent-model').LocalModelRuntimeKey,
    options?: { force?: boolean },
  ): Promise<import('./agent-model').AgentRuntimeModelCatalog>
  closeConversation(conversationId: string): Promise<void>
  getContextUsage(conversationId?: string): Promise<AgentContextUsageSnapshot | null>
  compactConversation(
    conversationId: string,
    payload: AgentCompactConversationPayload,
  ): Promise<AgentCommandResult>

  onStreamEvent(
    callback: (event: ClaudeStreamEventData | StudioAgentStreamEventData) => void,
  ): () => void
  onComplete(
    callback: (result: ClaudeResultEventData | StudioAgentResultEventData) => void,
  ): () => void
  onError(
    callback: (error: {
      message: string
      code?: string
      conversationId?: string
      runId?: string
      operation?: 'message' | 'compact'
    }) => void,
  ): () => void
  onRunStatus(callback: (run: AgentRuntimeRunRecord) => void): () => void
  /** Runs Studio's main process starts itself, announced before they begin. */
  onExternalRun(callback: (event: import('./ipc/agent').AgentExternalRunEvent) => void): () => void

  getCapabilities(): Promise<AgentCapabilityStatus[]>
  /** Short real generation with the local runtime: proves login and quota, not just install. */
  requestPromptSuggestion(input: PromptSuggestionRequest): Promise<PromptSuggestionResult>
  cancelPromptSuggestion(requestId: string): Promise<void>
  probeRuntime(): Promise<{ ok: boolean; error?: string; elapsedMs: number }>
  listToolModules(): Promise<AgentToolModuleStatus[]>
  setToolModuleEnabled(moduleId: string, enabled: boolean): Promise<AgentCommandResult>

  onRequestConfirmation(callback: (request: ToolConfirmationRequest) => void): () => void
  onConfirmationsInvalidated(
    callback: (event: import('./ipc/agent').AgentConfirmationsInvalidatedEvent) => void,
  ): () => void
  resolveToolConfirmation(id: string, approved: boolean, alwaysAllow?: boolean): Promise<void>
  onSessionViewRequest(
    callback: (request: import('./ipc/agent-session-view').SessionViewRequest) => void,
  ): () => void
  resolveSessionView(
    response: import('./ipc/agent-session-view').SessionViewResponse,
  ): Promise<void>
  onSessionListRequest(
    callback: (request: import('./ipc/agent-session-view').SessionListRequest) => void,
  ): () => void
  resolveSessionList(
    response: import('./ipc/agent-session-view').SessionListResponse,
  ): Promise<void>
  onOpenSessionRequest(
    callback: (request: import('./ipc/agent-session-open').AgentOpenSessionRequest) => void,
  ): () => void
  resolveOpenSession(
    response: import('./ipc/agent-session-open').AgentOpenSessionResult,
  ): Promise<void>
  listReviews(): Promise<import('./ai-review').ReviewRow[]>
  onReviewsChanged(callback: () => void): () => void
  getPermissionMode(): Promise<import('./settings-constants').PermissionMode>
  setPermissionMode(mode: import('./settings-constants').PermissionMode): Promise<void>

  mcpDirectory(
    input: import('./mcp-directory').DirectoryQuery,
  ): Promise<import('./mcp-directory').DirectoryPage>
  listMcpServers(): Promise<ExternalMcpServer[]>
  addMcpServer(server: ExternalMcpServerInput): Promise<AgentCommandResult>
  removeMcpServer(name: string): Promise<boolean>
  updateMcpServer(name: string, updates: Partial<ExternalMcpServerInput>): Promise<boolean>
  copyMcpServer(name: string, newName: string): Promise<boolean>
  reloadMcpConfig(): Promise<ExternalMcpServerSummary[]>
}
