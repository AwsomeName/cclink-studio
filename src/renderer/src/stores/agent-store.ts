import { parseMessageParts } from '@shared/message-parts'
import { nextContextUsage } from '../features/agent-conversations/context-compaction'
import { pendingConversationSends } from '../features/agent-conversations/conversation-run-controller'
import { unwrapRemoteIpcErrorMessage } from '../../../shared/agent-error'
import {
  switchProductComposer,
  type ProductContext,
  queuedEditBlock,
} from '../features/agent-conversations/product-composer'
import {
  submissionMessage,
  submitConversationDraft,
} from '../features/agent-conversations/conversation-submission'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from './workspace-store'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { cancelImageImport } from '../features/agent-conversations/image-import-jobs'
import {
  queueFull,
  queueGate,
  insertWaiting,
  pauseAfterEnqueue,
  WAIT_FOR_STOP,
  STOP_PAUSE,
  waitingForStop,
  queueAfterStop,
  pauseReplacements,
  replacementMessage,
  changeWaiting,
} from '../features/agent-conversations/conversation-queue'
import { markConversationDelta } from '../features/agent-conversations/conversation-save-batches'
import { activeProjectSource } from '../features/workspace-open/fixed-spaces-state'
import { isRetryableAttachment, isTransientMount } from '../features/agent-conversations/payload'
import {
  upsertMountedResource,
  pruneBrowserSnapshot,
  withoutClosedBrowserMounts,
} from '../features/agent-conversations/tab-mounts'
import { isOwnerConversationId } from '@shared/legacy-owner'
import {
  recoverFailedImageDraft,
  restoreFailedDraft,
} from '../features/agent-conversations/image-retry-draft'
import { MAX_AGENT_IMAGES } from '@shared/agent-image-limits'
import { create } from 'zustand'
import {
  localModelRuntimeKeyOf,
  normalizeConversationModelOverride,
  resolveEffectiveRuntimeModel,
} from '@shared/agent-model'
import { editableBoundText, useBoundTab } from '../features/agent-conversations/bound-tab-context'
import { messageSummary, parseProductMessage } from '@shared/message-parts'
import { RENDERER_WORK_CONVERSATION_SNAPSHOT } from '@shared/runtime-lag'
import { recordRendererWork } from '../features/diagnostics/renderer-work-stats'
import type {
  AgentMessage,
  AgentMessageRemedy,
  AgentBackendState,
  ContentBlock,
  TextContentBlock,
  PlaywrightStatus,
  ToolConfirmationRequest,
  PermissionMode,
  AgentScope,
  AgentMountedResource,
  AgentMountedSkill,
  ConversationRuntimeRef,
  ConversationSurface,
} from '../types'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type {
  AgentContextUsageSnapshot,
  AgentRuntimeRunRecord,
  AgentStatus,
} from '@shared/agent-protocol'
import type { AgentImageAttachment } from '@shared/ipc/agent'
import type { AgentMessageImageAsset } from '@shared/image-attachment'
import type {
  WorkspaceStateSetSectionOptions,
  WorkspaceStateSnapshot,
} from '@shared/ipc/workspace-state'
import {
  DEFAULT_AGENT_RUNTIME_BINDING,
  agentRuntimeBindingsEqual,
  isInteractiveAcp,
  type AgentRuntimeBinding,
} from '@shared/agent-runtime'
import { ordinaryAgentChat } from '@shared/agent-handoff'
import { agentSkillRefsEqual } from '@shared/agent-skill'
import type { AgentRunConfigurationReceipt } from '@shared/agent-conversation'
import { workspaceRefKey } from '@shared/workspace-ref'
import {
  scopeLegacyConversationId,
  workspaceRefFromKey,
  scopeWorkspaceAgentSnapshot,
  isBoundConversation,
} from '../utils/conversation-workspace'
import {
  getWorkspaceStateOwnerKey,
  getWorkspaceOwnerRevision,
  flushPendingWorkspaceSectionWrites,
  isWorkspaceStateRestoring,
  persistWorkspaceSectionNow,
  WorkspaceStatePersistenceError,
} from '../utils/workspace-state'
import {
  createAgentConversationState,
  canChangeConversationRuntime,
  conversationBusyStatus,
  unseenCompletionAt,
  DEFAULT_CONVERSATION_ID,
  type AgentContextCompactionState,
  type AgentConversationState,
  type AgentRunStatus,
  type AgentRunTerminalReason,
  type QueuedAgentMessage,
  type PendingMessageResources,
  acpFollowUpBlock,
  conversationQueueContextKey,
} from '../features/agent-conversations/conversation-state'
import {
  buildAgentConversationWorkspaceSnapshot,
  conversationWorkspaceKey,
  isInitialSeedConversation,
  mergeWorkspaceConversationSnapshot,
  normalizeConversationSnapshot,
  rememberWorkspaceActiveConversation,
  type AgentConversationCollection,
} from '../features/agent-conversations/conversation-workspace-state'
import { createConversationRuntimeForWorkspace } from '../features/agent-conversations/view-model'
import { useSettingsStore } from './settings-store'
import { recordRendererDiagnosticLog } from '../features/diagnostics/renderer-diagnostic-log'

export type {
  AgentContextCompactionState,
  AgentConversationState,
  AgentRunStatus,
  AgentRunTerminalReason,
} from '../features/agent-conversations/conversation-state'
export {
  buildAgentConversationWorkspaceSnapshot,
  resetAgentWorkspaceActiveConversationMemoryForTests,
} from '../features/agent-conversations/conversation-workspace-state'

function rebaseResourcePath(
  path: string | undefined,
  oldPrefix: string,
  newPrefix: string,
): string | undefined {
  if (!path) return path
  if (path === oldPrefix) return newPrefix
  if (path.startsWith(oldPrefix + '/')) return newPrefix + path.slice(oldPrefix.length)
  return path
}

function agentSkillRefListsEqual(left: AgentMountedSkill[], right: AgentMountedSkill[]): boolean {
  return (
    left.length === right.length &&
    left.every((skill, index) => agentSkillRefsEqual(skill, right[index]))
  )
}

interface AgentState {
  unavailableConversationIds?: ReadonlySet<string>
  /** 会话列表（按 conversationOrder 展示） */
  conversations: Record<string, AgentConversationState>
  conversationOrder: string[]
  activeConversationId: string

  /** 当前活跃会话快照 */
  messages: AgentMessage[]
  input: string
  loading: boolean
  backendState: AgentBackendState
  sessionId: string | null
  streamingMessageId: string | null
  lastCost: number | null
  contextUsage: AgentContextUsageSnapshot | null
  contextCompaction: AgentContextCompactionState
  scope: AgentScope

  /** Playwright 连接状态 */
  playwrightStatus: PlaywrightStatus

  // --- 权限相关（第一版仍为全局确认队列） ---
  pendingConfirmations: ToolConfirmationRequest[]
  permissionMode: PermissionMode

  // --- 会话 Actions ---
  createConversation: (options?: {
    branchSeed?: Pick<
      AgentConversationState,
      | 'branch'
      | 'branchPoints'
      | 'title'
      | 'messages'
      | 'configuration'
      | 'sessionId'
      | 'sessionCompatibilityFingerprint'
      | 'scope'
    >
    id?: string
    surface?: ConversationSurface
    hubSource?: string
    runtime?: ConversationRuntimeRef
    runtimeBinding?: AgentRuntimeBinding
    modelOverride?: string | null
    activate?: boolean
    input?: string
    mountedResources?: AgentMountedResource[]
    mountedSkills?: AgentMountedSkill[]
  }) => string
  switchConversation: (id: string) => void
  closeConversation: (id: string) => void
  archiveConversation: (id: string) => Promise<void>
  restoreArchivedConversation: (id: string, undo?: ArchiveUndo) => Promise<void>
  deleteConversation: (id: string, expectedArchivedAt?: number) => Promise<void>
  markCompletionViewed: (id: string, completedAt: number) => void
  renameConversation: (id: string, title: string, annotation?: string) => void
  updateHandoff: (
    id: string,
    patch: Partial<
      Pick<
        AgentConversationState,
        | 'handoff'
        | 'remoteReview'
        | 'runtimeBinding'
        | 'sessionId'
        | 'sessionCompatibilityFingerprint'
        | 'contextUsage'
        | 'supplementSupported'
        | 'lastRunConfigurationReceipt'
        | 'messageQueuePauseReason'
      >
    >,
  ) => void
  markAsWorkConversation: (id: string, runtime: ConversationRuntimeRef) => void
  setRuntimeBinding: (binding: AgentRuntimeBinding, conversationId?: string) => boolean
  setConversationModel: (modelOverride: string | null | undefined, conversationId?: string) => void
  applyRunRuntimeBinding: (
    binding: AgentRuntimeBinding,
    conversationId: string,
    runId: string,
  ) => void
  setRunConfigurationReceipt: (receipt: AgentRunConfigurationReceipt) => boolean

  // --- 当前/指定会话 Actions ---
  setProductContext: (id: string, context?: ProductContext) => void
  projectDelegation: (id: string, parentId?: string, worktree?: string) => void
  setInput: (text: string, conversationId?: string) => void
  setSupplementSupported: (
    supported: boolean,
    conversationId?: string,
    viaRestart?: boolean,
  ) => void
  beginSupplement: (
    content: string,
    conversationId: string,
    runId: string,
    queuedId?: string,
    referenceLabel?: string,
  ) => string | null
  finishSupplement: (
    messageId: string,
    result: import('@shared/agent-protocol').AgentSupplementResult,
    conversationId: string,
  ) => void
  setQueuedMessageDispatchId: (id: string | null, conversationId: string) => void
  enqueueMessage: (
    content: string,
    conversationId: string,
    reference?: QueuedAgentMessage['reference'],
  ) => string | null
  enqueueReplacement: (
    content: string,
    conversationId: string,
    reference?: QueuedAgentMessage['reference'],
  ) => string | null
  removeQueuedMessage: (id: string, conversationId: string, acceptedRunId?: string) => void
  restoreQueuedMessage: (item: QueuedAgentMessage, conversationId: string) => void
  editQueuedMessage: (id: string, conversationId: string) => boolean
  setMessageQueuePauseReason: (reason: string | null, conversationId: string) => void
  restoreFailedMessage: (
    content: string,
    snapshot: AgentConversationState &
      PendingMessageResources & {
        originalInput?: string
        reference?: QueuedAgentMessage['reference']
      },
    conversationId: string,
  ) => void
  submitUserMessage: (
    content: string,
    conversationId: string,
    resources: AgentMountedResource[],
    referenceLabel?: string,
  ) => void
  addUserMessage: (
    content: string,
    conversationId?: string,
    resources?: AgentMountedResource[],
    delegationLinks?: string[],
    referenceLabel?: string,
  ) => void
  setMessageImageAssets: (conversationId: string, assets: AgentMessageImageAsset[]) => void
  addSystemMessage: (
    content: string,
    conversationId?: string,
    options?: {
      remedy?: AgentMessageRemedy
      origin?: 'handoff' | 'review'
      browserFailureRunId?: string
    },
  ) => void
  beginRun: (
    conversationId?: string,
    supplementContextKey?: string,
    imageDraftResources?: AgentMountedResource[],
    imageDraftText?: string,
    reference?: QueuedAgentMessage['reference'],
  ) => string
  startStreamingMessage: (messageId: string, conversationId?: string, runId?: string) => void
  stopStreamingMessage: (conversationId?: string) => void
  appendStreamDelta: (delta: string, conversationId?: string) => void
  settleStreamingToolInput: (conversationId?: string) => void
  appendContentBlock: (block: ContentBlock, conversationId?: string) => void
  finishStreamingMessage: (conversationId?: string, runId?: string, branchReady?: boolean) => void
  markRunCancelling: (conversationId: string, runId: string) => void
  applyRuntimeRunStatus: (record: AgentRuntimeRunRecord) => void
  cancelStreaming: (
    conversationId?: string,
    reason?: AgentRunTerminalReason,
    runId?: string,
    unsent?: { messageId: string; previousTitle: string },
  ) => void
  setBackendState: (state: AgentBackendState, conversationId?: string) => void
  setSessionId: (
    id: string | null,
    conversationId?: string,
    sessionCompatibilityFingerprint?: string | null,
  ) => void
  setLastCost: (cost: number, conversationId?: string) => void
  setContextUsage: (usage: AgentContextUsageSnapshot | null, conversationId?: string) => void
  beginContextCompaction: (conversationId?: string) => string
  setContextCompaction: (
    update: Partial<AgentContextCompactionState>,
    conversationId?: string,
  ) => void
  finishContextCompaction: (
    success: boolean,
    conversationId?: string,
    runId?: string,
    error?: string,
  ) => void
  setLoading: (loading: boolean, conversationId?: string) => void
  reconcileRuntimeStatus: (status: AgentStatus, conversationId?: string) => void
  setPlaywrightStatus: (status: PlaywrightStatus) => void
  clearMessages: (conversationId?: string) => Promise<void>
  addPendingConfirmation: (req: ToolConfirmationRequest) => void
  removePendingConfirmation: (id: string) => void
  clearPendingConfirmations: () => void
  setPermissionMode: (mode: PermissionMode) => void
  setScope: (scope: AgentScope, conversationId?: string) => void
  addMountedResource: (resource: AgentMountedResource, conversationId?: string) => void
  removeMountedResource: (resourceId: string, conversationId?: string) => void
  pruneBrowserMounts: (workspaceKey: string | null, isClosed: (tabId: string) => boolean) => void
  addPendingImages: (
    images: AgentImageAttachment[],
    conversationId?: string,
    referenceId?: string,
  ) => void
  removePendingImage: (imageId: string, conversationId?: string) => void
  rebaseMountedResourcePaths: (oldPrefix: string, newPrefix: string) => void
  clearTransientResources: (conversationId?: string, consumedIds?: string[]) => void
  addMountedSkill: (skill: AgentMountedSkill, conversationId?: string) => Promise<boolean>
  removeMountedSkill: (skill: AgentMountedSkill, conversationId?: string) => Promise<boolean>
  hydrateFromWorkspaceState: (
    value: unknown,
    options?: {
      workspaceRef?: WorkspaceRef
      merge?: boolean
      live?: boolean
      versions?: [string, string][]
      relocatedFromPaths?: string[]
    },
  ) => void
}

