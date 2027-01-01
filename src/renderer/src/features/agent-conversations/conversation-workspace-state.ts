import { migrateSelections } from '../agent-composer/insert-composer-reference'
import { isCapabilitySession } from '../custom-capability/capability-projection'
import { isBoundConversation } from '../../utils/conversation-workspace'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { supervisorRefSchema, workerId } from '@shared/bot-supervisor/bot-supervisor-types'
import { z } from 'zod'
import { delegationWorktreeSchema } from '@shared/ipc/agent-session-open'
import { switchProductComposer } from './product-composer'
import { isTransientMount } from './payload'
import { hubRepo } from '@shared/project-hub'
import { reviewSchema } from '@shared/agent-handoff'
import { compactBotDispatchText } from '@shared/bot-supervisor/dispatch-record'
import { isOwnerConversationId, parseOwnerConversation } from '@shared/legacy-owner'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
import {
  AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
  deriveAgentMessageRawText,
  importedFromSchema,
} from '@shared/agent-conversation-persistence'
import type { AgentMessage, AgentMountedSkill, AgentMountedResource } from '../../types'
import {
  createDefaultAgentConversationConfiguration,
  type AgentConversationConfiguration,
} from '@shared/agent-conversation'
import { normalizeAgentRuntimeBinding } from '@shared/agent-runtime'
import { normalizeConversationModelOverride } from '@shared/agent-model'
import {
  createAgentConversationState,
  DEFAULT_CONVERSATION_ID,
  type AgentConversationState,
} from './conversation-state'

const branchId = z.string().min(1).max(512)
const branchSchema = z.object({
  sourceId: branchId,
  messageId: branchId,
  initialTitle: z.string().max(80),
})
const branchPointsSchema = z.array(z.object({ messageId: branchId, runId: branchId }))

export interface AgentConversationCollection {
  conversations: Record<string, AgentConversationState>
  conversationOrder: string[]
  activeConversationId: string
}

type PersistedAgentMessage = Omit<AgentMessage, 'rawText'> & { rawText?: string }
type PersistedAgentConversationState = Omit<AgentConversationState, 'messages'> & {
  messages: PersistedAgentMessage[]
}

export interface AgentConversationWorkspaceSnapshot {
  schemaVersion: typeof AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION
  conversations: Record<string, PersistedAgentConversationState>
  conversationOrder: string[]
  activeConversationId: string | null
}

const GLOBAL_WORKSPACE_ACTIVE_SLOT = '__global__'
const activeConversationByWorkspace = new Map<string, { active: string; ordinary?: string }>()

function workspaceActiveSlot(workspaceKey: string | null): string {
  return JSON.stringify([getWorkspaceStateOwnerKey(), workspaceKey ?? GLOBAL_WORKSPACE_ACTIVE_SLOT])
}

function isWorkspaceBound(workspaceKey: string | null, id: string) {
  return isBoundConversation(id) || isCapabilitySession(workspaceKey, id)
}

export function isOrdinaryConversation(workspaceKey: string | null, id: string) {
  return (
    !isWorkspaceBound(workspaceKey, id) &&
    !id.startsWith('article-publishing-') &&
    !isOwnerConversationId(id) &&
    !workerId.safeParse(id).success
  )
}

export function rememberWorkspaceActiveConversation(
  workspaceKey: string | null,
  conversationId: string,
): void {
  const slot = workspaceActiveSlot(workspaceKey)
  activeConversationByWorkspace.set(slot, {
    active: conversationId,
    ordinary: !isOrdinaryConversation(workspaceKey, conversationId)
      ? activeConversationByWorkspace.get(slot)?.ordinary
      : conversationId,
  })
}

// Remote side selections are temporary while a bound tab owns the panel.
// Keep the explicit empty composer distinct from a project we have never entered.
export function remoteReturnSelection(key: string, selected?: string | null) {
  const slot = workspaceActiveSlot(key)
  const remembered = activeConversationByWorkspace.get(slot)
  if (selected !== undefined) {
    if (!remembered)
      activeConversationByWorkspace.set(slot, { active: selected ?? '', ordinary: selected ?? '' })
  }
  return remembered?.ordinary
}

export function clearRemoteReturnSelection(key: string) {
  activeConversationByWorkspace.delete(workspaceActiveSlot(key))
}

