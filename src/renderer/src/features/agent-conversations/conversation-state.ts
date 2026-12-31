import { ordinaryAgentChat } from '@shared/agent-handoff'
import { newLocalRuntime } from './runtime-default'
import type { QueueMessage } from './conversation-queue'
import type { AgentContextUsageSnapshot } from '@shared/agent-protocol'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type { AgentImageAttachment } from '@shared/ipc/agent'
import {
  isRetiredRuntimeBinding,
  RETIRED_ACP_MESSAGE,
  DEFAULT_AGENT_RUNTIME_BINDING,
  NEW_LOCAL_AGENT_RUNTIME_BINDING,
  type AgentRuntimeBinding,
} from '@shared/agent-runtime'
import {
  createDefaultAgentConversationConfiguration,
  type AgentConversationConfiguration,
  type AgentRunConfigurationReceipt,
} from '@shared/agent-conversation'
import type {
  AgentBackendState,
  AgentMessage,
  AgentMountedResource,
  AgentMountedSkill,
  AgentScope,
  ConversationRuntimeRef,
  ConversationSurface,
  ToolConfirmationRequest,
} from '../../types'

export type AgentRunStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export type AgentRunTerminalReason =
  | 'completed'
  | 'error'
  | 'stream-ended'
  | 'cancelled'
  | 'runtime-lost'
  | 'runtime-unavailable'

export interface AgentContextCompactionState {
  status: 'idle' | 'compacting' | 'completed' | 'failed'
  trigger: 'manual' | 'auto' | null
  preTokens: number | null
  postTokens: number | null
  error: string | null
  /** Main-process classification; optional for snapshots written by older versions. */
  errorCode?: string | null
  updatedAt: number | null
}

export interface PendingMessageResources {
  mountedResources: AgentMountedResource[]
  /** The original target was removed. Editing creates a new user-confirmed snapshot. */
  browserTargetLost?: boolean
}

export interface QueuedAgentMessage extends QueueMessage, PendingMessageResources {
  reference?: import('./message-reference').MessageReference
  createdAt: number
  contextKey: string
  /** Image bodies are transient; restored entries require reattachment. */
  missingImages?: boolean
  /** Correlates a late supplement receipt with this exact waiting row. */
  supplementMessageId?: string
}

export function conversationQueueContextKey(conversation: AgentConversationState): string {
  return JSON.stringify([
    conversation.runtime,
    conversation.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING,
    conversation.modelOverride === undefined ? 'inherit' : conversation.modelOverride,
    conversation.scope,
    conversation.configuration,
    conversation.mountedSkills,
  ])
}

export interface ConversationBranch {
  sourceId: string
  messageId: string
  initialTitle: string
}