function resolveRuntimeSession(
  conversation: AgentConversationState,
  status: AgentStatus,
): Pick<AgentConversationState, 'sessionId' | 'sessionCompatibilityFingerprint'> {
  // Before the first send after startup, the main process may still report its
  // legacy default backend. Its session and fingerprint cannot validate a
  // different runtime's persisted session.
  if (
    status.runtimeBinding &&
    !agentRuntimeBindingsEqual(
      conversation.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING,
      status.runtimeBinding,
    )
  ) {
    return {
      sessionId: conversation.sessionId,
      sessionCompatibilityFingerprint: conversation.sessionCompatibilityFingerprint ?? null,
    }
  }
  const statusFingerprint = status.sessionCompatibilityFingerprint
  if (status.sessionId) {
    return {
      sessionId: status.sessionId,
      sessionCompatibilityFingerprint: statusFingerprint ?? null,
    }
  }
  if (statusFingerprint === undefined) {
    return {
      sessionId: conversation.sessionId,
      sessionCompatibilityFingerprint: conversation.sessionCompatibilityFingerprint ?? null,
    }
  }
  if (
    conversation.sessionId &&
    statusFingerprint &&
    conversation.sessionCompatibilityFingerprint === statusFingerprint
  ) {
    return {
      sessionId: conversation.sessionId,
      sessionCompatibilityFingerprint: statusFingerprint,
    }
  }
  return {
    sessionId: null,
    sessionCompatibilityFingerprint: statusFingerprint ?? null,
  }
}

function mirrorActive(
  state: AgentState,
  conversation: AgentConversationState,
): Partial<AgentState> {
  return {
    messages: conversation.messages,
    input: conversation.input,
    loading: conversation.loading,
    backendState: conversation.backendState,
    sessionId: conversation.sessionId,
    streamingMessageId: conversation.streamingMessageId,
    lastCost: conversation.lastCost,
    contextUsage: conversation.contextUsage,
    contextCompaction: conversation.contextCompaction,
    scope: conversation.scope,
  }
}

function resolveConversationId(state: AgentState, conversationId?: string): string {
  return conversationId ?? state.activeConversationId
}

function changeLocalWaiting(
  current: AgentConversationState,
  id: string,
  action: 'edit' | 'remove',
) {
  return changeWaiting(
    {
      items: current.queuedMessages,
      dispatchId: current.queuedMessageDispatchId,
      pauseReason: current.messageQueuePauseReason,
    },
    id,
    action,
    {
      text: current.input,
      images: current.pendingImages,
      hasTransientResources: current.mountedResources.some(isTransientMount),
    },
  )
}

function consumeComposer(
  conversation: AgentConversationState,
  cleared: { text: string; images: AgentImageAttachment[] },
) {
  return {
    ...conversation,
    input: cleared.text,
    pendingImages: cleared.images,
    mountedResources: conversation.mountedResources.filter(
      (resource) => !isTransientMount(resource),
    ),
    updatedAt: Date.now(),
  }
}

function appendUserMessage(conversation: AgentConversationState, message: AgentMessage) {
  const titleText = messageSummary(message.rawText)
  return {
    ...conversation,
    title:
      conversation.branch?.initialTitle === conversation.title && message.rawText.trim()
        ? '⑂ ' + titleText.trim().slice(0, 24)
        : conversation.title === '新会话'
          ? titleText.slice(0, 24) || conversation.title
          : conversation.title,
    messages: [...conversation.messages, message],
    updatedAt: Date.now(),
  }
}

function contextBoundary(note: string, timestamp = Date.now()): AgentMessage {
  return {
    id: 'workspace-binding-' + timestamp,
    role: 'system',
    rawText: note,
    content: [{ type: 'text', text: note }],
    timestamp,
  }
}

function insertResetBoundary(chat: AgentConversationState, runId: string, startedAt?: number) {
  const id = 'workspace-binding-reset-' + runId
  if (chat.messages.some((m) => m.id === id)) return chat
  // Both direct and queued submissions append the user message before beginRun.
  // A late projection may already have the reply and tool blocks after it.
  const messages = [...chat.messages]
  const index =
    chat.activeImageDraft?.runId === runId
      ? messages.findIndex((m) => m.id === chat.activeImageDraft?.messageId)
      : chat.lastRunId === runId && startedAt != null
        ? messages.findLastIndex(
            (m) => m.timestamp < startedAt || (m.timestamp === startedAt && m.role === 'user'),
          )
        : -1
  const trigger = messages[index]
  messages.splice(trigger?.role === 'user' && !trigger.supplement ? index : messages.length, 0, {
    ...contextBoundary('本轮已重置原生会话，此前的上下文不再续用。', startedAt),
    id,
  })
  return { ...chat, contextUsage: null, messages }
}

function projectReset(chat: AgentConversationState, status: AgentStatus | AgentRuntimeRunRecord) {
  if (!ordinaryAgentChat(chat.id)) return
  const boundary = status.contextBoundary
  if (!boundary) {
    if ('contextReset' in status && status.contextReset)
      return insertResetBoundary(chat, status.runId, status.startedAt)
    return
  }
  if (boundary.workspaceKey !== conversationWorkspaceKey(chat)) return
  chat = insertResetBoundary(chat, boundary.runId, boundary.startedAt)
  const binding = chat.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING
  const key = binding.kind === 'acp' ? 'acp:' + binding.implementationId : binding.kind
  const matches = key === boundary.runtimeBindingKey
  const sessionId = matches ? boundary.sessionId : null
  const sessionCompatibilityFingerprint = matches ? boundary.sessionCompatibilityFingerprint : null
  return chat.sessionId === sessionId &&
    (chat.sessionCompatibilityFingerprint ?? null) === sessionCompatibilityFingerprint
    ? chat
    : { ...chat, sessionId, sessionCompatibilityFingerprint }
}

function syncMarkdownImages(chat: AgentConversationState, text: string) {
  if (!chat.markdownImages?.length) return
  const before = new Set(parseMessageParts(chat.input).refs.map((r) => r.id))
  const after = new Set(parseMessageParts(text).refs.map((r) => r.id))
  let images = chat.pendingImages ?? []
  for (const { image, owners } of chat.markdownImages) {
    const had = owners.some((id) => before.has(id))
    const has = owners.some((id) => after.has(id))
    if (had && !has) images = images.filter((i) => i.id !== image.id)
    if (
      !had &&
      has &&
      images.length < MAX_AGENT_IMAGES &&
      !images.some((i) => i.id === image.id || (i.name === image.name && i.data === image.data))
    )
      images = [...images, image]
  }
  return { pendingImages: images }
}

function updateConversation(
  state: AgentState,
  conversationId: string | undefined,
  updater: (conversation: AgentConversationState) => AgentConversationState,
): Partial<AgentState> {
  const id = resolveConversationId(state, conversationId)
  const current = state.conversations[id]
  if (!current) return {}

  let next = updater(current)
  if (next === current) return {}
  if (current.branchPoints && current.sessionId !== next.sessionId)
    next = { ...next, branchPoints: undefined }
  if (next.runPermission && next.runPermission.runId !== next.activeRunId)
    next = { ...next, runPermission: undefined }
  if (next.activeRunId && next.activeRunId !== next.lastRunId) {
    next = {
      ...next,
      lastRunId: next.activeRunId,
      lastRunStartedAt: next.lastRunEventAt ?? Date.now(),
    }
  } else if (!next.activeRunId && current.activeRunId && !next.lastRunId) {
    // Legacy snapshot with no recorded start time.
    next = {
      ...next,
      lastRunId: current.activeRunId,
      lastRunStartedAt: current.lastRunEventAt ?? undefined,
    }
  }
  const replacedRun =
    current.activeRunId && next.activeRunId && current.activeRunId !== next.activeRunId
  if (
    next.contextCompaction.status === 'compacting' &&
    (next.lastRunTerminalReason ||
      (replacedRun && next.contextCompaction === current.contextCompaction))
  ) {
    const cancelled = !replacedRun && next.runStatus === 'cancelled'
    const completed =
      !replacedRun && next.runStatus === 'completed' && next.contextCompaction.trigger === 'manual'
    next = {
      ...next,
      contextCompaction: {
        ...next.contextCompaction,
        status: cancelled ? 'idle' : completed ? 'completed' : 'failed',
        error: cancelled || completed ? null : '压缩未收到完成结果，可重新压缩或继续发送消息',
        errorCode: cancelled || completed ? null : 'context_compaction_failed',
        updatedAt: next.updatedAt,
      },
    }
  }
  if (
    next.queuedMessages?.length &&
    next.lastRunTerminalReason &&
    next.lastRunTerminalReason !== 'completed' &&
    (next.lastRunTerminalReason !== current.lastRunTerminalReason ||
      (current.loading && !next.loading))
  ) {
    next = {
      ...next,
      messageQueuePauseReason: queueGate({
        pauseReason:
          next.messageQueuePauseReason === WAIT_FOR_STOP ? undefined : next.messageQueuePauseReason,
        review:
          next.lastRunTerminalReason === 'cancelled'
            ? STOP_PAUSE
            : '上一轮已失败或中断，请检查后继续队列',
      }).pauseReason,
    }
  }
  const conversations = {
    ...state.conversations,
    [id]: next,
  }

  return {
    conversations,
    ...(id === state.activeConversationId ? mirrorActive(state, next) : {}),
  }
}

function removeConversation(
  state: AgentState,
  id: string,
  archived?: AgentConversationState,
): Partial<AgentState> | AgentState {
  const current = state.conversations[id]
  if (!current) return state

  const nextOrder = archived
    ? state.conversationOrder
    : state.conversationOrder.filter((item) => item !== id)
  const rest = { ...state.conversations }
  if (archived) rest[id] = archived
  else delete rest[id]
  const fallbackId =
    state.activeConversationId === id
      ? findWorkspaceFallbackConversation(nextOrder, rest, current)
      : state.activeConversationId
  const fallback = fallbackId ? rest[fallbackId] : null

  if (!fallback || fallback.archivedAt) {
    const fresh = createAgentConversationState(undefined, {
      surface: 'assistant-panel',
      runtime: current.runtime,
      hubSource: current.hubSource ?? undefined,
    })
    return {
      conversations: {
        ...rest,
        [fresh.id]: fresh,
      },
      conversationOrder: [...nextOrder, fresh.id],
      activeConversationId: fresh.id,
      ...mirrorActive(state, fresh),
    }
  }

  return {
    conversations: rest,
    conversationOrder: nextOrder,
    activeConversationId: fallbackId,
    ...mirrorActive(state, fallback),
  }
}

function findWorkspaceFallbackConversation(
  order: string[],
  conversations: Record<string, AgentConversationState>,
  source: AgentConversationState,
): string | undefined {
  const workspaceKey = conversationWorkspaceKey(source)
  return [...order].reverse().find((item) => {
    const candidate = conversations[item]
    if (!candidate) return false
    return (
      !isOwnerConversationId(item) &&
      (candidate.hubSource ?? null) === (source.hubSource ?? null) &&
      !candidate.archivedAt &&
      candidate.surface === 'assistant-panel' &&
      conversationWorkspaceKey(candidate) === workspaceKey
    )
  })
}

function appendDeltaToMessage(msg: AgentMessage, delta: string): AgentMessage {
  const content = [...msg.content]
  const lastBlock = content[content.length - 1]

  if (lastBlock && lastBlock.type === 'text') {
    content[content.length - 1] = {
      ...lastBlock,
      text: lastBlock.text + delta,
    } as TextContentBlock
  } else if (lastBlock && lastBlock.type === 'thinking') {
    content[content.length - 1] = {
      ...lastBlock,
      thinking: lastBlock.thinking + delta,
    }
  } else if (lastBlock && lastBlock.type === 'tool_use') {
    // Only accumulate here. Parsing the whole growing JSON on every delta is quadratic: a 200 KB
    // Write input blocked the workbench for ~1 s (≈25 s at 1 MB). The input is parsed once when
    // the block ends (settleToolInputs), which is also the first moment it could parse anyway.
    content[content.length - 1] = {
      ...lastBlock,
      _rawInputJson: (lastBlock._rawInputJson ?? '') + delta,
    }
  } else {
    content.push({ type: 'text', text: delta })
  }

  const isToolDelta = lastBlock?.type === 'tool_use'
  return {
    ...msg,
    content,
    rawText: isToolDelta ? msg.rawText : msg.rawText + delta,
  }
}

/** Parse streamed tool input JSON; `lastOnly` settles just the block that has finished. */
function settleToolInputs(msg: AgentMessage, lastOnly: boolean): AgentMessage {
  let changed = false
  const content = msg.content.map((block, index) => {
    if (block.type !== 'tool_use' || block._rawInputJson === undefined) return block
    if (lastOnly && index !== msg.content.length - 1) return block
    try {
      const input = JSON.parse(block._rawInputJson)
      changed = true
      return { ...block, input }
    } catch {
      return block
    }
  })
  return changed ? { ...msg, content } : msg
}

function canFocusConversation(conversation: AgentConversationState) {
  const workspace = useWorkspaceStore.getState()
  const ref = conversation.runtime.workspaceRef
  return (
    !workspace.committing &&
    (!workspace.generation ||
      (ref
        ? sameWorkspaceIdentity(workspace.activeWorkspaceRef, ref)
        : workspace.activeWorkspaceRef.kind === 'global'))
  )
}

const initialConversation = createAgentConversationState(DEFAULT_CONVERSATION_ID)
const initialConversationState = {
  conversations: { [DEFAULT_CONVERSATION_ID]: initialConversation },
  conversationOrder: [DEFAULT_CONVERSATION_ID],
  activeConversationId: DEFAULT_CONVERSATION_ID,
}
const initialActiveConversation = initialConversation
const lastTrimmedConversationCountByWorkspace = new Map<string, number>()

/** 流式输出期间同一工作区的会话快照最多每秒写一次；结束时的状态变化会立即写入。 */
export const AGENT_CONVERSATION_STREAMING_SAVE_MS = 1_000

let lastObservedState: AgentState | null = null
const deferredSaveWorkspaceKeys = new Set<string | null>()
let deferredSaveTimer: ReturnType<typeof setTimeout> | null = null

interface AcknowledgedWorkspaceBucket {
  conversations: Map<string, AgentConversationState>
  conversationOrder: string[] | null
  activeConversationId: string | null | undefined
}

interface InFlightBucketSave {
  conversations: AgentConversationCollection['conversations']
  conversationOrder: string[]
  activeConversationId: string
  promise: Promise<void>
}

export interface ConversationSaveBucketStatus {
  failedConversationIds: string[]
  savingCount: number
}