export function lastOrdinaryConversation(workspace: WorkspaceRef) {
  const key = workspaceRefKey(workspace)
  const id = activeConversationByWorkspace.get(workspaceActiveSlot(key))?.ordinary
  return id && isOrdinaryConversation(key, id) ? id : undefined
}

export function resetAgentWorkspaceActiveConversationMemoryForTests(): void {
  activeConversationByWorkspace.clear()
}

// Preserve historical unsent drafts across hydration and workspace saves.
function hasLegacyComposer(id: string): boolean {
  const mode = parseOwnerConversation(id)?.mode
  return mode === 'main' || mode === 'chat'
}

function savesInput(id: string, conversation: PersistedAgentConversationState) {
  const local =
    conversation.runtime?.location === 'local' &&
    conversation.runtime.workspaceRef?.kind === 'local'
  return hasLegacyComposer(id) || local
}
function localComposerText(id: string, conversation: PersistedAgentConversationState): string {
  return savesInput(id, conversation) && typeof conversation.input === 'string'
    ? conversation.input
    : ''
}

// Older versions created a named, empty assistant thread on every launch.
// Never infer a directory from a display name or reclassify an ordinary conversation by prefix.
function restoredHubSource(conversation: PersistedAgentConversationState): string | null {
  if (conversation.hubSource !== undefined)
    return typeof conversation.hubSource === 'string' && conversation.hubSource
      ? conversation.hubSource
      : null
  const prefix = '研发总览 · '
  if (
    conversation.runtime?.location !== 'local' ||
    conversation.surface !== 'assistant-panel' ||
    conversation.importedFrom ||
    typeof conversation.title !== 'string' ||
    !conversation.title.startsWith(prefix) ||
    !Array.isArray(conversation.messages)
  )
    return null
  const repo = hubRepo.safeParse(conversation.title.slice(prefix.length))
  if (!repo.success) return null
  const first = conversation.messages?.find((m) => m.role === 'user')
  if (
    first &&
    !/\n\n〔资料 · .+〕$/.test(first.rawText ?? deriveAgentMessageRawText(first.content) ?? '')
  )
    return null
  return repo.data
}