export interface AgentConversationState {
  delegationParentId?: string
  delegationWorktree?: string
  managedBy?: 'user' | 'bot'
  supervisorRef?: import('@shared/bot-supervisor/bot-supervisor-types').SupervisorRef
  branch?: ConversationBranch
  branchPoints?: { messageId: string; runId: string }[]
  id: string
  title: string
  annotation?: string
  /** Hub repository or local directory. null denotes a normal thread, absent in legacy snapshots. */
  hubSource?: string | null
  viewedCompletionAt?: number
  surface: ConversationSurface
  runtime: ConversationRuntimeRef
  remoteReview?: import('@shared/agent-handoff').ReviewReceipt
  defaultRuntimeNotice?: string
  handoff?: import('./handoff').HandoffOptions
  runtimeBinding?: AgentRuntimeBinding
  /** Per-conversation model override: undefined inherits runtime default; null explicitly follows tool default. */
  modelOverride?: string | null
  /** Model effective for the matching live run (for next-turn indicator). */
  runModel?: { runId: string; modelId: string | null }
  configuration: AgentConversationConfiguration
  lastRunConfigurationReceipt: AgentRunConfigurationReceipt | null
  messages: AgentMessage[]
  input: string
  /** In-memory only. A removed pill can return with the same UUID through undo. */
  markdownImages?: { image: AgentImageAttachment; owners: string[] }[]
  productContext?: import('./product-composer').ProductContext
  /** Window only. The empty key is the ordinary composer. */
  productAttachments?: Record<string, import('./composer-material').ComposerMaterial>
  productBaseInput?: string
  productDrafts?: Record<string, string>
  /** Window-only stash while the Bot composer is showing an affair draft. */
  deskBaseDraft?: {
    input: string
    mountedResources: AgentMountedResource[]
    pendingImages?: AgentImageAttachment[]
  }
  /** The retired affair composer has been read, so an empty input can clear its saved draft. */
  affairDraftLoaded?: true
  loading: boolean
  backendState: AgentBackendState
  runStatus?: AgentRunStatus
  activeRunId?: string | null
  /** Only projected from main for the matching live run. */
  runPermission?: { runId: string; mode: import('@shared/settings-constants').PermissionMode }
  supplementSupported?: boolean
  supplementViaRestart?: boolean
  activeRunSupplementContextKey?: string
  /** Identity and start time survive terminal events so delayed IPC cannot reopen a run. */
  lastRunId?: string
  lastRunStartedAt?: number
  lastRunEventAt?: number | null
  lastRunTerminalReason?: AgentRunTerminalReason | null
  sessionId: string | null
  /** 创建 sessionId 时的运行时/API/模型指纹；旧快照可缺省。 */
  importedFrom?: import('@shared/agent-conversation-persistence').ImportedFrom
  sessionCompatibilityFingerprint?: string | null
  streamingMessageId: string | null
  lastCost: number | null
  contextUsage: AgentContextUsageSnapshot | null
  contextCompaction: AgentContextCompactionState
  scope: AgentScope
  mountedResources: AgentMountedResource[]
  /** Full image data is transient and is removed before workspace persistence. */
  pendingImages?: AgentImageAttachment[]
  /** Transient reference to this Run's original user message, for explicit retry on failure. */
  activeImageDraft?: PendingMessageResources & {
    runId: string
    messageId: string
    productOrigin?: import('./product-composer').ProductContext | null
    text?: string
    contextKey: string
    reference?: QueuedAgentMessage['reference']
    queueOrigin?: Pick<
      QueuedAgentMessage,
      'id' | 'createdAt' | 'content' | 'afterCancellation' | 'reference'
    >
  }
  queuedMessages?: QueuedAgentMessage[]
  queuedMessageDispatchId?: string | null
  messageQueuePauseReason?: string | null
  mountedSkills: AgentMountedSkill[]
  createdAt: number
  updatedAt: number
  archivedAt: number | null
}

export function unseenCompletionAt(conversation: AgentConversationState): number | undefined {
  const at = conversation.lastRunEventAt
  return conversation.runStatus === 'completed' && at && at !== conversation.viewedCompletionAt
    ? at
    : undefined
}

export function acpFollowUpBlock(conversation: AgentConversationState): string | null {
  if (isRetiredRuntimeBinding(conversation.runtimeBinding)) return RETIRED_ACP_MESSAGE
  if (conversation.runtimeBinding?.kind !== 'acp') return null
  return conversation.sessionId &&
    (conversation.supplementViaRestart || conversation.supplementSupported)
    ? null
    : '当前任务尚未就绪，暂不能改变方向'
}

export function conversationBusyStatus(
  conversation: AgentConversationState,
  pending: readonly ToolConfirmationRequest[],
): '待确认' | '运行中' | null {
  if (pending.some((request) => request.conversationId === conversation.id)) return '待确认'
  return conversation.loading ||
    conversation.activeRunId ||
    ['starting', 'running', 'cancelling'].includes(conversation.runStatus ?? '')
    ? '运行中'
    : null
}

export const DEFAULT_CONVERSATION_ID = 'agent-default'

