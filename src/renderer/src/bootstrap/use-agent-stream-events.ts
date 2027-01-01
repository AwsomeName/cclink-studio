import { promptSuggestionRuntimeKey } from '@shared/agent-runtime'
import { plainMessage } from '@shared/message-parts'
import { compactionResultText } from '../features/agent-conversations/context-compaction'
import {
  deliverPromptSuggestion,
  syncPromptSuggestionRuntime,
} from '../features/agent-composer/use-prompt-suggestion'
import { ordinaryAgentChat } from '@shared/agent-handoff'
import {
  isConversationSendPending,
  selectedDispatchForRun,
} from '../features/agent-conversations/conversation-run-controller'
import type {
  SessionListResponse,
  SessionViewRequest,
  SessionViewResponse,
} from '@shared/ipc/agent-session-view'
import { workspaceRefKey } from '@shared/workspace-ref'
import { onHandoffTerminal } from '../features/agent-conversations/handoff'
import { compactBotDispatchText } from '@shared/bot-supervisor/dispatch-record'
import { useEffect } from 'react'
import { handleAgentOpenSessionRequest } from '../features/agent-conversations/agent-session-open'
import { buildConversationContinuity } from '../features/agent-conversations/payload'
import { useAgentStore } from '../stores/agent-store'
import { useSettingsStore } from '../stores/settings-store'
import type { ContentBlock, PermissionMode, ToolConfirmationRequest } from '../types'
import type { AgentContextUsageSnapshot, AgentRuntimeRunRecord } from '@shared/agent-protocol'
import { handleCadModificationStreamEvent } from '../features/cad/cad-modification-auto-open'
import { isContextCompactionFailure } from '@shared/agent-failure'
import { agentFailurePresentation } from '../features/agent-conversations/agent-failure-presentation'
import { createConversationRuntimeForWorkspace } from '../features/agent-conversations/view-model'
import type { AgentExternalRunEvent } from '@shared/ipc/agent'
import { RENDERER_WORK_STREAM_FLUSH } from '@shared/runtime-lag'
import { recordRendererWork } from '../features/diagnostics/renderer-work-stats'

type AgentStoreSnapshot = ReturnType<typeof useAgentStore.getState>

type AgentStreamEventPayload = {
  runtimeBinding?: import('@shared/agent-runtime').AgentRuntimeBinding
  supplementSupported?: boolean
  supplementViaRestart?: boolean
  supplementMessageId?: string
  protocol?: 'studio-agent-event-v1'
  type?: string
  subtype?: string
  recovered?: boolean
  session_id?: string
  sessionCompatibilityFingerprint?: string | null
  conversationId?: string
  runId?: string
  operation?: 'message' | 'compact'
  message?: {
    role?: string
    content?: Array<{
      type?: string
      tool_use_id?: string
      content?: unknown
      is_error?: boolean
    }>
  }
  event?: {
    type?: string
    sessionId?: string
    state?: 'created' | 'resumed'
    messageId?: string | null
    text?: string
    action?: 'start' | 'update'
    toolCallId?: string
    name?: string
    title?: string | null
    kind?: string | null
    status?: string | null
    input?: unknown
    output?: unknown
    message?: { id?: string }
    content_block?: {
      type?: string
      text?: string
      id?: string
      name?: string
      input?: Record<string, unknown>
    }
    delta?: {
      type?: string
      text?: string
      thinking?: string
      partial_json?: string
    }
  }
  status?: 'compacting' | 'requesting' | null
  compact_result?: 'success' | 'failed'
  compact_error?: string
  compact_failure_code?: string
  compact_metadata?: {
    trigger: 'manual' | 'auto'
    pre_tokens?: number
    post_tokens?: number
  }
  contextUsage?: AgentContextUsageSnapshot
}

type AgentCompletePayload = {
  branchReady?: boolean
  conversationId?: string
  runId?: string
  operation?: 'message' | 'compact'
  total_cost_usd?: number
}

type AgentErrorPayload = {
  conversationId?: string
  runId?: string
  operation?: 'message' | 'compact'
  code?: string
  message: string
}

function acceptsRunEvent(
  store: AgentStoreSnapshot,
  conversationId: string | undefined,
  runId: string | undefined,
): boolean {
  if (!runId) return true
  const id = conversationId ?? store.activeConversationId
  const activeRunId = store.conversations[id]?.activeRunId
  return activeRunId === runId
}

