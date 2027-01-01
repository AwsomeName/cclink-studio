import { checkReference } from './reference-source'
import { inlineTerminalGrants } from '../agent-composer/inline-terminal-grants'
import { parseMessageParts, plainMessage } from '@shared/message-parts'
import { boundMessage, boundTabSendBlock } from './bound-tab-context'
import { productMessage } from './product-composer'
import { MAX_CONTEXT_RESOURCES } from '@shared/agent-resource-context'
import { matchingReference, withMessageReference, type MessageReference } from './message-reference'
import { QUEUE_FULL, STOP_PAUSE, shouldEnqueue } from './conversation-queue'
import { claudeRuntimeFailureOffersManaged } from '@shared/claude-runtime'
import {
  DEFAULT_AGENT_RUNTIME_BINDING,
  RETIRED_ACP_MESSAGE,
  isRetiredRuntimeBinding,
  promptSuggestionRuntimeKey,
  supportsLocalPromptSuggestion,
} from '@shared/agent-runtime'
import { imageImportBlockReason } from './image-import-jobs'
import type {
  AgentAbortResult,
  AgentCommandResult,
  AgentCompactConversationPayload,
} from '@shared/agent-protocol'
import type {
  AgentImageAttachment,
  AgentSendMessageInput,
  AgentSendMessagePayload,
  AgentApiContract,
} from '@shared/ipc/agent'
import type { AgentMessageImageAsset } from '@shared/image-attachment'
import type { AgentBackendState, AgentMessageRemedy } from '../../types'
import type { AgentRunConfigurationReceipt } from '@shared/agent-conversation'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import {
  buildAgentSendPayload,
  splitInlineReferences,
  messageResources,
  referenceLimit,
  legacyLimit,
  isMessageFile,
  isTransientMount,
  resolveAgentMessageText,
  transientMessageResources,
} from './payload'
import {
  conversationQueueContextKey,
  type PendingMessageResources,
  type QueuedAgentMessage,
} from './conversation-state'
import { currentTabWorkspace, useTabStore } from '../../stores/tab-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { conversationWorkspaceKey } from './conversation-workspace-state'
import { browserTarget, openBrowserTabIds, pruneBrowserSnapshot } from './tab-mounts'
import { isWorkspaceStateRestoring } from '../../utils/workspace-state'
import { ordinaryAgentChat } from '@shared/agent-handoff'
import { registerPromptSuggestionTurn } from '../agent-composer/use-prompt-suggestion'
import { followUpUnavailableReason, queuedSendReason } from './follow-up-actions'

export type ConversationCommandIgnoreReason =
  | 'empty'
  | 'missing'
  | 'archived'
  | 'busy'
  | 'missing-session'
  | 'aborting'
  | 'no-active-run'

export type ConversationCommandResult =
  | { status: 'accepted'; runId?: string }
  | { status: 'queued'; messageId: string }
  | { status: 'ignored'; reason: ConversationCommandIgnoreReason }
  | { status: 'failed'; error: string; runId?: string; reason?: 'unknown' }

interface ConversationRunAgentApi {
  supplement?: AgentApiContract['supplement']
  saveMessageImages: AgentApiContract['saveMessageImages']
  sendMessage: (
    conversationId: string,
    message: AgentSendMessageInput,
  ) => Promise<AgentCommandResult>
  abort: (conversationId: string, runId: string) => Promise<AgentAbortResult>
  compactConversation: (
    conversationId: string,
    payload: AgentCompactConversationPayload,
  ) => Promise<AgentCommandResult>
}

interface ConversationRunStore {
  updateHandoff: ReturnType<typeof useAgentStore.getState>['updateHandoff']
  beginSupplement: ReturnType<typeof useAgentStore.getState>['beginSupplement']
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
  removeQueuedMessage: ReturnType<typeof useAgentStore.getState>['removeQueuedMessage']
  editQueuedMessage?: (id: string, conversationId: string) => boolean
  restoreQueuedMessage: (item: QueuedAgentMessage, conversationId: string) => void
  setMessageQueuePauseReason: (reason: string | null, conversationId: string) => void
  restoreFailedMessage: ReturnType<typeof useAgentStore.getState>['restoreFailedMessage']
  setMessageImageAssets: (conversationId: string, assets: AgentMessageImageAsset[]) => void
  conversations: Record<string, AgentConversationState>
  submitUserMessage: ReturnType<typeof useAgentStore.getState>['submitUserMessage']
  addUserMessage: ReturnType<typeof useAgentStore.getState>['addUserMessage']
  addSystemMessage: (
    content: string,
    conversationId?: string,
    options?: { remedy?: AgentMessageRemedy },
  ) => void
  beginRun: ReturnType<typeof useAgentStore.getState>['beginRun']
  cancelStreaming: ReturnType<typeof useAgentStore.getState>['cancelStreaming']
  markRunCancelling: (conversationId: string, runId: string) => void
  applyRuntimeRunStatus: (record: NonNullable<AgentAbortResult['run']>) => void
  setBackendState: (state: AgentBackendState, conversationId?: string) => void
  setRunConfigurationReceipt: (receipt: AgentRunConfigurationReceipt) => boolean
  beginContextCompaction: (conversationId?: string) => string
  finishContextCompaction: (
    success: boolean,
    conversationId?: string,
    runId?: string,
    error?: string,
  ) => void
}

