import { normalizeConversationSnapshot } from '../features/agent-conversations/conversation-workspace-state'
import { workspaceRefKey } from '@shared/workspace-ref'
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest'
import { buildAgentConversationWorkspaceSnapshot, useAgentStore } from '../stores/agent-store'
import { useUIStore } from '../stores/ui-store'
import {
  applyAgentCompleteToStore,
  applyAgentErrorToStore,
  applyAgentExternalRunToStore,
  applyAgentRunStatusToStore,
  applyAgentStreamEventToStore,
  createAgentStreamEventBatcher,
} from './use-agent-stream-events'

afterEach(() => vi.unstubAllGlobals())

beforeEach(() => {
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
})

describe('applyAgentStreamEventToStore', () => {
  it('projects the actual Agent chosen by main only for the matching active run', () => {
    const id = useAgentStore.getState().activeConversationId
    useAgentStore.getState().setSessionId('old-product-session', id)
    const runId = useAgentStore.getState().beginRun(id)
    const event = {
      type: 'system',
      subtype: 'runtime-selected',
      conversationId: id,
      runId,
      runtimeBinding: { kind: 'claude-code' as const },
    }
    applyAgentStreamEventToStore(event)
    expect(useAgentStore.getState().conversations[id].sessionId).toBeNull()
    expect(useAgentStore.getState().conversations[id].runtimeBinding).toEqual({
      kind: 'claude-code',
    })
    applyAgentStreamEventToStore({ ...event, runId: 'stale', runtimeBinding: { kind: 'codex' } })
    expect(useAgentStore.getState().conversations[id].runtimeBinding).toEqual({
      kind: 'claude-code',
    })
  })
  it('shows Codex output below the correction in the same turn, even when the item id repeats', () => {
    const store = useAgentStore.getState()
    const conversationId = store.activeConversationId
    const runId = store.beginRun(conversationId)
    const ready = {
      type: 'system',
      subtype: 'supplement_ready',
      supplementSupported: true,
      conversationId,
      runId,
    }
    applyAgentStreamEventToStore({ ...ready, runId: 'other' })
    const current = () => useAgentStore.getState().conversations[conversationId]
    expect(current().supplementSupported).toBe(false)
    applyAgentStreamEventToStore(ready)
    expect(current().supplementSupported).toBe(true)
    const delta = (text: string) =>
      applyAgentStreamEventToStore({
        protocol: 'studio-agent-event-v1',
        type: 'stream',
        runId,
        conversationId,
        event: { type: 'text-delta', messageId: 'm1', text },
      })
    delta('before')
    const id = store.beginSupplement('change', conversationId, runId)!
    store.finishSupplement(id, { status: 'received' }, conversationId)
    delta('af')
    delta('ter')
    expect(
      current()
        .messages.slice(-3)
        .map((m) => m.rawText),
    ).toEqual(['before', 'change', 'after'])
    const second = store.beginSupplement('check', conversationId, runId)!
    store.finishSupplement(second, { status: 'received' }, conversationId)
    applyAgentStreamEventToStore({
      protocol: 'studio-agent-event-v1',
      type: 'stream',
      runId,
      conversationId,
      event: { type: 'tool', toolCallId: 'tool-after', name: 'check', status: 'completed' },
    })
    expect(current().messages.at(-2)?.id).toBe(second)
    expect(
      current()
        .messages.at(-1)
        ?.content.map((block) => block.type),
    ).toEqual(['tool_use', 'tool_result'])
    expect(current().activeRunId).toBe(runId)
  })
  it('reconciles a late supplement receipt only for its original Run and never downgrades it', () => {
    const id = useAgentStore.getState().activeConversationId
    const runId = useAgentStore.getState().beginRun(id)
    const messageId = useAgentStore.getState().beginSupplement('correction', id, runId)!
    useAgentStore
      .getState()
      .finishSupplement(messageId, { status: 'unknown', error: 'timeout' }, id)
    useAgentStore.getState().setInput('later draft', id)
    const receipt = {
      type: 'system',
      subtype: 'supplement_received',
      conversationId: id,
      runId,
      supplementMessageId: messageId,
    }
    applyAgentStreamEventToStore({ ...receipt, runId: 'stale' })
    expect(useAgentStore.getState().conversations[id].messages.at(-1)?.supplement?.status).toBe(
      'unknown',
    )
    applyAgentStreamEventToStore(receipt)
    useAgentStore
      .getState()
      .finishSupplement(messageId, { status: 'unknown', error: 'late IPC response' }, id)
    expect(useAgentStore.getState().conversations[id].messages.at(-1)?.supplement).toEqual({
      runId,
      status: 'received',
      error: undefined,
    })
    expect(useAgentStore.getState().conversations[id].input).toBe('later draft')
  })

  it('adopts a main-owned run before accepting its Agent stream', () => {
    const conversationId = useAgentStore.getState().createConversation({
      id: 'article-publishing-affair-1',
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: { kind: 'local', path: '/workspace/article' },
      },
      activate: true,
    })

    applyAgentRunStatusToStore({
      conversationId,
      runId: 'run-launch-operation-1',
      status: 'running',
      workspaceKey: '/workspace/article',
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    })
    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      runId: 'run-launch-operation-1',
      event: { type: 'message_start', message: { id: 'publishing-progress' } },
    })
    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      runId: 'run-launch-operation-1',
      event: {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: '正在上传并核验正文图片' },
      },
    })

    const conversation = useAgentStore.getState().conversations[conversationId]
    expect(conversation).toMatchObject({
      activeRunId: 'run-launch-operation-1',
      loading: true,
      runStatus: 'running',
    })
    expect(conversation.messages.at(-1)?.rawText).toBe('正在上传并核验正文图片')
  })

  it('a delayed running event cannot reverse cancellation or reopen a finished run after hydration', () => {
    const store = useAgentStore.getState()
    const conversationId = store.activeConversationId
    const running = {
      conversationId,
      workspaceKey: null,
      runId: 'first',
      startedAt: 100,
      updatedAt: 100,
      completedAt: null,
      status: 'running' as const,
    }
    applyAgentRunStatusToStore(running)
    applyAgentRunStatusToStore({ ...running, status: 'cancelling' })
    applyAgentRunStatusToStore(running)
    expect(useAgentStore.getState().conversations[conversationId].runStatus).toBe('cancelling')
    applyAgentRunStatusToStore({
      ...running,
      status: 'cancelled',
      completedAt: 102,
      updatedAt: 102,
    })
    const snapshot = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), null)
    store.hydrateFromWorkspaceState(snapshot)
    applyAgentRunStatusToStore(running)
    expect(useAgentStore.getState().conversations[conversationId].runStatus).toBe('cancelled')
    applyAgentRunStatusToStore({ ...running, runId: 'second', startedAt: 103, updatedAt: 103 })
    applyAgentRunStatusToStore(running)
    expect(useAgentStore.getState().conversations[conversationId].activeRunId).toBe('second')
  })

  it('does not adopt a main-owned run from another workspace', () => {
    const conversationId = useAgentStore.getState().createConversation({
      id: 'article-publishing-affair-2',
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: { kind: 'local', path: '/workspace/article' },
      },
      activate: true,
    })

    applyAgentRunStatusToStore({
      conversationId,
      runId: 'run-other-workspace',
      status: 'running',
      workspaceKey: '/workspace/other',
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    })

    expect(useAgentStore.getState().conversations[conversationId].activeRunId).toBeNull()
  })

  it('replaces an older persisted run projection when main starts a newer recovery run', () => {
    const conversationId = useAgentStore.getState().createConversation({
      id: 'article-publishing-affair-recovery',
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: { kind: 'local', path: '/workspace/article' },
      },
      activate: true,
    })
    const staleRunId = useAgentStore.getState().beginRun(conversationId)
    const staleEventAt =
      useAgentStore.getState().conversations[conversationId].lastRunEventAt ?? Date.now()

    applyAgentRunStatusToStore({
      conversationId,
      runId: 'run-recovered-generation-2',
      status: 'running',
      workspaceKey: '/workspace/article',
      startedAt: staleEventAt + 1,
      updatedAt: staleEventAt + 1,
      completedAt: null,
    })

    expect(staleRunId).not.toBe('run-recovered-generation-2')
    expect(useAgentStore.getState().conversations[conversationId]).toMatchObject({
      activeRunId: 'run-recovered-generation-2',
      runStatus: 'running',
      loading: true,
    })
  })

  it('只在 Runtime 确认后把 cancelling run 收敛为已取消', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const runId = useAgentStore.getState().beginRun(conversationId)
    useAgentStore.getState().markRunCancelling(conversationId, runId)
    useAgentStore.getState().addPendingConfirmation({
      id: 'confirmation-1',
      conversationId,
      runId,
      toolName: 'editor_write',
      summary: [{ label: '参数', value: '无' }],
      riskLevel: 'write',
    })

    expect(useAgentStore.getState().conversations[conversationId]).toMatchObject({
      loading: true,
      runStatus: 'cancelling',
      activeRunId: runId,
    })
    applyAgentRunStatusToStore({
      conversationId,
      runId,
      status: 'cancelled',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 2,
      completedAt: 2,
    })

    const state = useAgentStore.getState()
    expect(state.conversations[conversationId]).toMatchObject({
      loading: false,
      runStatus: 'cancelled',
      activeRunId: null,
      lastRunTerminalReason: 'cancelled',
    })
    expect(state.pendingConfirmations).toEqual([])
    expect(state.conversations[conversationId].messages.at(-1)?.rawText).toContain('Runtime 停止')
  })

  it('Agent 面板隐藏时，流式消息仍写入当前会话', () => {
    useUIStore.getState().setAgentPanelMode('hidden', 'user')
    const conversationId = useAgentStore.getState().activeConversationId

    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      event: {
        type: 'message_start',
        message: { id: 'msg-hidden-panel' },
      },
    })
    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      event: {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: '隐藏面板下继续响应' },
      },
    })
    applyAgentCompleteToStore({ conversationId, total_cost_usd: 0.01 })

    const state = useAgentStore.getState()
    const message = state.conversations[conversationId].messages.find(
      (item) => item.id === 'msg-hidden-panel',
    )

    expect(useUIStore.getState().agentPanelMode).toBe('hidden')
    expect(state.conversations[conversationId].backendState).toBe('connected')
    expect(state.conversations[conversationId].lastCost).toBe(0.01)
    expect(message?.rawText).toBe('隐藏面板下继续响应')
    expect(message?.isStreaming).toBe(false)
  })

  it('Agent 面板隐藏时，错误事件仍写入系统消息', () => {
    useUIStore.getState().setAgentPanelMode('hidden', 'user')
    const conversationId = useAgentStore.getState().activeConversationId

    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      event: {
        type: 'message_start',
        message: { id: 'msg-error-hidden-panel' },
      },
    })
    applyAgentErrorToStore({ conversationId, message: 'network down' })

    const conversation = useAgentStore.getState().conversations[conversationId]
    const lastMessage = conversation.messages[conversation.messages.length - 1]

    expect(useUIStore.getState().agentPanelMode).toBe('hidden')
    expect(conversation.backendState).toBe('error')
    expect(lastMessage.role).toBe('system')
    expect(lastMessage.rawText).toBe('Agent 运行失败: network down')
  })

  it.each(['message', 'compact'] as const)(
    'shows the classified %s compaction failure without clearing the old session',
    (operation) => {
      const conversationId = useAgentStore.getState().activeConversationId
      const store = useAgentStore.getState()
      store.setSessionId('preserved-session', conversationId)
      const runId =
        operation === 'compact'
          ? store.beginContextCompaction(conversationId)
          : store.beginRun(conversationId)
      applyAgentErrorToStore({
        conversationId,
        runId,
        operation,
        code: 'context_compaction_content_rejected',
        message: 'Prompt is too long · automatic compaction failed: API Error: [1301]',
      })
      const conversation = useAgentStore.getState().conversations[conversationId]
      expect(conversation.contextCompaction).toMatchObject({
        status: 'failed',
        trigger: operation === 'compact' ? 'manual' : 'auto',
        errorCode: 'context_compaction_content_rejected',
        error: expect.stringContaining('[1301]'),
      })
      expect(conversation.sessionId).toBe('preserved-session')
      expect(conversation.activeRunId).toBeNull()
      expect(conversation.messages.at(-1)?.rawText).toContain('上下文压缩失败: 模型服务以内容安全')
      expect(conversation.messages.at(-1)?.rawText).not.toContain('连接错误')
    },
  )

  it('ignores a late compaction failure after a new run has started', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const runId = useAgentStore.getState().beginRun(conversationId)
    const newerRunId = useAgentStore.getState().beginRun(conversationId)
    applyAgentErrorToStore({
      conversationId,
      runId,
      code: 'context_compaction_failed',
      message: 'late failure',
    })
    const conversation = useAgentStore.getState().conversations[conversationId]
    expect(conversation.activeRunId).toBe(newerRunId)
    expect(conversation.contextCompaction.status).toBe('idle')
    expect(conversation.messages.at(-1)?.rawText).not.toContain('late failure')
  })

  it('records a background compaction cause only in its own conversation', () => {
    const store = useAgentStore.getState()
    const backgroundId = store.createConversation({ activate: false })
    const runId = store.beginRun(backgroundId)
    applyAgentErrorToStore({
      conversationId: backgroundId,
      runId,
      code: 'context_compaction_network_unavailable',
      message: 'fetch failed',
    })
    expect(useAgentStore.getState().contextCompaction.status).toBe('idle')
    expect(useAgentStore.getState().conversations[backgroundId].contextCompaction.errorCode).toBe(
      'context_compaction_network_unavailable',
    )
  })

  it('标记中途关页的实际轮次，供会话合并重复提示', () => {
    const store = useAgentStore.getState()
    const conversationId = store.activeConversationId
    const runId = store.beginRun(conversationId)
    applyAgentErrorToStore({
      conversationId,
      runId,
      code: 'browser_task_not_successful',
      message: '任务完成前网页已关闭，本轮操作中断。',
    })
    expect(useAgentStore.getState().conversations[conversationId].messages.at(-1)).toMatchObject({
      browserFailureRunId: runId,
      rawText: '浏览器任务未完成: 任务完成前网页已关闭，本轮操作中断。',
    })
  })

  it('把浏览器人工接管显示为任务暂停，而不是连接错误', () => {
    const conversationId = useAgentStore.getState().activeConversationId

    applyAgentErrorToStore({
      conversationId,
      code: 'browser_task_waiting_human',
      message: '浏览器任务已暂停，等待用户处理：网页验证码需要人工处理',
    })

    const conversation = useAgentStore.getState().conversations[conversationId]
    expect(conversation.messages.at(-1)?.rawText).toBe(
      '任务暂停: 浏览器任务已暂停，等待用户处理：网页验证码需要人工处理',
    )
  })

  it('把浏览器结果待核验显示为任务待核验，而不是连接错误', () => {
    const conversationId = useAgentStore.getState().activeConversationId

    applyAgentErrorToStore({
      conversationId,
      code: 'browser_reobservation_required',
      message: '浏览器动作结果仍未知，必须重新读取页面',
    })

    const conversation = useAgentStore.getState().conversations[conversationId]
    expect(conversation.messages.at(-1)?.rawText).toBe(
      '任务待核验: 浏览器动作结果仍未知，必须重新读取页面',
    )
  })

  it('忽略已经被新运行替代的迟到完成事件', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const oldRunId = useAgentStore.getState().beginRun(conversationId)
    const newRunId = useAgentStore.getState().beginRun(conversationId)

    applyAgentCompleteToStore({
      conversationId,
      runId: oldRunId,
      total_cost_usd: 0.01,
    })

    expect(useAgentStore.getState().conversations[conversationId]).toMatchObject({
      activeRunId: newRunId,
      loading: true,
      runStatus: 'starting',
    })
  })

  it('记录工具结果和错误，供会话与诊断日志追踪', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    useAgentStore.getState().beginRun(conversationId)
    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      event: {
        type: 'message_start',
        message: { id: 'msg-tool-result' },
      },
    })
    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      event: { type: 'message_stop' },
    })

    applyAgentStreamEventToStore({
      type: 'user',
      conversationId,
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tool-browser-list',
            content: 'Playwright 页面未就绪',
            is_error: true,
          },
        ],
      },
    })

    expect(useAgentStore.getState().messages.at(-1)?.content.at(-1)).toEqual({
      type: 'tool_result',
      tool_use_id: 'tool-browser-list',
      content: 'Playwright 页面未就绪',
      is_error: true,
    })
    expect(useAgentStore.getState().messages.at(-1)?.isStreaming).toBe(false)
  })

  it.each(['succeeded', 'cancelled', 'failed'] as const)(
    'ignores late completion after the runtime recorded %s',
    (status) => {
      const store = useAgentStore.getState()
      const conversationId = store.activeConversationId
      const current = () => useAgentStore.getState().conversations[conversationId]
      const runId = store.beginRun(conversationId)
      const now = Date.now()
      applyAgentRunStatusToStore({
        conversationId,
        runId,
        status,
        workspaceKey: null,
        startedAt: now,
        updatedAt: now,
        completedAt: now,
      })
      if (status === 'succeeded')
        store.markCompletionViewed(conversationId, current().lastRunEventAt!)
      const terminal = current()
      expect(terminal.activeRunId).toBeNull()
      applyAgentCompleteToStore({ conversationId, runId })
      expect(current()).toBe(terminal)
    },
  )

  it('忽略任务完成后迟到的流事件，避免重新出现假游标', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const runId = useAgentStore.getState().beginRun(conversationId)
    applyAgentCompleteToStore({ conversationId, runId })

    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      runId,
      event: { type: 'message_start', message: { id: 'late-message' } },
    })

    const conversation = useAgentStore.getState().conversations[conversationId]
    expect(conversation.messages.some((message) => message.id === 'late-message')).toBe(false)
    expect(conversation.streamingMessageId).toBeNull()
    expect(conversation.loading).toBe(false)
  })

  it('每个 assistant turn 结束时关闭游标，但保持任务运行直到 result', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const runId = useAgentStore.getState().beginRun(conversationId)
    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      runId,
      event: { type: 'message_start', message: { id: 'turn-1' } },
    })
    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      runId,
      event: { type: 'message_stop' },
    })

    let conversation = useAgentStore.getState().conversations[conversationId]
    expect(conversation.messages.find((message) => message.id === 'turn-1')?.isStreaming).toBe(
      false,
    )
    expect(conversation.loading).toBe(true)
    expect(conversation.runStatus).toBe('running')

    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId,
      runId,
      event: { type: 'message_start', message: { id: 'turn-2' } },
    })
    applyAgentCompleteToStore({ conversationId, runId, total_cost_usd: 0.02 })

    conversation = useAgentStore.getState().conversations[conversationId]
    expect(conversation.messages.filter((message) => message.isStreaming)).toHaveLength(0)
    expect(conversation.runStatus).toBe('completed')
  })

  it('按会话写入 SDK 上下文用量，不污染当前查看的其他会话', () => {
    const firstId = useAgentStore.getState().activeConversationId
    const secondId = useAgentStore.getState().createConversation()

    applyAgentStreamEventToStore({
      type: 'system',
      subtype: 'context_usage',
      conversationId: firstId,
      contextUsage: {
        categories: [{ name: 'messages', tokens: 60_000 }],
        totalTokens: 60_000,
        maxTokens: 200_000,
        rawMaxTokens: 200_000,
        percentage: 30,
        model: 'claude-sonnet',
        autoCompactThreshold: 190_000,
        isAutoCompactEnabled: true,
        capturedAt: 1,
      },
    })

    const state = useAgentStore.getState()
    expect(state.activeConversationId).toBe(secondId)
    expect(state.contextUsage).toBeNull()
    expect(state.conversations[firstId].contextUsage?.percentage).toBe(30)
  })

  it('把 ACP 中性文本和工具事件写入同一条 Thread', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const runId = useAgentStore.getState().beginRun(conversationId)

    applyAgentStreamEventToStore({
      protocol: 'studio-agent-event-v1',
      conversationId,
      runId,
      sessionCompatibilityFingerprint: 'b'.repeat(64),
      event: { type: 'session', sessionId: 'acp-session-1', state: 'created' },
    })
    applyAgentStreamEventToStore({
      protocol: 'studio-agent-event-v1',
      conversationId,
      runId,
      event: { type: 'text-delta', messageId: 'acp-message-1', text: '正在处理' },
    })
    applyAgentStreamEventToStore({
      protocol: 'studio-agent-event-v1',
      conversationId,
      runId,
      event: {
        type: 'tool',
        action: 'start',
        toolCallId: 'acp-tool-1',
        name: 'read_file',
        status: 'in_progress',
        input: { path: 'README.md' },
      },
    })
    applyAgentStreamEventToStore({
      protocol: 'studio-agent-event-v1',
      conversationId,
      runId,
      event: {
        type: 'tool',
        action: 'update',
        toolCallId: 'acp-tool-1',
        name: 'read_file',
        status: 'completed',
        output: 'ok',
      },
    })
    applyAgentCompleteToStore({ conversationId, runId })

    const conversation = useAgentStore.getState().conversations[conversationId]
    expect(conversation.sessionId).toBe('acp-session-1')
    expect(conversation.messages.at(-1)?.content).toEqual([
      { type: 'text', text: '正在处理' },
      { type: 'tool_use', id: 'acp-tool-1', name: 'read_file', input: { path: 'README.md' } },
      { type: 'tool_result', tool_use_id: 'acp-tool-1', content: 'ok', is_error: false },
    ])
    expect(conversation.loading).toBe(false)
  })

  it('手动压缩不写入摘要输出，只在对话中留下一条结果，并结束对应会话的压缩运行', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const initialMessageCount = useAgentStore.getState().messages.length
    const runId = useAgentStore.getState().beginContextCompaction(conversationId)

    applyAgentStreamEventToStore({
      type: 'stream_event',
      operation: 'compact',
      conversationId,
      runId,
      event: { type: 'message_start', message: { id: 'compact-output' } },
    })
    applyAgentStreamEventToStore({
      type: 'system',
      subtype: 'compact_boundary',
      operation: 'compact',
      conversationId,
      runId,
      compact_metadata: {
        trigger: 'manual',
        pre_tokens: 160_000,
        post_tokens: 28_000,
      },
    })
    applyAgentCompleteToStore({ operation: 'compact', conversationId, runId })

    const conversation = useAgentStore.getState().conversations[conversationId]
    expect(conversation.messages).toHaveLength(initialMessageCount + 1)
    expect(conversation.messages.at(-1)).toMatchObject({
      role: 'system',
      rawText: '上下文已压缩：160k → 28k',
    })
    expect(conversation.contextCompaction).toMatchObject({
      status: 'completed',
      trigger: 'manual',
      preTokens: 160_000,
      postTokens: 28_000,
    })
    expect(conversation.activeRunId).toBeNull()
  })

  it('压缩后没有新用量时不再显示旧占用，下次上报补上压缩后的大小', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const usage = (totalTokens: number, capturedAt: number) => ({
      categories: [],
      totalTokens,
      maxTokens: 258_000,
      rawMaxTokens: 258_000,
      percentage: Math.round((totalTokens / 258_000) * 100),
      model: 'gpt',
      autoCompactThreshold: null,
      isAutoCompactEnabled: true,
      capturedAt,
    })
    const report = (totalTokens: number, capturedAt: number) =>
      applyAgentStreamEventToStore({
        type: 'system',
        subtype: 'context_usage',
        conversationId,
        contextUsage: usage(totalTokens, capturedAt),
      })
    const before = Date.now() - 60_000
    report(223_000, before)
    const runId = useAgentStore.getState().beginContextCompaction(conversationId)
    applyAgentStreamEventToStore({
      type: 'system',
      subtype: 'compact_boundary',
      operation: 'compact',
      conversationId,
      runId,
      compact_metadata: { trigger: 'manual' },
    })
    applyAgentCompleteToStore({ operation: 'compact', conversationId, runId })
    const current = () => useAgentStore.getState().conversations[conversationId]
    expect(current().contextUsage).toBeNull()
    expect(current().messages.at(-1)?.rawText).toContain('新的占用会在下次回复后显示')

    // A cached snapshot from before the compaction must not bring the old window back.
    report(223_000, before)
    expect(current().contextUsage).toBeNull()

    report(31_000, Date.now() + 1)
    expect(current().contextUsage?.totalTokens).toBe(31_000)
    expect(current().contextCompaction).toMatchObject({ preTokens: 223_000, postTokens: 31_000 })
  })

  it('预算中止后保留失效 Session 作为严格续聊边界，但清除用量', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    useAgentStore.getState().setSessionId('session-with-dangling-tools', conversationId)
    useAgentStore.getState().setContextUsage(
      {
        categories: [{ name: 'messages', tokens: 60_000 }],
        totalTokens: 60_000,
        maxTokens: 200_000,
        rawMaxTokens: 200_000,
        percentage: 30,
        model: 'claude-sonnet',
        autoCompactThreshold: 190_000,
        isAutoCompactEnabled: true,
        capturedAt: 1,
      },
      conversationId,
    )

    applyAgentErrorToStore({
      conversationId,
      code: 'budget_exceeded',
      message: 'Reached maximum budget ($1)',
    })

    const conversation = useAgentStore.getState().conversations[conversationId]
    expect(conversation.sessionId).toBe('session-with-dangling-tools')
    expect(conversation.contextUsage).toBeNull()
    expect(conversation.runStatus).toBe('failed')
  })

  it('检测到原生调度状态后不静默丢弃 renderer 持有的 SDK session', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    useAgentStore.getState().setSessionId('revoked-session', conversationId, 'a'.repeat(64))

    applyAgentErrorToStore({
      conversationId,
      code: 'native_scheduling_state_detected',
      message: '检测到 Claude 原生定时任务文件',
    })

    expect(useAgentStore.getState().conversations[conversationId].sessionId).toBe('revoked-session')
    expect(
      useAgentStore.getState().conversations[conversationId].messages.at(-1)?.rawText,
    ).toContain('未自动创建新会话')
  })
})