// Only provider output can acknowledge a selected row before sendMessage returns.
// Runtime registration, session setup and supplement receipts are separate events.
function acknowledgeOutput(event: AgentStreamEventPayload, store: AgentStoreSnapshot) {
  const { conversationId, runId } = event
  if (!conversationId || !runId || event.operation === 'compact') return
  const dispatchId = store.conversations[conversationId]?.queuedMessageDispatchId
  if (dispatchId && dispatchId === selectedDispatchForRun(conversationId, runId))
    store.removeQueuedMessage(dispatchId, conversationId, runId)
}

export function applyAgentStreamEventToStore(
  event: AgentStreamEventPayload,
  store: AgentStoreSnapshot = useAgentStore.getState(),
): void {
  const conversationId = event.conversationId
  if (!acceptsRunEvent(store, conversationId, event.runId)) return
  if (event.runtimeBinding && conversationId && event.runId) {
    store.applyRunRuntimeBinding(event.runtimeBinding, conversationId, event.runId)
    const workspaceRef = store.conversations[conversationId]?.runtime?.workspaceRef
    const workspaceKey = workspaceRef ? workspaceRefKey(workspaceRef) : null
    if (workspaceKey) {
      syncPromptSuggestionRuntime(
        workspaceKey,
        conversationId,
        event.runId,
        promptSuggestionRuntimeKey(event.runtimeBinding),
      )
    }
  }

  if (event.protocol === 'studio-agent-event-v1') {
    applyStudioAgentEvent(event, store)
    return
  }

  switch (event.type) {
    case 'system': {
      if (event.subtype === 'runtime-selected' && conversationId && event.runId) {
        store.setSessionId(null, conversationId, event.sessionCompatibilityFingerprint)
      }
      if (
        event.subtype === 'supplement_received' &&
        event.supplementMessageId &&
        event.runId &&
        conversationId
      ) {
        const message = store.conversations[conversationId]?.messages.find(
          (message) => message.id === event.supplementMessageId,
        )
        if (message?.supplement?.runId === event.runId)
          store.finishSupplement(message.id, { status: 'received' }, conversationId)
      }
      if (event.subtype === 'supplement_ready' && conversationId && event.runId)
        store.setSupplementSupported(
          event.supplementSupported === true,
          conversationId,
          event.supplementViaRestart === true,
        )
      if (event.subtype === 'init' && event.session_id) {
        store.setSupplementSupported(
          event.supplementSupported === true,
          conversationId,
          event.supplementViaRestart === true && Boolean(event.runId),
        )
        store.setSessionId(event.session_id, conversationId, event.sessionCompatibilityFingerprint)
        store.setBackendState('connected', conversationId)
      }
      if (event.subtype === 'context_usage' && event.contextUsage) {
        store.setContextUsage(event.contextUsage, conversationId)
      }
      if (event.subtype === 'status' && event.status === 'compacting') {
        store.setContextCompaction(
          {
            status: 'compacting',
            trigger: event.operation === 'compact' ? 'manual' : 'auto',
            // A manual run recorded the size when the user clicked. An automatic one starts here.
            ...(event.operation === 'compact'
              ? {}
              : {
                  preTokens:
                    (conversationId &&
                      store.conversations[conversationId]?.contextUsage?.totalTokens) ||
                    null,
                  postTokens: null,
                }),
            error: null,
          },
          conversationId,
        )
      }
      if (event.subtype === 'compact_boundary' && event.compact_metadata) {
        store.setContextCompaction(
          {
            status: 'completed',
            trigger: event.compact_metadata.trigger,
            ...(event.compact_metadata.pre_tokens !== undefined
              ? { preTokens: event.compact_metadata.pre_tokens }
              : {}),
            postTokens: event.compact_metadata.post_tokens ?? null,
            error: null,
          },
          conversationId,
        )
      }
      if (event.subtype === 'status' && event.compact_result === 'failed') {
        store.setContextCompaction(
          {
            status: 'failed',
            error: event.compact_error ?? 'Claude SDK 压缩失败',
            errorCode: event.compact_failure_code ?? 'context_compaction_failed',
            trigger: event.operation === 'compact' ? 'manual' : 'auto',
          },
          conversationId,
        )
      }
      break
    }

    case 'stream_event': {
      if (event.operation === 'compact') break
      const innerEvent = event.event
      if (!innerEvent) break

      if (innerEvent.type === 'message_start' && innerEvent.message?.id) {
        acknowledgeOutput(event, store)
        store.startStreamingMessage(innerEvent.message.id, conversationId, event.runId)
      }

      if (innerEvent.type === 'content_block_start' && innerEvent.content_block) {
        const block = innerEvent.content_block
        if (block.type === 'tool_use' || (block.type === 'text' && block.text))
          acknowledgeOutput(event, store)
        if (block.type === 'text') {
          store.appendContentBlock(
            { type: 'text', text: block.text ?? '' } as ContentBlock,
            conversationId,
          )
        } else if (block.type === 'thinking') {
          store.appendContentBlock(
            { type: 'thinking', thinking: '' } as ContentBlock,
            conversationId,
          )
        } else if (block.type === 'tool_use') {
          store.appendContentBlock(
            {
              type: 'tool_use',
              id: block.id ?? '',
              name: block.name ?? '',
              input: block.input ?? {},
            } as ContentBlock,
            conversationId,
          )
        }
      }

      if (innerEvent.type === 'content_block_delta') {
        const delta = innerEvent.delta
        if (!delta) break

        if (delta.type === 'text_delta') {
          if (delta.text) acknowledgeOutput(event, store)
          store.appendStreamDelta(delta.text ?? '', conversationId)
        } else if (delta.type === 'thinking_delta') {
          if (delta.thinking) acknowledgeOutput(event, store)
          store.appendStreamDelta(delta.thinking ?? '', conversationId)
        } else if (delta.type === 'input_json_delta') {
          if (delta.partial_json) acknowledgeOutput(event, store)
          store.appendStreamDelta(delta.partial_json ?? '', conversationId)
        }
      }

      if (innerEvent.type === 'content_block_stop') {
        store.settleStreamingToolInput(conversationId)
      }

      if (innerEvent.type === 'message_stop') {
        store.stopStreamingMessage(conversationId)
      }
      break
    }

    case 'user': {
      if (event.operation === 'compact') break
      for (const block of event.message?.content ?? []) {
        if (block.type !== 'tool_result' || !block.tool_use_id) continue
        acknowledgeOutput(event, store)
        store.appendContentBlock(
          {
            type: 'tool_result',
            tool_use_id: block.tool_use_id,
            content: formatToolResultContent(block.content),
            is_error: block.is_error === true,
          },
          conversationId,
        )
      }
      break
    }

    case 'assistant':
      break
  }
}