export function normalizeConversationSnapshot(
  value: unknown,
  workspaceRef?: WorkspaceRef,
): AgentConversationCollection | null {
  if (!value || typeof value !== 'object') return null
  const parsed = value as {
    schemaVersion?: unknown
    conversations?: Record<string, PersistedAgentConversationState>
    conversationOrder?: string[]
    activeConversationId?: string
  }
  if (!parsed.conversations || !parsed.conversationOrder) return null
  if (parsed.conversationOrder.length === 0) {
    const fresh = createAgentConversationState(undefined, { workspaceRef })
    return {
      conversations: { [fresh.id]: fresh },
      conversationOrder: [fresh.id],
      activeConversationId: fresh.id,
    }
  }

  const conversations: Record<string, AgentConversationState> = {}
  for (const [index, id] of parsed.conversationOrder.entries()) {
    const persisted = parsed.conversations[id]
    if (!persisted) continue
    // Old per-conversation order is intentionally retired, including malformed legacy arrays.
    const conversation = { ...persisted } as PersistedAgentConversationState & {
      handoffOrder?: unknown
    }
    delete conversation.handoffOrder
    const source = conversation.runtime?.workspaceRef
    if (workspaceRef && source && !sameWorkspaceIdentity(source, workspaceRef)) continue
    const persistedFingerprint = normalizeSessionCompatibilityFingerprint(
      conversation.sessionCompatibilityFingerprint,
    )
    const invalidPersistedSession =
      hasTerminalSdkSessionFailure(conversation.messages) ||
      (Boolean(conversation.sessionId) && !persistedFingerprint)
    const awaitingRuntimeReconciliation =
      conversation.runStatus === 'starting' ||
      conversation.runStatus === 'running' ||
      conversation.runStatus === 'cancelling' ||
      (conversation.loading === true &&
        Boolean(conversation.activeRunId || conversation.streamingMessageId))
    const updatedAt = Number.isFinite(conversation.updatedAt)
      ? conversation.updatedAt
      : Date.now() + index
    const createdAt = Number.isFinite(conversation.createdAt) ? conversation.createdAt : updatedAt
    const hubSource = restoredHubSource(conversation)
    const ref = workspaceRef ?? conversation.runtime?.workspaceRef
    const origin = importedFromSchema.safeParse(conversation.importedFrom).data
    const supervisorRef =
      conversation.managedBy === 'bot' && workerId.safeParse(id).success
        ? supervisorRefSchema.safeParse(conversation.supervisorRef).data
        : undefined
    // Do not copy retired fields into the next workspace snapshot.
    const {
      profileRef: _profile,
      configurationEvents: _events,
      ...current
    } = conversation as PersistedAgentConversationState & {
      profileRef?: unknown
      configurationEvents?: unknown
    }
    const migrate = (text: string, resources?: AgentMountedResource[]) =>
      migrateSelections(
        text,
        Array.isArray(resources) ? resources.map(stripImagePreview) : [],
        ref ? workspaceRefKey(ref) : null,
      )
    conversations[id] = {
      ...current,
      delegationWorktree:
        conversation.runtime?.workspaceRef?.kind === 'local' && !supervisorRef
          ? delegationWorktreeSchema.safeParse(conversation.delegationWorktree).data
          : undefined,
      managedBy: supervisorRef ? 'bot' : 'user',
      supervisorRef,
      deskBaseDraft: undefined,
      productContext: undefined,
      productAttachments: undefined,
      productBaseInput: undefined,
      productDrafts:
        ref?.kind === 'local'
          ? z.record(z.string(), z.string()).optional().safeParse(conversation.productDrafts).data
          : undefined,
      branch: branchSchema.safeParse(conversation.branch).data,
      branchPoints: invalidPersistedSession
        ? undefined
        : branchPointsSchema.safeParse(conversation.branchPoints).data,
      hubSource,
      handoff: undefined,
      defaultRuntimeNotice: undefined,
      remoteReview: reviewSchema.safeParse(conversation.remoteReview).data,
      importedFrom: origin,
      createdAt,
      updatedAt,
      surface: conversation.surface ?? 'assistant-panel',
      runtime: conversation.runtime ?? {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
      },
      runtimeBinding: normalizeAgentRuntimeBinding(conversation.runtimeBinding),
      modelOverride: normalizeConversationModelOverride(conversation.modelOverride),
      runModel: undefined,
      configuration: normalizeAgentConversationConfiguration(conversation.configuration, updatedAt),
      lastRunConfigurationReceipt: conversation.lastRunConfigurationReceipt
        ? {
            conversationId: conversation.lastRunConfigurationReceipt.conversationId,
            runId: conversation.lastRunConfigurationReceipt.runId,
            configurationRevision: conversation.lastRunConfigurationReceipt.configurationRevision,
            configurationFingerprint:
              conversation.lastRunConfigurationReceipt.configurationFingerprint,
            runtimeSessionMode: conversation.lastRunConfigurationReceipt.runtimeSessionMode,
            skills: Array.isArray(conversation.lastRunConfigurationReceipt.skills)
              ? conversation.lastRunConfigurationReceipt.skills
              : [],
          }
        : null,
      archivedAt: conversation.archivedAt ?? null,

      pendingImages: [],
      markdownImages: undefined,
      activeImageDraft: undefined,
      queuedMessageDispatchId: null,
      queuedMessages: Array.isArray(conversation.queuedMessages)
        ? conversation.queuedMessages
            .slice(0, 21)
            .filter(
              (item) =>
                item &&
                typeof item.id === 'string' &&
                typeof item.content === 'string' &&
                typeof item.contextKey === 'string',
            )
            .map((item) => ({
              ...item,
              afterCancellation: undefined,
              ...(({ input: content, mountedResources }) => ({ content, mountedResources }))(
                migrate(item.content, item.mountedResources),
              ),
              pendingImages: [],
              queuedMessageDispatchId: null,
              missingImages: item.missingImages || Boolean(item.pendingImages?.length),
            }))
        : [],
      messageQueuePauseReason: conversation.queuedMessages?.length
        ? '已恢复待发送消息，请确认内容后继续队列'
        : null,
      mountedSkills: normalizeMountedSkills(conversation.mountedSkills),
      sessionId: invalidPersistedSession ? null : (conversation.sessionId ?? null),
      sessionCompatibilityFingerprint: invalidPersistedSession ? null : persistedFingerprint,
      contextUsage: invalidPersistedSession ? null : (conversation.contextUsage ?? null),
      contextCompaction: conversation.contextCompaction ?? {
        status: 'idle',
        trigger: null,
        preTokens: null,
        postTokens: null,
        error: null,
        updatedAt: null,
      },
      loading: awaitingRuntimeReconciliation,
      supplementViaRestart: false,
      backendState: awaitingRuntimeReconciliation ? 'connecting' : 'disconnected',
      runStatus: conversation.runStatus ?? 'idle',
      activeRunId: awaitingRuntimeReconciliation ? (conversation.activeRunId ?? null) : null,
      lastRunEventAt: conversation.lastRunEventAt ?? conversation.updatedAt ?? null,
      lastRunTerminalReason: awaitingRuntimeReconciliation
        ? null
        : (conversation.lastRunTerminalReason ?? null),
      streamingMessageId: awaitingRuntimeReconciliation
        ? (conversation.streamingMessageId ?? null)
        : null,
      ...(savesInput(id, conversation)
        ? migrate(localComposerText(id, conversation), conversation.mountedResources)
        : {
            input: '',
            mountedResources: Array.isArray(conversation.mountedResources)
              ? conversation.mountedResources.map(stripImagePreview)
              : [],
          }),
      ...(hasLegacyComposer(id) ? { affairDraftLoaded: true } : {}),
      messages: Array.isArray(conversation.messages)
        ? conversation.messages.map((stored) => {
            const message = parseOwnerConversation(id) ? compactOwnerDispatch(stored) : stored
            const derivedRawText = deriveAgentMessageRawText(message.content)
            return {
              ...message,
              supplement:
                message.supplement?.status === 'pending'
                  ? {
                      ...message.supplement,
                      status: 'unknown' as const,
                      error: '应用已恢复，请核对原任务是否接收；不要自动重发',
                    }
                  : message.supplement,
              ...(message.resources ? { resources: message.resources.map(stripImagePreview) } : {}),
              rawText:
                typeof message.rawText === 'string' ? message.rawText : (derivedRawText ?? ''),
              isStreaming: awaitingRuntimeReconciliation && message.isStreaming === true,
            }
          })
        : createAgentConversationState(id).messages,
    }
    if (ref?.kind !== 'remote' && hadActiveHostRelay(conversation)) {
      const text =
        'CodexHost 接手已移除，本会话已切回输入框中显示的本机算力位。历史保留，下一条消息将由本机执行。'
      conversations[id].messages = [
        ...conversations[id].messages,
        {
          id: 'system-' + crypto.randomUUID(),
          role: 'system',
          content: [{ type: 'text', text }],
          rawText: text,
          timestamp: Date.now(),
        },
      ]
    }
    if (workspaceRef) {
      conversations[id].runtime = { ...conversations[id].runtime, workspaceRef }
    }
  }

  const order = parsed.conversationOrder
    .filter((id) => conversations[id])
    .map((id, index) => ({ id, index }))
    .sort(
      (a, b) => conversations[a.id].createdAt - conversations[b.id].createdAt || a.index - b.index,
    )
    .map(({ id }) => id)
  if (!order.length) return null
  let activeConversationId =
    parsed.activeConversationId &&
    !isOwnerConversationId(parsed.activeConversationId) &&
    conversations[parsed.activeConversationId] &&
    !conversations[parsed.activeConversationId].archivedAt
      ? parsed.activeConversationId
      : order.find((id) => !isOwnerConversationId(id) && !conversations[id].archivedAt)

  if (!activeConversationId) {
    const fresh = createAgentConversationState(undefined, { workspaceRef })
    conversations[fresh.id] = fresh
    order.push(fresh.id)
    activeConversationId = fresh.id
  }

  return { conversations, conversationOrder: order, activeConversationId }
}