describe('applyAgentExternalRunToStore', () => {
  const announced = {
    conversationId: 'bot-worker-537e1825-b6c7-4073-b2ae-cc18a1c60f53',
    runId: 'run-supervisor-1',
    origin: 'bot-supervisor' as const,
    managedBy: 'bot' as const,
    supervisorRef: { scope: 'project', taskId: 't', stepId: 's' } as const,
    workspacePath: '/workspace/task',
    title: '督导任务',
    text: '比较三款开源核',
  }

  it('projects a verified worker into its own project without focus and restores legacy shards as user', () => {
    const conversationId = 'bot-worker-537e1825-b6c7-4073-b2ae-cc18a1c60f52'
    const supervisorRef = { scope: 'project', taskId: 'task', stepId: 'S1' } as const
    const workspace = { kind: 'local', path: '/workspace/task' } as const
    const previous = useAgentStore.getState().activeConversationId
    applyAgentExternalRunToStore({
      ...announced,
      conversationId,
      origin: 'bot-supervisor',
      managedBy: 'bot',
      supervisorRef,
      workspacePath: workspace.path,
    })
    const state = useAgentStore.getState()
    expect(state.activeConversationId).toBe(previous)
    const snapshot = buildAgentConversationWorkspaceSnapshot(state, workspaceRefKey(workspace), {
      includeConversationIds: new Set([conversationId]),
    })
    expect(
      normalizeConversationSnapshot(snapshot, workspace)?.conversations[conversationId],
    ).toMatchObject({ managedBy: 'bot', supervisorRef })
    delete snapshot.conversations[conversationId].managedBy
    delete snapshot.conversations[conversationId].supervisorRef
    expect(
      normalizeConversationSnapshot(snapshot, workspace)?.conversations[conversationId].managedBy,
    ).toBe('user')
  })

  it('records a Bot dispatch without the bulk affair plan', () => {
    const plan = JSON.stringify({ goal: '比较三款开源核', plan: { notes: 'q'.repeat(200_000) } })
    applyAgentExternalRunToStore({ ...announced, text: '你是本事务 Owner。\n' + plan })
    const [message] = useAgentStore
      .getState()
      .conversations['bot-worker-537e1825-b6c7-4073-b2ae-cc18a1c60f53'].messages.slice(-1)
    expect(
      message.rawText.startsWith('〔Bot 派工〕\n你是本事务 Owner。\n交办目标：比较三款开源核'),
    ).toBe(true)
    expect(message.rawText.length).toBeLessThan(1000)
  })

  it('creates the record for a main-started run, then adopts it through run status', () => {
    const before = useAgentStore.getState().activeConversationId
    applyAgentExternalRunToStore(announced)
    const created =
      useAgentStore.getState().conversations['bot-worker-537e1825-b6c7-4073-b2ae-cc18a1c60f53']
    expect(created.title).toBe('督导任务')
    expect(created.messages.at(-1)?.rawText).toBe('〔Bot 派工〕\n比较三款开源核')
    expect(useAgentStore.getState().activeConversationId).toBe(before)
    applyAgentRunStatusToStore({
      conversationId: 'bot-worker-537e1825-b6c7-4073-b2ae-cc18a1c60f53',
      runId: 'run-supervisor-1',
      status: 'running',
      workspaceKey: announced.workspacePath,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      completedAt: null,
    })
    expect(
      useAgentStore.getState().conversations['bot-worker-537e1825-b6c7-4073-b2ae-cc18a1c60f53'],
    ).toMatchObject({
      activeRunId: 'run-supervisor-1',
      runStatus: 'running',
    })
  })

  it('reports a start that never began instead of leaving the request looking active', () => {
    applyAgentExternalRunToStore({ ...announced, failed: 'Agent 当前 Thread 已有活动任务' })
    const conversation =
      useAgentStore.getState().conversations['bot-worker-537e1825-b6c7-4073-b2ae-cc18a1c60f53']
    expect(conversation.messages.at(-1)?.rawText).toContain('Bot 发起的运行没有开始')
    expect(conversation.activeRunId).toBeNull()
  })
})