function applyStudioAgentEvent(event: AgentStreamEventPayload, store: AgentStoreSnapshot): void {
  const innerEvent = event.event
  const conversationId = event.conversationId
  if (!innerEvent) return
  if (innerEvent.type === 'notice') {
    store.addSystemMessage(innerEvent.text ?? '', conversationId)
    return
  }
  if (innerEvent.type === 'session' && innerEvent.sessionId) {
    store.setSessionId(innerEvent.sessionId, conversationId, event.sessionCompatibilityFingerprint)
    store.setBackendState('connected', conversationId)
    return
  }
  const id = conversationId ?? store.activeConversationId
  const conversation = store.conversations[id]
  // The native turn stays open. Keep existing tool results with their call, and put new output below the correction.
  const after = conversation?.messages.at(-1)
  function ensureReply(messageId?: string | null) {
    const correction =
      after?.supplement && after.supplement.runId === event.runId ? after.id : undefined
    if (!conversation?.streamingMessageId || correction)
      store.startStreamingMessage(
        correction ? 'reply-' + correction : messageId || 'acp-' + (event.runId ?? Date.now()),
        conversationId,
        event.runId,
      )
  }
  if (innerEvent.type === 'text-delta' || innerEvent.type === 'thought-delta') {
    if (innerEvent.text) acknowledgeOutput(event, store)
    ensureReply(innerEvent.messageId)
    const latest =
      after?.id === conversation?.streamingMessageId ? after?.content.at(-1) : undefined
    const requiredType = innerEvent.type === 'text-delta' ? 'text' : 'thinking'
    if (latest?.type !== requiredType) {
      store.appendContentBlock(
        requiredType === 'text'
          ? ({ type: 'text', text: '' } as ContentBlock)
          : ({ type: 'thinking', thinking: '' } as ContentBlock),
        conversationId,
      )
    }
    store.appendStreamDelta(innerEvent.text ?? '', conversationId)
    return
  }
  if (innerEvent.type !== 'tool' || !innerEvent.toolCallId) return
  acknowledgeOutput(event, store)
  const hasTool = store.conversations[id]?.messages.some((message) =>
    message.content.some(
      (block) => block.type === 'tool_use' && block.id === innerEvent.toolCallId,
    ),
  )
  if (!hasTool) {
    ensureReply()
    store.appendContentBlock(
      {
        type: 'tool_use',
        id: innerEvent.toolCallId,
        name: innerEvent.name || innerEvent.title || innerEvent.kind || 'Codex 工具',
        input: toRecord(innerEvent.input),
      },
      conversationId,
    )
  }
  if (innerEvent.status === 'completed' || innerEvent.status === 'failed') {
    const hasResult = store.conversations[id]?.messages.some((message) =>
      message.content.some(
        (block) => block.type === 'tool_result' && block.tool_use_id === innerEvent.toolCallId,
      ),
    )
    if (!hasResult) {
      store.appendContentBlock(
        {
          type: 'tool_result',
          tool_use_id: innerEvent.toolCallId,
          content: formatToolResultContent(innerEvent.output),
          is_error: innerEvent.status === 'failed',
        },
        conversationId,
      )
    }
  }
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : value === undefined || value === null
      ? {}
      : { value }
}

function formatToolResultContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (item && typeof item === 'object' && 'text' in item) {
          return String((item as { text?: unknown }).text ?? '')
        }
        return typeof item === 'string' ? item : JSON.stringify(item)
      })
      .filter(Boolean)
      .join('\n')
  }
  if (content == null) return ''
  try {
    return JSON.stringify(content)
  } catch {
    return String(content)
  }
}

export function applyAgentCompleteToStore(
  result: AgentCompletePayload,
  store: AgentStoreSnapshot = useAgentStore.getState(),
): void {
  const conversationId = result.conversationId
  if (!acceptsRunEvent(store, conversationId, result.runId)) return
  if (result.operation === 'compact') {
    store.finishContextCompaction(true, conversationId, result.runId)
    const compaction =
      conversationId && useAgentStore.getState().conversations[conversationId]?.contextCompaction
    if (compaction && compaction.status === 'completed')
      store.addSystemMessage(compactionResultText(compaction), conversationId)
    return
  }
  if (result.branchReady) store.finishStreamingMessage(conversationId, result.runId, true)
  else store.finishStreamingMessage(conversationId, result.runId)
  if (result.total_cost_usd !== undefined) {
    store.setLastCost(result.total_cost_usd, conversationId)
  }
}

export function applyAgentErrorToStore(
  error: AgentErrorPayload,
  store: AgentStoreSnapshot = useAgentStore.getState(),
): void {
  const conversationId = error.conversationId
  if (!acceptsRunEvent(store, conversationId, error.runId)) return
  const compactionFailed = error.operation === 'compact' || isContextCompactionFailure(error.code)
  const failureCode = compactionFailed
    ? isContextCompactionFailure(error.code)
      ? error.code
      : 'context_compaction_failed'
    : error.code
  const presentation = agentFailurePresentation(failureCode)
  if (compactionFailed) {
    store.setContextCompaction(
      {
        status: 'failed',
        trigger: error.operation === 'compact' ? 'manual' : 'auto',
        error: error.message,
        errorCode: failureCode,
      },
      conversationId,
    )
  }
  const failureMessage = `${presentation.title}: ${presentation.detail ? `${presentation.detail}\n原始错误: ` : ''}${error.message}`
  if (error.operation === 'compact') {
    store.finishContextCompaction(false, conversationId, error.runId, error.message)
    store.addSystemMessage(failureMessage, conversationId)
    return
  }
  const runtimeSessionInvalid =
    error.code === 'budget_exceeded' ||
    error.code === 'sdk_session_invalid' ||
    error.code === 'native_scheduling_state_detected' ||
    error.code === 'native_scheduling_state_unverifiable'
  if (runtimeSessionInvalid) {
    store.setContextUsage(null, conversationId)
  }
  const browserFailure =
    failureCode === 'browser_task_not_successful' ||
    failureCode === 'browser_task_waiting_human' ||
    failureCode === 'browser_reobservation_required' ||
    failureCode === 'visible_browser_action_not_verified'
  const runId =
    error.runId ?? store.conversations[conversationId ?? store.activeConversationId]?.activeRunId
  store.cancelStreaming(
    conversationId,
    error.code === 'stream_ended_without_result' ? 'stream-ended' : 'error',
    error.runId,
  )
  store.addSystemMessage(
    `${failureMessage}${
      runtimeSessionInvalid ? '；旧 Runtime Session 已保留，未自动创建新会话' : ''
    }`,
    conversationId,
    browserFailure && runId ? { browserFailureRunId: runId } : undefined,
  )
}