function normalizeSessionCompatibilityFingerprint(value: unknown): string | null {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null
}

function normalizeMountedSkills(value: unknown): AgentMountedSkill[] {
  if (!Array.isArray(value)) return []
  const refs = new Map<string, AgentMountedSkill>()
  for (const item of value.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue
    const candidate = item as { skillId?: unknown; version?: unknown; id?: unknown }
    const skillIdValue =
      typeof candidate.skillId === 'string'
        ? candidate.skillId
        : typeof candidate.id === 'string'
          ? candidate.id
          : ''
    const skillId = skillIdValue.trim()
    const version = candidate.version === undefined ? 1 : Number(candidate.version)
    if (!skillId || !Number.isInteger(version) || version <= 0) continue
    refs.set(skillId, { skillId, version })
  }
  return [...refs.values()]
}

function normalizeAgentConversationConfiguration(
  value: unknown,
  updatedAt: number,
): AgentConversationConfiguration {
  if (value && typeof value === 'object') {
    const candidate = value as {
      schemaVersion?: unknown
      revision?: unknown
      updatedAt?: unknown
    }
    if (
      candidate.schemaVersion === 1 &&
      Number.isInteger(candidate.revision) &&
      Number(candidate.revision) > 0
    ) {
      return {
        schemaVersion: 1,
        revision: Number(candidate.revision),
        updatedAt: Number.isFinite(candidate.updatedAt) ? Number(candidate.updatedAt) : updatedAt,
      }
    }
  }

  return createDefaultAgentConversationConfiguration(updatedAt)
}