/** A failed launch without a native Session can be retried with another runtime. */
export function canChangeConversationRuntime(
  conversation: AgentConversationState | undefined,
): boolean {
  // ADR 0028: a retired Codex ACP conversation may always move to a native runtime when idle.
  if (
    conversation &&
    isRetiredRuntimeBinding(conversation.runtimeBinding) &&
    !conversation.loading &&
    !conversation.activeRunId &&
    !conversation.streamingMessageId &&
    !conversation.queuedMessageDispatchId
  )
    return true
  if (
    !conversation ||
    conversation.loading ||
    conversation.activeRunId ||
    conversation.sessionId ||
    conversation.streamingMessageId ||
    conversation.queuedMessageDispatchId
  )
    return false
  return (
    !conversation.messages.some((message) => message.role === 'user') ||
    conversation.runStatus === 'failed'
  )
}

function createWelcomeMessage(): AgentMessage {
  return {
    id: 'welcome',
    role: 'assistant',
    content: [
      {
        type: 'text',
        text: '你好！我是 CCLink Studio 的本地 Agent。\n\n你可以用自然语言和我对话，我会帮你完成代码、文档和本地工作区任务。新建本地会话默认使用 Codex，也可以在发送第一条消息前选择 Claude Code。',
      },
    ],
    rawText:
      '你好！我是 CCLink Studio 的本地 Agent。\n\n你可以用自然语言和我对话，我会帮你完成代码、文档和本地工作区任务。新建本地会话默认使用 Codex，也可以在发送第一条消息前选择 Claude Code。',
    timestamp: Date.now(),
  }
}

export function createAgentConversationState(
  id = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  options: {
    supervisorRef?: AgentConversationState['supervisorRef']
    surface?: ConversationSurface
    hubSource?: string
    runtime?: ConversationRuntimeRef
    runtimeBinding?: AgentRuntimeBinding
    modelOverride?: string | null
    workspaceRef?: WorkspaceRef
    input?: string
    mountedResources?: AgentMountedResource[]
    mountedSkills?: AgentMountedSkill[]
  } = {},
): AgentConversationState {
  const now = Date.now()
  const runtime = options.runtime ?? {
    location: 'local',
    transport: 'local',
    backend: 'cclink-studio-agent',
    ...(options.workspaceRef ? { workspaceRef: options.workspaceRef } : {}),
  }
  return {
    id,
    title: '新会话',
    managedBy: options.supervisorRef ? 'bot' : 'user',
    supervisorRef: options.supervisorRef,
    hubSource: options.hubSource ?? null,
    surface: options.surface ?? 'assistant-panel',
    runtime,
    ...(options.runtimeBinding
      ? { runtimeBinding: options.runtimeBinding }
      : runtime.location !== 'local'
        ? { runtimeBinding: DEFAULT_AGENT_RUNTIME_BINDING }
        : runtime.workspaceRef?.kind === 'remote' || options.supervisorRef || !ordinaryAgentChat(id)
          ? { runtimeBinding: NEW_LOCAL_AGENT_RUNTIME_BINDING }
          : newLocalRuntime()),
    ...(options.modelOverride !== undefined ? { modelOverride: options.modelOverride } : {}),
    configuration: createDefaultAgentConversationConfiguration(now),
    lastRunConfigurationReceipt: null,
    messages: [createWelcomeMessage()],
    input: options.input ?? '',
    loading: false,
    backendState: 'disconnected',
    runStatus: 'idle',
    activeRunId: null,
    lastRunEventAt: null,
    lastRunTerminalReason: null,
    sessionId: null,
    sessionCompatibilityFingerprint: null,
    streamingMessageId: null,
    lastCost: null,
    contextUsage: null,
    contextCompaction: {
      status: 'idle',
      trigger: null,
      preTokens: null,
      postTokens: null,
      error: null,
      updatedAt: null,
    },
    scope: { kind: 'all' },
    mountedResources: options.mountedResources ?? [],
    pendingImages: [],
    mountedSkills: options.mountedSkills ?? [],
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  }
}