function ordinaryLocalSession(
  state: AgentStoreSnapshot,
  id: string,
  workspacePath: string,
  sourceConversationId?: string,
) {
  const chat = state.conversations[id]
  const ref = chat?.runtime.workspaceRef
  // Background delegation follows the originating conversation even when the UI switches sources.
  const caller = sourceConversationId ? state.conversations[sourceConversationId] : undefined
  const callerRef = caller?.runtime.workspaceRef
  if (sourceConversationId && (callerRef?.kind !== 'local' || callerRef.path !== workspacePath))
    return null
  if (
    !ordinaryAgentChat(id) ||
    !chat ||
    chat.id !== id ||
    chat.runtime.location !== 'local' ||
    chat.archivedAt ||
    chat.managedBy === 'bot' ||
    chat.supervisorRef ||
    (chat.hubSource ?? null) !== (caller?.hubSource ?? null) ||
    chat.surface !== 'assistant-panel' ||
    ref?.kind !== 'local' ||
    ref.path !== workspacePath ||
    !chat.runtimeBinding
  )
    return null
  const pending = state.pendingConfirmations.find(
    (c) => c.conversationId === chat.id && (!c.runId || c.runId === chat.activeRunId),
  )
  return {
    chat,
    summary: {
      sessionId: id,
      title: chat.title.slice(0, 1024),
      updatedAt: chat.updatedAt,
      runtimeBinding: chat.runtimeBinding,
      lastRunId: chat.lastRunId,
      busy: !!(
        chat.activeRunId ||
        chat.loading ||
        isConversationSendPending(id) ||
        chat.queuedMessages?.length ||
        chat.queuedMessageDispatchId
      ),
      waiting: pending
        ? pending.toolName === 'AskUserQuestion'
          ? ('waiting_question' as const)
          : ('waiting_approval' as const)
        : undefined,
    },
  }
}

export function localSessionList(
  workspacePath: string,
  sourceConversationId?: string,
): SessionListResponse['sessions'] {
  const state = useAgentStore.getState()
  return Object.keys(state.conversations).flatMap((id) => {
    const session = ordinaryLocalSession(state, id, workspacePath, sourceConversationId)
    return session ? [session.summary] : []
  })
}

export function localSessionView(request: SessionViewRequest): SessionViewResponse['view'] {
  const session = ordinaryLocalSession(
    useAgentStore.getState(),
    request.conversationId,
    request.workspacePath,
    request.sourceConversationId,
  )
  if (!session) return null
  const { chat, summary } = session
  const messages = chat.messages
  let start = messages.length
  while (start > 0 && messages[start - 1].role !== 'user') start--
  const reply = messages
    .slice(start)
    .filter((m) => m.role === 'assistant')
    .map((m) => m.rawText)
    .join('\n\n')
  return {
    runtimeBinding: summary.runtimeBinding,
    configuration: chat.configuration,
    skills: chat.mountedSkills,
    modelId: chat.modelOverride,
    lastRunId: chat.lastRunId,
    continuity: buildConversationContinuity(chat, ''),
    busy: summary.busy,
    turnCount: messages.filter((m) => m.role === 'user').length,
    reply: summary.waiting ? '' : reply.slice(0, 24001),
    waiting: summary.waiting,
  }
}

/**
 * A run started by Studio's main process (ADR 0039). Creates the conversation record if needed
 * and shows what was sent; the run itself is then adopted through the normal run-status and
 * stream events, so nothing here marks it running.
 */