/** Sessions saved while a CodexHost relay was answering. The relay itself is never restored. */
function hadActiveHostRelay(conversation: PersistedAgentConversationState) {
  const handoff = conversation.handoff as { remote?: { active?: unknown } } | undefined
  return conversation.runtime?.location === 'local' && !!handoff?.remote?.active
}

function hasTerminalSdkSessionFailure(messages: PersistedAgentMessage[] | undefined): boolean {
  if (!Array.isArray(messages)) return false
  let latestAssistantAt = -1
  let latestPoisonedSessionAt = -1

  for (const message of messages) {
    if (message.role === 'assistant') {
      latestAssistantAt = Math.max(latestAssistantAt, message.timestamp)
      continue
    }
    if (
      message.role === 'system' &&
      /reached maximum budget|invalid_request_error|api error:\s*400[\s\S]*invalid request/i.test(
        message.rawText ?? deriveAgentMessageRawText(message.content) ?? '',
      )
    ) {
      latestPoisonedSessionAt = Math.max(latestPoisonedSessionAt, message.timestamp)
    }
  }

  return latestPoisonedSessionAt > latestAssistantAt
}

export function conversationWorkspaceKey(conversation: AgentConversationState): string | null {
  return conversation.runtime.workspaceRef
    ? workspaceRefKey(conversation.runtime.workspaceRef)
    : null
}

export function mergeWorkspaceConversationSnapshot(
  state: AgentConversationCollection,
  incoming: AgentConversationCollection,
  workspaceRef: WorkspaceRef,
  relocatedFromPaths?: string[],
): AgentConversationCollection {
  const targetWorkspaceKey = workspaceRefKey(workspaceRef)
  const relocatedFrom = relocatedFromPaths?.length ? new Set(relocatedFromPaths) : null
  const isRelocatedLiveConversation = (conversation: AgentConversationState): boolean => {
    if (!relocatedFrom || conversation.activeRunId || conversation.loading) return false
    const key = conversationWorkspaceKey(conversation)
    return Boolean(key && key !== targetWorkspaceKey && relocatedFrom.has(key))
  }
  const currentWorkspaceConversations = Object.values(state.conversations).flatMap(
    (conversation) => {
      if (isInitialSeedConversation(conversation)) return []
      if (conversationWorkspaceKey(conversation) === targetWorkspaceKey) return [conversation]
      if (isRelocatedLiveConversation(conversation)) {
        return [{ ...conversation, runtime: { ...conversation.runtime, workspaceRef } }]
      }
      return []
    },
  )
  const mergedTargetConversations = { ...incoming.conversations }

  for (const conversation of currentWorkspaceConversations) {
    const restored = mergedTargetConversations[conversation.id]
    if (
      !restored ||
      conversation.loading ||
      conversation.activeRunId ||
      conversation.updatedAt >= restored.updatedAt
    ) {
      mergedTargetConversations[conversation.id] =
        restored?.affairDraftLoaded && !conversation.affairDraftLoaded
          ? {
              ...conversation,
              input: conversation.input || restored.input,
              affairDraftLoaded: true,
            }
          : conversation
    } else if (
      !hasLegacyComposer(conversation.id) &&
      (conversation.input ||
        conversation.pendingImages?.length ||
        conversation.productContext ||
        conversation.productAttachments ||
        conversation.productDrafts)
    ) {
      // A newer externally recovered transcript must not replace a live composer.
      mergedTargetConversations[conversation.id] = {
        ...restored,
        input: conversation.input,
        productContext: conversation.productContext,
        productBaseInput: conversation.productBaseInput,
        productAttachments: conversation.productAttachments,
        productDrafts: { ...restored.productDrafts, ...conversation.productDrafts },
        pendingImages: conversation.pendingImages,
        mountedResources: conversation.mountedResources,
        mountedSkills: conversation.mountedSkills,
      }
    }
  }

  const otherConversations = Object.fromEntries(
    Object.entries(state.conversations).filter(([, conversation]) => {
      const key = conversationWorkspaceKey(conversation)
      if (key === targetWorkspaceKey) return false
      if (isRelocatedLiveConversation(conversation)) return false
      return true
    }),
  )
  // A live run and its queue use the id as their routing address. Never
  // replace one with a different workspace's restored record.
  for (const id of Object.keys(mergedTargetConversations)) {
    if (Object.hasOwn(otherConversations, id))
      throw Error('会话编号与其他工作空间冲突，已保留原记录')
  }
  const conversations = { ...otherConversations, ...mergedTargetConversations }
  let activeConversationId =
    mergedTargetConversations[incoming.activeConversationId] &&
    !mergedTargetConversations[incoming.activeConversationId].archivedAt
      ? incoming.activeConversationId
      : Object.values(mergedTargetConversations)
          .filter((conversation) => !conversation.archivedAt)
          .sort((a, b) => b.createdAt - a.createdAt)[0]?.id
  if (!activeConversationId) {
    const fresh = createAgentConversationState(undefined, { workspaceRef })
    conversations[fresh.id] = fresh
    activeConversationId = fresh.id
  }
  const conversationOrder = Object.values(conversations)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .map((conversation) => conversation.id)

  return { conversations, conversationOrder, activeConversationId }
}