interface ConversationRunControllerOptions {
  conversationId: string
  getStore?: () => ConversationRunStore
  agentApi?: ConversationRunAgentApi
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function getDefaultAgentApi(): ConversationRunAgentApi {
  return window.cclinkStudio.agent
}

interface SendConditions {
  onlyIfIdle?: boolean
  delegationResume?: AgentSendMessagePayload['delegationResume']
}

export interface ConversationRunController {
  send: (
    content: string,
    mode?: 'text-only-now' | MessageReference,
    conditions?: SendConditions & { fromComposer?: boolean },
  ) => Promise<ConversationCommandResult>
  resumeHandoff: (
    text: string,
    resendOf: string,
    images?: AgentImageAttachment[],
  ) => Promise<ConversationCommandResult>
  sendQueuedNow: (id: string, expectedRunId: string | null) => Promise<ConversationCommandResult>
  sendQueued: (item: QueuedAgentMessage) => Promise<ConversationCommandResult>
  abort: () => Promise<ConversationCommandResult>
  stopAndSend: (content: string, reference?: MessageReference) => Promise<ConversationCommandResult>
  supplement: (content: string, reference?: MessageReference) => Promise<ConversationCommandResult>
  compact: (instructions: string) => Promise<ConversationCommandResult>
}

// Before sendMessage the renderer owns cancellation. All views of a conversation
// must stop the same preparation, even if the originating view has closed.
type PreparingSend = { runId: string; stop: () => void }
type DispatchedSend = { runId: string; selectedId?: string }
const pendingSends = new Map<string, DispatchedSend | PreparingSend | null>()

export function selectedDispatchForRun(conversationId: string, runId: string) {
  const pending = pendingSends.get(conversationId)
  if (pending?.runId === runId && 'selectedId' in pending) return pending.selectedId
}

const pendingAcceptance = new Map<string, Promise<void>>()
export function waitForSendAcceptance(id: string) {
  return pendingAcceptance.get(id)
}

/** Only runs handed to main can be stopped there during an update. */
export function pendingConversationSends() {
  return Array.from(pendingSends, ([conversationId, pending]) => ({
    conversationId,
    runId: pending && !('stop' in pending) ? pending.runId : null,
  }))
}

export function isConversationSendPending(conversationId: string): boolean {
  return pendingSends.has(conversationId)
}

function idleSendBlockReason(chat: AgentConversationState, sending: boolean) {
  if (chat.queuedMessages?.length || chat.queuedMessageDispatchId || chat.messageQueuePauseReason)
    return '请先处理排队消息'
  if (chat.handoff?.switching) return '正在切换 AI'
  if (chat.contextCompaction.status === 'compacting') return '正在压缩上下文'
  if (chat.loading || chat.activeRunId || chat.remoteReview || sending) return '正在发送或运行'
}

// Recheck the same composer snapshot at dispatch. The controller already owns its send guard.
export function delegationResumeBlockReason(
  chat: AgentConversationState | undefined,
  sending = !!chat && isConversationSendPending(chat.id),
) {
  if (!chat || chat.archivedAt) return '会话已关闭'
  if (chat.input) return '输入框有文字，请先处理草稿'
  if (chat.pendingImages?.length) return '输入框有图片，请先处理图片'
  if (chat.mountedResources.length || chat.mountedSkills.length) return '请先移除挂载资源或技能'
  return imageImportBlockReason('local:' + chat.id) ?? idleSendBlockReason(chat, sending)
}

export function createConversationRunController({
  conversationId,
  getStore = useAgentStore.getState,
  agentApi = getDefaultAgentApi(),
}: ConversationRunControllerOptions): ConversationRunController {
  type SendOptions = SendConditions & {
    queued?: QueuedAgentMessage
    selected?: boolean
    mode?: 'text-only-now' | MessageReference
    resume?: { resendOf: string; images: AgentImageAttachment[] }
  }
  const send = async (
    content: string,
    { queued, selected, mode, resume, onlyIfIdle, delegationResume }: SendOptions,
    forceQueue: boolean,
  ): Promise<ConversationCommandResult> => {
    const store = getStore()
    const current = store.conversations[conversationId]
    const conversation =
      current && queued
        ? {
            ...current,
            mountedResources: queued.mountedResources,
            pendingImages: queued.pendingImages,
          }
        : current
    if (!conversation) return { status: 'ignored', reason: 'missing' }
    if (
      delegationResume
        ? mode || delegationResumeBlockReason(conversation, forceQueue)
        : onlyIfIdle && idleSendBlockReason(conversation, forceQueue)
    )
      return { status: 'ignored', reason: 'busy' }
    if (!queued && !resume && conversation.productContext?.checking)
      return { status: 'failed', error: '正在核对产品目录，草稿已保留，请稍后发送' }
    if (conversation.remoteReview)
      return { status: 'failed', error: '正在等待远端回复。可在算力位菜单查询或停止取回。' }
    if (conversation.handoff?.switching) return { status: 'ignored', reason: 'busy' }
    const textOnly = mode === 'text-only-now'
    const reference = matchingReference(
      conversation,
      content,
      queued?.reference ?? (typeof mode === 'object' ? mode : undefined),
    )
    const images = resume?.images ?? conversation.pendingImages ?? []
    if (
      textOnly &&
      (images.length || conversation.mountedResources.length || conversation.mountedSkills.length)
    )
      return {
        status: 'failed',
        error: '调研回合只接受事务中的文本资料，请先移除会话附件、资源或技能。',
      }
    const imageBlock = !queued ? imageImportBlockReason(`local:${conversationId}`) : null
    if (imageBlock) return { status: 'failed', error: imageBlock }
    if (isRetiredRuntimeBinding(conversation.runtimeBinding))
      return { status: 'failed', error: RETIRED_ACP_MESSAGE }
    const resolved = resolveAgentMessageText(content, conversation.mountedResources, images)
    const text = delegationResume
      ? '续接委派并汇总结果'
      : !textOnly && !queued && !resume
        ? productMessage(resolved, conversation.productContext)
        : resolved
    if (!text) return { status: 'ignored', reason: 'empty' }
    if (conversation.archivedAt) return { status: 'ignored', reason: 'archived' }
    const inline = splitInlineReferences(text)
    const invalid = conversation.mountedResources.some((r) => r.detail === legacyLimit)
      ? legacyLimit
      : referenceLimit(text, conversation.mountedResources, conversationWorkspaceKey(conversation))
    if (invalid) return { status: 'failed', error: invalid }
    if (textOnly && inline.resources.length)
      return { status: 'failed', error: '调研回合只接受文本资料' }
    const files = conversation.mountedResources.filter(isMessageFile)
    const productNodes = [...conversation.mountedResources, ...inline.resources].filter(
      (r) => r.kind === 'product-node',
    )
    const project = conversation.runtime.workspaceRef
    if (
      productNodes.length &&
      (conversation.runtime.location !== 'local' ||
        project?.kind !== 'local' ||
        productNodes.some((r) => r.ref.workspaceKey !== project.path))
    )
      return { status: 'failed', error: '产品引用只可发送到同项目本地会话，请移除后重新挂载' }
    const hasAttachments = images.length || files.length || productNodes.length
    if (
      (files.length || productNodes.length) &&
      messageResources(conversation.mountedResources).length > MAX_CONTEXT_RESOURCES
    )
      return {
        status: 'failed',
        error: `本条消息包含超过 ${MAX_CONTEXT_RESOURCES} 项资源，请移除部分附件或挂载后发送`,
      }
    if (files.length && conversation.runtime.location !== 'local')
      return { status: 'failed', error: '远端会话不支持本机文件，请移除附件后发送' }
    if (queued && !selected && conversation.queuedMessages?.[0]?.id !== queued.id)
      return { status: 'ignored', reason: 'missing' }
    if (
      !resume &&
      !queued &&
      shouldEnqueue(
        forceQueue ||
          conversation.loading ||
          conversation.contextCompaction.status === 'compacting',
        conversation.queuedMessages,
        textOnly ? null : conversation.messageQueuePauseReason,
      )
    ) {
      if (textOnly || onlyIfIdle || delegationResume) return { status: 'ignored', reason: 'busy' }
      const messageId = store.enqueueMessage(
        boundMessage(text, conversationId, conversation.runtime.workspaceRef),
        conversationId,
        reference,
      )
      return messageId ? { status: 'queued', messageId } : { status: 'failed', error: QUEUE_FULL }
    }
    if (queued && (conversation.loading || conversation.contextCompaction.status === 'compacting'))
      return { status: 'ignored', reason: 'busy' }
    const workspaceKey = conversationWorkspaceKey(conversation)
    const workspaceActive = () =>
      !isWorkspaceStateRestoring() && workspaceRefKey(currentTabWorkspace()) === workspaceKey
    const initial: PendingMessageResources = { mountedResources: conversation.mountedResources }
    const hasPage = Boolean(browserTarget([...initial.mountedResources, ...inline.resources]))
    if (hasPage && !workspaceActive())
      return { status: 'failed', error: '工作空间已切换，请返回原工作空间核对网页后再发送' }
    const pruneClosed = (snapshot: typeof initial) => {
      const { tabs, tabScope } = useTabStore.getState()
      const open = openBrowserTabIds(tabs, workspaceKey, tabScope)
      return pruneBrowserSnapshot(snapshot, (id) => !open.has(id))
    }
    const prepared = hasPage ? pruneClosed(initial) : initial
    if (
      queued &&
      (queued.browserTargetLost ||
        current?.queuedMessages?.find((item) => item.id === queued.id)?.browserTargetLost ||
        prepared.browserTargetLost)
    )
      return { status: 'failed', error: '排队消息的目标网页已关闭，请移回输入框核对后重新发送' }
    if (
      queued?.afterCancellation &&
      (queued.afterCancellation.phase !== 'ready' || conversation.runStatus !== 'cancelled')
    )
      return { status: 'failed', error: '原任务停止状态已变化，新消息已保留，请核对后继续' }
    if (
      queued &&
      (queued.missingImages || queued.contextKey !== conversationQueueContextKey(conversation))
    ) {
      return {
        status: 'failed',
        error: queued.missingImages
          ? '图片附件需重新添加，请移回输入框编辑后重新排队'
          : '技能、操作目标或运行环境已变化，请移回输入框确认后重新排队',
      }
    }

    if (
      resume &&
      (conversation.lastRunId !== resume.resendOf ||
        conversation.input ||
        conversation.loading ||
        conversation.queuedMessages?.length ||
        conversation.pendingImages?.length ||
        conversation.mountedResources.length ||
        conversation.messageQueuePauseReason ||
        forceQueue)
    )
      return { status: 'ignored', reason: 'busy' }
    const prompt =
      !queued && !textOnly && !resume && !delegationResume
        ? boundMessage(text, conversationId, conversation.runtime.workspaceRef)
        : text
    const resources = transientMessageResources(conversation.mountedResources, images)
    const direct = !resume && !queued && !textOnly && !delegationResume
    if (direct) store.submitUserMessage(text, conversationId, resources, reference?.label)
    if (!resume && !direct)
      store.addUserMessage(text, conversationId, resources, undefined, reference?.label)
    // A queued item owns its resource snapshot; a later draft must not become this Run's context.
    const runId = queued
      ? store.beginRun(
          conversationId,
          JSON.stringify([
            conversationQueueContextKey(conversation),
            conversation.mountedResources.filter((resource) => !isTransientMount(resource)),
          ]),
          conversation.mountedResources,
        )
      : hasAttachments
        ? store.beginRun(
            conversationId,
            undefined,
            conversation.mountedResources,
            prompt,
            reference,
          )
        : store.beginRun(conversationId)
    const runtimeRef = conversation.runtime?.workspaceRef
    const runtimeBinding = conversation.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING
    const suggestionWorkspaceKey = runtimeRef ? workspaceRefKey(runtimeRef) : null
    if (
      !conversation.productContext &&
      runtimeRef?.kind === 'local' &&
      suggestionWorkspaceKey &&
      ordinaryAgentChat(conversationId) &&
      supportsLocalPromptSuggestion(runtimeBinding)
    ) {
      registerPromptSuggestionTurn({
        workspaceKey: suggestionWorkspaceKey,
        conversationId,
        runId,
        runtime: promptSuggestionRuntimeKey(runtimeBinding),
        persistentMountIds: [
          ...(conversation.mountedResources ?? [])
            .filter((item) => !isTransientMount(item) && !item.ref.selectedText?.trim())
            .map((item) => 'res:' + item.id),
          ...(conversation.mountedSkills ?? []).map(
            (skill) => 'skill:' + skill.skillId + ':' + skill.version,
          ),
        ],
      })
    }
    // Auto-dispatch transfers the row to the transcript at launch. A manual selection
    // stays locked in its original position until the provider confirms acceptance.
    if (queued && !selected) {
      store.setQueuedMessageDispatchId(null, conversationId)
      store.removeQueuedMessage(queued.id, conversationId)
    }
    // A Tab can close while an image is saving or before a rejected send restores its draft.
    // Only the store's snapshot for this exact Run knows about closes after a workspace switch.
    const pending = { mountedResources: prepared.mountedResources }
    const liveDraft = (): PendingMessageResources => {
      if (!hasPage) return pending
      if (workspaceActive()) return pruneClosed(pending)
      const retry = getStore().conversations[conversationId]?.activeImageDraft
      if (retry?.runId === runId)
        return {
          mountedResources: retry.mountedResources,
          browserTargetLost: retry.browserTargetLost,
        }
      return pruneBrowserSnapshot(pending, () => true)
    }
    const sendSnapshot = getStore().conversations[conversationId]
    // Only retract this run's optimistic row before dispatch. The user may have
    // added other messages or renamed the conversation while file I/O was pending.
    const preview = sendSnapshot.activeImageDraft
    const unsent =
      !resume && preview?.runId === runId
        ? { messageId: preview.messageId, previousTitle: conversation.title }
        : undefined
    const resumeRow = delegationResume && sendSnapshot.messages.findLast((m) => m.role === 'user')
    const resumePreview =
      resumeRow && resumeRow.rawText === text
        ? { messageId: resumeRow.id, previousTitle: conversation.title }
        : undefined
    // Stream events can settle or replace a run before the IPC call returns.
    // A late transport error must never restore an already completed request.
    const settledResult = (
      phase: 'preparing' | 'accepted' | 'rejected',
      error?: string,
    ): ConversationCommandResult | undefined => {
      const latest = getStore().conversations[conversationId]
      if (!latest || latest.lastRunId !== runId || latest.runStatus === 'idle')
        return { status: 'ignored', reason: 'no-active-run' }
      // A selected row stays locked in place until acknowledged. An error
      // after that is a turn failure, even if IPC beats the terminal event.
      if (
        phase === 'rejected' &&
        selected &&
        queued &&
        !latest.queuedMessages?.some((item) => item.id === queued.id)
      ) {
        if (latest.activeRunId && latest.runStatus !== 'cancelling') {
          store.cancelStreaming(conversationId, 'error', runId)
          store.addSystemMessage(`任务失败: ${error ?? '运行中断'}`, conversationId)
        }
        return { status: 'accepted', runId }
      }
      if (phase === 'accepted') return
      if (latest.runStatus === 'completed') return { status: 'accepted', runId }
      if (latest.runStatus === 'cancelled') return { status: 'ignored', reason: 'aborting' }
      if (phase === 'preparing' && !latest.activeRunId)
        return { status: 'ignored', reason: 'no-active-run' }
    }
    // A terminal event can consume the Run's attachment draft before sendMessage settles.
    // Never undo edits or deletion of that recovery when the receipt arrives later.
    const attachmentRecoveryHandled = () => {
      const latest = getStore().conversations[conversationId]
      return (
        sendSnapshot.activeImageDraft?.runId === runId &&
        latest?.lastRunId === runId &&
        latest.runStatus === 'failed' &&
        !latest.activeImageDraft
      )
    }
    const pauseQueue = (reason: string): void => {
      if (!selected || getStore().conversations[conversationId]?.queuedMessages?.length)
        store.setMessageQueuePauseReason(reason, conversationId)
      if (queued && !selected && !attachmentRecoveryHandled())
        store.restoreQueuedMessage({ ...queued, ...liveDraft() }, conversationId)
    }
    const restoreDraft = (invalidAffairIds?: string[], stopped = false): void => {
      if (selected || resume || delegationResume || textOnly || attachmentRecoveryHandled()) return
      const draft = liveDraft()
      const restored = invalidAffairIds?.length
        ? {
            ...draft,
            mountedResources: draft.mountedResources.filter(
              (r) => r.kind !== 'owner-affair' || !invalidAffairIds.includes(r.ref.affairId!),
            ),
          }
        : draft
      if (queued) store.restoreQueuedMessage({ ...queued, ...restored }, conversationId)
      else
        store.restoreFailedMessage(
          prompt,
          { ...conversation, ...restored, originalInput: content, reference },
          conversationId,
        )
      // Restoring a direct draft must not force the next Enter into an empty paused queue.
      if (!getStore().conversations[conversationId]?.queuedMessages?.length) {
        if (invalidAffairIds?.length)
          store.addSystemMessage('已移除失效的交办引用，请核对消息后重试', conversationId)
        return
      }
      store.setMessageQueuePauseReason(
        stopped
          ? STOP_PAUSE
          : invalidAffairIds?.length
            ? '已移除失效的交办引用，请核对消息后重试'
            : '发送失败，请检查后继续队列',
        conversationId,
      )
    }

    // Interrupt the wait as well as the eventual send. A slow file check or image
    // save may finish after a retry has already begun and must not touch it.
    let cancelled = false
    const stopped = new Promise<null>((resolve) => {
      if (!files.length && !images.length && !inline.resources.length) return
      pendingSends.set(conversationId, {
        runId,
        stop: () => {
          cancelled = true
          restoreDraft(undefined, true)
          store.cancelStreaming(conversationId, 'cancelled', runId, unsent)
          resolve(null)
        },
      })
    })
    let releaseTerminal: (() => Promise<void>) | undefined
    let invalidLiveSource = false
    try {
      for (const file of files) {
        const path = file.ref.path
        const resolved =
          path &&
          (await Promise.race([
            window.cclinkStudio.fs.resolveLocalFile(path, 'attachment').catch(() => null),
            stopped,
          ]))
        const stale = settledResult('preparing')
        if (stale) return stale
        if (workspaceKey && !workspaceActive()) throw Error('工作空间已切换，未发送文件')
        if (!resolved || resolved.path !== path)
          throw Error(file.label + ' 已失效或不可访问，请移除或重新添加')
      }
      if (!resume && images.length > 0) {
        const saved = await Promise.race([
          agentApi.saveMessageImages(conversationId, images).catch(() => ({
            success: false as const,
            error: '图片附件保存失败，当前会话仍可预览，重启后可能无法恢复',
          })),
          stopped,
        ])
        if (!saved) return { status: 'ignored', reason: 'aborting' }
        const stale = settledResult('preparing')
        if (stale) return stale
        if (saved.success) store.setMessageImageAssets(conversationId, saved.assets)
        else store.addSystemMessage(saved.error, conversationId)
      }
      const draft = liveDraft()
      if (draft.browserTargetLost)
        throw new Error('目标网页已关闭，消息未发送，请核对网页后重新发送')
      if (productNodes.length && !workspaceActive()) throw Error('工作空间已切换，未发送产品引用')
      if (files.length && workspaceKey && !workspaceActive())
        throw Error('工作空间已切换，未发送文件')
      if (hasPage && !workspaceActive())
        throw new Error('工作空间已切换，消息未发送，请返回原工作空间核对网页')
      invalidLiveSource = true
      for (const item of parseMessageParts(text).refs) {
        if (item.ref.selectedText || item.kind === 'terminal') continue
        const reason = await Promise.race([checkReference(item), stopped])
        if (cancelled) return { status: 'ignored', reason: 'aborting' }
        if (reason) throw Error(reason)
        const stale = settledResult('preparing')
        if (stale) return stale
      }
      if (hasPage && pruneClosed({ mountedResources: inline.resources }).browserTargetLost)
        throw Error('目标网页已关闭，请重新选择')
      const active = () => {
        const chat = getStore().conversations[conversationId]
        return (
          !cancelled &&
          chat?.activeRunId === runId &&
          chat.runStatus !== 'cancelling' &&
          !chat.archivedAt
        )
      }
      if (inline.resources.some((r) => r.kind === 'terminal' && !r.ref.selectedText)) {
        const granting = inlineTerminalGrants(
          text,
          conversationId,
          conversationId,
          draft.mountedResources,
          active,
        )
        // The grant can settle in the same microtask turn as stop. Release
        // even when the caller has already left the race.
        const access = await Promise.race([granting, stopped])
        if (!access || cancelled) {
          void granting.then(
            (late) => late.release(),
            () => {},
          )
          return { status: 'ignored', reason: 'aborting' }
        }
        releaseTerminal = access.release
        access.watch(useAgentStore.subscribe)
        for (const item of inline.resources) {
          const grant = access.grants.get(item.id)
          if (grant) item.ref = { ...item.ref, terminalMount: grant }
        }
        if (!active()) {
          await access.release()
          throw Error('当前任务已停止')
        }
      }
      invalidLiveSource = false
      const payload = buildAgentSendPayload(
        inline.message,
        {
          ...sendSnapshot,
          mountedResources: messageResources([...draft.mountedResources, ...inline.resources]),
          pendingImages: images,
        },
        runId,
      )
      if (delegationResume) {
        payload.delegationResume = delegationResume
        delete payload.continuity
        delete payload.reviewContext
      }
      if (resume) payload.resendOf = resume.resendOf
      payload.message = withMessageReference(splitInlineReferences(prompt).message, reference)
      if (textOnly) payload.toolAccess = 'none'
      // Main checks quota retries against the exact original prompt. Keep only this run in memory.
      const handoff = getStore().conversations[conversationId]?.handoff
      const previous =
        resume && handoff?.replay?.runId === resume.resendOf ? handoff.replay : undefined
      if (previous) payload.message = previous.message
      if (reference || handoff?.replay) {
        const replay =
          reference || previous
            ? { runId, message: payload.message, draft: previous?.draft ?? text }
            : undefined
        store.updateHandoff(conversationId, { handoff: { ...handoff, replay } })
      }
      // Codex may keep the IPC call open until the entire turn finishes.
      pendingSends.set(conversationId, { runId, selectedId: selected ? queued?.id : undefined })
      const result = await agentApi.sendMessage(conversationId, payload)
      if (!result.success) await releaseTerminal?.()
      const stale = settledResult(result.success ? 'accepted' : 'rejected', result.error)
      if (delegationResume) {
        const receipt = result.configurationReceipt
        const duplicate =
          result.success &&
          result.resumeOperationId === delegationResume.operationId &&
          receipt?.conversationId === conversationId &&
          receipt.runId !== runId
        if (duplicate || (!result.success && result.reason === 'busy')) {
          // A second window may have optimistically added its own message.
          // Retract only this window's row, never abort the original Run.
          if (!stale) store.cancelStreaming(conversationId, 'cancelled', runId, resumePreview)
          return duplicate
            ? { status: 'accepted', runId: receipt.runId }
            : { status: 'ignored', reason: 'busy' }
        }
      }
      if (delegationResume && !result.success && result.reason === 'unknown') {
        if (!stale) store.cancelStreaming(conversationId, 'error', runId)
        return {
          status: 'failed',
          reason: 'unknown',
          error: result.error ?? '续接结果不明，请核对会话',
          runId,
        }
      }
      if (stale && delegationResume)
        return result.success &&
          result.configurationReceipt?.conversationId === conversationId &&
          result.configurationReceipt.runId === runId
          ? { status: 'accepted', runId }
          : { status: 'failed', reason: 'unknown', error: result.error ?? '请核对续接结果', runId }
      if (stale) return stale
      if (!result.success) {
        const error = result.error ?? 'Agent 拒绝接收消息'
        restoreDraft(result.invalidAffairIds)
        if (resumePreview) store.cancelStreaming(conversationId, 'error', runId, resumePreview)
        else store.cancelStreaming(conversationId, 'error', runId)
        if (claudeRuntimeFailureOffersManaged(result.runtimeErrorCode)) {
          store.addSystemMessage(`发送失败: ${error}`, conversationId, {
            remedy: 'enable-managed-claude',
          })
        } else {
          store.addSystemMessage(`发送失败: ${error}`, conversationId)
        }
        store.setBackendState('error', conversationId)
        return { status: 'failed', error, runId }
      }
      if (
        !result.configurationReceipt ||
        result.configurationReceipt.conversationId !== conversationId ||
        result.configurationReceipt.runId !== runId ||
        !store.setRunConfigurationReceipt(result.configurationReceipt)
      ) {
        const error = '本轮 Agent 实际会话配置与当前会话不一致，已请求停止运行'
        pauseQueue(error)
        const abortResult = await agentApi.abort(conversationId, runId).catch(() => null)
        if (abortResult?.run) store.applyRuntimeRunStatus(abortResult.run)
        if (abortResult?.accepted) {
          store.markRunCancelling(conversationId, runId)
          store.addSystemMessage(`${error}；正在等待 Runtime 退出确认`, conversationId)
        } else {
          store.addSystemMessage(`${error}；但未能确认停止 Runtime`, conversationId)
        }
        return {
          status: 'failed',
          error,
          runId,
          ...(delegationResume ? { reason: 'unknown' as const } : {}),
        }
      }
      const latest = getStore().conversations[conversationId]
      if (selected && queued) {
        // Some backends resolve sendMessage even after emitting a failure or cancellation.
        if (latest?.queuedMessageDispatchId === queued.id) {
          if (latest.runStatus === 'cancelled' || latest.runStatus === 'cancelling')
            return { status: 'ignored', reason: 'aborting' }
          if (latest.runStatus === 'failed' || latest.runStatus === 'interrupted')
            return { status: 'failed', error: '消息接收未确认，请核对后继续', runId }
        }
      } else if (hasAttachments && latest?.runStatus === 'failed') {
        const reason = images.length
          ? '图片消息发送失败'
          : productNodes.length
            ? '产品引用发送失败'
            : '文件消息发送失败'
        if (!attachmentRecoveryHandled()) pauseQueue(reason + '，请检查后重试')
        return { status: 'failed', error: reason + '，草稿已保留', runId }
      }
      return { status: 'accepted', runId }
    } catch (cause) {
      await releaseTerminal?.()
      const stale = settledResult('rejected', errorMessage(cause))
      if (stale && delegationResume)
        return { status: 'failed', reason: 'unknown', error: errorMessage(cause), runId }
      if (stale) return stale
      const error = errorMessage(cause)
      restoreDraft()
      const pending = pendingSends.get(conversationId)
      if (unsent && (!pending || 'stop' in pending || pending.runId !== runId))
        store.cancelStreaming(conversationId, 'error', runId, unsent)
      else store.cancelStreaming(conversationId, 'error', runId)
      if (invalidLiveSource && queued && !selected)
        store.editQueuedMessage?.(queued.id, conversationId)
      store.addSystemMessage(`发送失败: ${error}`, conversationId)
      store.setBackendState('error', conversationId)
      return {
        status: 'failed',
        error,
        runId,
        ...(delegationResume ? { reason: 'unknown' as const } : {}),
      }
    }
  }
  const guardedSend = async (
    content: string,
    options: SendOptions,
  ): Promise<ConversationCommandResult> => {
    const blocked = boundTabSendBlock(conversationId)
    if (blocked) return blocked
    const { queued: item, selected } = options
    // Enqueue remains available while an IPC acceptance is pending.
    if (
      item &&
      (pendingSends.has(conversationId) ||
        getStore().conversations[conversationId]?.queuedMessageDispatchId)
    )
      return { status: 'ignored', reason: 'busy' }
    const ownsGuard = !pendingSends.has(conversationId)
    let settle: (() => void) | undefined
    if (ownsGuard) {
      pendingSends.set(conversationId, null)
      pendingAcceptance.set(
        conversationId,
        new Promise<void>((done) => {
          settle = done
        }),
      )
    }
    if (item) getStore().setQueuedMessageDispatchId(item.id, conversationId)
    try {
      const result = await send(content, options, !ownsGuard)
      if (
        selected &&
        item &&
        getStore().conversations[conversationId]?.queuedMessageDispatchId === item.id
      ) {
        const store = getStore()
        if (result.status === 'accepted') {
          store.removeQueuedMessage(item.id, conversationId, result.runId)
        } else {
          store.setMessageQueuePauseReason(
            result.status === 'failed' ? result.error : '消息未发送，请核对后继续',
            conversationId,
          )
        }
      }
      return result
    } finally {
      if (ownsGuard) {
        pendingSends.delete(conversationId)
        pendingAcceptance.delete(conversationId)
        settle?.()
      }
      // An in-turn supplement may own the row while the original send settles.
      const dispatchId = getStore().conversations[conversationId]?.queuedMessageDispatchId
      if (ownsGuard && (!dispatchId || dispatchId === item?.id))
        getStore().setQueuedMessageDispatchId(null, conversationId)
    }
  }
  const supplement = async (
    content: string,
    reference?: MessageReference,
    queued?: QueuedAgentMessage,
  ): Promise<ConversationCommandResult> => {
    const blocked = boundTabSendBlock(conversationId)
    if (blocked) return blocked
    const current = getStore().conversations[conversationId]
    if (!current?.activeRunId || !current.loading)
      return { status: 'ignored', reason: 'no-active-run' }
    const latest = getStore().conversations[conversationId]
    if (!queued && latest.productContext?.checking)
      return { status: 'failed', error: '正在核对产品目录，草稿已保留，请稍后发送' }
    const reason = followUpUnavailableReason(latest, 'supplement', queued)
    if (reason || latest.activeRunId !== current.activeRunId)
      return { status: 'failed', error: reason ?? '原任务已结束或切换' }
    const text = queued ? content.trim() : productMessage(content.trim(), latest.productContext)
    if (!latest.supplementSupported || !text || !agentApi.supplement)
      return { status: 'failed', error: '补充消息为空或当前 Runtime 不支持' }
    const runId = current.activeRunId
    const matched = matchingReference(latest, content, reference)
    const messageId = getStore().beginSupplement(
      text,
      conversationId,
      runId,
      queued?.id,
      matched?.label,
    )
    if (!messageId) return { status: 'ignored', reason: 'busy' }
    const received = () =>
      getStore().conversations[conversationId]?.messages.some(
        (message) => message.id === messageId && message.supplement?.status === 'received',
      )
    try {
      const result = await agentApi.supplement(conversationId, {
        runId,
        messageId,
        content: withMessageReference(
          queued ? text : boundMessage(text, conversationId, latest.runtime.workspaceRef),
          matched,
        ),
      })
      getStore().finishSupplement(messageId, result, conversationId)
      return result.status === 'received' || received()
        ? { status: 'accepted', runId }
        : {
            status: 'failed',
            error: result.error ?? '补充接收未确认；消息内容保留在历史中',
            runId,
          }
    } catch (cause) {
      if (received()) return { status: 'accepted', runId }
      const error = `补充接收未确认：${errorMessage(cause)}`
      getStore().finishSupplement(messageId, { status: 'unknown', error }, conversationId)
      return { status: 'failed', error, runId }
    }
  }
  return {
    // Only the shared composer passes a serialized draft. Programmatic prompts
    // are literal text, including any footer copied from an external source.
    send: (content, mode, { fromComposer, ...conditions } = {}) =>
      guardedSend(fromComposer ? content : plainMessage(content), { mode, ...conditions }),
    resumeHandoff: (text, resendOf, images = []) =>
      guardedSend(text, { resume: { resendOf, images } }),
    sendQueued: (item) => guardedSend(item.content, { queued: item }),
    supplement,
    sendQueuedNow: async (id, expectedRunId) => {
      const current = getStore().conversations[conversationId]
      const item = current?.queuedMessages?.find((entry) => entry.id === id)
      if (!current || !item) return { status: 'ignored', reason: 'missing' }
      if (
        (current.activeRunId ?? null) !== expectedRunId ||
        isWorkspaceStateRestoring() ||
        (current.runtime.workspaceRef &&
          conversationWorkspaceKey(current) !== workspaceRefKey(currentTabWorkspace()))
      )
        return { status: 'failed', error: '工作空间或任务已切换，消息未发送' }
      const reason = queuedSendReason(current, item)
      if (reason) return { status: 'failed', error: reason }
      return expectedRunId
        ? supplement(item.content, item.reference, item)
        : guardedSend(item.content, { queued: item, selected: true })
    },
    stopAndSend: async (content, reference) => {
      const blocked = boundTabSendBlock(conversationId)
      if (blocked) return blocked
      const store = getStore()
      const current = store.conversations[conversationId]
      if (current?.productContext?.checking)
        return { status: 'failed', error: '正在核对产品目录，草稿已保留，请稍后发送' }
      const imageBlock = imageImportBlockReason(`local:${conversationId}`)
      if (imageBlock) return { status: 'failed', error: imageBlock }
      const text = resolveAgentMessageText(
        content,
        current?.mountedResources ?? [],
        current?.pendingImages,
      )
      if (!text) return { status: 'ignored', reason: 'empty' }
      if (!current?.activeRunId) return { status: 'ignored', reason: 'no-active-run' }
      // Codex keeps sendMessage open for the entire turn. Once running, it can
      // be interrupted. The queue still waits for both cancellation and IPC settlement.
      if (pendingSends.has(conversationId) && current.runStatus !== 'running')
        return { status: 'ignored', reason: 'busy' }
      const runId = current.activeRunId
      const messageId = store.enqueueReplacement(
        boundMessage(
          productMessage(text, current.productContext),
          conversationId,
          current.runtime.workspaceRef,
        ),
        conversationId,
        matchingReference(current, content, reference),
      )
      if (!messageId)
        return {
          status: 'failed',
          error: '当前不能停止后执行，请等待任务启动完成或处理已有待发送消息',
        }
      try {
        const result = await agentApi.abort(conversationId, runId)
        if (result.run) store.applyRuntimeRunStatus(result.run)
        if (!result.accepted) {
          const error = result.error ?? '停止未确认，新消息已保留，请检查后手动继续'
          store.setMessageQueuePauseReason(error, conversationId)
          return { status: 'failed', error, runId }
        }
        return { status: 'queued', messageId }
      } catch (cause) {
        const error = `停止未确认，新消息已保留：${errorMessage(cause)}`
        store.setMessageQueuePauseReason(error, conversationId)
        return { status: 'failed', error, runId }
      }
    },
    abort: async () => {
      const store = getStore()
      const conversation = store.conversations[conversationId]
      if (!conversation) return { status: 'ignored', reason: 'missing' }
      if (!conversation.activeRunId) return { status: 'ignored', reason: 'no-active-run' }
      const runId = conversation.activeRunId
      const pending = pendingSends.get(conversationId)
      if (pending && 'stop' in pending && pending.runId === runId) {
        pending.stop()
        return { status: 'accepted', runId }
      }
      if (conversation.queuedMessages?.length)
        store.setMessageQueuePauseReason(STOP_PAUSE, conversationId)
      try {
        const result = await agentApi.abort(conversationId, runId)
        if (result.run) store.applyRuntimeRunStatus(result.run)
        if (!result.accepted) {
          const error = result.error ?? '目标任务已不在运行'
          return { status: 'failed', error, runId }
        }
        if (result.run?.status === 'cancelling') {
          store.markRunCancelling(conversationId, runId)
        }
        return { status: 'accepted', runId }
      } catch (cause) {
        const error = errorMessage(cause)
        store.addSystemMessage(`中止失败: ${error}`, conversationId)
        return { status: 'failed', error, runId }
      }
    },

    compact: async (instructions) => {
      const store = getStore()
      const conversation = store.conversations[conversationId]
      if (!conversation) return { status: 'ignored', reason: 'missing' }
      if (conversation.archivedAt) return { status: 'ignored', reason: 'archived' }
      if (
        conversation.handoff?.switching ||
        conversation.remoteReview ||
        conversation.loading ||
        conversation.contextCompaction.status === 'compacting'
      ) {
        return { status: 'ignored', reason: 'busy' }
      }
      if (!conversation.sessionId) return { status: 'ignored', reason: 'missing-session' }

      const runId = store.beginContextCompaction(conversationId)
      try {
        const result = await agentApi.compactConversation(conversationId, {
          runId,
          sessionId: conversation.sessionId,
          sessionCompatibilityFingerprint: conversation.sessionCompatibilityFingerprint ?? null,
          configuration: conversation.configuration,
          workspaceRef: conversation.runtime.workspaceRef,
          instructions: instructions.trim() || undefined,
        })
        if (!result.success) {
          const error = result.error ?? '未知错误'
          store.finishContextCompaction(false, conversationId, runId, error)
          store.addSystemMessage(`上下文压缩失败: ${error}`, conversationId)
          return { status: 'failed', error, runId }
        }
        return { status: 'accepted', runId }
      } catch (cause) {
        const error = errorMessage(cause)
        store.finishContextCompaction(false, conversationId, runId, error)
        store.addSystemMessage(`上下文压缩失败: ${error}`, conversationId)
        return { status: 'failed', error, runId }
      }
    },
  }
}