export function applyAgentExternalRunToStore(
  event: AgentExternalRunEvent,
  store: AgentStoreSnapshot = useAgentStore.getState(),
): void {
  if (event.origin === 'session-delegation') {
    const chat = store.conversations[event.conversationId]
    const ref = chat?.runtime.workspaceRef
    if (!chat || chat.archivedAt || ref?.kind !== 'local' || ref.path !== event.workspacePath)
      return
    if (event.worktree || (!event.failed && event.parentId))
      store.projectDelegation(chat.id, event.failed ? undefined : event.parentId, event.worktree)
    const text = plainMessage(event.text)
    if (event.failed) {
      store.addSystemMessage('会话启动失败：' + event.failed, chat.id)
      if (!chat.input && !event.delegationLinks) store.setInput(text, chat.id)
    } else {
      if (chat.input === text && !chat.messages.some((m) => m.role === 'user'))
        store.setInput('', chat.id)
      store.addUserMessage(text, chat.id, undefined, event.delegationLinks)
    }
    return
  }
  if (!store.conversations[event.conversationId]) {
    store.createConversation({
      id: event.conversationId,
      activate: false,
      ...(event.managedBy === 'bot' ? { supervisorRef: event.supervisorRef } : {}),
      runtime: createConversationRuntimeForWorkspace(
        event.workspacePath ? { kind: 'local', path: event.workspacePath } : { kind: 'global' },
      ),
    })
    store.renameConversation(event.conversationId, event.title)
  }
  if (event.failed) {
    store.addSystemMessage('Bot 发起的运行没有开始：' + event.failed, event.conversationId)
    return
  }
  store.addUserMessage(
    plainMessage('〔Bot 派工〕\n' + compactBotDispatchText(event.text)),
    event.conversationId,
  )
}

export function applyAgentRunStatusToStore(
  record: AgentRuntimeRunRecord,
  store: AgentStoreSnapshot = useAgentStore.getState(),
): void {
  const conversation = store.conversations[record.conversationId]
  if (!conversation) return
  const nonTerminal = record.status === 'running' || record.status === 'cancelling'
  if (!nonTerminal && conversation.activeRunId !== record.runId) return
  store.applyRuntimeRunStatus(record)
  if (record.status === 'cancelled') {
    store.addSystemMessage('已确认 Runtime 停止，当前任务已取消', record.conversationId)
  } else if (record.status === 'failed' && record.errorMessage) {
    const label = record.errorCode === 'runtime_owner_lost' ? '任务已中断' : '任务失败'
    store.addSystemMessage(`${label}: ${record.errorMessage}`, record.conversationId)
  }
}

/** 两次写入会话 store 之间的最短间隔；约 30 次/秒，肉眼看不出流式变慢。 */
export const AGENT_STREAM_FLUSH_MS = 32

export interface AgentStreamEventBatcher<Event> {
  push: (event: Event) => void
  /** 立即应用已排队的事件；完成、失败、确认等事件先调用它，保证与流式事件的先后顺序。 */
  flush: () => void
  dispose: () => void
}

/**
 * Claude 流式输出每秒可达上百个事件。逐条写入 store 会让界面逐条同步重渲染整个会话，
 * 渲染一旦慢于事件到达速度就无限积压（真实诊断：4.9 万条事件让界面卡死 25 分钟）。
 * 这里把同一时间片内的事件排队，按原顺序在一个任务里全部应用，React 只渲染一次。
 */
export function createAgentStreamEventBatcher<Event>(
  apply: (event: Event) => void,
  schedule: (flush: () => void) => () => void = (flush) => {
    const timer = setTimeout(flush, AGENT_STREAM_FLUSH_MS)
    return () => clearTimeout(timer)
  },
): AgentStreamEventBatcher<Event> {
  let queue: Event[] = []
  let cancelScheduled: (() => void) | null = null
  const flush = (): void => {
    cancelScheduled?.()
    cancelScheduled = null
    const events = queue
    queue = []
    if (events.length === 0) return
    const startedAt = performance.now()
    for (const event of events) {
      try {
        apply(event)
      } catch (error) {
        console.error('[AgentStream] 流式事件处理失败', error)
      }
    }
    // React 把 store 更新引起的同步渲染排在微任务里，且排在这里之前；
    // 在其后的微任务里计时，得到的是"写入 + 渲染提交"的总耗时。
    queueMicrotask(() => {
      recordRendererWork(RENDERER_WORK_STREAM_FLUSH, performance.now() - startedAt, events.length)
    })
  }
  return {
    push: (event) => {
      queue.push(event)
      cancelScheduled ??= schedule(flush)
    },
    flush,
    dispose: () => {
      cancelScheduled?.()
      cancelScheduled = null
      queue = []
    },
  }
}