export function isInitialSeedConversation(
  conversation:
    | AgentConversationState
    | (Omit<AgentConversationState, 'messages'> & {
        messages: Array<Pick<AgentMessage, 'id' | 'role'>>
      }),
): boolean {
  const onlyMessage = conversation.messages.length === 1 ? conversation.messages[0] : null
  return (
    conversation.id === DEFAULT_CONVERSATION_ID &&
    conversation.title === '新会话' &&
    !conversation.archivedAt &&
    !conversation.sessionId &&
    conversation.lastCost === null &&
    conversation.input === '' &&
    !conversation.productBaseInput &&
    !Object.keys(conversation.productDrafts ?? {}).length &&
    !conversation.pendingImages?.length &&
    !conversation.queuedMessages?.length &&
    conversation.mountedResources.length === 0 &&
    conversation.mountedSkills.length === 0 &&
    onlyMessage?.id === 'welcome' &&
    onlyMessage.role === 'assistant'
  )
}

export function buildAgentConversationWorkspaceSnapshot(
  state: AgentConversationCollection,
  workspaceKey: string | null,
  options?: { includeConversationIds?: ReadonlySet<string> },
): AgentConversationWorkspaceSnapshot {
  const conversations: Record<string, PersistedAgentConversationState> = {}
  const conversationOrder = state.conversationOrder.filter((id) => {
    const conversation = state.conversations[id]
    return Boolean(conversation && conversationWorkspaceKey(conversation) === workspaceKey)
  })
  const inWorkspace = new Set(conversationOrder)
  const includeIds = options?.includeConversationIds

  for (const id of conversationOrder) {
    if (includeIds && !includeIds.has(id)) continue
    const source = state.conversations[id]
    if (!source) continue
    const conversation = switchProductComposer(source)
    // Window-local affair drafts never overwrite the Bot's saved general composer.
    const general = conversation.deskBaseDraft
    const resources = general
      ? [
          ...conversation.mountedResources.filter((r) => !isTransientMount(r)),
          ...general.mountedResources,
        ]
      : conversation.mountedResources
    const supervisorRef =
      conversation.managedBy === 'bot' && workerId.safeParse(id).success
        ? supervisorRefSchema.safeParse(conversation.supervisorRef).data
        : undefined
    conversations[id] = {
      ...conversation,
      delegationWorktree:
        conversation.runtime?.workspaceRef?.kind === 'local' && !supervisorRef
          ? delegationWorktreeSchema.safeParse(conversation.delegationWorktree).data
          : undefined,
      managedBy: supervisorRef ? 'bot' : 'user',
      supervisorRef,
      deskBaseDraft: undefined,
      productAttachments: undefined,
      handoff: undefined,
      defaultRuntimeNotice: undefined,
      loading: false,
      backendState: conversation.loading ? 'connected' : conversation.backendState,
      streamingMessageId: null,
      input: general?.input ?? localComposerText(id, conversation),
      pendingImages: [],
      markdownImages: undefined,
      activeImageDraft: undefined,
      queuedMessageDispatchId: null,
      queuedMessages: conversation.queuedMessages?.map((item) => ({
        ...item,
        afterCancellation: undefined,
        supplementMessageId: undefined,
        pendingImages: [],
        missingImages: item.missingImages || item.pendingImages.length > 0,
        mountedResources: item.mountedResources.map(stripImagePreview),
      })),
      mountedResources: resources.map(stripImagePreview),
      messages: conversation.messages.map((message) => {
        const { rawText, ...persistedMessage } = message
        const derivedRawText = deriveAgentMessageRawText(message.content)
        return {
          ...persistedMessage,
          ...(message.resources ? { resources: message.resources.map(stripImagePreview) } : {}),
          ...(derivedRawText === rawText ? {} : { rawText }),
          isStreaming: false,
        }
      }),
    }
  }

  const activeCandidate = inWorkspace.has(state.activeConversationId)
    ? state.conversations[state.activeConversationId]
    : undefined
  const currentActiveConversationId =
    !isWorkspaceBound(workspaceKey, state.activeConversationId) &&
    !isOwnerConversationId(state.activeConversationId) &&
    activeCandidate &&
    !activeCandidate.archivedAt
      ? state.activeConversationId
      : null
  if (currentActiveConversationId) {
    rememberWorkspaceActiveConversation(workspaceKey, currentActiveConversationId)
  }
  const remembered = activeConversationByWorkspace.get(workspaceActiveSlot(workspaceKey))
  const rememberedActiveConversationId =
    (activeCandidate && isWorkspaceBound(workspaceKey, state.activeConversationId)) ||
    (remembered && isWorkspaceBound(workspaceKey, remembered.active))
      ? remembered?.ordinary
      : remembered?.active
  const rememberedCandidate =
    rememberedActiveConversationId && inWorkspace.has(rememberedActiveConversationId)
      ? state.conversations[rememberedActiveConversationId]
      : undefined
  const activeConversationId =
    currentActiveConversationId ??
    (rememberedActiveConversationId &&
    !isOwnerConversationId(rememberedActiveConversationId) &&
    !isWorkspaceBound(workspaceKey, rememberedActiveConversationId) &&
    rememberedCandidate &&
    !rememberedCandidate.archivedAt
      ? rememberedActiveConversationId
      : (conversationOrder.find(
          (id) => isOrdinaryConversation(workspaceKey, id) && !state.conversations[id]?.archivedAt,
        ) ??
        conversationOrder.find(
          (id) => !isOwnerConversationId(id) && !state.conversations[id]?.archivedAt,
        ) ??
        conversationOrder.find((id) => !isOwnerConversationId(id)) ??
        null))

  return {
    schemaVersion: AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
    conversations,
    conversationOrder,
    activeConversationId,
  }
}

/**
 * Records saved before dispatch text was compacted still hold whole affair plans in Bot
 * conversations; restoring them compacts those user turns so the next save is small again.
 */
function compactOwnerDispatch(message: PersistedAgentMessage): PersistedAgentMessage {
  if (message.role !== 'user' || !Array.isArray(message.content)) return message
  let changed = false
  const content = message.content.map((block) => {
    if (block.type !== 'text') return block
    const text = compactBotDispatchText(block.text)
    if (text === block.text) return block
    changed = true
    return { ...block, text }
  })
  if (!changed) return message
  // The stored raw text repeats the same bulk; derive it again from the compacted content.
  const { rawText: _rawText, ...rest } = message
  return { ...rest, content }
}

function stripImagePreview(resource: AgentMountedResource): AgentMountedResource {
  const { previewDataUrl: _preview, ...persisted } = resource
  // A live PTY grant is scoped to this renderer and must not survive a restore.
  if (persisted.ref?.terminalMount) {
    const { terminalMount: _mount, ...ref } = persisted.ref
    return { ...persisted, ref }
  }
  return persisted
}