describe('createAgentStreamEventBatcher', () => {
  function manualSchedule() {
    const pending: Array<() => void> = []
    let scheduled = 0
    return {
      schedule: (flush: () => void) => {
        scheduled += 1
        pending.push(flush)
        return () => {
          const index = pending.indexOf(flush)
          if (index >= 0) pending.splice(index, 1)
        }
      },
      run: () => pending.splice(0).forEach((flush) => flush()),
      get scheduled() {
        return scheduled
      },
    }
  }

  it('同一时间片的事件只排一次调度，并按原顺序一次应用', () => {
    const applied: number[] = []
    const timer = manualSchedule()
    const batcher = createAgentStreamEventBatcher<number>(
      (event) => applied.push(event),
      timer.schedule,
    )
    for (let i = 0; i < 500; i += 1) batcher.push(i)
    expect(applied).toEqual([])
    expect(timer.scheduled).toBe(1)
    timer.run()
    expect(applied).toEqual(Array.from({ length: 500 }, (_, i) => i))
    batcher.push(500)
    expect(timer.scheduled).toBe(2)
  })

  it('完成等事件前手动 flush，保证排队的流式事件先落地且不会重复应用', () => {
    const applied: string[] = []
    const timer = manualSchedule()
    const batcher = createAgentStreamEventBatcher<string>(
      (event) => applied.push(event),
      timer.schedule,
    )
    batcher.push('delta-1')
    batcher.push('delta-2')
    batcher.flush()
    applied.push('complete')
    timer.run()
    expect(applied).toEqual(['delta-1', 'delta-2', 'complete'])
  })

  it('单个事件处理失败不影响同批其余事件', () => {
    const applied: number[] = []
    const timer = manualSchedule()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const batcher = createAgentStreamEventBatcher<number>((event) => {
      if (event === 2) throw new Error('bad event')
      applied.push(event)
    }, timer.schedule)
    ;[1, 2, 3].forEach((event) => batcher.push(event))
    timer.run()
    expect(applied).toEqual([1, 3])
    expect(error).toHaveBeenCalledOnce()
  })

  it('一批流式 token 写入后会话正文完整', () => {
    useAgentStore.getState().startStreamingMessage('m-batch')
    const timer = manualSchedule()
    const batcher = createAgentStreamEventBatcher<
      Parameters<typeof applyAgentStreamEventToStore>[0]
    >((event) => applyAgentStreamEventToStore(event), timer.schedule)
    batcher.push({
      type: 'stream_event',
      event: { type: 'content_block_start', content_block: { type: 'text', text: '' } },
    })
    for (const text of ['你', '好', '，', '世界']) {
      batcher.push({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
      })
    }
    timer.run()
    const messages = useAgentStore.getState().messages
    expect(messages[messages.length - 1]?.content).toEqual([{ type: 'text', text: '你好，世界' }])
  })
})