/** 全局订阅 Agent 后端事件，并写入会话 store。 */
export function useAgentStreamEvents(): void {
  useEffect(() => {
    const stream = createAgentStreamEventBatcher<AgentStreamEventPayload>((event) => {
      handleCadModificationStreamEvent(event)
      applyAgentStreamEventToStore(event)
    })
    const offStream = window.cclinkStudio.agent.onStreamEvent((event) => {
      if ('type' in event && event.type === 'prompt_suggestion') {
        const { conversationId, runId, workspaceKey, suggestion } = event
        if (conversationId && runId && workspaceKey && suggestion)
          deliverPromptSuggestion({
            type: 'prompt_suggestion',
            conversationId,
            runId,
            workspaceKey,
            suggestion,
          })
        return
      }
      stream.push(event)
    })

    const offComplete = window.cclinkStudio.agent.onComplete((result) => {
      stream.flush()
      applyAgentCompleteToStore(result)
    })

    const offError = window.cclinkStudio.agent.onError((error) => {
      stream.flush()
      applyAgentErrorToStore(error)
    })

    const offRunStatus = window.cclinkStudio.agent.onRunStatus((record) => {
      stream.flush()
      applyAgentRunStatusToStore(record)
      void onHandoffTerminal(record)
    })

    const offExternalRun = window.cclinkStudio.agent.onExternalRun((event) => {
      stream.flush()
      applyAgentExternalRunToStore(event)
    })

    const offConfirmation = window.cclinkStudio.agent.onRequestConfirmation(
      (request: ToolConfirmationRequest) => {
        stream.flush()
        useAgentStore.getState().addPendingConfirmation(request)
      },
    )

    const offList = window.cclinkStudio.agent.onSessionListRequest(
      ({ requestId, workspacePath, sourceConversationId }) => {
        stream.flush()
        void window.cclinkStudio.agent
          .resolveSessionList({
            requestId,
            sessions: localSessionList(workspacePath, sourceConversationId),
          })
          .catch(() => {})
      },
    )
    const offView = window.cclinkStudio.agent.onSessionViewRequest((request) => {
      stream.flush()
      void window.cclinkStudio.agent
        .resolveSessionView({ requestId: request.requestId, view: localSessionView(request) })
        .catch(() => {})
    })
    const offOpenSession = window.cclinkStudio.agent.onOpenSessionRequest((request) => {
      stream.flush()
      void handleAgentOpenSessionRequest(request)
        .then((result) => window.cclinkStudio.agent.resolveOpenSession(result))
        .catch(() => {})
    })

    // 权限模式切换等原因撤销等待中确认时，同步移除确认卡（工具已按拒绝结束，不会执行）。
    const offInvalidated = window.cclinkStudio.agent.onConfirmationsInvalidated((event) => {
      stream.flush()
      const store = useAgentStore.getState()
      for (const id of event.ids) store.removePendingConfirmation(id)
    })

    // SettingsService 的已保存设置同步到会话显示，包括设置页更新和恢复默认。
    const syncPermission = (): void => {
      const { settings, loading } = useSettingsStore.getState()
      if (!loading) useAgentStore.getState().setPermissionMode(settings.permissionMode)
    }
    // Another Studio window can save a new mode while this one still has an active turn.
    const refreshPermission = async (): Promise<void> => {
      const before = useSettingsStore.getState()
      if (before.loading) return
      try {
        const mode = await window.cclinkStudio.agent.getPermissionMode()
        useSettingsStore.setState((state) =>
          state.settings === before.settings && mode !== state.settings.permissionMode
            ? { settings: { ...state.settings, permissionMode: mode } }
            : state,
        )
      } catch {
        // Keep the last saved preference when the main process is unavailable.
      }
    }
    window.addEventListener('focus', refreshPermission)
    const offSettings = useSettingsStore.subscribe(syncPermission)
    syncPermission()
    window.cclinkStudio.agent.getPermissionMode().then((mode: string) => {
      if (useSettingsStore.getState().loading) {
        useAgentStore.getState().setPermissionMode(mode as PermissionMode)
      } else syncPermission()
    })

    return () => {
      offStream()
      stream.flush()
      stream.dispose()
      offComplete()
      offError()
      offRunStatus()
      offExternalRun()
      offConfirmation()
      offList()
      offView()
      offOpenSession()
      offInvalidated()
      window.removeEventListener('focus', refreshPermission)
      offSettings()
    }
  }, [])
}