const acknowledgedByBucket = new Map<string, AcknowledgedWorkspaceBucket>()
const inFlightConversationSaves = new Set<Promise<void>>()
const inFlightByBucket = new Map<string, InFlightBucketSave>()
const failedByBucket = new Map<string, Set<string>>()
const savingCountByBucket = new Map<string, number>()

export const useConversationSaveStatusStore = create<{
  buckets: Record<string, ConversationSaveBucketStatus>
}>(() => ({ buckets: {} }))

export function conversationSaveBucketKey(
  workspaceKey: string | null,
  ownerKey: string | null = getWorkspaceStateOwnerKey(),
): string {
  return JSON.stringify([ownerKey, workspaceKey])
}

function parseConversationSaveBucketKey(bucketKey: string): {
  ownerKey: string | null
  workspaceKey: string | null
} {
  const [ownerKey, workspaceKey] = JSON.parse(bucketKey) as [string | null, string | null]
  return { ownerKey, workspaceKey }
}

function stringArraysEqual(
  left: readonly string[] | null | undefined,
  right: readonly string[],
): boolean {
  if (!left || left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function getOrCreateAcknowledgedBucket(bucketKey: string): AcknowledgedWorkspaceBucket {
  let bucket = acknowledgedByBucket.get(bucketKey)
  if (!bucket) {
    bucket = {
      conversations: new Map(),
      conversationOrder: null,
      activeConversationId: undefined,
    }
    acknowledgedByBucket.set(bucketKey, bucket)
  }
  return bucket
}

function syncConversationSaveBucketStatus(bucketKey: string): void {
  const failed = failedByBucket.get(bucketKey)
  const failedConversationIds = failed ? Array.from(failed) : []
  const current = useConversationSaveStatusStore.getState().buckets[bucketKey]
  if (failedConversationIds.length === 0) {
    failedByBucket.delete(bucketKey)
    if (!current) return
    useConversationSaveStatusStore.setState((state) => {
      if (!state.buckets[bucketKey]) return state
      const next = { ...state.buckets }
      delete next[bucketKey]
      return { buckets: next }
    })
    return
  }
  const savingCount = savingCountByBucket.get(bucketKey) ?? 0
  if (
    current &&
    current.savingCount === savingCount &&
    stringArraysEqual(current.failedConversationIds, failedConversationIds)
  ) {
    return
  }
  useConversationSaveStatusStore.setState((state) => ({
    buckets: {
      ...state.buckets,
      [bucketKey]: { failedConversationIds, savingCount },
    },
  }))
}

function reconcileFailedBucket(bucketKey: string, workspaceKey: string | null): void {
  const failed = failedByBucket.get(bucketKey)
  if (!failed || failed.size === 0) {
    syncConversationSaveBucketStatus(bucketKey)
    return
  }
  const liveConversations = useAgentStore.getState().conversations
  const ack = acknowledgedByBucket.get(bucketKey)
  for (const id of [...failed]) {
    const live = liveConversations[id]
    if (
      !live ||
      conversationWorkspaceKey(live) !== workspaceKey ||
      ack?.conversations.get(id) === live
    ) {
      failed.delete(id)
    }
  }
  syncConversationSaveBucketStatus(bucketKey)
}

function clearAllConversationPersistenceTracking(): void {
  acknowledgedByBucket.clear()
  inFlightByBucket.clear()
  failedByBucket.clear()
  savingCountByBucket.clear()
  if (Object.keys(useConversationSaveStatusStore.getState().buckets).length > 0) {
    useConversationSaveStatusStore.setState({ buckets: {} })
  }
}

// Retain no second collection. A changed or released conversation automatically
// loses the read hint. The main process also validates the file before omitting it.
const fileVersions = new WeakMap<
  AgentConversationState,
  { ownerKey: string | null; version: string }
>()
// Reject a stale object from another owner even if both indexes contain the same id.
// Objects without a file hint still require main-process ownership verification.
export function conversationOwnerMatches(chat: AgentConversationState, owner: string) {
  const hint = fileVersions.get(chat)
  return !hint || hint.ownerKey === owner
}

// The untouched original of a migrated default chat. The live copy already holds its
// content, and restore prefers the workspace file, so do not read the original twice.
const legacyDefaultVersions = new Map<string, string>()

export async function flushConversationsForSwitch(key: string | null, ownerKey: string | null) {
  while (pendingHistoryWrites.has(key)) await pendingHistoryWrites.get(key)
  const live = new Set<string>()
  if (ownerKey === getWorkspaceStateOwnerKey()) {
    for (const chat of Object.values(useAgentStore.getState().conversations)) {
      if (
        conversationWorkspaceKey(chat) === key &&
        !isInitialSeedConversation(chat) &&
        chat.id.length <= 1024 &&
        chat.id.trim() === chat.id &&
        !/[\0\r\n]/.test(chat.id)
      )
        live.add(chat.id)
    }
  }
  return flushPendingWorkspaceSectionWrites('agentConversations', key, ownerKey, live)
}

export async function readWorkspaceForSwitch(
  key: string | null,
  ownerKey: string | null,
  liveIds?: string[],
): Promise<WorkspaceStateSnapshot> {
  const known: [string, string][] = []
  const retained = new Map<string, AgentConversationState>()
  for (const conversation of Object.values(useAgentStore.getState().conversations)) {
    const hint = fileVersions.get(conversation)
    if (
      !hint ||
      hint.ownerKey !== ownerKey ||
      conversationWorkspaceKey(conversation) !== key ||
      !conversation.id ||
      conversation.id.length > 1024
    )
      continue
    known.push([conversation.id, hint.version])
    retained.set(conversation.id, conversation)
    if (known.length === 1023) break
  }
  const legacyVersion = legacyDefaultVersions.get(conversationSaveBucketKey(key, ownerKey))
  const migrated =
    useAgentStore.getState().conversations[
      scopeLegacyConversationId(DEFAULT_CONVERSATION_ID, workspaceRefFromKey(key))
    ]
  if (
    legacyVersion &&
    migrated &&
    conversationWorkspaceKey(migrated) === key &&
    !retained.has(DEFAULT_CONVERSATION_ID)
  ) {
    known.push([DEFAULT_CONVERSATION_ID, legacyVersion])
    retained.set(DEFAULT_CONVERSATION_ID, migrated)
  }
  const api = window.cclinkStudio.workspaceState
  if (!known.length && !liveIds) return api.get(key, ownerKey)
  const snapshot = liveIds
    ? await api.get(key, ownerKey, known, liveIds)
    : await api.get(key, ownerKey, known)
  if (liveIds && snapshot.conversationFiles?.live) {
    const state = useAgentStore.getState()
    const selection = buildAgentConversationWorkspaceSnapshot(state, key, {
      includeConversationIds: new Set(),
    })
    const ids = new Set(selection.conversationOrder)
    if (!liveIds.every((id) => ids.has(id))) throw Error('切换时会话已变化，请重试')
    snapshot.sections.agentConversations = {
      ...selection,
      conversations: Object.fromEntries(
        selection.conversationOrder.map((id) => [id, state.conversations[id]]),
      ),
    }
    return snapshot
  }
  const section = snapshot.sections.agentConversations as
    | { conversations?: Record<string, unknown> }
    | undefined
  for (const id of snapshot.conversationFiles?.reused ?? []) {
    const ref = retained.get(id)
    if (!ref || !section?.conversations || !Object.hasOwn(section.conversations, id))
      return api.get(key, ownerKey)
    section.conversations[id] = ref
  }
  return snapshot
}

function persistConversationCollectionNow(
  collection: AgentConversationCollection,
  workspaceKey: string | null,
  options?: WorkspaceStateSetSectionOptions,
  behavior?: { skipInitialSeed?: boolean; forceSend?: boolean; allowDelta?: boolean },
): Promise<void> {
  if (isWorkspaceStateRestoring()) return Promise.resolve()
  if (typeof window === 'undefined' || !window.cclinkStudio?.workspaceState) {
    return Promise.resolve()
  }

  const ownerKey = getWorkspaceStateOwnerKey()
  const bucketKey = conversationSaveBucketKey(workspaceKey, ownerKey)
  const ack = acknowledgedByBucket.get(bucketKey)

  const workspaceConversationOrder = collection.conversationOrder.filter((id) => {
    const conversation = collection.conversations[id]
    return Boolean(conversation && conversationWorkspaceKey(conversation) === workspaceKey)
  })

  if (behavior?.skipInitialSeed && !ack && workspaceConversationOrder.length === 1) {
    const onlyConversation = collection.conversations[workspaceConversationOrder[0]!]
    if (onlyConversation && isInitialSeedConversation(onlyConversation)) {
      return Promise.resolve()
    }
  }

  // A guarded deletion is one index mutation. Never attach unrelated dirty bodies:
  // a later transfer could fail after the delete has already committed.
  const mutation = options?.conversationHistoryMutation
  const archiveDelete =
    mutation?.type === 'delete-conversation' && mutation.expectedArchivedAt !== undefined
  const changedIds = new Set<string>()
  const attemptedRefs = new Map<string, AgentConversationState>()
  for (const id of archiveDelete ? [] : workspaceConversationOrder) {
    const conversation = collection.conversations[id]
    if (!conversation) continue
    if (ack?.conversations.get(id) !== conversation) {
      changedIds.add(id)
      attemptedRefs.set(id, conversation)
    }
  }

  const snapshotStartedAt = performance.now()
  const payload = buildAgentConversationWorkspaceSnapshot(collection, workspaceKey, {
    includeConversationIds: changedIds,
  })
  // Only diff against a confirmed revision, never a queued one. Destructive history
  // edits and retries retain the full snapshot and their original ordering guarantees.
  if (!options && (!behavior?.forceSend || behavior.allowDelta)) {
    for (const [id, ref] of attemptedRefs) {
      const snapshot = payload.conversations[id]
      if (snapshot)
        markConversationDelta(
          snapshot,
          ref.messages,
          () => acknowledgedByBucket.get(bucketKey)?.conversations.get(id)?.messages,
        )
    }
  }
  recordRendererWork(
    RENDERER_WORK_CONVERSATION_SNAPSHOT,
    performance.now() - snapshotStartedAt,
    Object.values(payload.conversations).reduce(
      (sum, conversation) => sum + conversation.messages.length,
      0,
    ),
  )
  if (
    workspaceConversationOrder.length > payload.conversationOrder.length &&
    lastTrimmedConversationCountByWorkspace.get(workspaceKey ?? '__global__') !==
      workspaceConversationOrder.length
  ) {
    lastTrimmedConversationCountByWorkspace.set(
      workspaceKey ?? '__global__',
      workspaceConversationOrder.length,
    )
    recordRendererDiagnosticLog('warn', [
      '[ConversationPersistence] snapshot-trimmed',
      {
        workspaceKind: workspaceKey ? 'local' : 'global',
        inMemoryConversationCount: workspaceConversationOrder.length,
        persistedConversationCount: payload.conversationOrder.length,
      },
    ])
  }

  const orderUnchanged = Boolean(
    ack && stringArraysEqual(ack.conversationOrder, payload.conversationOrder),
  )
  const activeUnchanged = Boolean(ack && ack.activeConversationId === payload.activeConversationId)

  if (
    !behavior?.forceSend &&
    !options?.conversationHistoryMutation &&
    options?.clearActiveConversationId === undefined &&
    changedIds.size === 0 &&
    orderUnchanged &&
    activeUnchanged
  ) {
    reconcileFailedBucket(bucketKey, workspaceKey)
    return Promise.resolve()
  }

  savingCountByBucket.set(bucketKey, (savingCountByBucket.get(bucketKey) ?? 0) + 1)
  syncConversationSaveBucketStatus(bucketKey)

  const writePromise = persistWorkspaceSectionNow(
    'agentConversations',
    payload,
    workspaceKey,
    ownerKey,
    options,
  )

  const tracked = writePromise.then(
    (saved) => {
      const targetAck = getOrCreateAcknowledgedBucket(bucketKey)
      const versions = new Map(saved?.map(([id, ...entry]) => [id, entry]))
      for (const [id, ref] of attemptedRefs) {
        targetAck.conversations.set(id, ref)
        // Queued snapshots may merge: the file must hold this exact revision.
        const [version, updatedAt] = versions.get(id) ?? []
        if (version && updatedAt === ref.updatedAt && !ref.loading)
          fileVersions.set(ref, { ownerKey, version })
      }
      const mutation = options?.conversationHistoryMutation
      if (mutation?.type === 'delete-conversation') {
        targetAck.conversations.delete(mutation.conversationId)
      }
      const keepIds = new Set(payload.conversationOrder)
      for (const existingId of [...targetAck.conversations.keys()]) {
        if (!keepIds.has(existingId)) {
          targetAck.conversations.delete(existingId)
        }
      }
      targetAck.conversationOrder = [...payload.conversationOrder]
      targetAck.activeConversationId = payload.activeConversationId
    },
    (error: unknown) => {
      const explicitFailedIds =
        error instanceof WorkspaceStatePersistenceError ? error.failedConversationIds : []
      if (explicitFailedIds.length > 0) {
        const failedSet = new Set(explicitFailedIds)
        const targetAck = getOrCreateAcknowledgedBucket(bucketKey)
        for (const [id, ref] of attemptedRefs) {
          if (!failedSet.has(id)) {
            targetAck.conversations.set(id, ref)
          }
        }
        let bucketFailed = failedByBucket.get(bucketKey)
        if (!bucketFailed) {
          bucketFailed = new Set()
          failedByBucket.set(bucketKey, bucketFailed)
        }
        for (const id of explicitFailedIds) {
          bucketFailed.add(id)
        }
      } else if (attemptedRefs.size > 0) {
        let bucketFailed = failedByBucket.get(bucketKey)
        if (!bucketFailed) {
          bucketFailed = new Set()
          failedByBucket.set(bucketKey, bucketFailed)
        }
        for (const id of attemptedRefs.keys()) {
          bucketFailed.add(id)
        }
      }
      throw error
    },
  )

  const finalized = tracked.finally(() => {
    inFlightConversationSaves.delete(finalized)
    if (inFlightByBucket.get(bucketKey)?.promise === finalized) {
      inFlightByBucket.delete(bucketKey)
    }
    const nextSaving = Math.max(0, (savingCountByBucket.get(bucketKey) ?? 1) - 1)
    if (nextSaving === 0) savingCountByBucket.delete(bucketKey)
    else savingCountByBucket.set(bucketKey, nextSaving)
    reconcileFailedBucket(bucketKey, workspaceKey)
  })

  inFlightConversationSaves.add(finalized)
  const currentStoreState = useAgentStore.getState()
  if (
    !options &&
    collection.conversations === currentStoreState.conversations &&
    collection.conversationOrder === currentStoreState.conversationOrder &&
    collection.activeConversationId === currentStoreState.activeConversationId
  ) {
    inFlightByBucket.set(bucketKey, {
      conversations: collection.conversations,
      conversationOrder: collection.conversationOrder,
      activeConversationId: collection.activeConversationId,
      promise: finalized,
    })
  }

  return finalized
}

function saveConversationWorkspace(state: AgentState, workspaceKey: string | null): void {
  try {
    if (pendingHistoryWrites.has(workspaceKey)) return
    void persistConversationCollectionNow(state, workspaceKey, undefined, {
      skipInitialSeed: true,
    }).catch(() => {})
  } catch {
    // WorkspaceState 镜像失败不应影响当前会话状态。
  }
}

/** 本次变化涉及的工作区；会话顺序或当前会话变化时，所有工作区快照都可能变化。 */
function changedConversationWorkspaceKeys(
  state: AgentState,
  previous: AgentState | null,
): Set<string | null> {
  const keys = new Set<string | null>()
  if (
    !previous ||
    state.conversationOrder !== previous.conversationOrder ||
    state.activeConversationId !== previous.activeConversationId
  ) {
    for (const conversation of Object.values(state.conversations)) {
      keys.add(conversationWorkspaceKey(conversation))
    }
    for (const conversation of Object.values(previous?.conversations ?? {})) {
      keys.add(conversationWorkspaceKey(conversation))
    }
    return keys
  }
  if (state.conversations === previous.conversations) return keys
  for (const id of new Set([
    ...Object.keys(state.conversations),
    ...Object.keys(previous.conversations),
  ])) {
    const next = state.conversations[id]
    const before = previous.conversations[id]
    if (next === before) continue
    if (next) keys.add(conversationWorkspaceKey(next))
    if (before) keys.add(conversationWorkspaceKey(before))
  }
  return keys
}

/** Typing changes only the draft, on every key. Everything else is saved at once. */
function onlyDraftsChanged(
  state: AgentState,
  previous: AgentState | null,
  workspaceKey: string | null,
): boolean {
  if (
    !previous ||
    state.conversationOrder !== previous.conversationOrder ||
    state.activeConversationId !== previous.activeConversationId
  )
    return false
  const ids = new Set([...Object.keys(state.conversations), ...Object.keys(previous.conversations)])
  for (const id of ids) {
    const next = state.conversations[id]
    const before = previous.conversations[id]
    if (next === before) continue
    if (!next || !before) return false
    if (
      conversationWorkspaceKey(next) !== workspaceKey &&
      conversationWorkspaceKey(before) !== workspaceKey
    )
      continue
    for (const key of new Set([...Object.keys(next), ...Object.keys(before)]) as Set<
      keyof AgentConversationState
    >) {
      if (key !== 'input' && key !== 'updatedAt' && next[key] !== before[key]) return false
    }
  }
  return true
}

function isWorkspaceStreaming(state: AgentState, workspaceKey: string | null): boolean {
  return Object.values(state.conversations).some(
    (conversation) =>
      conversationWorkspaceKey(conversation) === workspaceKey &&
      (conversation.streamingMessageId !== null || conversation.backendState === 'streaming'),
  )
}

function flushDeferredConversationSaves(): void {
  deferredSaveTimer = null
  if (isWorkspaceStateRestoring()) {
    // 恢复事务期间不写回；恢复结束后再写，避免丢掉流式期间积累的最新内容。
    deferredSaveTimer = setTimeout(
      flushDeferredConversationSaves,
      AGENT_CONVERSATION_STREAMING_SAVE_MS,
    )
    return
  }
  const state = useAgentStore.getState()
  const keys = [...deferredSaveWorkspaceKeys]
  deferredSaveWorkspaceKeys.clear()
  for (const workspaceKey of keys) saveConversationWorkspace(state, workspaceKey)
}

function cancelDeferredConversationSaves(): void {
  if (deferredSaveTimer) clearTimeout(deferredSaveTimer)
  deferredSaveTimer = null
  deferredSaveWorkspaceKeys.clear()
}

export function resetAgentConversationSaveThrottleForTests(): void {
  cancelDeferredConversationSaves()
  lastObservedState = null
  clearAllConversationPersistenceTracking()
}

/**
 * 会话状态镜像到 WorkspaceState。每次快照都要遍历工作区全部消息并序列化，流式输出时
 * 按 token 频率执行会拖慢界面，因此只写发生变化的工作区，且正在流式输出或只改了输入草稿的
 * 工作区合并为每秒一次；其余变化（含流式结束、发送）立即写入。退出前 flushAgentConversationWorkspaceState 会补写全部工作区。
 */
function saveStoredConversations(state: AgentState): void {
  const previous = lastObservedState
  lastObservedState = state
  if (isWorkspaceStateRestoring()) return
  for (const workspaceKey of changedConversationWorkspaceKeys(state, previous)) {
    if (
      isWorkspaceStreaming(state, workspaceKey) ||
      onlyDraftsChanged(state, previous, workspaceKey)
    ) {
      deferredSaveWorkspaceKeys.add(workspaceKey)
      continue
    }
    deferredSaveWorkspaceKeys.delete(workspaceKey)
    saveConversationWorkspace(state, workspaceKey)
  }
  if (deferredSaveWorkspaceKeys.size && !deferredSaveTimer) {
    deferredSaveTimer = setTimeout(
      flushDeferredConversationSaves,
      AGENT_CONVERSATION_STREAMING_SAVE_MS,
    )
  }
}

async function persistConversationWorkspace(conversationId: string): Promise<void> {
  const state = useAgentStore.getState()
  const conversation = state.conversations[conversationId]
  if (!conversation) return
  await persistConversationWorkspaceByKey(conversationWorkspaceKey(conversation))
}

// Workspace snapshots share a write queue. While a history edit awaits disk, a
// snapshot of the still-visible list must not reintroduce the previous history.
const pendingHistoryWrites = new Map<string | null, Promise<void>>()
const historyRevisions = new Map<string | null, number>()
export function historyWritePending(key: string | null) {
  return pendingHistoryWrites.has(key)
}
export function historyRevision(key: string | null) {
  return historyRevisions.get(key) ?? 0
}

export async function persistConversationWorkspaceByKey(
  workspaceKey: string | null,
  options?: WorkspaceStateSetSectionOptions,
): Promise<void> {
  while (pendingHistoryWrites.has(workspaceKey)) await pendingHistoryWrites.get(workspaceKey)
  const state = useAgentStore.getState()
  if (!options) {
    const bucketKey = conversationSaveBucketKey(workspaceKey)
    const inFlight = inFlightByBucket.get(bucketKey)
    if (
      inFlight &&
      inFlight.conversations === state.conversations &&
      inFlight.conversationOrder === state.conversationOrder &&
      inFlight.activeConversationId === state.activeConversationId
    ) {
      return inFlight.promise
    }
  }
  await persistConversationCollectionNow(state, workspaceKey, options)
}

/**
 * Reload selected histories after a disk repair or an import from Codex.
 * Returns the ids left alone because they started running meanwhile.
 */
export async function reloadSavedConversations(
  workspacePath: string,
  ids: readonly string[],
  hubSource?: string,
  stillCurrent?: () => boolean,
): Promise<string[]> {
  const ownerKey = getWorkspaceStateOwnerKey()
  const saved = (await window.cclinkStudio.workspaceState.get(workspacePath, ownerKey)).sections
    .agentConversations as { conversations?: Record<string, unknown> } | undefined
  if (getWorkspaceStateOwnerKey() !== ownerKey || (stillCurrent && !stillCurrent())) return [...ids]
  const present = ids.filter((id) => saved?.conversations?.[id])
  if (present.length === 0) return []
  const workspace = { kind: 'local' as const, path: workspacePath }
  const snapshot = {
    ...saved,
    conversationOrder: present,
    conversations: Object.fromEntries(present.map((id) => [id, saved?.conversations?.[id]])),
  }
  const loaded = normalizeConversationSnapshot(
    present.some(isBoundConversation)
      ? scopeWorkspaceAgentSnapshot(snapshot, workspace).value
      : snapshot,
    workspace,
  )
  if (!loaded) return []
  const skipped: string[] = []
  useAgentStore.setState((state) => {
    const conversations = { ...state.conversations }
    const conversationOrder = [...state.conversationOrder]
    const unavailable = new Set(state.unavailableConversationIds)
    for (const id of present) {
      const live = state.conversations[id]
      if (
        useWorkspaceStore.getState().committingConversationIds?.has(id) ||
        live?.loading ||
        live?.activeRunId ||
        (live && conversationWorkspaceKey(live) !== workspacePath)
      ) {
        skipped.push(id)
        continue
      }
      const next = loaded.conversations[id]
      if (!next) continue
      // Only newly imported threads inherit the source that opened the dialog.
      next.hubSource = live ? live.hubSource : (next.hubSource ?? hubSource ?? null)
      // The draft being typed is newer than the one on disk.
      conversations[id] = live
        ? {
            ...next,
            input: live.input,
            productContext: live.productContext,
            productAttachments: live.productAttachments,
            ...(live.productContext || live.productAttachments
              ? { pendingImages: live.pendingImages, mountedResources: live.mountedResources }
              : {}),
            productDrafts: live.productDrafts,
            productBaseInput: live.productBaseInput,
          }
        : next
      if (!live) conversationOrder.push(id)
      unavailable.delete(id)
    }
    const active = conversations[state.activeConversationId]
    return {
      conversations,
      conversationOrder,
      unavailableConversationIds: unavailable,
      ...(active && active !== state.conversations[state.activeConversationId]
        ? mirrorActive(state, active)
        : {}),
    }
  })
  return skipped
}

export async function retryFailedConversationSaves(
  workspaceKeys?: Iterable<string | null>,
): Promise<void> {
  const ownerKey = getWorkspaceStateOwnerKey()
  const filterSet = workspaceKeys ? new Set(workspaceKeys) : null
  const targets = new Set<string | null>()
  for (const [bucketKey, status] of Object.entries(
    useConversationSaveStatusStore.getState().buckets,
  )) {
    if (status.failedConversationIds.length === 0) continue
    const parsed = parseConversationSaveBucketKey(bucketKey)
    if (parsed.ownerKey !== ownerKey) continue
    if (filterSet && !filterSet.has(parsed.workspaceKey)) continue
    targets.add(parsed.workspaceKey)
  }
  await Promise.allSettled(
    Array.from(targets).map((workspaceKey) => persistConversationWorkspaceByKey(workspaceKey)),
  )
}

interface ArchiveUndo {
  archivedAt: number
  updatedAt: number
  activate: boolean
}

type HistoryAction = 'archive' | 'restore' | 'delete' | 'clear'

function clearedConversation(current: AgentConversationState): AgentConversationState {
  const fresh = createAgentConversationState(current.id)
  return {
    ...current,
    messages: fresh.messages,
    branch: undefined,
    branchPoints: undefined,
    handoff: undefined,
    remoteReview: undefined,
    sessionId: null,
    sessionCompatibilityFingerprint: null,
    streamingMessageId: null,
    activeImageDraft: undefined,
    supplementSupported: false,
    supplementViaRestart: false,
    activeRunSupplementContextKey: undefined,
    backendState: fresh.backendState,
    runStatus: 'idle',
    lastRunTerminalReason: null,
    viewedCompletionAt: undefined,
    lastCost: null,
    lastRunConfigurationReceipt: null,
    contextUsage: null,
    contextCompaction: fresh.contextCompaction,
    queuedMessages: current.queuedMessages?.map((item) => ({
      ...item,
      afterCancellation: undefined,
    })),
    messageQueuePauseReason: current.queuedMessages?.length ? '会话已重置，请确认后继续队列' : null,
    updatedAt: fresh.updatedAt,
  }
}

function archivedConversation(
  current: AgentConversationState,
  now: number,
): AgentConversationState {
  return {
    ...current,
    archivedAt: now,
    updatedAt: now,
    queuedMessages: current.queuedMessages?.map((item) => ({
      ...item,
      afterCancellation: item.afterCancellation
        ? { ...item.afterCancellation, phase: 'paused' }
        : undefined,
    })),
    messageQueuePauseReason: current.queuedMessages?.length
      ? '会话已归档；恢复后请确认并继续队列'
      : current.messageQueuePauseReason,
  }
}

function checkHistoryAction(
  state: AgentState,
  id: string,
  action: HistoryAction,
): AgentConversationState {
  const conversation = state.conversations[id]
  if (!conversation) throw new Error('会话已不存在')
  if (isWorkspaceStateRestoring()) throw new Error('工作空间正在恢复，请稍后重试')
  if (action === 'clear' && conversation.archivedAt) throw new Error('请先恢复已归档会话')
  if (conversation.handoff?.switching || conversation.remoteReview)
    throw Error('请先核对远端任务或等待交接完成')
  const busy = conversationBusyStatus(conversation, state.pendingConfirmations)
  if (action !== 'restore' && busy) throw new Error('会话' + busy + '，请先结束本轮任务')
  return conversation
}

async function changeConversationHistory(
  id: string,
  action: HistoryAction,
  undo?: ArchiveUndo,
  expectedArchivedAt?: number,
): Promise<void> {
  const selection = captureActiveWorkspaceTarget()
  const initial = useAgentStore.getState()
  const ownerKey = getWorkspaceStateOwnerKey()
  const sameOwner = () => selection.ownerRevision === getWorkspaceOwnerRevision()
  const target = checkHistoryAction(initial, id, action)
  const key = conversationWorkspaceKey(target)
  // Batch checks must remain adjacent to dispatch. Never queue behind a restore or re-archive.
  if (
    expectedArchivedAt !== undefined &&
    (pendingHistoryWrites.has(key) ||
      target.archivedAt !== expectedArchivedAt ||
      isWorkspaceStateRestoring() ||
      !window.cclinkStudio?.workspaceState ||
      !ownerKey ||
      !conversationOwnerMatches(target, ownerKey) ||
      selection.ref.kind !== 'local' ||
      selection.ref.path !== key)
  )
    throw Error('归档状态正在变化，请重试')
  while (pendingHistoryWrites.has(key)) await pendingHistoryWrites.get(key)
  const before = useAgentStore.getState()
  const current = checkHistoryAction(before, id, action)
  if (conversationWorkspaceKey(current) !== key) throw new Error('会话工作空间已变更')
  if (undo && current.archivedAt !== undo.archivedAt) throw new Error('归档记录已变化')
  if ((action === 'archive' && current.archivedAt) || (action === 'restore' && !current.archivedAt))
    return

  if ((action === 'delete' || action === 'clear') && current !== target)
    throw new Error('会话内容已更新，请重新确认操作')

  let release!: () => void
  if (useWorkspaceStore.getState().committingConversationIds?.has(id))
    throw Error('工作空间正在恢复，请稍后重试')
  historyRevisions.set(key, historyRevision(key) + 1)
  pendingHistoryWrites.set(
    key,
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  let saved = false
  try {
    recordRendererDiagnosticLog('info', [
      '[ConversationPersistence] ' + action + '-requested',
      { conversationId: id },
    ])
    const now = Date.now()
    const conversations = { ...before.conversations }
    if (action === 'delete') delete conversations[id]
    else if (action === 'clear') conversations[id] = clearedConversation(current)
    else
      conversations[id] =
        action === 'archive'
          ? archivedConversation(current, now)
          : { ...current, archivedAt: null, updatedAt: undo?.updatedAt ?? now }

    const mutationOptions: WorkspaceStateSetSectionOptions | undefined =
      action === 'delete'
        ? {
            conversationHistoryMutation: {
              type: 'delete-conversation',
              conversationId: id,
              ...(expectedArchivedAt !== undefined
                ? {
                    expectedArchivedAt,
                    expectedGeneration: selection.generation,
                    expectedHubSource: current.hubSource ?? null,
                  }
                : {}),
            },
          }
        : action === 'clear'
          ? { conversationHistoryMutation: { type: 'clear-messages', conversationId: id } }
          : undefined

    await persistConversationCollectionNow({ ...before, conversations }, key, mutationOptions, {
      forceSend: true,
      // 归档和恢复不改消息，不应整份重传长会话；主进程缺基线时仍会要求全量重发。
      allowDelta: action === 'archive' || action === 'restore',
    })
    saved = true
    // A completed write belongs to the original owner even if the new owner
    // has already loaded a conversation with the same id.
    if (expectedArchivedAt !== undefined && !sameOwner()) return
    useAgentStore.setState((state) => {
      const latest = checkHistoryAction(state, id, action)
      if (conversationWorkspaceKey(latest) !== key) throw new Error('会话工作空间已变更')
      if ((action === 'delete' || action === 'clear') && latest !== current)
        throw new Error('会话内容已更新，请重新确认操作')
      if (action === 'delete') return removeConversation(state, id)
      if (action === 'clear') return updateConversation(state, id, () => conversations[id]!)
      if (action === 'archive') {
        const archived = latest === current ? conversations[id]! : archivedConversation(latest, now)
        return removeConversation(state, id, archived)
      }
      const restored =
        latest === current
          ? conversations[id]!
          : { ...latest, archivedAt: null, updatedAt: undo?.updatedAt ?? now }
      return {
        conversations: { ...state.conversations, [id]: restored },
        ...(!isWorkspaceTargetCurrent(selection) ||
        state.activeConversationId !== initial.activeConversationId ||
        !canFocusConversation(restored) ||
        (undo && !undo.activate)
          ? {}
          : { activeConversationId: id, ...mirrorActive(state, restored) }),
      }
    })
    if (action === 'delete' || action === 'clear') cancelImageImport('local:' + id)
    recordRendererDiagnosticLog('info', [
      '[ConversationPersistence] ' + action + '-saved',
      { conversationId: id },
    ])
  } catch (error) {
    if (saved) {
      // Disk accepted the mutation, but a newer local edit or run vetoed it.
      // Restore the retained conversation before releasing the workspace write lock.
      acknowledgedByBucket.get(conversationSaveBucketKey(key))?.conversations.delete(id)
      await persistConversationCollectionNow(useAgentStore.getState(), key, undefined, {
        forceSend: true,
      })
    }
    recordRendererDiagnosticLog('error', [
      '[ConversationPersistence] ' + action + '-failed',
      { conversationId: id },
      error,
    ])
    throw error
  } finally {
    pendingHistoryWrites.delete(key)
    historyRevisions.set(key, historyRevision(key) + 1)
    release()
    // Replay edits made while saving and persist the actual selection/fallback.
    const latest = useAgentStore.getState()
    if ((expectedArchivedAt === undefined || sameOwner()) && (saved || latest !== before))
      saveConversationWorkspace(latest, key)
  }
}

/** 退出前生成最终会话快照，并等待 renderer 写队列真正排空。 */
export async function flushAgentConversationWorkspaceState(): Promise<void> {
  if (isWorkspaceStateRestoring()) return
  cancelDeferredConversationSaves()
  while (inFlightConversationSaves.size > 0) {
    await Promise.allSettled([...inFlightConversationSaves])
  }
  const state = useAgentStore.getState()
  const ownerKey = getWorkspaceStateOwnerKey()
  const workspaceKeys = new Set<string | null>(
    Object.values(state.conversations).map((conversation) =>
      conversationWorkspaceKey(conversation),
    ),
  )
  for (const [bucketKey, ack] of acknowledgedByBucket.entries()) {
    const parsed = parseConversationSaveBucketKey(bucketKey)
    if (parsed.ownerKey === ownerKey && (ack.conversationOrder?.length ?? 0) > 0) {
      workspaceKeys.add(parsed.workspaceKey)
    }
  }
  for (const [bucketKey, status] of Object.entries(
    useConversationSaveStatusStore.getState().buckets,
  )) {
    const parsed = parseConversationSaveBucketKey(bucketKey)
    if (parsed.ownerKey === ownerKey && status.failedConversationIds.length > 0) {
      workspaceKeys.add(parsed.workspaceKey)
    }
  }
  await Promise.all(
    Array.from(workspaceKeys).map((workspaceKey) =>
      persistConversationWorkspaceByKey(workspaceKey),
    ),
  )
}

export const useAgentStore = create<AgentState>((set, get) => ({
  // 会话恢复以 WorkspaceState 为权威，避免全局 localStorage 把其他项目会话作为启动种子。
  conversations: initialConversationState.conversations,
  conversationOrder: initialConversationState.conversationOrder,
  activeConversationId: initialConversationState.activeConversationId,
  messages: initialActiveConversation.messages,
  input: initialActiveConversation.input,
  loading: initialActiveConversation.loading,
  backendState: initialActiveConversation.backendState,
  sessionId: initialActiveConversation.sessionId,
  streamingMessageId: initialActiveConversation.streamingMessageId,
  lastCost: initialActiveConversation.lastCost,
  contextUsage: initialActiveConversation.contextUsage,
  contextCompaction: initialActiveConversation.contextCompaction,
  scope: initialActiveConversation.scope,
  playwrightStatus: { connected: false, pageUrl: null },
  pendingConfirmations: [] as ToolConfirmationRequest[],
  permissionMode: 'auto' as PermissionMode,

  createConversation: (options) => {
    const existing = options?.id ? get().conversations[options.id] : undefined
    if (existing) {
      const expected = options?.runtime?.workspaceRef
      if (
        expected &&
        (!existing.runtime.workspaceRef ||
          !sameWorkspaceIdentity(existing.runtime.workspaceRef, expected))
      )
        throw Error('会话编号已属于其他工作空间')
      if (options?.activate ?? true) get().switchConversation(existing.id)
      return existing.id
    }
    const { id, branchSeed, ...conversationOptions } = options ?? {}
    const workspace = useWorkspaceStore.getState()
    if (id && workspace.committingConversationIds?.has(id))
      throw Error('项目正在恢复这个会话，请切换后重试')
    if (workspace.generation && !conversationOptions.runtime)
      conversationOptions.runtime = createConversationRuntimeForWorkspace(
        workspace.activeWorkspaceRef,
      )
    // Explicit inheritance (including an unassigned parent) wins over the visible source.
    const ref = conversationOptions.runtime?.workspaceRef
    if (
      ref &&
      !('hubSource' in conversationOptions) &&
      !isOwnerConversationId(id) &&
      !('supervisorRef' in conversationOptions)
    )
      conversationOptions.hubSource = activeProjectSource(ref)
    const conversation = { ...createAgentConversationState(id, conversationOptions), ...branchSeed }
    if (branchSeed?.branch) {
      const source = get().conversations[branchSeed.branch.sourceId]
      if (source && conversationWorkspaceKey(source) === conversationWorkspaceKey(conversation))
        conversation.delegationWorktree = source.delegationWorktree
    }
    set((state) => {
      const shouldActivate = (options?.activate ?? true) && canFocusConversation(conversation)
      return {
        conversations: {
          ...state.conversations,
          [conversation.id]: conversation,
        },
        conversationOrder: [...state.conversationOrder, conversation.id],
        ...(shouldActivate
          ? {
              activeConversationId: conversation.id,
              ...mirrorActive(state, conversation),
            }
          : {}),
      }
    })
    return conversation.id
  },

  switchConversation: (id) =>
    set((state) => {
      const conversation = state.conversations[id]
      if (!conversation || !canFocusConversation(conversation)) return state
      if (state.activeConversationId === id) {
        // Re-selecting the visible chat is still an explicit navigation during a slow bind.
        const bound = useBoundTab.getState()
        if (bound && bound.conversationId !== id) bound.leave?.()
        return state
      }
      return {
        activeConversationId: id,
        ...mirrorActive(state, conversation),
      }
    }),

  closeConversation: (id) => {
    cancelImageImport('local:' + id)
    set((state) => removeConversation(state, id))
  },

  archiveConversation: (id) => changeConversationHistory(id, 'archive'),
  restoreArchivedConversation: (id, undo) => changeConversationHistory(id, 'restore', undo),
  deleteConversation: (id, expectedArchivedAt) =>
    changeConversationHistory(id, 'delete', undefined, expectedArchivedAt),

  markCompletionViewed: (id, completedAt) =>
    set((state) =>
      updateConversation(state, id, (conversation) =>
        unseenCompletionAt(conversation) === completedAt
          ? { ...conversation, viewedCompletionAt: completedAt }
          : conversation,
      ),
    ),
  renameConversation: (id, title, annotation) =>
    set((state) =>
      updateConversation(state, id, (conversation) => ({
        ...conversation,
        ...(title || annotation === undefined ? { title: title.trim() || '新会话' } : {}),
        ...(annotation !== undefined ? { annotation: annotation.trim() } : {}),
        updatedAt: Date.now(),
      })),
    ),

  updateHandoff: (id, patch) => {
    set((state) =>
      updateConversation(state, id, (current) => ({
        ...current,
        ...patch,
        ...(patch.runtimeBinding &&
        !agentRuntimeBindingsEqual(
          current.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING,
          patch.runtimeBinding,
        )
          ? { modelOverride: undefined, defaultRuntimeNotice: undefined }
          : {}),
        updatedAt: Date.now(),
      })),
    )
    if (patch.runtimeBinding || 'remoteReview' in patch) void persistConversationWorkspace(id)
  },
  markAsWorkConversation: (id, runtime) =>
    set((state) => {
      const current = state.conversations[id]
      if (!current) return state

      const promoted: AgentConversationState = {
        ...current,
        surface: 'workbench-tab',
        runtime,
        updatedAt: Date.now(),
      }
      const conversations = {
        ...state.conversations,
        [id]: promoted,
      }

      if (state.activeConversationId !== id) {
        return { conversations }
      }

      const fallbackId = findWorkspaceFallbackConversation(
        state.conversationOrder,
        conversations,
        promoted,
      )
      const fallback = fallbackId ? conversations[fallbackId] : null
      if (fallback) {
        return {
          conversations,
          activeConversationId: fallbackId,
          ...mirrorActive(state, fallback),
        }
      }

      const fresh = createAgentConversationState(undefined, {
        surface: 'assistant-panel',
        runtime: promoted.runtime,
        hubSource: promoted.hubSource ?? undefined,
      })
      return {
        conversations: {
          ...conversations,
          [fresh.id]: fresh,
        },
        conversationOrder: [...state.conversationOrder, fresh.id],
        activeConversationId: fresh.id,
        ...mirrorActive(state, fresh),
      }
    }),

  applyRunRuntimeBinding: (binding, conversationId, runId) => {
    const conversation = get().conversations[conversationId]
    if (
      !conversation ||
      conversation.activeRunId !== runId ||
      conversation.runtime.location !== 'local'
    )
      return
    set((state) =>
      updateConversation(state, conversationId, (current) => ({
        ...current,
        runtimeBinding: binding,
      })),
    )
  },

  setRuntimeBinding: (binding, conversationId) => {
    const id = resolveConversationId(get(), conversationId)
    const conversation = get().conversations[id]
    if (!conversation) return false
    // ADR 0028/0092: Codex ACP is retired; ACP runtimes are chosen only in ordinary chats.
    if (binding.kind === 'acp' && !(isInteractiveAcp(binding) && ordinaryAgentChat(id)))
      return false
    if (!canChangeConversationRuntime(conversation)) return false
    if (
      agentRuntimeBindingsEqual(
        conversation.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING,
        binding,
      )
    )
      return true
    set((state) =>
      updateConversation(state, id, (current) => ({
        ...current,
        runtimeBinding: binding,
        modelOverride: undefined,
        defaultRuntimeNotice: undefined,
        sessionId: null,
        sessionCompatibilityFingerprint: null,
        contextUsage: null,
        // An explicit runtime change resolves a failed launch's empty queue pause.
        // Existing queued messages keep their original context and require review.
        messageQueuePauseReason: current.queuedMessages?.length
          ? '运行环境已变化，请检查待发送消息后继续队列'
          : null,
        updatedAt: Date.now(),
      })),
    )
    void persistConversationWorkspace(id)
    return true
  },

  setConversationModel: (modelOverride, conversationId) => {
    const id = resolveConversationId(get(), conversationId)
    const conversation = get().conversations[id]
    if (!conversation) return
    const normalized = normalizeConversationModelOverride(modelOverride)
    if (conversation.modelOverride === normalized) return
    set((state) =>
      updateConversation(state, id, (current) => ({
        ...current,
        modelOverride: normalized,
        updatedAt: Date.now(),
      })),
    )
    void persistConversationWorkspace(id)
  },

  setRunConfigurationReceipt: (receipt) => {
    const conversation = get().conversations[receipt.conversationId]
    if (
      !conversation ||
      conversation.configuration.revision !== receipt.configurationRevision ||
      !agentSkillRefListsEqual(
        conversation.mountedSkills,
        receipt.skills.map((skill) => skill.ref),
      ) ||
      receipt.skills.some((skill) => !/^[a-f0-9]{64}$/.test(skill.contentHash))
    ) {
      return false
    }
    set((state) =>
      updateConversation(state, receipt.conversationId, (current) => ({
        ...current,
        lastRunConfigurationReceipt: receipt,
        updatedAt: Date.now(),
      })),
    )
    return true
  },

  setProductContext: (id, context) =>
    set((state) => updateConversation(state, id, (chat) => switchProductComposer(chat, context))),
  setInput: (text, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) =>
        conversation.input === text
          ? conversation
          : {
              ...conversation,
              ...syncMarkdownImages(conversation, text),
              input: text,
              updatedAt: Date.now(),
            },
      ),
    ),

  setSupplementSupported: (supported, conversationId, viaRestart = false) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        supplementSupported: supported,
        supplementViaRestart: !supported && viaRestart,
      })),
    ),

  beginSupplement: (content, conversationId, runId, queuedId, referenceLabel) => {
    const current = get().conversations[conversationId]
    if (
      !current ||
      current.activeRunId !== runId ||
      (queuedId &&
        (current.queuedMessageDispatchId ||
          !current.queuedMessages?.some((item) => item.id === queuedId))) ||
      current.runStatus === 'cancelling' ||
      current.messages.some(
        (message) => message.supplement?.runId === runId && message.supplement.status === 'pending',
      )
    )
      return null
    const id = crypto.randomUUID()
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        ...(queuedId
          ? {
              queuedMessageDispatchId: queuedId,
              queuedMessages: conversation.queuedMessages?.map((item) =>
                item.id === queuedId ? { ...item, supplementMessageId: id } : item,
              ),
            }
          : { input: '' }),
        messages: [
          ...conversation.messages,
          {
            id,
            role: 'user',
            content: [{ type: 'text', text: content }],
            rawText: content,
            timestamp: Date.now(),
            referenceLabel,
            supplement: { runId, status: 'pending' },
          },
        ],
      })),
    )
    return id
  },

  finishSupplement: (messageId, result, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        const messages = conversation.messages.map((message) =>
          message.id === messageId &&
          message.supplement &&
          !(message.supplement.status === 'received' && result.status !== 'received')
            ? { ...message, supplement: { ...message.supplement, ...result, error: result.error } }
            : message,
        )
        // The stream event may precede the IPC result, or arrive after an unknown result.
        const row = conversation.queuedMessages?.find(
          (item) => item.supplementMessageId === messageId,
        )
        if (!row) return { ...conversation, messages }
        const owns = conversation.queuedMessageDispatchId === row.id
        const next = {
          ...conversation,
          messages,
          queuedMessageDispatchId: owns ? null : conversation.queuedMessageDispatchId,
        }
        if (result.status !== 'received') {
          if (owns) next.messageQueuePauseReason = result.error || '接收未确认，请核对历史后继续'
          return next
        }
        const change = changeLocalWaiting(next, row.id, 'remove')
        return change
          ? {
              ...next,
              queuedMessages: change.items,
              messageQueuePauseReason: change.pauseReason ?? null,
            }
          : next
      }),
    ),

  setQueuedMessageDispatchId: (id, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        queuedMessageDispatchId: id,
      })),
    ),

  enqueueMessage: (content, conversationId, reference) => {
    const current = get().conversations[conversationId]
    if (!current || current.archivedAt || queueFull(current.queuedMessages)) return null
    const { item: message, cleared } = submitConversationDraft({
      text: content,
      images: current.pendingImages ?? [],
    })
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...consumeComposer(conversation, cleared),
        messageQueuePauseReason: pauseAfterEnqueue(conversation.messageQueuePauseReason, true),
        queuedMessages: insertWaiting(conversation.queuedMessages, {
          ...message,
          reference,
          createdAt: Date.now(),
          contextKey: conversationQueueContextKey(conversation),
          mountedResources: conversation.mountedResources,
        }),
      })),
    )
    return message.id
  },

  enqueueReplacement: (content, conversationId, reference) => {
    const current = get().conversations[conversationId]
    if (
      !current ||
      current.archivedAt ||
      !current.activeRunId ||
      !current.loading ||
      current.runStatus === 'starting' ||
      current.runStatus === 'cancelling' ||
      current.contextCompaction.status === 'compacting' ||
      current.runtime.location !== 'local' ||
      acpFollowUpBlock(current) ||
      current.queuedMessages?.some((item) => item.afterCancellation) ||
      queueFull(current.queuedMessages)
    )
      return null
    const message = replacementMessage(content, current.pendingImages ?? [], current.activeRunId)
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        queuedMessages: insertWaiting(conversation.queuedMessages, {
          ...message,
          reference,
          createdAt: Date.now(),
          contextKey: conversationQueueContextKey(conversation),
          mountedResources: conversation.mountedResources,
        }),
        input: '',
        pendingImages: [],
        mountedResources: conversation.mountedResources.filter(
          (resource) => !isTransientMount(resource),
        ),
        messageQueuePauseReason: WAIT_FOR_STOP,
        updatedAt: Date.now(),
      })),
    )
    return message.id
  },

  removeQueuedMessage: (id, conversationId, acceptedRunId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        if (acceptedRunId) {
          if (
            conversation.lastRunId !== acceptedRunId ||
            conversation.queuedMessageDispatchId !== id
          )
            return conversation
          // A later failure of this turn must not restore an accepted attachment.
          const draft = conversation.activeImageDraft
          conversation = {
            ...conversation,
            queuedMessageDispatchId: null,
            activeImageDraft:
              draft?.runId === acceptedRunId && draft.queueOrigin?.id === id ? undefined : draft,
          }
        }
        const change = changeLocalWaiting(conversation, id, 'remove')
        if (!change) return conversation
        return {
          ...conversation,
          queuedMessages: change.items,
          messageQueuePauseReason: change.pauseReason ?? null,
          updatedAt: Date.now(),
        }
      }),
    ),

  restoreQueuedMessage: (item, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) =>
        conversation.archivedAt ||
        conversation.queuedMessages?.some((entry) => entry.id === item.id)
          ? conversation
          : {
              ...conversation,
              queuedMessages: [item, ...(conversation.queuedMessages ?? [])],
              updatedAt: Date.now(),
            },
      ),
    ),

  editQueuedMessage: (id, conversationId) => {
    const current = get().conversations[conversationId]
    if (!current) return false
    const edit = changeLocalWaiting(current, id, 'edit')
    if (!edit) return false
    const { item } = edit
    // The queue row keeps its target. The composer shows only what the user wrote.
    if (queuedEditBlock(item.content, current.productContext)) return false
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        input: editableBoundText(parseProductMessage(item.content).text, conversationId),
        mountedResources: item.mountedResources,
        pendingImages: item.pendingImages,
        queuedMessages: edit.items,
        messageQueuePauseReason: edit.pauseReason,
        updatedAt: Date.now(),
      })),
    )
    return true
  },

  setMessageQueuePauseReason: (reason, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) =>
        !reason && waitingForStop(conversation.queuedMessages)
          ? conversation
          : {
              ...conversation,
              messageQueuePauseReason: reason,
              queuedMessages:
                conversation.queuedMessages &&
                pauseReplacements(conversation.queuedMessages, !!reason),
              updatedAt: Date.now(),
            },
      ),
    ),

  restoreFailedMessage: (content, snapshot, conversationId) => {
    const current = get().conversations[conversationId]
    if (!current) return
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...restoreFailedDraft(
          conversation,
          content,
          snapshot.pendingImages ?? [],
          snapshot.mountedResources,
          conversationQueueContextKey(snapshot),
          snapshot.browserTargetLost,
          snapshot.originalInput,
          snapshot.productContext ?? null,
          snapshot.reference,
        ),
        updatedAt: Date.now(),
      })),
    )
  },

  submitUserMessage: (content, id, resources, referenceLabel) => {
    const { preview, cleared } = submitConversationDraft({
      text: content,
      images: get().conversations[id].pendingImages ?? [],
    })
    const message = { ...submissionMessage(preview, { resources }), referenceLabel }
    set((state) =>
      updateConversation(state, id, (conversation) =>
        appendUserMessage(consumeComposer(conversation, cleared), message),
      ),
    )
  },

  projectDelegation: (id, parentId, worktree) =>
    set((state) =>
      updateConversation(state, id, (c) => ({
        ...c,
        ...(parentId ? { delegationParentId: parentId } : {}),
        ...(worktree ? { delegationWorktree: worktree } : {}),
      })),
    ),
  addUserMessage: (content, conversationId, resources, delegationLinks, referenceLabel) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) =>
        appendUserMessage(conversation, {
          referenceLabel,
          ...(delegationLinks ? { delegationLinks } : {}),
          ...submissionMessage(
            {
              id: 'user-' + crypto.randomUUID(),
              text: content,
              images: 0,
            },
            { resources },
          ),
        }),
      ),
    ),

  setMessageImageAssets: (conversationId, assets) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        messages: conversation.messages.map((message) => {
          if (message.role !== 'user' || !message.resources) return message
          return {
            ...message,
            resources: message.resources.map((resource) => {
              const asset = assets.find((item) => item.id === resource.id)
              return resource.kind === 'image' && asset
                ? { ...resource, ref: { ...resource.ref, imageAssetId: asset.assetId } }
                : resource
            }),
          }
        }),
        updatedAt: Date.now(),
      })),
    ),

  addSystemMessage: (content, conversationId, options) => {
    if (options?.origin !== 'review') content = unwrapRemoteIpcErrorMessage(content)
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        // Only a pending send knows the receipt's runId. External announcements
        // without that identity must not replace a previous run's failure.
        const fallback =
          content.startsWith('任务失败: ') && conversation.runStatus === 'failed'
            ? conversation.lastRunId
            : null
        const receipt = content.startsWith('发送失败: ')
          ? pendingConversationSends().find((p) => p.conversationId === conversation.id)?.runId
          : undefined
        const index = receipt
          ? conversation.messages.findLastIndex((m) => m.id === 'system-run-failure-' + receipt)
          : -1
        const message: AgentMessage = {
          id: fallback
            ? 'system-run-failure-' + fallback
            : (options?.origin ?? 'system') + '-' + crypto.randomUUID(),
          role: 'system',
          content: [{ type: 'text', text: content }],
          rawText: content,
          timestamp: Date.now(),
          ...(options?.remedy ? { remedy: options.remedy } : {}),
          ...(options?.browserFailureRunId
            ? { browserFailureRunId: options.browserFailureRunId }
            : {}),
        }
        const messages = [...conversation.messages]
        if (index >= 0) messages[index] = message
        else messages.push(message)
        return { ...conversation, messages, updatedAt: message.timestamp }
      }),
    )
  },
  beginRun: (
    conversationId,
    supplementContextKey,
    imageDraftResources,
    imageDraftText,
    reference,
  ) => {
    const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const now = Date.now()
    // Capture queue identity before dispatch removes the row. Mounts remain in the
    // single prunable snapshot, so recovery cannot bring back a closed page.
    const state = get()
    const current = state.conversations[resolveConversationId(state, conversationId)]
    const queued = current?.queuedMessages?.find(
      (item) => item.id === current.queuedMessageDispatchId,
    )
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        loading: true,
        backendState: 'connecting' as AgentBackendState,
        runStatus: 'starting',
        supplementSupported: false,
        supplementViaRestart: false,
        activeRunSupplementContextKey:
          supplementContextKey ??
          JSON.stringify([
            conversationQueueContextKey(conversation),
            conversation.mountedResources.filter((resource) => !isTransientMount(resource)),
          ]),
        contextCompaction:
          conversation.contextCompaction.status === 'failed'
            ? {
                ...conversation.contextCompaction,
                status: 'idle',
                error: null,
                errorCode: null,
              }
            : conversation.contextCompaction,
        activeRunId: runId,
        runModel: {
          runId,
          modelId:
            conversation.runtime.location === 'local'
              ? resolveEffectiveRuntimeModel(
                  conversation.modelOverride,
                  useSettingsStore.getState().settings.defaultRuntimeModels,
                  localModelRuntimeKeyOf(
                    conversation.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING,
                  ),
                )
              : null,
        },
        activeImageDraft:
          conversation.messages.at(-1)?.role === 'user' &&
          (!!parseMessageParts(imageDraftText ?? conversation.messages.at(-1)?.rawText ?? '').refs
            .length ||
            conversation.messages
              .at(-1)
              ?.resources?.some(
                (resource) => resource.kind === 'image' || isRetryableAttachment(resource),
              ))
            ? {
                runId,
                messageId: conversation.messages.at(-1)!.id,
                text: imageDraftText,
                reference,
                productOrigin: conversation.productContext ?? null,
                contextKey: conversationQueueContextKey(conversation),
                mountedResources: imageDraftResources ?? conversation.mountedResources,
                queueOrigin: queued && {
                  id: queued.id,
                  createdAt: queued.createdAt,
                  content: queued.content,
                  reference: queued.reference,
                  afterCancellation: queued.afterCancellation,
                },
              }
            : undefined,
        lastRunEventAt: now,
        lastRunTerminalReason: null,
        updatedAt: now,
      })),
    )
    return runId
  },

  startStreamingMessage: (messageId, conversationId, runId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        messages: [
          ...conversation.messages.map((message) =>
            message.isStreaming ? { ...message, isStreaming: false } : message,
          ),
          {
            id: messageId,
            role: 'assistant' as const,
            content: [],
            rawText: '',
            timestamp: Date.now(),
            isStreaming: true,
          },
        ],
        streamingMessageId: messageId,
        loading: true,
        backendState: 'streaming' as AgentBackendState,
        runStatus:
          conversation.runStatus === 'cancelling' && (!runId || runId === conversation.activeRunId)
            ? 'cancelling'
            : 'running',
        activeRunId: runId ?? conversation.activeRunId ?? null,
        lastRunEventAt: Date.now(),
        updatedAt: Date.now(),
      })),
    ),

  stopStreamingMessage: (conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        messages: conversation.messages.map((message) =>
          message.id === conversation.streamingMessageId
            ? { ...settleToolInputs(message, false), isStreaming: false }
            : message,
        ),
        lastRunEventAt: Date.now(),
        updatedAt: Date.now(),
      })),
    ),

  appendStreamDelta: (delta, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        if (!conversation.streamingMessageId) return conversation
        return {
          ...conversation,
          messages: conversation.messages.map((msg) =>
            msg.id === conversation.streamingMessageId ? appendDeltaToMessage(msg, delta) : msg,
          ),
          lastRunEventAt: Date.now(),
          updatedAt: Date.now(),
        }
      }),
    ),

  settleStreamingToolInput: (conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        if (!conversation.streamingMessageId) return conversation
        const messages = conversation.messages.map((msg) =>
          msg.id === conversation.streamingMessageId ? settleToolInputs(msg, true) : msg,
        )
        return messages.every((msg, index) => msg === conversation.messages[index])
          ? conversation
          : { ...conversation, messages }
      }),
    ),

  appendContentBlock: (block, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        if (!conversation.streamingMessageId) return conversation
        return {
          ...conversation,
          messages: conversation.messages.map((msg) =>
            msg.id === conversation.streamingMessageId
              ? { ...msg, content: [...msg.content, block] }
              : msg,
          ),
          lastRunEventAt: Date.now(),
          updatedAt: Date.now(),
        }
      }),
    ),

  finishStreamingMessage: (conversationId, runId, branchReady) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        if (runId && conversation.activeRunId && conversation.activeRunId !== runId) {
          return conversation
        }
        const now = Date.now()
        return {
          ...conversation,
          ...(branchReady && runId && conversation.streamingMessageId
            ? {
                branchPoints: [
                  ...(conversation.branchPoints ?? []),
                  { messageId: conversation.streamingMessageId, runId },
                ],
              }
            : {}),
          messages: conversation.messages.map((msg) =>
            msg.isStreaming ? { ...msg, isStreaming: false } : msg,
          ),
          streamingMessageId: null,
          loading: false,
          backendState: 'connected' as AgentBackendState,
          runStatus: 'completed',
          activeRunId: null,
          activeImageDraft: undefined,
          lastRunEventAt: now,
          lastRunTerminalReason: 'completed',
          updatedAt: now,
        }
      }),
    ),

  markRunCancelling: (conversationId, runId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        if (conversation.activeRunId !== runId) return conversation
        const now = Date.now()
        return {
          ...conversation,
          loading: true,
          runStatus: 'cancelling',
          activeRunId: runId,
          lastRunEventAt: now,
          lastRunTerminalReason: null,
          updatedAt: now,
        }
      }),
    ),

  applyRuntimeRunStatus: (record) =>
    set((state) => ({
      ...updateConversation(state, record.conversationId, (conversation) => {
        const active = record.status === 'running' || record.status === 'cancelling'
        if (conversation.activeRunId !== record.runId) {
          const previousStart =
            conversation.lastRunStartedAt ??
            (conversation.activeRunId || conversation.lastRunTerminalReason
              ? conversation.lastRunEventAt
              : null)
          if (
            !active ||
            conversationWorkspaceKey(conversation) !== record.workspaceKey ||
            record.runId === conversation.lastRunId ||
            (previousStart != null && record.startedAt < previousStart)
          )
            return conversation
        } else if (
          record.status === 'running' &&
          conversation.runStatus === 'cancelling' &&
          record.errorCode !== 'abort_failed'
        ) {
          return conversation
        }
        const now = Date.now()
        conversation = projectReset(conversation, record) ?? conversation
        if (record.status === 'running' || record.status === 'cancelling') {
          if (
            record.errorCode === 'abort_failed' &&
            record.errorMessage &&
            conversation.runStatus === 'cancelling'
          )
            conversation = {
              ...conversation,
              messages: [
                ...conversation.messages,
                {
                  id: 'system-' + crypto.randomUUID(),
                  role: 'system',
                  content: [{ type: 'text', text: record.errorMessage }],
                  rawText: record.errorMessage,
                  timestamp: now,
                },
              ],
            }
          return {
            ...conversation,
            loading: true,
            backendState: 'streaming' as AgentBackendState,
            runStatus: record.status,
            activeRunId: record.runId,
            runPermission: record.permissionMode
              ? { runId: record.runId, mode: record.permissionMode }
              : conversation.runPermission,
            lastRunId: record.runId,
            lastRunStartedAt: record.startedAt,
            lastRunEventAt: now,
            lastRunTerminalReason: null,
            updatedAt: now,
          }
        }
        const failed = record.status === 'failed'
        const interrupted = failed && record.errorCode === 'runtime_owner_lost'
        // A reloaded page no longer has the controller that owns the invoke
        // receipt. Recover only an unaccepted user turn, never a partial reply.
        if (
          failed &&
          record.startRejected === true &&
          !conversation.streamingMessageId &&
          conversation.lastRunConfigurationReceipt?.runId !== record.runId &&
          ordinaryAgentChat(conversation.id) &&
          conversation.contextCompaction.status !== 'compacting' &&
          !conversation.activeImageDraft &&
          !conversation.input &&
          !conversation.pendingImages?.length &&
          !conversation.productContext &&
          !conversation.queuedMessageDispatchId &&
          !pendingConversationSends().some(
            (p) => p.conversationId === conversation.id && p.runId === record.runId,
          )
        ) {
          const last = conversation.messages.findLast((m) => m.role !== 'system')
          if (
            last?.role === 'user' &&
            !last.delegationLinks &&
            !conversation.queuedMessages?.some((m) => m.content === last.rawText)
          )
            conversation = { ...conversation, input: last.rawText }
        }
        if (failed) conversation = recoverFailedImageDraft(conversation, record.runId)
        return {
          ...conversation,
          queuedMessages:
            conversation.queuedMessages &&
            queueAfterStop(
              conversation.queuedMessages,
              record.runId,
              record.status === 'cancelled',
            ),
          messages: conversation.messages.map((message) =>
            message.isStreaming ? { ...message, isStreaming: false } : message,
          ),
          streamingMessageId: null,
          loading: false,
          backendState: failed ? 'error' : ('connected' as AgentBackendState),
          runStatus: interrupted
            ? 'interrupted'
            : record.status === 'succeeded'
              ? 'completed'
              : record.status === 'cancelled'
                ? 'cancelled'
                : 'failed',
          activeRunId: null,
          lastRunId: record.runId,
          lastRunStartedAt: record.startedAt,
          activeImageDraft: undefined,
          lastRunEventAt: now,
          lastRunTerminalReason: interrupted
            ? 'runtime-lost'
            : record.status === 'succeeded'
              ? 'completed'
              : record.status === 'cancelled'
                ? 'cancelled'
                : 'error',
          updatedAt: now,
        }
      }),
      pendingConfirmations:
        record.status === 'cancelled' ||
        record.status === 'failed' ||
        record.status === 'succeeded' ||
        record.permissionMode === 'full'
          ? state.pendingConfirmations.filter(
              (request) =>
                request.conversationId !== record.conversationId ||
                request.runId !== record.runId ||
                (request.toolName === 'AskUserQuestion' &&
                  (record.status === 'running' || record.status === 'cancelling')),
            )
          : state.pendingConfirmations,
    })),

  cancelStreaming: (conversationId, reason = 'cancelled', runId, unsent) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        if (runId && conversation.activeRunId && conversation.activeRunId !== runId) {
          return conversation
        }
        if (unsent && runId) {
          if (conversation.activeRunId !== runId) return conversation
          const preview = conversation.messages.find(
            (m) => m.id === unsent.messageId && m.role === 'user',
          )
          if (preview) {
            conversation = {
              ...conversation,
              messages: conversation.messages.filter((m) => m !== preview),
              title:
                unsent.previousTitle === '新会话' &&
                conversation.title === messageSummary(preview.rawText).slice(0, 24)
                  ? unsent.previousTitle
                  : conversation.title,
            }
          }
        }
        const failed = reason === 'error' || reason === 'stream-ended'
        if (failed)
          conversation = recoverFailedImageDraft(conversation, runId ?? conversation.activeRunId)
        const now = Date.now()
        return {
          ...conversation,
          messages: conversation.messages.map((msg) =>
            msg.isStreaming ? { ...msg, isStreaming: false } : msg,
          ),
          streamingMessageId: null,
          loading: false,
          backendState: failed ? 'error' : ('connected' as AgentBackendState),
          runStatus: failed ? 'failed' : 'cancelled',
          activeRunId: null,
          activeImageDraft: undefined,
          lastRunEventAt: now,
          lastRunTerminalReason: reason,
          updatedAt: now,
        }
      }),
    ),

  setBackendState: (backendState, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        backendState,
        ...(backendState === 'error'
          ? {
              runStatus: 'failed' as AgentRunStatus,
              activeRunId: null,
              lastRunTerminalReason:
                conversation.lastRunTerminalReason ?? ('error' as AgentRunTerminalReason),
            }
          : {}),
        updatedAt: Date.now(),
      })),
    ),

  setSessionId: (sessionId, conversationId, sessionCompatibilityFingerprint) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...(sessionId === null &&
        sessionCompatibilityFingerprint === null &&
        conversation.activeRunId &&
        ordinaryAgentChat(conversation.id)
          ? insertResetBoundary(
              conversation,
              conversation.activeRunId,
              conversation.lastRunStartedAt,
            )
          : conversation),
        sessionId,
        sessionCompatibilityFingerprint: sessionId
          ? (sessionCompatibilityFingerprint ??
            conversation.sessionCompatibilityFingerprint ??
            null)
          : null,
        updatedAt: Date.now(),
      })),
    ),

  setLastCost: (lastCost, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        lastCost,
        updatedAt: Date.now(),
      })),
    ),

  setContextUsage: (contextUsage, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        ...nextContextUsage(conversation, contextUsage),
        updatedAt: Date.now(),
      })),
    ),

  beginContextCompaction: (conversationId) => {
    const runId = `compact-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const now = Date.now()
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        runStatus: 'running',
        activeRunId: runId,
        lastRunEventAt: now,
        lastRunTerminalReason: null,
        contextCompaction: {
          status: 'compacting',
          trigger: 'manual',
          preTokens: conversation.contextUsage?.totalTokens ?? null,
          postTokens: null,
          error: null,
          updatedAt: now,
        },
        updatedAt: now,
      })),
    )
    return runId
  },

  setContextCompaction: (update, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        contextCompaction: {
          ...conversation.contextCompaction,
          ...update,
          ...(update.error ? { error: unwrapRemoteIpcErrorMessage(update.error) } : {}),
          ...(update.status && update.status !== 'failed' ? { errorCode: null } : {}),
          updatedAt: update.updatedAt ?? Date.now(),
        },
        updatedAt: Date.now(),
      })),
    ),

  finishContextCompaction: (success, conversationId, runId, error) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        if (runId && conversation.activeRunId && conversation.activeRunId !== runId) {
          return conversation
        }
        const now = Date.now()
        return {
          ...conversation,
          // The compaction controller supplies the exact rejected run before
          // adding the operation-specific error. Never match by message text.
          ...(!success && runId && error
            ? {
                messages: conversation.messages.filter(
                  (m) => m.id !== 'system-run-failure-' + runId,
                ),
              }
            : {}),
          loading: false,
          streamingMessageId: null,
          backendState: success ? 'connected' : 'error',
          runStatus: success ? 'completed' : 'failed',
          activeRunId: null,
          lastRunEventAt: now,
          lastRunTerminalReason: success ? 'completed' : 'error',
          // No size arrived after compacting, so the one on screen is the old window.
          ...(success && conversation.contextCompaction.postTokens === null
            ? { contextUsage: null }
            : {}),
          contextCompaction: {
            ...conversation.contextCompaction,
            status: success ? 'completed' : 'failed',
            error: error ? unwrapRemoteIpcErrorMessage(error) : null,
            ...(success ? { errorCode: null } : {}),
            updatedAt: now,
          },
          updatedAt: now,
        }
      }),
    ),

  setLoading: (loading, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        loading,
        updatedAt: Date.now(),
      })),
    ),

  reconcileRuntimeStatus: (status, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        const projected = projectReset(conversation, status)
        const { sessionId, sessionCompatibilityFingerprint } =
          projected ?? resolveRuntimeSession(conversation, status)
        const runtimeSession = { sessionId, sessionCompatibilityFingerprint }
        conversation = projected ?? conversation
        if (status.busy ?? status.connected) {
          return {
            ...conversation,
            messages: conversation.messages.map((message) =>
              message.id === conversation.streamingMessageId
                ? { ...message, isStreaming: true }
                : message,
            ),
            loading: true,
            backendState: 'streaming' as AgentBackendState,
            runStatus:
              conversation.runStatus === 'starting' || conversation.runStatus === 'cancelling'
                ? conversation.runStatus
                : 'running',
            activeRunId: status.runId ?? conversation.activeRunId ?? null,
            runPermission:
              status.runId && status.permissionMode
                ? { runId: status.runId, mode: status.permissionMode }
                : conversation.runPermission,
            lastRunEventAt: Date.now(),
            lastRunTerminalReason: null,
            ...runtimeSession,
            updatedAt: Date.now(),
          }
        }
        const awaitingRuntimeReconciliation =
          conversation.loading ||
          conversation.runStatus === 'starting' ||
          conversation.runStatus === 'running' ||
          conversation.runStatus === 'cancelling' ||
          Boolean(conversation.activeRunId) ||
          conversation.contextCompaction.status === 'compacting'
        if (!awaitingRuntimeReconciliation) {
          return runtimeSession.sessionId !== conversation.sessionId ||
            runtimeSession.sessionCompatibilityFingerprint !==
              (conversation.sessionCompatibilityFingerprint ?? null)
            ? { ...conversation, ...runtimeSession, updatedAt: Date.now() }
            : conversation
        }
        const terminalReason: AgentRunTerminalReason =
          status.ready === false ? 'runtime-unavailable' : 'runtime-lost'
        return {
          ...conversation,
          messages: conversation.messages.map((message) =>
            message.isStreaming ? { ...message, isStreaming: false } : message,
          ),
          loading: false,
          backendState: status.ready === false ? 'disconnected' : 'connected',
          runStatus: 'interrupted',
          activeRunId: null,
          lastRunEventAt: Date.now(),
          lastRunTerminalReason: terminalReason,
          ...runtimeSession,
          streamingMessageId: null,
          updatedAt: Date.now(),
        }
      }),
    ),

  setPlaywrightStatus: (playwrightStatus) => set({ playwrightStatus }),

  clearMessages: (conversationId) =>
    changeConversationHistory(conversationId ?? get().activeConversationId, 'clear'),

  addPendingConfirmation: (req) =>
    set((state) => {
      // Match the main-process run receipt, never the next-turn toolbar selection.
      const grant = req.conversationId
        ? state.conversations[req.conversationId]?.runPermission
        : undefined
      if (grant?.mode === 'full' && grant.runId === req.runId && req.toolName !== 'AskUserQuestion')
        return state
      if (state.pendingConfirmations.some((current) => current.id === req.id)) return state
      return { pendingConfirmations: [...state.pendingConfirmations, req] }
    }),

  removePendingConfirmation: (id) =>
    set((state) => ({
      pendingConfirmations: state.pendingConfirmations.filter((r) => r.id !== id),
    })),

  clearPendingConfirmations: () => set({ pendingConfirmations: [] }),
  setPermissionMode: (permissionMode) => set({ permissionMode }),

  setScope: (scope, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        scope,
        updatedAt: Date.now(),
      })),
    ),

  addMountedResource: (resource, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        if (
          (resource.ref?.type === 'browser' || resource.ref?.type === 'product-node') &&
          (resource.ref.workspaceKey ?? null) !== conversationWorkspaceKey(conversation)
        )
          return conversation
        const previous = conversation.mountedResources.find((item) => item.id === resource.id)?.ref
          ?.terminalMount
        if (previous && previous !== resource.ref.terminalMount)
          void window.cclinkStudio.terminal.access({ action: 'revoke', mount: previous })
        return {
          ...conversation,
          mountedResources: upsertMountedResource(conversation.mountedResources, resource),
          updatedAt: Date.now(),
        }
      }),
    ),

  removeMountedResource: (resourceId, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        const key = conversation.mountedResources.find((r) => r.id === resourceId)?.ref
          .terminalMount
        if (key) void window.cclinkStudio.terminal.access({ action: 'revoke', mount: key })
        return {
          ...conversation,
          mountedResources: conversation.mountedResources.filter((item) => item.id !== resourceId),
          updatedAt: Date.now(),
        }
      }),
    ),

  pruneBrowserMounts: (workspaceKey, isClosed) =>
    set((state) => {
      let conversations = state.conversations
      for (const current of Object.values(state.conversations)) {
        if (conversationWorkspaceKey(current) !== workspaceKey) continue
        // Retry and queue snapshots can otherwise put the closed page back into the composer.
        const mountedResources = withoutClosedBrowserMounts(current.mountedResources, isClosed)
        const activeImageDraft =
          current.activeImageDraft && pruneBrowserSnapshot(current.activeImageDraft, isClosed)
        const queuedMessages = current.queuedMessages?.map((item) =>
          pruneBrowserSnapshot(item, isClosed),
        )
        if (
          mountedResources === current.mountedResources &&
          activeImageDraft === current.activeImageDraft &&
          !queuedMessages?.some((item, index) => item !== current.queuedMessages?.[index])
        )
          continue
        if (conversations === state.conversations) conversations = { ...conversations }
        conversations[current.id] = {
          ...current,
          mountedResources,
          activeImageDraft,
          queuedMessages,
        }
      }
      return conversations === state.conversations ? state : { conversations }
    }),

  addPendingImages: (images, conversationId, referenceId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => {
        const next = [...(conversation.pendingImages ?? [])]
        let links = conversation.markdownImages ?? []
        if (
          referenceId &&
          !parseMessageParts(conversation.input).refs.some((r) => r.id === referenceId)
        )
          return conversation
        for (const image of images) {
          const link = links.find((link) => link.image.id === image.id)
          if (!referenceId) links = links.filter((l) => l !== link)
          else if (link)
            links = links.map((l) =>
              l === link ? { image, owners: [...new Set([...l.owners, referenceId])] } : l,
            )
          else if (!next.some((i) => i.id === image.id) && next.length < MAX_AGENT_IMAGES)
            links = [...links, { image, owners: [referenceId] }]
          const existingIndex = next.findIndex((item) => item.id === image.id)
          if (existingIndex >= 0) next[existingIndex] = image
          else if (next.length < MAX_AGENT_IMAGES) next.push(image)
        }
        return {
          ...conversation,
          pendingImages: next,
          markdownImages: links
            .filter((l) => next.some((i) => i.id === l.image.id))
            .concat(
              links.filter((l) => !next.some((i) => i.id === l.image.id)).slice(-MAX_AGENT_IMAGES),
            ),
          updatedAt: Date.now(),
        }
      }),
    ),

  removePendingImage: (imageId, conversationId) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        markdownImages: conversation.markdownImages?.filter((l) => l.image.id !== imageId),
        pendingImages: (conversation.pendingImages ?? []).filter((image) => image.id !== imageId),
        updatedAt: Date.now(),
      })),
    ),

  rebaseMountedResourcePaths: (oldPrefix, newPrefix) => {
    if (oldPrefix === newPrefix) return
    set((state) => {
      let changed = false
      const conversations = Object.fromEntries(
        Object.entries(state.conversations).map(([conversationId, conversation]) => {
          let conversationChanged = false
          const mountedResources = conversation.mountedResources.map((resource) => {
            const path = rebaseResourcePath(resource.ref.path, oldPrefix, newPrefix)
            if (path === resource.ref.path) return resource
            changed = true
            conversationChanged = true
            return {
              ...resource,
              id: resource.id.includes(oldPrefix)
                ? resource.id.replace(oldPrefix, newPrefix)
                : resource.id,
              detail:
                resource.detail === resource.ref.path || resource.detail === oldPrefix
                  ? path
                  : resource.detail,
              ref: { ...resource.ref, path },
            }
          })
          return [
            conversationId,
            conversationChanged
              ? { ...conversation, mountedResources, updatedAt: Date.now() }
              : conversation,
          ]
        }),
      ) as Record<string, AgentConversationState>
      return changed ? { conversations } : state
    })
  },

  clearTransientResources: (conversationId, consumedIds) =>
    set((state) =>
      updateConversation(state, conversationId, (conversation) => ({
        ...conversation,
        mountedResources: conversation.mountedResources.filter(
          (resource) =>
            !isTransientMount(resource) ||
            Boolean(consumedIds && !consumedIds.includes(resource.id)),
        ),
        pendingImages: consumedIds
          ? conversation.pendingImages?.filter((image) => !consumedIds.includes(image.id))
          : [],
        updatedAt: Date.now(),
      })),
    ),

  addMountedSkill: async (skill, conversationId) => {
    const id = resolveConversationId(get(), conversationId)
    const previous = get().conversations[id]
    if (!previous) return false
    if (previous.mountedSkills.some((item) => agentSkillRefsEqual(item, skill))) return true
    const nextSkills = [
      ...previous.mountedSkills.filter((item) => item.skillId !== skill.skillId),
      { ...skill },
    ]
    set((state) =>
      updateConversation(state, id, (conversation) => ({
        ...conversation,
        mountedSkills: nextSkills,
        lastRunConfigurationReceipt: null,
        sessionId: null,
        sessionCompatibilityFingerprint: null,
        contextUsage: null,
        updatedAt: Date.now(),
      })),
    )
    try {
      await persistConversationWorkspace(id)
      return true
    } catch {
      set((state) =>
        updateConversation(state, id, (conversation) =>
          agentSkillRefListsEqual(conversation.mountedSkills, nextSkills)
            ? {
                ...conversation,
                mountedSkills: previous.mountedSkills,
                lastRunConfigurationReceipt: previous.lastRunConfigurationReceipt,
                sessionId: previous.sessionId,
                sessionCompatibilityFingerprint: previous.sessionCompatibilityFingerprint,
                contextUsage: previous.contextUsage,
                updatedAt: Date.now(),
              }
            : conversation,
        ),
      )
      return false
    }
  },

  removeMountedSkill: async (skill, conversationId) => {
    const id = resolveConversationId(get(), conversationId)
    const previous = get().conversations[id]
    if (!previous) return false
    const nextSkills = previous.mountedSkills.filter((item) => !agentSkillRefsEqual(item, skill))
    if (nextSkills.length === previous.mountedSkills.length) return true
    set((state) =>
      updateConversation(state, id, (conversation) => ({
        ...conversation,
        mountedSkills: nextSkills,
        lastRunConfigurationReceipt: null,
        sessionId: null,
        sessionCompatibilityFingerprint: null,
        contextUsage: null,
        updatedAt: Date.now(),
      })),
    )
    try {
      await persistConversationWorkspace(id)
      return true
    } catch {
      set((state) =>
        updateConversation(state, id, (conversation) =>
          agentSkillRefListsEqual(conversation.mountedSkills, nextSkills)
            ? {
                ...conversation,
                mountedSkills: previous.mountedSkills,
                lastRunConfigurationReceipt: previous.lastRunConfigurationReceipt,
                sessionId: previous.sessionId,
                sessionCompatibilityFingerprint: previous.sessionCompatibilityFingerprint,
                contextUsage: previous.contextUsage,
                updatedAt: Date.now(),
              }
            : conversation,
        ),
      )
      return false
    }
  },

  hydrateFromWorkspaceState: (value, options) => {
    const workspaceRef = options?.workspaceRef
    const rawSnapshot =
      value && typeof value === 'object'
        ? (value as {
            conversations?: Record<string, { sessionId?: unknown }>
            unavailableConversationIds?: string[]
            conversationOrder?: unknown
            activeConversationId?: unknown
          })
        : null
    // During a covered background write the store already owns the complete
    // collection. Only change selection. Never normalize or acknowledge this as disk.
    if (options?.live && workspaceRef) {
      const current = useAgentStore.getState()
      const key = workspaceRefKey(workspaceRef)
      const id = rawSnapshot?.activeConversationId
      const active = typeof id === 'string' ? current.conversations[id] : undefined
      if (active && !active.archivedAt && conversationWorkspaceKey(active) === key) {
        rememberWorkspaceActiveConversation(key, active.id)
        set({
          activeConversationId: active.id,
          ...mirrorActive(current, active),
          unavailableConversationIds: new Set(),
        })
        return
      }
    }
    const parsed = normalizeConversationSnapshot(value, workspaceRef)
    let next = parsed
    if (!next && workspaceRef) {
      const fresh = createAgentConversationState(undefined, {
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef,
        },
      })
      next = {
        conversations: { [fresh.id]: fresh },
        conversationOrder: [fresh.id],
        activeConversationId: fresh.id,
      }
    }
    if (!next) return
    const live = useAgentStore.getState()
    if (options?.merge && workspaceRef) {
      next = mergeWorkspaceConversationSnapshot(
        live,
        next,
        workspaceRef,
        options.relocatedFromPaths,
      )
    }
    const active = next.conversations[next.activeConversationId]
    if (!active) return
    const targetWorkspaceKey = workspaceRef
      ? workspaceRefKey(workspaceRef)
      : conversationWorkspaceKey(active)
    rememberWorkspaceActiveConversation(targetWorkspaceKey, active.id)

    if (!options?.live && rawSnapshot?.conversations && parsed) {
      const ownerKey = getWorkspaceStateOwnerKey()
      const versions = new Map(options?.versions)
      const legacyVersion = versions.get(DEFAULT_CONVERSATION_ID)
      const legacyKey = conversationSaveBucketKey(targetWorkspaceKey, ownerKey)
      if (legacyVersion) legacyDefaultVersions.set(legacyKey, legacyVersion)
      else if (options?.versions) legacyDefaultVersions.delete(legacyKey)
      const hydratedIdsForTarget: string[] = []
      const allIdsForTarget: string[] = []
      for (const id of next.conversationOrder) {
        const conversation = next.conversations[id]
        if (!conversation) continue
        const convWorkspaceKey = conversationWorkspaceKey(conversation)
        if (convWorkspaceKey === targetWorkspaceKey) {
          allIdsForTarget.push(id)
        }
        const rawConv = rawSnapshot.conversations[id]
        if (
          rawConv &&
          Object.prototype.hasOwnProperty.call(rawSnapshot.conversations, id) &&
          !/^agent-default-[0-9a-f]{8}$/.test(id) &&
          !conversation.loading &&
          (rawConv.sessionId ?? null) === conversation.sessionId
        ) {
          const bucketKey = conversationSaveBucketKey(convWorkspaceKey, ownerKey)
          const version = versions.get(id)
          if (parsed.conversations[id] !== conversation) {
            // A return after saving can retain the live object on a timestamp tie.
            // Remember that exact merge result only while BOTH inputs are unchanged.
            // Never acknowledge a live draft, a running conversation or a merged copy.
            if (
              version &&
              convWorkspaceKey === targetWorkspaceKey &&
              live.conversations[id] === conversation &&
              acknowledgedByBucket.get(bucketKey)?.conversations.get(id) === conversation &&
              parsed.conversations[id]?.updatedAt === conversation.updatedAt
            )
              fileVersions.set(conversation, { ownerKey, version })
            continue
          }
          getOrCreateAcknowledgedBucket(bucketKey).conversations.set(id, conversation)
          if (version) fileVersions.set(conversation, { ownerKey, version })
          if (convWorkspaceKey === targetWorkspaceKey) {
            hydratedIdsForTarget.push(id)
          }
        }
      }
      if (
        allIdsForTarget.length > 0 &&
        hydratedIdsForTarget.length === allIdsForTarget.length &&
        Array.isArray(rawSnapshot.conversationOrder)
      ) {
        const bucketKey = conversationSaveBucketKey(targetWorkspaceKey, ownerKey)
        const targetAck = getOrCreateAcknowledgedBucket(bucketKey)
        const rawOrder = rawSnapshot.conversationOrder.filter(
          (item): item is string => typeof item === 'string',
        )
        if (stringArraysEqual(rawOrder, allIdsForTarget)) {
          targetAck.conversationOrder = [...allIdsForTarget]
        }
        const rawActive =
          typeof rawSnapshot.activeConversationId === 'string' ||
          rawSnapshot.activeConversationId === null
            ? rawSnapshot.activeConversationId
            : undefined
        if (rawActive !== undefined && rawActive === next.activeConversationId) {
          targetAck.activeConversationId = rawActive
        }
      }
    }

    const unavailableConversationIds = new Set(
      Array.isArray(rawSnapshot?.unavailableConversationIds)
        ? rawSnapshot.unavailableConversationIds
        : [],
    )
    for (const id of [
      ...Object.keys(rawSnapshot?.conversations ?? {}),
      ...(options?.versions ?? []).map(([key]) => key),
    ]) {
      if (!next.conversations[id]) unavailableConversationIds.add(id)
    }
    set({
      ...next,
      unavailableConversationIds,
      ...mirrorActive(useAgentStore.getState(), active),
    })
  },
}))

useAgentStore.subscribe((state) => {
  if (
    state.conversations === initialConversationState.conversations &&
    state.conversationOrder === initialConversationState.conversationOrder
  ) {
    cancelDeferredConversationSaves()
    lastObservedState = null
    clearAllConversationPersistenceTracking()
    return
  }
  saveStoredConversations(state)
})
