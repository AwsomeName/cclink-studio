import {
  buildAgentSendPayload,
  buildConversationContinuity,
} from '../features/agent-conversations/payload'
import {
  applyAgentStreamEventToStore,
  applyAgentErrorToStore,
  applyAgentRunStatusToStore,
} from '../bootstrap/use-agent-stream-events'
import { createConversationRunController } from '../features/agent-conversations/conversation-run-controller'
import { scopeLegacyConversationId } from '../utils/conversation-workspace'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  AGENT_CONVERSATION_STREAMING_SAVE_MS,
  buildAgentConversationWorkspaceSnapshot,
  conversationSaveBucketKey,
  flushAgentConversationWorkspaceState,
  readWorkspaceForSwitch,
  resetAgentConversationSaveThrottleForTests,
  resetAgentWorkspaceActiveConversationMemoryForTests,
  retryFailedConversationSaves,
  useAgentStore,
  useConversationSaveStatusStore,
} from './agent-store'
import type { ContentBlock } from '../types'
import { localWorkspaceRef } from '../../../shared/workspace-ref'
import { createAgentConversationState } from '../features/agent-conversations/conversation-state'
import { isInitialSeedConversation } from '../features/agent-conversations/conversation-workspace-state'
import { utf8ByteLength } from '../features/agent-conversations/conversation-save-batches'
import { useSettingsStore } from './settings-store'
import {
  beginWorkspaceStateRestore,
  endWorkspaceStateRestore,
  flushPendingWorkspaceStateWrites,
  setConversationSaveBatchLimitsForTests,
  setWorkspaceStateOwnerKey,
} from '../utils/workspace-state'

beforeEach(() => {
  resetAgentWorkspaceActiveConversationMemoryForTests()
  resetAgentConversationSaveThrottleForTests()
  // 重置 store 到初始状态
  const initial = useAgentStore.getInitialState()
  useAgentStore.setState(initial, true)
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
})

afterEach(() => {
  setConversationSaveBatchLimitsForTests(undefined)
  setWorkspaceStateOwnerKey(null)
  vi.unstubAllGlobals()
})

describe('useAgentStore', () => {
  it('只保存标注时保留编辑期间更新的本地标题，仍可明确改名', () => {
    const { activeConversationId: id, renameConversation } = useAgentStore.getState()
    const current = () => useAgentStore.getState().conversations[id]
    renameConversation(id, '新自动标题')
    renameConversation(id, '', '标注')
    expect(current()).toMatchObject({ title: '新自动标题', annotation: '标注' })
    renameConversation(id, '手动改名', '')
    expect(current()).toMatchObject({ title: '手动改名', annotation: '' })
  })

  describe('addUserMessage', () => {
    it('添加一条用户消息', () => {
      const before = useAgentStore.getState().messages.length
      useAgentStore.getState().addUserMessage('你好')

      const msgs = useAgentStore.getState().messages
      expect(msgs.length).toBe(before + 1)
      const last = msgs[msgs.length - 1]
      expect(last.role).toBe('user')
      expect(last.rawText).toBe('你好')
    })
  })

  describe('addSystemMessage', () => {
    it('完整保留长评审及下一轮引用的链接，同时清洗失败消息', async () => {
      const { refreshReview } = await import('../features/agent-conversations/remote-review')
      const store = useAgentStore.getState()
      const id = store.activeConversationId
      const machineId = crypto.randomUUID()
      const reply = '评审内容'.repeat(525) + '\nhttps://example.org/page?section=2#docs\n评审末尾'
      const readSession = async () => ({
        success: true,
        value: {
          session: { id: 'review', machineId },
          turns: [{ id: 'one', state: 'completed', items: [{ kind: 'assistant', text: reply }] }],
        },
      })
      vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
      store.updateHandoff(id, {
        remoteReview: {
          name: 'Mac',
          machineId,
          sessionId: 'review',
          turnId: 'one',
          digest: '0'.repeat(64),
        },
      })
      await refreshReview(id)
      const chat = useAgentStore.getState().conversations[id]
      const review = chat.messages.at(-1)!
      const context = buildAgentSendPayload('继续', chat).reviewContext
      expect(review.rawText.endsWith('评审末尾')).toBe(true)
      expect(context?.endsWith('评审末尾')).toBe(true)
      expect.soft(review.rawText).toContain(reply)
      expect.soft(review.content).toEqual([{ type: 'text', text: review.rawText }])
      expect.soft(context).toBe(review.rawText)

      store.addSystemMessage(
        "发送失败: Error invoking remote method 'agent:sendMessage': Error: Bearer MOCK_PARAMETER",
        id,
      )
      expect(useAgentStore.getState().conversations[id].messages.at(-1)?.rawText).toBe(
        '发送失败: Bearer [REDACTED]',
      )
    })

    it('添加一条系统消息', () => {
      useAgentStore.getState().addSystemMessage('连接错误')

      const msgs = useAgentStore.getState().messages
      const last = msgs[msgs.length - 1]
      expect(last.role).toBe('system')
      expect(last.rawText).toBe('连接错误')
    })
  })

  describe('run lifecycle', () => {
    it.each(['old', null])('R1 retires even an empty session after handoff %s', (previous) => {
      const state = useAgentStore.getState(),
        id = state.activeConversationId
      state.addUserMessage('旧内容', id)
      state.setSessionId(previous, id, 'a'.repeat(64))
      state.submitUserMessage('本轮要求', id, [])
      const runId = state.beginRun(id)
      const event = {
        conversationId: id,
        type: 'system',
        subtype: 'runtime-selected',
        retiredSessionId: previous ?? undefined,
        sessionCompatibilityFingerprint: null,
      }
      applyAgentStreamEventToStore({ ...event, runId: 'older' })
      expect(useAgentStore.getState().conversations[id].sessionId).toBe(previous)
      applyAgentStreamEventToStore({ ...event, runId })
      applyAgentRunStatusToStore({
        conversationId: id,
        runId,
        workspaceKey: null,
        status: 'cancelled',
        startedAt: 1,
        updatedAt: 2,
        completedAt: 2,
      })
      const chat = useAgentStore.getState().conversations[id]
      expect(chat.sessionId).toBeNull()
      expect(JSON.stringify(buildConversationContinuity(chat, 'next'))).toContain('本轮要求')
      expect(chat.messages.some((m) => m.rawText === '旧内容')).toBe(true)
      expect(JSON.stringify(buildConversationContinuity(chat, 'next') ?? {})).not.toContain(
        '旧内容',
      )
    })
    it('R1 does not turn automatic selection into memory revocation', () => {
      const state = useAgentStore.getState(),
        id = state.activeConversationId
      state.addUserMessage('history', id)
      state.setSessionId('old', id)
      const runId = state.beginRun(id)
      applyAgentStreamEventToStore({
        conversationId: id,
        runId,
        type: 'system',
        subtype: 'runtime-selected',
        sessionCompatibilityFingerprint: 'a'.repeat(64),
      })
      expect(
        useAgentStore
          .getState()
          .conversations[id].messages.some((m) => m.id.startsWith('workspace-binding-')),
      ).toBe(false)
    })
    function acceptingController(conversationId: string) {
      return createConversationRunController({
        conversationId,
        agentApi: {
          sendMessage: async () => {
            const chat = useAgentStore.getState().conversations[conversationId]
            return {
              success: true,
              configurationReceipt: {
                conversationId,
                runId: chat.activeRunId,
                configurationRevision: chat.configuration.revision,
                configurationFingerprint: 'a'.repeat(64),
                skills: [],
                runtimeSessionMode: 'new',
              },
            }
          },
        } as never,
      })
    }
    it.each(['rejected', 'pending', 'missing fields', 'unchanged'])(
      'R4 restores idle history without blocking sends or writing unchanged data (%s)',
      async (mode) => {
        const { reconcileAgentRuntimeStatuses } = await import('../utils/workspace-runtime')
        const state = useAgentStore.getState(),
          id = 'agent-1-reload'
        const chat = createAgentConversationState(id)
        chat.updatedAt = 100
        chat.messages.push({
          id: 'old',
          role: 'user',
          rawText: 'BEFORE',
          content: [{ type: 'text', text: 'BEFORE' }],
          timestamp: 1,
        })
        const setSection = vi.fn().mockResolvedValue({ success: true })
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        const getStatus = vi.fn(async () => {
          if (mode === 'pending') await gate
          if (mode === 'rejected') throw Error('offline')
          return mode === 'missing fields' ? {} : { ready: true, connected: false, sessionId: null }
        })
        vi.stubGlobal('window', {
          cclinkStudio: { agent: { getStatus }, workspaceState: { setSection } },
        })
        beginWorkspaceStateRestore()
        try {
          state.hydrateFromWorkspaceState({
            conversations: { [id]: chat },
            conversationOrder: [id],
            activeConversationId: id,
          })
        } finally {
          endWorkspaceStateRestore()
        }
        const current = () => useAgentStore.getState().conversations[id]
        const restored = current()
        const reconciliation = reconcileAgentRuntimeStatuses(null)
        try {
          if (mode !== 'pending') await reconciliation
          expect(getStatus).toHaveBeenCalledOnce()
          expect(restored.loading).toBe(false)
          if (mode === 'unchanged') {
            await flushAgentConversationWorkspaceState()
            expect.soft(current().updatedAt).toBe(chat.updatedAt)
            expect.soft(current()).toBe(restored)
            expect(setSection).not.toHaveBeenCalled()
          }
          expect(current().loading).toBe(false)
          expect((await acceptingController(id).send('DRAFT')).status).toBe('accepted')
          expect(current().queuedMessages).toHaveLength(0)
        } finally {
          release()
          await reconciliation
          await flushAgentConversationWorkspaceState()
        }
      },
    )
    it('R4 isolates unowned history once and reuses the reconciled snapshot', () => {
      const state = useAgentStore.getState(),
        id = state.activeConversationId
      const current = () => useAgentStore.getState().conversations[id]
      state.addUserMessage('BEFORE', id)
      const status = {
        connected: false,
        sessionId: null,
        contextBoundary: {
          runId: 'unknown',
          workspaceKey: null,
          startedAt: 1,
          sessionId: null,
          sessionCompatibilityFingerprint: null,
        },
      }
      state.reconcileRuntimeStatus(status, id)
      state.addUserMessage('AFTER', id)
      const snapshot = current()
      state.reconcileRuntimeStatus(status, id)
      const history = JSON.stringify(buildConversationContinuity(current(), 'next'))
      expect(history).toContain('AFTER')
      expect(history).not.toContain('BEFORE')
      expect(current()).toBe(snapshot)
    })
    it('R4 places each reset before the dispatched queue item exactly once', async () => {
      const state = useAgentStore.getState(),
        id = state.activeConversationId
      const current = () => useAgentStore.getState().conversations[id]
      state.addUserMessage('PREVIOUS', id)
      const controller = acceptingController(id)
      for (const text of ['FIRST', 'SECOND']) {
        state.enqueueMessage(text, id)
        expect((await controller.sendQueued(current().queuedMessages![0])).status).toBe('accepted')
        const runId = current().activeRunId!
        state.setSessionId(null, id, null)
        state.setSessionId(null, id, null)
        expect(
          current().messages.filter((m) => m.id === 'workspace-binding-reset-' + runId),
        ).toHaveLength(1)
        state.finishStreamingMessage(id, runId)
        const history = JSON.stringify(buildConversationContinuity(current(), 'next'))
        expect(history).toContain(text)
        expect(history).not.toContain(text === 'FIRST' ? 'PREVIOUS' : 'FIRST')
      }
    })
    it('R3 enables stop only on a confirmed rollback for this running task', () => {
      const store = useAgentStore.getState(),
        id = store.activeConversationId,
        runId = store.beginRun(id)
      const record = {
        conversationId: id,
        runId,
        workspaceKey: null,
        startedAt: 1,
        updatedAt: 2,
        completedAt: null,
        status: 'running' as const,
      }
      const current = () => useAgentStore.getState().conversations[id]
      store.markRunCancelling(id, runId)
      applyAgentRunStatusToStore(record)
      applyAgentStreamEventToStore({
        conversationId: id,
        runId,
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'late' } },
        session_id: 'fresh',
      })
      expect(current().runStatus).toBe('cancelling')
      applyAgentRunStatusToStore({
        ...record,
        errorCode: 'abort_failed',
        errorMessage: '停止失败，请重试',
      })
      expect(current()).toMatchObject({ runStatus: 'running', loading: true, activeRunId: runId })
      expect(current().messages.filter((m) => m.rawText.includes('停止失败'))).toHaveLength(1)
      store.markRunCancelling(id, runId)
      expect(current().runStatus).toBe('cancelling')
    })
    it('R2 rebuilds the boundary when reload reconciliation has only a cancelled record', () => {
      const state = useAgentStore.getState(),
        id = state.activeConversationId
      state.addUserMessage('PRE-RESET', id)
      const runId = state.beginRun(id)
      const record = {
        conversationId: id,
        runId,
        workspaceKey: null,
        status: 'cancelled' as const,
        startedAt: 1,
        updatedAt: 2,
        completedAt: 2,
        contextReset: true as const,
      }
      applyAgentRunStatusToStore(record)
      const chat = useAgentStore.getState().conversations[id]
      expect(JSON.stringify(buildConversationContinuity(chat, 'retry') ?? {})).not.toContain(
        'PRE-RESET',
      )
    })
    it('R2 preserves a second same-text delegation failure without a matching run receipt', () => {
      const state = useAgentStore.getState(),
        id = state.activeConversationId
      const runId = state.beginRun(id)
      applyAgentRunStatusToStore({
        conversationId: id,
        runId,
        workspaceKey: null,
        status: 'failed',
        startedAt: 1,
        updatedAt: 2,
        completedAt: 2,
        errorMessage: 'disk',
      })
      state.addUserMessage('new delegation', id)
      state.addSystemMessage('会话启动失败：disk', id)
      expect(
        useAgentStore
          .getState()
          .conversations[id].messages.filter((m) => m.rawText.includes('disk')),
      ).toHaveLength(2)
    })
    it.each(['MANAGED_RUNTIME_MISSING', 'AUTH_REQUIRED', 'run_start_failed'])(
      'R2 recovers an unaccepted draft by phase, code %s',
      (errorCode) => {
        const state = useAgentStore.getState(),
          id = state.activeConversationId
        state.submitUserMessage('retry this', id, [])
        const runId = state.beginRun(id)
        applyAgentRunStatusToStore({
          conversationId: id,
          runId,
          workspaceKey: null,
          status: 'failed',
          startedAt: 1,
          updatedAt: 2,
          completedAt: 2,
          errorMessage: 'bad model',
          errorCode,
          startRejected: true,
        })
        const chat = useAgentStore.getState().conversations[id]
        expect(chat.messages.filter((m) => m.rawText.includes('bad model'))).toHaveLength(1)
        expect(chat.input).toBe('retry this')
      },
    )
    it.each(['accepted', 'new draft', 'queued', 'streamed'])(
      'R2 does not restore over %s',
      (mode) => {
        const state = useAgentStore.getState(),
          id = state.activeConversationId
        state.submitUserMessage('old', id, [])
        const runId = state.beginRun(id)
        if (mode === 'new draft') state.setInput('new', id)
        if (mode === 'queued') state.enqueueMessage('old', id)
        if (mode === 'streamed')
          applyAgentStreamEventToStore({
            conversationId: id,
            runId,
            protocol: 'studio-agent-event-v1',
            event: { type: 'text-delta', text: 'partial' },
          } as never)
        applyAgentRunStatusToStore({
          conversationId: id,
          runId,
          workspaceKey: null,
          status: 'failed',
          startedAt: 1,
          updatedAt: 2,
          completedAt: 2,
          errorMessage: 'network http://localhost/mcp?session=MOCK_PARAMETER',
          errorCode: 'AUTH_REQUIRED',
          ...(mode === 'accepted' ? {} : { startRejected: true }),
        })
        const chat = useAgentStore.getState().conversations[id]
        expect(chat.input).toBe(mode === 'new draft' ? 'new' : '')
        expect(JSON.stringify(chat.messages)).not.toContain('MOCK_PARAMETER')
      },
    )
    it.each([
      'early-file',
      'preflight',
      'no-key',
      'cancelled',
      'stream',
      'stream-file',
      'stream-image',
    ])('settles %s with one failure channel and a single draft owner', async (mode) => {
      const state = useAgentStore.getState()
      const id = state.activeConversationId
      const chat = () => useAgentStore.getState().conversations[id]
      const file = {
        id: 'file:/tmp/a.pdf',
        label: 'a.pdf',
        kind: 'file' as const,
        ref: { type: 'file' as const, path: '/tmp/a.pdf' },
        messageOnly: true as const,
      }
      if (mode.endsWith('file')) {
        vi.stubGlobal('window', {
          cclinkStudio: { fs: { resolveLocalFile: async () => ({ path: file.ref.path }) } },
        })
        state.addMountedResource(file, id)
      }
      if (mode === 'stream-image')
        state.addPendingImages(
          [{ id: 'pic', name: 'pic.png', mediaType: 'image/png', data: 'AQID', size: 3 }],
          id,
        )
      state.setInput('hello', id)
      const reason = mode === 'no-key' ? '请在 Studio 设置中保存 API Key' : '模型无效'
      const controller = createConversationRunController({
        conversationId: id,
        agentApi: {
          saveMessageImages: async () => ({ success: true, assets: [] }),
          sendMessage: async () => {
            const runId = chat().activeRunId!
            const record = {
              conversationId: id,
              runId,
              workspaceKey: null,
              startedAt: 1,
              updatedAt: 2,
              completedAt: 2,
            }
            if (mode.startsWith('stream')) {
              applyAgentStreamEventToStore({
                conversationId: id,
                runId,
                protocol: 'studio-agent-event-v1',
                event: { type: 'text-delta', text: '半截回复' },
              } as never)
              if (mode === 'stream') state.enqueueMessage('next', id)
              applyAgentErrorToStore({ conversationId: id, runId, message: '断开' })
              applyAgentRunStatusToStore({ ...record, status: 'failed', errorMessage: '断开' })
              return {
                success: true,
                configurationReceipt: {
                  conversationId: id,
                  runId,
                  configurationRevision: chat().configuration.revision,
                  configurationFingerprint: 'a'.repeat(64),
                  skills: [],
                  runtimeSessionMode: 'new',
                },
              }
            }
            if (mode !== 'early-file')
              applyAgentRunStatusToStore({
                ...record,
                status: mode === 'cancelled' ? 'cancelled' : 'failed',
                ...(mode === 'preflight' || mode === 'no-key'
                  ? {
                      errorMessage: reason,
                      errorCode: mode === 'no-key' ? 'AUTH_REQUIRED' : 'run_start_failed',
                    }
                  : {}),
              })
            return { success: false, error: reason }
          },
        } as never,
      })
      await controller.send('hello')
      const current = chat()
      expect(current.loading).toBe(false)
      expect(current.runStatus).toBe(mode === 'cancelled' ? 'cancelled' : 'failed')
      const errors = current.messages.filter(
        (m) => m.role === 'system' && m.rawText.includes('失败'),
      )
      expect(errors).toHaveLength(mode === 'cancelled' ? 0 : 1)
      if (mode === 'preflight' || mode === 'no-key')
        expect(errors[0].rawText).toBe('发送失败: ' + reason)
      if (mode.startsWith('stream'))
        expect(current.messages.some((m) => m.rawText.includes('半截回复'))).toBe(true)
      if (mode === 'stream') expect(current.messageQueuePauseReason).toContain('上一轮已失败')
      else expect(current.queuedMessages ?? []).toHaveLength(0)
      if (mode.endsWith('file')) expect(current.mountedResources).toEqual([file])
      if (mode === 'stream-image') expect(current.pendingImages).toHaveLength(1)
      expect(current.input).toBe(mode === 'stream' || mode === 'cancelled' ? '' : 'hello')
    })
    it.each(['run', 'event'])('preserves the OpenCode failure in the %s channel', (channel) => {
      const state = useAgentStore.getState()
      const id = state.activeConversationId
      const runId = state.beginRun(id)
      state.applyRunRuntimeBinding({ kind: 'acp', implementationId: 'opencode' }, id, runId)
      const message =
        'Go 已达订阅限额（滚动、每周），预计本地时间 2099/2/1 08:01:00 恢复，未改用其他连接'
      if (channel === 'event')
        applyAgentErrorToStore({ conversationId: id, runId, message, code: 'runtime_error' })
      applyAgentRunStatusToStore({
        conversationId: id,
        runId,
        workspaceKey: null,
        status: 'failed',
        startedAt: 1,
        updatedAt: 2,
        completedAt: 2,
        errorMessage: message,
      })
      const messages = useAgentStore.getState().conversations[id].messages
      expect(
        messages.filter((m) => m.role === 'system' && m.rawText.includes(message)),
      ).toHaveLength(1)
    })
    it.each(['codex', 'claude-code', 'claude-local', 'agy', 'opencode'])(
      'pauses queued messages on %s stream failure',
      (kind) => {
        const state = useAgentStore.getState()
        const id = state.activeConversationId
        const runId = state.beginRun(id)
        state.applyRunRuntimeBinding(
          (kind === 'agy' || kind === 'opencode'
            ? { kind: 'acp', implementationId: kind }
            : { kind }) as never,
          id,
          runId,
        )
        state.enqueueMessage('next', id)
        applyAgentErrorToStore({ conversationId: id, runId, message: '断开' })
        expect(useAgentStore.getState().conversations[id].messageQueuePauseReason).toContain(
          '上一轮已失败',
        )
      },
    )
    it.each([null, 'claude-session'])(
      '恢复 Codex 会话时忽略临时 Claude 状态（%s）',
      (sessionId) => {
        const conversationId = useAgentStore.getState().activeConversationId
        useAgentStore
          .getState()
          .setSessionId('persisted-codex-session', conversationId, 'a'.repeat(64))

        useAgentStore.getState().reconcileRuntimeStatus(
          {
            connected: false,
            ready: true,
            sessionId,
            runtimeBinding: { kind: 'claude-code' },
            sessionCompatibilityFingerprint: 'b'.repeat(64),
          },
          conversationId,
        )

        expect(useAgentStore.getState().conversations[conversationId]).toMatchObject({
          runtimeBinding: { kind: 'codex' },
          sessionId: 'persisted-codex-session',
          sessionCompatibilityFingerprint: 'a'.repeat(64),
        })
      },
    )

    it('同一 Codex 后端指纹变更时仍然使旧会话失效', () => {
      const conversationId = useAgentStore.getState().activeConversationId
      useAgentStore
        .getState()
        .setSessionId('persisted-codex-session', conversationId, 'a'.repeat(64))

      useAgentStore.getState().reconcileRuntimeStatus(
        {
          connected: false,
          ready: true,
          sessionId: null,
          runtimeBinding: { kind: 'codex' },
          sessionCompatibilityFingerprint: 'b'.repeat(64),
        },
        conversationId,
      )

      expect(useAgentStore.getState().conversations[conversationId]).toMatchObject({
        sessionId: null,
        sessionCompatibilityFingerprint: 'b'.repeat(64),
      })
    })

    it.each([true, false])('压缩时丢失 Runtime（ready=%s）可以重新发送', (ready) => {
      const state = useAgentStore.getState()
      const id = state.activeConversationId
      const runId = state.beginContextCompaction(id)
      state.reconcileRuntimeStatus(
        { connected: true, busy: true, ready: true, runId, sessionId: null },
        id,
      )
      expect(useAgentStore.getState().contextCompaction.status).toBe('compacting')
      state.reconcileRuntimeStatus({ connected: false, busy: false, ready, sessionId: null }, id)
      expect(useAgentStore.getState().conversations[id]).toMatchObject({
        activeRunId: null,
        runStatus: 'interrupted',
        contextCompaction: { status: 'failed' },
      })
      state.beginRun(id)
      expect(useAgentStore.getState().contextCompaction.status).toBe('idle')
    })

    it.each(['succeeded', 'failed', 'cancelled'] as const)(
      '压缩仅收到 %s 回执也能退出压缩态',
      (status) => {
        const state = useAgentStore.getState()
        const id = state.activeConversationId
        const runId = state.beginContextCompaction(id)
        state.applyRuntimeRunStatus({
          conversationId: id,
          workspaceKey: null,
          runId,
          startedAt: 1,
          updatedAt: 2,
          completedAt: 2,
          status,
        })
        expect(useAgentStore.getState().contextCompaction.status).toBe(
          status === 'succeeded' ? 'completed' : status === 'cancelled' ? 'idle' : 'failed',
        )
      },
    )

    it('清洗压缩错误并结束加载，忽略旧用量快照', () => {
      const state = useAgentStore.getState()
      const id = state.activeConversationId
      const run = state.beginContextCompaction(id)
      state.setLoading(true, id)
      const error = "Error invoking remote method 'agent:compactConversation': Error: 压缩出错"
      state.setContextCompaction({ status: 'failed', error }, id)
      expect(useAgentStore.getState().contextCompaction.error).toBe('压缩出错')
      state.finishContextCompaction(false, id, run, error)
      state.setContextUsage({ capturedAt: 20 } as never, id)
      state.setContextUsage({ capturedAt: 10 } as never, id)
      expect(useAgentStore.getState().conversations[id]).toMatchObject({
        loading: false,
        backendState: 'error',
        contextUsage: { capturedAt: 20 },
        contextCompaction: { status: 'failed', error: '压缩出错' },
      })
    })
    it('发送后立即进入启动中，不等待首个流事件', () => {
      useAgentStore.getState().addUserMessage('开始执行')
      useAgentStore.getState().beginRun()

      expect(useAgentStore.getState().loading).toBe(true)
      expect(useAgentStore.getState().backendState).toBe('connecting')
      expect(useAgentStore.getState().conversations['agent-default'].runStatus).toBe('starting')
      expect(useAgentStore.getState().conversations['agent-default'].activeRunId).toMatch(/^run-/)
    })

    it('只接受与当前配置版本和 Skill 引用一致的运行回执', () => {
      const conversationId = useAgentStore.getState().activeConversationId
      useAgentStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          [conversationId]: {
            ...state.conversations[conversationId],
            mountedSkills: [{ skillId: 'grill-me', version: 1 }],
          },
        },
      }))
      const conversation = useAgentStore.getState().conversations[conversationId]
      const receipt = {
        conversationId,
        runId: 'run-1',
        configurationRevision: conversation.configuration.revision,
        configurationFingerprint: 'a'.repeat(64),
        runtimeSessionMode: 'new' as const,
        skills: [
          {
            ref: { skillId: 'grill-me', version: 1 },
            contentHash: 'b'.repeat(64),
          },
        ],
      }

      expect(useAgentStore.getState().setRunConfigurationReceipt(receipt)).toBe(true)
      expect(
        useAgentStore
          .getState()
          .setRunConfigurationReceipt({ ...receipt, configurationRevision: 2 }),
      ).toBe(false)
      expect(useAgentStore.getState().setRunConfigurationReceipt({ ...receipt, skills: [] })).toBe(
        false,
      )
    })

    it('切回项目时以主进程 busy 状态修正会话运行态', () => {
      useAgentStore.getState().beginRun()
      useAgentStore.getState().reconcileRuntimeStatus({
        connected: true,
        busy: true,
        ready: true,
        sessionId: 'session-1',
      })

      expect(useAgentStore.getState().loading).toBe(true)
      expect(useAgentStore.getState().backendState).toBe('streaming')
      expect(useAgentStore.getState().sessionId).toBe('session-1')
    })
  })

  describe('startStreamingMessage', () => {
    it('创建流式消息并设置状态', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')

      expect(useAgentStore.getState().streamingMessageId).toBe('msg-1')
      expect(useAgentStore.getState().loading).toBe(true)
      expect(useAgentStore.getState().backendState).toBe('streaming')

      const msgs = useAgentStore.getState().messages
      const last = msgs[msgs.length - 1]
      expect(last.id).toBe('msg-1')
      expect(last.role).toBe('assistant')
      expect(last.isStreaming).toBe(true)
      expect(last.content).toEqual([])
    })
  })

  describe('appendStreamDelta', () => {
    it('无 streamingMessageId 时为 no-op', () => {
      const before = useAgentStore.getState().messages
      useAgentStore.getState().appendStreamDelta('text')
      expect(useAgentStore.getState().messages).toBe(before)
    })

    it('追加 text delta 到空内容 → 创建新 text block', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      useAgentStore.getState().appendStreamDelta('Hello')

      const msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      expect(msg.content).toHaveLength(1)
      expect(msg.content[0]).toEqual({ type: 'text', text: 'Hello' })
      expect(msg.rawText).toBe('Hello')
    })

    it('追加 text delta 到已有 text block → 拼接', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      useAgentStore.getState().appendStreamDelta('Hello')
      useAgentStore.getState().appendStreamDelta(' World')

      const msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      expect(msg.content).toHaveLength(1)
      expect(msg.content[0]).toEqual({ type: 'text', text: 'Hello World' })
      expect(msg.rawText).toBe('Hello World')
    })

    it('追加 thinking delta 到已有 thinking block → 拼接', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      // 先添加一个 thinking block
      const thinkingBlock: ContentBlock = { type: 'thinking', thinking: '' }
      useAgentStore.getState().appendContentBlock(thinkingBlock)
      // 追加 delta
      useAgentStore.getState().appendStreamDelta('hmm...')
      useAgentStore.getState().appendStreamDelta(' let me think')

      const msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      const block = msg.content[msg.content.length - 1]
      expect(block.type).toBe('thinking')
      if (block.type === 'thinking') {
        expect(block.thinking).toBe('hmm... let me think')
      }
    })

    it('tool_use delta 只累积 JSON，块结束时解析一次', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      // 添加一个 tool_use block
      const toolBlock: ContentBlock = {
        type: 'tool_use',
        id: 't1',
        name: 'browser_click',
        input: {},
      }
      useAgentStore.getState().appendContentBlock(toolBlock)

      // 累积部分 JSON
      useAgentStore.getState().appendStreamDelta('{"sel')
      let msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      let block = msg.content[msg.content.length - 1]
      expect(block.type).toBe('tool_use')
      if (block.type === 'tool_use') {
        expect(block._rawInputJson).toBe('{"sel')
        // JSON 尚未完整，input 保持空
        expect(block.input).toEqual({})
      }
      // rawText 不应包含 tool_use delta
      expect(msg.rawText).toBe('')

      // 补全 JSON：增量阶段不解析（逐增量整段解析是平方级，大文件写入会卡死界面）
      useAgentStore.getState().appendStreamDelta('ector":".btn"}')
      msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      block = msg.content[msg.content.length - 1]
      if (block.type === 'tool_use') expect(block.input).toEqual({})

      // content_block_stop
      useAgentStore.getState().settleStreamingToolInput()
      msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      block = msg.content[msg.content.length - 1]
      if (block.type === 'tool_use') {
        expect(block.input).toEqual({ selector: '.btn' })
        expect(block._rawInputJson).toBe('{"selector":".btn"}')
      }
    })

    it('没有 content_block_stop 时，消息结束也会解析工具输入', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      useAgentStore
        .getState()
        .appendContentBlock({ type: 'tool_use', id: 't1', name: 'Write', input: {} })
      useAgentStore.getState().appendStreamDelta('{"file_path":"/a"}')
      useAgentStore.getState().stopStreamingMessage()
      const block = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!.content[0]
      expect(block.type === 'tool_use' && block.input).toEqual({ file_path: '/a' })
    })

    it('1MB 工具输入流式累积保持线性', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      useAgentStore
        .getState()
        .appendContentBlock({ type: 'tool_use', id: 't1', name: 'Write', input: {} })
      const json = JSON.stringify({ file_path: '/a', content: 'x'.repeat(1_000_000) })
      const started = performance.now()
      for (let i = 0; i < json.length; i += 40) {
        useAgentStore.getState().appendStreamDelta(json.slice(i, i + 40))
      }
      useAgentStore.getState().settleStreamingToolInput()
      // 旧实现约 25 秒；线性实现在慢机器上也远低于这个上限
      expect(performance.now() - started).toBeLessThan(5_000)
      const block = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!.content[0]
      expect(block.type === 'tool_use' && (block.input as { file_path?: string }).file_path).toBe(
        '/a',
      )
    })

    it('tool_use 后的 text delta → 继续累积到 tool_use（JSON 解析失败则暂存）', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      // 添加 tool_use block
      useAgentStore.getState().appendContentBlock({
        type: 'tool_use',
        id: 't1',
        name: 'browser_click',
        input: { selector: '.btn' },
      })
      // 后续非 JSON delta — 会作为 tool_use 的 _rawInputJson 暂存
      useAgentStore.getState().appendStreamDelta('not-json')

      const msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      expect(msg.content).toHaveLength(1)
      const block = msg.content[0]
      expect(block.type).toBe('tool_use')
      if (block.type === 'tool_use') {
        expect(block._rawInputJson).toBe('not-json')
      }
      // tool_use delta 不写入 rawText
      expect(msg.rawText).toBe('')
    })

    it('内容为空（刚 startStreamingMessage）时的 text delta → 创建新 text block', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      // 内容为 []，lastBlock 是 undefined → 走 else 分支创建新 text block
      useAgentStore.getState().appendStreamDelta('Hello')

      const msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      expect(msg.content).toHaveLength(1)
      expect(msg.content[0]).toEqual({ type: 'text', text: 'Hello' })
      expect(msg.rawText).toBe('Hello')
    })
  })

  describe('appendContentBlock', () => {
    it('追加新内容块到流式消息', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      const block: ContentBlock = {
        type: 'tool_use',
        id: 't1',
        name: 'browser_navigate',
        input: { url: 'https://example.com' },
      }
      useAgentStore.getState().appendContentBlock(block)

      const msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      expect(msg.content).toHaveLength(1)
      expect(msg.content[0]).toEqual(block)
    })
  })

  describe('finishStreamingMessage', () => {
    it('标记流式结束并恢复状态', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      useAgentStore.getState().appendStreamDelta('Hello')

      useAgentStore.getState().finishStreamingMessage()

      expect(useAgentStore.getState().streamingMessageId).toBeNull()
      expect(useAgentStore.getState().loading).toBe(false)
      expect(useAgentStore.getState().backendState).toBe('connected')
      expect(useAgentStore.getState().conversations['agent-default'].runStatus).toBe('completed')

      const msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      expect(msg.isStreaming).toBeFalsy()
    })
  })

  describe('cancelStreaming', () => {
    it('取消流式并恢复状态', () => {
      useAgentStore.getState().startStreamingMessage('msg-1')
      useAgentStore.getState().appendStreamDelta('部分内容')

      useAgentStore.getState().cancelStreaming()

      expect(useAgentStore.getState().streamingMessageId).toBeNull()
      expect(useAgentStore.getState().loading).toBe(false)

      // 保留已接收的部分内容
      const msg = useAgentStore.getState().messages.find((m) => m.id === 'msg-1')!
      expect(msg.isStreaming).toBeFalsy()
      expect(msg.rawText).toBe('部分内容')
    })
  })

  describe('clearMessages', () => {
    it('重置为欢迎消息', async () => {
      useAgentStore.getState().addUserMessage('test')
      useAgentStore.getState().setSessionId('sess-1')
      useAgentStore.getState().setLastCost(0.5)
      const id = useAgentStore.getState().activeConversationId
      useAgentStore.getState().renameConversation(id, '工作记录', '保留标注')
      useAgentStore.getState().setInput('未发送草稿', id)

      await useAgentStore.getState().clearMessages()

      const state = useAgentStore.getState()
      expect(state.messages).toHaveLength(1)
      expect(state.messages[0].id).toBe('welcome')
      expect(state.sessionId).toBeNull()
      expect(state.lastCost).toBeNull()
      expect(state.conversations[id]).toMatchObject({
        title: '工作记录',
        annotation: '保留标注',
        input: '未发送草稿',
      })
    })
  })

  describe('多会话', () => {
    it('新建会话并切换时保留各自消息', () => {
      useAgentStore.getState().addUserMessage('默认会话')
      const firstId = useAgentStore.getState().activeConversationId
      const secondId = useAgentStore.getState().createConversation()

      expect(useAgentStore.getState().activeConversationId).toBe(secondId)
      useAgentStore.getState().addUserMessage('第二个会话')

      useAgentStore.getState().switchConversation(firstId)
      expect(useAgentStore.getState().messages.at(-1)?.rawText).toBe('默认会话')

      useAgentStore.getState().switchConversation(secondId)
      expect(useAgentStore.getState().messages.at(-1)?.rawText).toBe('第二个会话')
    })

    it('重复切换到当前会话时不广播新状态', () => {
      const activeConversationId = useAgentStore.getState().activeConversationId
      let notificationCount = 0
      const unsubscribe = useAgentStore.subscribe(() => {
        notificationCount += 1
      })

      useAgentStore.getState().switchConversation(activeConversationId)

      unsubscribe()
      expect(notificationCount).toBe(0)
    })

    it('新建激活会话时镜像状态指向新会话而不是旧消息', () => {
      useAgentStore.getState().addUserMessage('旧会话内容')
      const id = useAgentStore.getState().createConversation()
      const state = useAgentStore.getState()

      expect(state.activeConversationId).toBe(id)
      expect(state.messages).toBe(state.conversations[id].messages)
      expect(state.messages).toHaveLength(1)
      expect(state.messages[0].id).toBe('welcome')
      expect(state.messages.some((message) => message.rawText === '旧会话内容')).toBe(false)
    })

    it('重命名活跃会话时同步标题和右侧镜像状态', () => {
      const id = useAgentStore.getState().createConversation()

      useAgentStore.getState().renameConversation(id, '知乎登录排查')

      const state = useAgentStore.getState()
      expect(state.conversations[id].title).toBe('知乎登录排查')
      expect(state.activeConversationId).toBe(id)
      expect(state.messages).toBe(state.conversations[id].messages)
    })

    it('新建工作会话时记录 workbench-tab surface 和本地 runtime', () => {
      const id = useAgentStore.getState().createConversation({
        surface: 'workbench-tab',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
        },
      })

      const conversation = useAgentStore.getState().conversations[id]
      expect(conversation.surface).toBe('workbench-tab')
      expect(conversation.runtime).toEqual({
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
      })
    })

    it('新建工作会话可不抢占右侧即时助手活跃会话', () => {
      const activeAssistantId = useAgentStore.getState().activeConversationId
      const id = useAgentStore.getState().createConversation({
        surface: 'workbench-tab',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
        },
        activate: false,
      })

      const state = useAgentStore.getState()
      expect(state.conversations[id].surface).toBe('workbench-tab')
      expect(state.activeConversationId).toBe(activeAssistantId)
      expect(state.messages).toBe(state.conversations[activeAssistantId].messages)
    })

    it('可将即时助手会话标记为工作会话并绑定工作空间 runtime', () => {
      const id = useAgentStore.getState().createConversation()

      useAgentStore.getState().markAsWorkConversation(id, {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: {
          kind: 'local',
          path: '/Users/apple/Desktop/CCLink Studio',
        },
      })

      const conversation = useAgentStore.getState().conversations[id]
      expect(conversation.surface).toBe('workbench-tab')
      expect(conversation.runtime).toEqual({
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: {
          kind: 'local',
          path: '/Users/apple/Desktop/CCLink Studio',
        },
      })
    })

    it('将当前即时助手转为工作会话后自动新建即时助手承接右侧面板', () => {
      const id = useAgentStore.getState().activeConversationId

      useAgentStore.getState().markAsWorkConversation(id, {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
      })

      const state = useAgentStore.getState()
      expect(state.conversations[id].surface).toBe('workbench-tab')
      expect(state.activeConversationId).not.toBe(id)
      expect(state.conversations[state.activeConversationId].surface).toBe('assistant-panel')
      expect(state.messages).toBe(state.conversations[state.activeConversationId].messages)
    })

    it('流式事件可以写入非活跃会话', () => {
      const firstId = useAgentStore.getState().activeConversationId
      const secondId = useAgentStore.getState().createConversation()
      useAgentStore.getState().switchConversation(firstId)

      useAgentStore.getState().startStreamingMessage('msg-second', secondId)
      useAgentStore.getState().appendStreamDelta('后台回复', secondId)

      expect(useAgentStore.getState().activeConversationId).toBe(firstId)
      expect(useAgentStore.getState().messages.find((m) => m.id === 'msg-second')).toBeUndefined()
      expect(useAgentStore.getState().conversations[secondId].messages.at(-1)?.rawText).toBe(
        '后台回复',
      )
    })

    it('关闭当前会话后切到剩余会话', () => {
      const firstId = useAgentStore.getState().activeConversationId
      const secondId = useAgentStore.getState().createConversation()

      useAgentStore.getState().closeConversation(secondId)

      expect(useAgentStore.getState().activeConversationId).toBe(firstId)
      expect(useAgentStore.getState().conversations[secondId]).toBeUndefined()
    })

    it('归档会话时保留消息并切到其他未归档会话', async () => {
      const firstId = useAgentStore.getState().activeConversationId
      const secondId = useAgentStore.getState().createConversation()
      useAgentStore.getState().addUserMessage('需要长期保存的工作现场', secondId)

      await useAgentStore.getState().archiveConversation(secondId)

      const state = useAgentStore.getState()
      expect(state.activeConversationId).toBe(firstId)
      expect(state.conversations[secondId].archivedAt).toEqual(expect.any(Number))
      expect(state.conversations[secondId].messages.at(-1)?.rawText).toBe('需要长期保存的工作现场')
    })

    it('归档最后一个可见会话时创建新的即时会话兜底', async () => {
      const onlyId = useAgentStore.getState().activeConversationId

      await useAgentStore.getState().archiveConversation(onlyId)

      const state = useAgentStore.getState()
      expect(state.conversations[onlyId].archivedAt).toEqual(expect.any(Number))
      expect(state.activeConversationId).not.toBe(onlyId)
      expect(state.conversations[state.activeConversationId].archivedAt).toBeNull()
      expect(state.conversations[state.activeConversationId].surface).toBe('assistant-panel')
    })

    it('归档项目最后一个会话时不会切到其他项目', async () => {
      const projectA = useAgentStore.getState().createConversation({
        activate: false,
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: localWorkspaceRef('/workspace/a'),
        },
      })
      const projectB = useAgentStore.getState().createConversation({
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: localWorkspaceRef('/workspace/b'),
        },
      })

      const desk = useAgentStore.getState().createConversation({
        id: 'owner-desk-b',
        activate: false,
        runtime: useAgentStore.getState().conversations[projectB].runtime,
      })
      await useAgentStore.getState().archiveConversation(projectB)

      const state = useAgentStore.getState()
      const fallback = state.conversations[state.activeConversationId]
      expect(state.activeConversationId).not.toBe(projectA)
      expect(state.activeConversationId).not.toBe(desk)
      expect(fallback.runtime.workspaceRef).toEqual(localWorkspaceRef('/workspace/b'))
      expect(fallback.archivedAt).toBeNull()
    })

    it('恢复已归档会话后切为活跃会话', async () => {
      const archivedId = useAgentStore.getState().createConversation()
      await useAgentStore.getState().archiveConversation(archivedId)

      await useAgentStore.getState().restoreArchivedConversation(archivedId)

      const state = useAgentStore.getState()
      expect(state.activeConversationId).toBe(archivedId)
      expect(state.conversations[archivedId].archivedAt).toBeNull()
    })

    it('删除会话时才真正移除历史数据', async () => {
      const id = useAgentStore.getState().createConversation()
      useAgentStore.getState().addUserMessage('删除目标', id)

      await useAgentStore.getState().deleteConversation(id)

      expect(useAgentStore.getState().conversations[id]).toBeUndefined()
      expect(useAgentStore.getState().conversationOrder).not.toContain(id)
    })

    it('删除已归档历史会话时不切走当前活跃会话', async () => {
      const activeId = useAgentStore.getState().activeConversationId
      const archivedId = useAgentStore.getState().createConversation({ activate: false })
      await useAgentStore.getState().archiveConversation(archivedId)

      await useAgentStore.getState().deleteConversation(archivedId)

      expect(useAgentStore.getState().activeConversationId).toBe(activeId)
      expect(useAgentStore.getState().conversations[archivedId]).toBeUndefined()
    })

    it('删除写盘失败后恢复会话，并把失败传回列表', async () => {
      const id = useAgentStore.getState().createConversation({ activate: false })
      await useAgentStore.getState().archiveConversation(id)
      const conversation = useAgentStore.getState().conversations[id]
      const activeId = useAgentStore.getState().activeConversationId
      const setSection = vi.fn().mockResolvedValue({ success: false, error: '磁盘已满' })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      await expect(useAgentStore.getState().deleteConversation(id)).rejects.toThrow('磁盘已满')
      await flushPendingWorkspaceStateWrites()
      expect(useAgentStore.getState().conversations[id]).toEqual(conversation)
      expect(useAgentStore.getState().conversationOrder.filter((item) => item === id)).toHaveLength(
        1,
      )
      expect(useAgentStore.getState().activeConversationId).toBe(activeId)
    })

    it.each(['运行中', '待确认'])('操作入口拒绝归档和删除%s的会话', async (reason) => {
      const agent = useAgentStore.getState()
      const id = agent.activeConversationId
      if (reason === '运行中') agent.beginRun(id)
      else
        agent.addPendingConfirmation({
          id: 'confirm',
          conversationId: id,
          toolName: 'edit',
          summary: [],
          riskLevel: 'write',
        })
      await expect(agent.archiveConversation(id)).rejects.toThrow(reason)
      await expect(agent.deleteConversation(id)).rejects.toThrow(reason)
      expect(useAgentStore.getState().conversations[id].archivedAt).toBeNull()
    })

    it.each(['delete', 'archive'] as const)(
      '%s 写入失败时保留唯一会话、选中项和草稿',
      async (action) => {
        const agent = useAgentStore.getState()
        const id = agent.activeConversationId
        agent.setInput('未发送草稿', id)
        const setSection = vi.fn().mockResolvedValue({ success: false, error: '磁盘已满' })
        vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
        await expect(
          action === 'delete' ? agent.deleteConversation(id) : agent.archiveConversation(id),
        ).rejects.toThrow('磁盘已满')
        expect(useAgentStore.getState()).toMatchObject({
          conversationOrder: [id],
          activeConversationId: id,
          input: '未发送草稿',
          conversations: { [id]: { archivedAt: null, input: '未发送草稿' } },
        })
      },
    )

    it('删除写盘期间新增图片会撤销删除，并在报错前恢复磁盘会话', async () => {
      const agent = useAgentStore.getState()
      const id = agent.createConversation()
      agent.addUserMessage('原始记录', id)
      let finish!: (value: { success: boolean }) => void
      const setSection = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve
            }),
        )
        .mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      const deleting = agent.deleteConversation(id)
      const image = {
        id: 'draft-image',
        name: 'draft.png',
        mediaType: 'image/png' as const,
        data: 'AA==',
        size: 1,
      }
      agent.addPendingImages([image], id)
      finish({ success: true })
      await expect(deleting).rejects.toThrow('会话内容已更新')
      expect(useAgentStore.getState().conversations[id].pendingImages).toEqual([image])
      expect(
        setSection.mock.calls.at(-1)?.[2].conversations[id].messages.at(-1).content[0].text,
      ).toBe('原始记录')
    })

    it('删除失败不覆盖等待写盘期间切换的会话或新草稿', async () => {
      const agent = useAgentStore.getState()
      const first = agent.activeConversationId
      const second = agent.createConversation({ input: '原草稿' })
      let finish!: (result: { success: boolean; error?: string }) => void
      const setSection = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve
            }),
        )
        .mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      const deleting = agent.deleteConversation(second)
      agent.switchConversation(first)
      agent.setInput('另一会话的新草稿', first)
      finish({ success: false, error: '磁盘已满' })
      await expect(deleting).rejects.toThrow('磁盘已满')
      await flushPendingWorkspaceStateWrites()
      expect(useAgentStore.getState()).toMatchObject({
        activeConversationId: first,
        input: '另一会话的新草稿',
        conversations: { [second]: { input: '原草稿' } },
      })
    })

    it('恢复写入失败时保留原归档时间及当前会话', async () => {
      const agent = useAgentStore.getState()
      const id = agent.createConversation()
      await agent.archiveConversation(id)
      const before = useAgentStore.getState()
      const setSection = vi.fn().mockResolvedValue({ success: false, error: '磁盘已满' })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      await expect(agent.restoreArchivedConversation(id)).rejects.toThrow('磁盘已满')
      expect(useAgentStore.getState().conversations[id]).toBe(before.conversations[id])
      expect(useAgentStore.getState().activeConversationId).toBe(before.activeConversationId)
    })

    it('恢复期间拒绝删除，避免持久化跳过却报告删除成功', async () => {
      const id = useAgentStore.getState().createConversation({ activate: false })
      beginWorkspaceStateRestore()
      try {
        await expect(useAgentStore.getState().deleteConversation(id)).rejects.toThrow('正在恢复')
        expect(useAgentStore.getState().conversations[id]).toBeDefined()
      } finally {
        endWorkspaceStateRestore()
      }
    })

    it('挂载资源时按会话去重并支持移除', () => {
      const id = useAgentStore.getState().createConversation()

      useAgentStore.getState().addMountedResource(
        {
          id: 'file:/Users/apple/project/README.md',
          kind: 'file',
          label: 'README.md',
          detail: '/Users/apple/project/README.md',
          ref: { type: 'file', path: '/Users/apple/project/README.md' },
        },
        id,
      )
      useAgentStore.getState().addMountedResource(
        {
          id: 'file:/Users/apple/project/README.md',
          kind: 'file',
          label: 'README.md',
          detail: '更新后的路径说明',
          ref: { type: 'file', path: '/Users/apple/project/README.md' },
        },
        id,
      )

      expect(useAgentStore.getState().conversations[id].mountedResources).toEqual([
        {
          id: 'file:/Users/apple/project/README.md',
          kind: 'file',
          label: 'README.md',
          detail: '更新后的路径说明',
          ref: { type: 'file', path: '/Users/apple/project/README.md' },
        },
      ])

      useAgentStore.getState().removeMountedResource('file:/Users/apple/project/README.md', id)
      expect(useAgentStore.getState().conversations[id].mountedResources).toEqual([])
    })

    it('发送后只清除临时文件选区，保留普通资源', () => {
      const id = useAgentStore.getState().createConversation()
      const file = {
        id: 'file:/workspace/guide.md',
        kind: 'file' as const,
        label: 'guide.md',
        ref: { type: 'file' as const, path: '/workspace/guide.md' },
      }
      const range = {
        id: 'file-range:guide:8:10',
        kind: 'file-range' as const,
        label: 'guide.md:L8-L10',
        ref: {
          type: 'file-range' as const,
          path: '/workspace/guide.md',
          startLine: 8,
          endLine: 10,
          sourceSnapshot: '原始选区',
        },
      }
      useAgentStore.getState().addMountedResource(file, id)
      useAgentStore.getState().addMountedResource(range, id)

      useAgentStore.getState().clearTransientResources(id)

      expect(useAgentStore.getState().conversations[id].mountedResources).toEqual([file])
    })

    it('挂载 Skill 时按会话去重、持久化并支持移除', async () => {
      const id = useAgentStore.getState().createConversation()

      await useAgentStore.getState().addMountedSkill({ skillId: 'grill-me', version: 1 }, id)
      await useAgentStore.getState().addMountedSkill({ skillId: 'grill-me', version: 1 }, id)

      expect(useAgentStore.getState().conversations[id].mountedSkills).toEqual([
        { skillId: 'grill-me', version: 1 },
      ])

      await useAgentStore.getState().removeMountedSkill({ skillId: 'grill-me', version: 1 }, id)
      expect(useAgentStore.getState().conversations[id].mountedSkills).toEqual([])
    })
  })

  describe('权限管理', () => {
    it('matches full receipts in either event order, keeping questions and strict runs', () => {
      const state = useAgentStore.getState()
      const conversationId = state.activeConversationId
      const runId = state.beginRun(conversationId)
      const req = {
        id: 'bash',
        conversationId,
        runId,
        toolName: 'Bash',
        summary: [],
        riskLevel: 'write' as const,
      }
      state.addPendingConfirmation(req)
      state.applyRuntimeRunStatus({
        conversationId,
        runId,
        workspaceKey: null,
        status: 'running',
        permissionMode: 'full',
        startedAt: 1,
        updatedAt: 1,
        completedAt: null,
      })
      state.setPermissionMode('strict')
      state.addPendingConfirmation(req)
      state.addPendingConfirmation({ ...req, id: 'question', toolName: 'AskUserQuestion' })
      state.setPermissionMode('full')
      state.addPendingConfirmation({ ...req, id: 'strict', runId: 'other' })
      expect(useAgentStore.getState().pendingConfirmations.map((r) => r.id)).toEqual([
        'question',
        'strict',
      ])
    })

    it('addPendingConfirmation / removePendingConfirmation', () => {
      const req = {
        id: 'conf-1',
        conversationId: 'conv-1',
        toolName: 'browser_click',
        summary: [{ label: '目标', value: '页面交互参数已隐藏' }],
        riskLevel: 'write' as const,
      }
      useAgentStore.getState().addPendingConfirmation(req)
      expect(useAgentStore.getState().pendingConfirmations).toHaveLength(1)
      expect(useAgentStore.getState().pendingConfirmations[0].conversationId).toBe('conv-1')

      useAgentStore.getState().removePendingConfirmation('conf-1')
      expect(useAgentStore.getState().pendingConfirmations).toHaveLength(0)
    })

    it('clearPendingConfirmations', () => {
      useAgentStore.getState().addPendingConfirmation({
        id: 'conf-1',
        toolName: 'browser_click',
        summary: [{ label: '参数', value: '无' }],
        riskLevel: 'write',
      })
      useAgentStore.getState().clearPendingConfirmations()
      expect(useAgentStore.getState().pendingConfirmations).toHaveLength(0)
    })

    it('setPermissionMode', () => {
      useAgentStore.getState().setPermissionMode('strict')
      expect(useAgentStore.getState().permissionMode).toBe('strict')
    })
  })

  describe('hydrateFromWorkspaceState', () => {
    const sessionCompatibilityFingerprint = 'a'.repeat(64)

    it('reuses a confirmed merge on return only for that owner and immutable live object', async () => {
      const path = '/return'
      const workspaceRef = localWorkspaceRef(path)
      const id = 'retained-history'
      const stored = createAgentConversationState(id, { workspaceRef })
      const section = {
        conversations: { [id]: stored },
        conversationOrder: [id],
        activeConversationId: id,
      }
      const get = vi.fn().mockResolvedValue({ sections: {} })
      vi.stubGlobal('window', {
        cclinkStudio: {
          workspaceState: { get, setSection: vi.fn().mockResolvedValue({ success: true }) },
        },
      })
      beginWorkspaceStateRestore()
      try {
        const hydrate = useAgentStore.getState().hydrateFromWorkspaceState
        hydrate(section, { workspaceRef, merge: true })
        const live = useAgentStore.getState().conversations[id]
        hydrate(section, { workspaceRef, merge: true, versions: [[id, 'version']] })
        expect(useAgentStore.getState().conversations[id]).toBe(live)
      } finally {
        endWorkspaceStateRestore()
      }
      await readWorkspaceForSwitch(path, null)
      expect(get).toHaveBeenLastCalledWith(path, null, [[id, 'version']])
      await readWorkspaceForSwitch(path, 'different')
      expect(get).toHaveBeenLastCalledWith(path, 'different')
      useAgentStore.getState().setInput('new draft', id)
      await readWorkspaceForSwitch(path, null)
      expect(get).toHaveBeenLastCalledWith(path, null)
      await flushPendingWorkspaceStateWrites()
    })

    it('skips the original of a migrated default chat only while its copy is live', async () => {
      const path = '/legacy-return'
      const workspaceRef = localWorkspaceRef(path)
      const id = scopeLegacyConversationId('agent-default', workspaceRef)
      const stored = createAgentConversationState(id, { workspaceRef })
      const get = vi.fn().mockResolvedValue({ sections: {} })
      vi.stubGlobal('window', {
        cclinkStudio: {
          workspaceState: { get, setSection: vi.fn().mockResolvedValue({ success: true }) },
        },
      })
      beginWorkspaceStateRestore()
      try {
        useAgentStore.getState().hydrateFromWorkspaceState(
          {
            conversations: { [id]: stored },
            conversationOrder: [id],
            activeConversationId: id,
          },
          { workspaceRef, merge: true, versions: [['agent-default', 'original']] },
        )
      } finally {
        endWorkspaceStateRestore()
      }
      const live = useAgentStore.getState().conversations[id]
      const section = { conversations: { 'agent-default': { id: 'agent-default' } } }
      get.mockResolvedValue({
        sections: { agentConversations: section },
        conversationFiles: { versions: [], reused: ['agent-default'] },
      })
      await readWorkspaceForSwitch(path, null)
      expect(get).toHaveBeenLastCalledWith(path, null, [['agent-default', 'original']])
      expect(section.conversations['agent-default']).toBe(live)
      useAgentStore.setState((state) => {
        const conversations = { ...state.conversations }
        delete conversations[id]
        return { conversations }
      })
      await readWorkspaceForSwitch(path, null)
      expect(get).toHaveBeenLastCalledWith(path, null)
    })

    it('reuses its own saved revision on return but not a later edit', async () => {
      const path = '/saved-return'
      const id = 'saved-history'
      const get = vi.fn().mockResolvedValue({ sections: {} })
      const setSection = vi.fn(async (_path, _section, value: any) => ({
        success: true,
        conversationVersions: Object.values(value.conversations).map((c: any) => [
          c.id,
          'saved',
          c.updatedAt,
        ]),
      }))
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { get, setSection } } })
      const stored = createAgentConversationState(id, { workspaceRef: localWorkspaceRef(path) })
      useAgentStore.setState((state) => ({
        conversations: { ...state.conversations, [id]: stored },
        conversationOrder: [...state.conversationOrder, id],
      }))
      await flushPendingWorkspaceStateWrites()
      await readWorkspaceForSwitch(path, null)
      expect(get).toHaveBeenLastCalledWith(path, null, [[id, 'saved']])
      setSection.mockResolvedValue({ success: true, conversationVersions: [] })
      useAgentStore.getState().setInput('later', id)
      await flushPendingWorkspaceStateWrites()
      await readWorkspaceForSwitch(path, null)
      expect(get).toHaveBeenLastCalledWith(path, null)
    })

    it('把旧版 Skill 展示快照迁移为版本化引用', () => {
      const legacy = createAgentConversationState('legacy-skill')
      useAgentStore.getState().hydrateFromWorkspaceState({
        conversations: {
          'legacy-skill': {
            ...legacy,
            mountedSkills: [
              {
                id: 'grill-me',
                name: 'grill-me',
                label: '方案拷问',
                description: '旧快照描述不再作为事实源',
              },
            ],
          },
        },
        conversationOrder: ['legacy-skill'],
        activeConversationId: 'legacy-skill',
      } as never)

      expect(useAgentStore.getState().conversations['legacy-skill'].mountedSkills).toEqual([
        { skillId: 'grill-me', version: 1 },
      ])
    })

    it('恢复时丢弃预算中止后留下的不可续接 SDK session', () => {
      const now = Date.now()
      useAgentStore.getState().hydrateFromWorkspaceState({
        conversations: {
          failed: {
            id: 'failed',
            title: '预算中止任务',
            messages: [
              {
                id: 'assistant-before-budget',
                role: 'assistant',
                content: [{ type: 'text', text: '正在写文件' }],
                rawText: '正在写文件',
                timestamp: now - 10,
              },
              {
                id: 'budget-error',
                role: 'system',
                content: [{ type: 'text', text: '连接错误: Reached maximum budget ($1)' }],
                rawText: '连接错误: Reached maximum budget ($1)',
                timestamp: now,
              },
            ],
            input: '',
            loading: false,
            backendState: 'error',
            runStatus: 'failed',
            activeRunId: null,
            sessionId: 'session-with-dangling-tools',
            streamingMessageId: null,
            lastCost: 0.35,
            contextUsage: {
              categories: [{ name: 'messages', tokens: 60_000 }],
              totalTokens: 60_000,
              maxTokens: 200_000,
              rawMaxTokens: 200_000,
              percentage: 30,
              model: 'claude-sonnet',
              autoCompactThreshold: 190_000,
              isAutoCompactEnabled: true,
              capturedAt: now,
            },
            scope: { kind: 'all' },
            mountedResources: [],
            mountedSkills: [],
            createdAt: now - 100,
            updatedAt: now,
            archivedAt: null,
          },
        },
        conversationOrder: ['failed'],
        activeConversationId: 'failed',
      })

      const conversation = useAgentStore.getState().conversations.failed
      expect(conversation.sessionId).toBeNull()
      expect(conversation.contextUsage).toBeNull()
      expect(conversation.messages).toHaveLength(2)
    })

    it('保留磁盘中的运行标识，等待主进程核对后再决定是否中断', () => {
      const now = Date.now()
      useAgentStore.getState().hydrateFromWorkspaceState({
        conversations: {
          running: {
            id: 'running',
            title: '运行中的任务',
            messages: [],
            input: '',
            loading: false,
            backendState: 'connected',
            runStatus: 'running',
            activeRunId: 'run-before-restart',
            sessionId: 'session-1',
            sessionCompatibilityFingerprint,
            streamingMessageId: 'message-1',
            lastCost: null,
            scope: { kind: 'all' },
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
          },
        },
        conversationOrder: ['running'],
        activeConversationId: 'running',
      })

      expect(useAgentStore.getState().conversations.running).toMatchObject({
        loading: true,
        backendState: 'connecting',
        runStatus: 'running',
        activeRunId: 'run-before-restart',
        streamingMessageId: 'message-1',
        lastRunTerminalReason: null,
      })
    })

    it('从工作台快照恢复历史会话并镜像活跃会话', () => {
      const now = Date.now()
      useAgentStore.getState().hydrateFromWorkspaceState({
        conversations: {
          a: {
            id: 'a',
            title: '浏览任务',
            messages: [
              {
                id: 'm-a',
                role: 'user',
                content: [{ type: 'text', text: '查资料' }],
                rawText: '查资料',
                timestamp: now,
              },
            ],
            input: '未发送草稿',
            loading: true,
            backendState: 'streaming',
            sessionId: 'sess-a',
            sessionCompatibilityFingerprint,
            streamingMessageId: 'stream-a',
            lastCost: 0.01,
            scope: { kind: 'browser', instanceId: 'browser' },
            createdAt: now,
            updatedAt: now,
          },
          b: {
            id: 'b',
            title: '文档任务',
            messages: [
              {
                id: 'm-b',
                role: 'assistant',
                content: [{ type: 'text', text: '已整理' }],
                rawText: '已整理',
                timestamp: now,
                isStreaming: true,
              },
            ],
            input: '',
            loading: false,
            backendState: 'connected',
            sessionId: 'sess-b',
            sessionCompatibilityFingerprint,
            streamingMessageId: null,
            lastCost: 0.02,
            scope: { kind: 'editor' },
            createdAt: now,
            updatedAt: now,
          },
        },
        conversationOrder: ['a', 'b'],
        activeConversationId: 'b',
      })

      const state = useAgentStore.getState()
      expect(state.conversationOrder).toEqual(['a', 'b'])
      expect(state.activeConversationId).toBe('b')
      expect(state.messages.at(-1)?.rawText).toBe('已整理')
      expect(state.sessionId).toBe('sess-b')
      expect(state.scope).toEqual({ kind: 'editor' })
      expect(state.conversations.a.loading).toBe(true)
      expect(state.conversations.a.backendState).toBe('connecting')
      expect(state.conversations.a.streamingMessageId).toBe('stream-a')
      expect(state.conversations.a.input).toBe('')
      expect(state.conversations.b.messages[0].isStreaming).toBe(false)
    })

    it('旧快照缺少运行时指纹时保留消息但丢弃 SDK session', () => {
      const now = Date.now()
      useAgentStore.getState().hydrateFromWorkspaceState({
        conversations: {
          legacy: {
            ...createAgentConversationState('legacy'),
            sessionId: 'legacy-session',
            messages: [
              {
                id: 'legacy-message',
                role: 'assistant',
                content: [{ type: 'text', text: '本地历史仍然保留' }],
                rawText: '本地历史仍然保留',
                timestamp: now,
              },
            ],
          },
        },
        conversationOrder: ['legacy'],
        activeConversationId: 'legacy',
      })

      const conversation = useAgentStore.getState().conversations.legacy
      expect(conversation.sessionId).toBeNull()
      expect(conversation.sessionCompatibilityFingerprint).toBeNull()
      expect(conversation.messages[0].rawText).toBe('本地历史仍然保留')
    })

    it('快照 activeConversationId 无效时回退到第一个可用会话', () => {
      const now = Date.now()
      useAgentStore.getState().hydrateFromWorkspaceState({
        conversations: {
          a: {
            id: 'a',
            title: '会话 A',
            messages: [],
            input: '',
            loading: false,
            backendState: 'connected',
            sessionId: null,
            streamingMessageId: null,
            lastCost: null,
            scope: { kind: 'all' },
            createdAt: now,
            updatedAt: now,
          },
        },
        conversationOrder: ['a'],
        activeConversationId: 'missing',
      })

      expect(useAgentStore.getState().activeConversationId).toBe('a')
    })

    it('快照 activeConversationId 指向归档会话时回退到未归档会话', () => {
      const now = Date.now()
      useAgentStore.getState().hydrateFromWorkspaceState({
        conversations: {
          archived: {
            id: 'archived',
            title: '已归档工作',
            messages: [],
            input: '',
            loading: false,
            backendState: 'connected',
            sessionId: null,
            streamingMessageId: null,
            lastCost: null,
            scope: { kind: 'all' },
            createdAt: now,
            updatedAt: now,
            archivedAt: now,
          },
          active: {
            id: 'active',
            title: '可继续工作',
            messages: [],
            input: '',
            loading: false,
            backendState: 'connected',
            sessionId: null,
            streamingMessageId: null,
            lastCost: null,
            scope: { kind: 'all' },
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
          },
        },
        conversationOrder: ['archived', 'active'],
        activeConversationId: 'archived',
      })

      expect(useAgentStore.getState().activeConversationId).toBe('active')
      expect(useAgentStore.getState().conversations.archived.archivedAt).toBe(now)
    })

    it('恢复快照时按创建时间规范会话顺序', () => {
      const now = Date.now()
      useAgentStore.getState().hydrateFromWorkspaceState({
        conversations: {
          newer: {
            id: 'newer',
            title: '后创建',
            messages: [],
            input: '',
            loading: false,
            backendState: 'connected',
            sessionId: null,
            streamingMessageId: null,
            lastCost: null,
            scope: { kind: 'all' },
            createdAt: now,
            updatedAt: now,
          },
          older: {
            id: 'older',
            title: '先创建',
            messages: [],
            input: '',
            loading: false,
            backendState: 'connected',
            sessionId: null,
            streamingMessageId: null,
            lastCost: null,
            scope: { kind: 'all' },
            createdAt: now - 60_000,
            updatedAt: now,
          },
        },
        conversationOrder: ['newer', 'older'],
        activeConversationId: 'newer',
      })

      expect(useAgentStore.getState().conversationOrder).toEqual(['older', 'newer'])
    })
  })

  describe('workspace persistence', () => {
    it('Skill 挂载立即持久化并使旧 Runtime Session 失效', async () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      const conversationId = useAgentStore.getState().activeConversationId
      useAgentStore
        .getState()
        .setSessionId('session-before-skill-change', conversationId, 'a'.repeat(64))

      await expect(
        useAgentStore
          .getState()
          .addMountedSkill({ skillId: 'grill-me', version: 1 }, conversationId),
      ).resolves.toBe(true)

      expect(useAgentStore.getState().conversations[conversationId]).toMatchObject({
        mountedSkills: [{ skillId: 'grill-me', version: 1 }],
        sessionId: null,
        sessionCompatibilityFingerprint: null,
      })
      expect(setSection).toHaveBeenCalledWith(
        null,
        'agentConversations',
        expect.objectContaining({
          conversations: expect.objectContaining({
            [conversationId]: expect.objectContaining({
              mountedSkills: [{ skillId: 'grill-me', version: 1 }],
            }),
          }),
        }),
        null,
      )
    })

    it('Skill 配置持久化失败时回滚引用和 Runtime Session', async () => {
      const setSection = vi.fn().mockRejectedValue(new Error('disk full'))
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      const conversationId = useAgentStore.getState().activeConversationId
      useAgentStore
        .getState()
        .setSessionId('session-before-skill-change', conversationId, 'a'.repeat(64))

      await expect(
        useAgentStore
          .getState()
          .addMountedSkill({ skillId: 'grill-me', version: 1 }, conversationId),
      ).resolves.toBe(false)

      expect(useAgentStore.getState().conversations[conversationId]).toMatchObject({
        mountedSkills: [],
        sessionId: 'session-before-skill-change',
        sessionCompatibilityFingerprint: 'a'.repeat(64),
      })
    })

    it('未绑定会话不会写入本地项目快照', () => {
      const projectConversationId = useAgentStore.getState().createConversation({
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: localWorkspaceRef('/workspace/a'),
        },
      })

      const snapshot = buildAgentConversationWorkspaceSnapshot(
        useAgentStore.getState(),
        '/workspace/a',
      )

      expect(snapshot.conversationOrder).toEqual([projectConversationId])
      expect(snapshot.conversations['agent-default']).toBeUndefined()
    })

    it('项目快照不会静默裁掉超过 20 个的旧会话', () => {
      const workspacePath = '/workspace/many-conversations'
      const ids = Array.from({ length: 25 }, () =>
        useAgentStore.getState().createConversation({
          activate: false,
          runtime: {
            location: 'local',
            transport: 'local',
            backend: 'cclink-studio-agent',
            workspaceRef: localWorkspaceRef(workspacePath),
          },
        }),
      )

      const snapshot = buildAgentConversationWorkspaceSnapshot(
        useAgentStore.getState(),
        workspacePath,
      )

      expect(snapshot.conversationOrder).toEqual(ids)
      expect(Object.keys(snapshot.conversations)).toHaveLength(25)
    })

    it('仅粘贴图片的初始会话切换时不能作为空会话丢弃', () => {
      const agent = useAgentStore.getState()
      const id = agent.activeConversationId
      expect(isInitialSeedConversation(agent.conversations[id]!)).toBe(true)
      agent.addPendingImages(
        [{ id: 'image', name: 'test.png', mediaType: 'image/png', data: 'AA==', size: 1 }],
        id,
      )
      expect(isInitialSeedConversation(useAgentStore.getState().conversations[id]!)).toBe(false)
    })

    it('待发送图片正文不会写入项目会话快照', () => {
      const workspacePath = '/workspace/a'
      const conversationId = useAgentStore.getState().createConversation({
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: localWorkspaceRef(workspacePath),
        },
      })
      useAgentStore.getState().addPendingImages(
        [
          {
            id: 'image-1',
            name: 'screen.png',
            mediaType: 'image/png',
            data: 'base64-secret-image-data',
            size: 12,
          },
        ],
        conversationId,
      )

      const snapshot = buildAgentConversationWorkspaceSnapshot(
        useAgentStore.getState(),
        workspacePath,
      )

      expect(snapshot.conversations[conversationId]?.pendingImages).toEqual([])
      expect(JSON.stringify(snapshot)).not.toContain('base64-secret-image-data')
    })

    it('后台会话更新不会覆盖该项目最后激活的会话', () => {
      const workspaceA = '/workspace/a'
      const workspaceB = '/workspace/b'
      const state = useAgentStore.getState()
      const activeA = state.createConversation({
        activate: true,
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: localWorkspaceRef(workspaceA),
        },
      })
      const otherA = state.createConversation({
        activate: false,
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: localWorkspaceRef(workspaceA),
        },
      })

      let snapshot = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), workspaceA)
      expect(snapshot.activeConversationId).toBe(activeA)

      const activeB = useAgentStore.getState().createConversation({
        activate: true,
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: localWorkspaceRef(workspaceB),
        },
      })
      expect(useAgentStore.getState().activeConversationId).toBe(activeB)

      useAgentStore.getState().addSystemMessage('后台完成', otherA)
      snapshot = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), workspaceA)

      expect(snapshot.activeConversationId).toBe(activeA)
    })

    it('不会把启动时的空白种子会话写回并覆盖已有历史', () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      useAgentStore.getState().setBackendState('connected')

      expect(setSection).not.toHaveBeenCalled()
    })

    it('会在用户产生真实消息后持久化会话历史', () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      useAgentStore.getState().addUserMessage('继续处理这件事')

      expect(setSection).toHaveBeenCalledWith(
        null,
        'agentConversations',
        expect.objectContaining({
          activeConversationId: 'agent-default',
          conversationOrder: ['agent-default'],
        }),
        null,
      )
      const payload = setSection.mock.calls[0][2]
      const persistedMessage = payload.conversations['agent-default'].messages.at(-1)
      expect(persistedMessage).not.toHaveProperty('rawText')
      expect(persistedMessage?.content).toEqual([{ type: 'text', text: '继续处理这件事' }])
    })

    it('归档操作会等待归档快照确认写入', async () => {
      const completions: Array<(value: { success: boolean }) => void> = []
      const setSection = vi.fn(
        () =>
          new Promise<{ success: boolean }>((resolve) => {
            completions.push(resolve)
          }),
      )
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      const conversationId = useAgentStore.getState().activeConversationId
      let settled = false
      const archive = useAgentStore
        .getState()
        .archiveConversation(conversationId)
        .then(() => {
          settled = true
        })

      expect(useAgentStore.getState().conversations[conversationId].archivedAt).toBeNull()
      expect(setSection).toHaveBeenCalledTimes(1)
      expect(settled).toBe(false)

      completions[0]({ success: true })
      await archive
      expect(useAgentStore.getState().conversations[conversationId].archivedAt).not.toBeNull()
      completions[1]({ success: true })
      await flushPendingWorkspaceStateWrites()
      expect(settled).toBe(true)
    })
  })

  describe('流式会话保存节流', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('流式输出期间合并为每秒一次写入，结束时立即写入最终内容', async () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      const agent = useAgentStore.getState()
      const id = agent.activeConversationId
      agent.addUserMessage('问题', id)
      agent.startStreamingMessage('streaming-reply', id)
      await flushPendingWorkspaceStateWrites()
      setSection.mockClear()

      for (let index = 0; index < 50; index += 1) agent.appendStreamDelta('字', id)
      await flushPendingWorkspaceStateWrites()
      expect(setSection).not.toHaveBeenCalled()

      vi.advanceTimersByTime(AGENT_CONVERSATION_STREAMING_SAVE_MS)
      await flushPendingWorkspaceStateWrites()
      expect(setSection).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(setSection.mock.calls[0]?.[2])).toContain('字'.repeat(50))

      setSection.mockClear()
      agent.appendStreamDelta('尾', id)
      agent.finishStreamingMessage(id)
      await flushPendingWorkspaceStateWrites()
      expect(setSection).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(setSection.mock.calls[0]?.[2])).toContain(`${'字'.repeat(50)}尾`)

      vi.advanceTimersByTime(AGENT_CONVERSATION_STREAMING_SAVE_MS * 3)
      await flushPendingWorkspaceStateWrites()
      expect(setSection).toHaveBeenCalledTimes(1)
    })

    it('连续输入草稿合并为每秒一次写入，发送和退出前立即写入', async () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      const agent = useAgentStore.getState()
      const id = agent.createConversation({
        runtime: {
          location: 'local',
          transport: 'local',
          workspaceRef: localWorkspaceRef('/tmp/typing-project'),
        },
      })
      agent.addUserMessage('问题', id)
      await flushPendingWorkspaceStateWrites()
      setSection.mockClear()

      for (let index = 1; index <= 40; index += 1) agent.setInput('草'.repeat(index), id)
      await flushPendingWorkspaceStateWrites()
      expect(setSection).not.toHaveBeenCalled()
      vi.advanceTimersByTime(AGENT_CONVERSATION_STREAMING_SAVE_MS)
      await flushPendingWorkspaceStateWrites()
      expect(setSection).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(setSection.mock.calls[0]?.[2])).toContain('草'.repeat(40))

      // 相同内容不产生新状态，也不写入。
      setSection.mockClear()
      const before = useAgentStore.getState().conversations[id]
      agent.setInput('草'.repeat(40), id)
      expect(useAgentStore.getState().conversations[id]).toBe(before)

      agent.setInput('退出前的草稿', id)
      await flushAgentConversationWorkspaceState()
      const project = setSection.mock.calls.filter((call) => call[0] === '/tmp/typing-project')
      expect(project).toHaveLength(1)
      expect(JSON.stringify(project[0]?.[2])).toContain('退出前的草稿')

      setSection.mockClear()
      agent.setInput('马上发送', id)
      agent.addUserMessage('马上发送', id)
      await flushPendingWorkspaceStateWrites()
      expect(setSection).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(AGENT_CONVERSATION_STREAMING_SAVE_MS * 3)
      await flushPendingWorkspaceStateWrites()
      expect(setSection).toHaveBeenCalledTimes(1)
    })

    it('只写发生变化的工作区', async () => {
      const agent = useAgentStore.getState()
      const first = agent.activeConversationId
      agent.addUserMessage('全局会话', first)
      const other = agent.createConversation({
        runtime: {
          location: 'local',
          transport: 'local',
          workspaceRef: localWorkspaceRef('/tmp/other-project'),
        },
      })
      agent.addUserMessage('项目会话', other)
      agent.switchConversation(first)
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      agent.setInput('只改全局会话', first)
      vi.advanceTimersByTime(AGENT_CONVERSATION_STREAMING_SAVE_MS)
      await flushPendingWorkspaceStateWrites()
      expect(setSection.mock.calls.map((call) => call[0])).toEqual([null])

      setSection.mockClear()
      agent.renameConversation(other, '只改项目会话')
      await flushPendingWorkspaceStateWrites()
      expect(setSection.mock.calls.map((call) => call[0])).toEqual(['/tmp/other-project'])
    })
  })

  describe('增量保存、失败重发与删除不复活', () => {
    it('diffs a queued update against the last successful save even when the preceding write failed', async () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      const agent = useAgentStore.getState()
      const id = agent.activeConversationId
      agent.addUserMessage('confirmed', id)
      await flushAgentConversationWorkspaceState()
      setSection.mockClear()
      let release!: () => void
      setSection.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ success: false, error: 'disk full' })
          }),
      )
      agent.addUserMessage('first', id)
      agent.addUserMessage('second', id)
      release()
      await flushAgentConversationWorkspaceState()
      expect(setSection).toHaveBeenCalledTimes(2)
      const final = setSection.mock.calls[1][2].conversations[id]
      expect(final.messageDelta).toBe(true)
      expect(final.messages).toMatchObject([
        { content: [{ text: 'first' }] },
        { content: [{ text: 'second' }] },
      ])
      expect(useConversationSaveStatusStore.getState().buckets).toEqual({})
    })

    it('sends only changed messages and replays the complete snapshot on a missing base', async () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      const agent = useAgentStore.getState()
      const id = agent.activeConversationId
      agent.addUserMessage('old'.repeat(500000), id)
      await flushAgentConversationWorkspaceState()
      setSection.mockClear()
      setSection.mockResolvedValueOnce({ success: false, retryFullConversationSnapshot: true })
      agent.addUserMessage('new', id)
      await flushAgentConversationWorkspaceState()
      expect(setSection).toHaveBeenCalledTimes(2)
      const delta = setSection.mock.calls[0][2].conversations[id]
      expect(delta.messageDelta).toBe(true)
      expect(JSON.stringify(delta).length).toBeLessThan(10000)
      expect(delta.messages).toHaveLength(1)
      const complete = setSection.mock.calls[1][2].conversations[id]
      expect(complete.messageDelta).toBeUndefined()
      expect(complete.messages.map((m: { id: string }) => m.id)).toEqual(delta.messageOrder)
      expect(complete.messages).toHaveLength(3)
      expect(complete.messages[1].content[0].text.length).toBe(1500000)
    })

    it('归档和恢复长会话只提交状态，不重传已确认的消息；缺基线时补发全量', async () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      const agent = useAgentStore.getState()
      const id = agent.activeConversationId
      agent.addUserMessage('old'.repeat(500000), id)
      await flushAgentConversationWorkspaceState()
      const messageIds = useAgentStore.getState().conversations[id].messages.map((m) => m.id)

      setSection.mockClear()
      await agent.archiveConversation(id)
      const archived = setSection.mock.calls[0][2].conversations[id]
      expect(archived).toMatchObject({ messageDelta: true, messages: [], messageOrder: messageIds })
      expect(archived.archivedAt).toEqual(expect.any(Number))
      expect(JSON.stringify(archived).length).toBeLessThan(10000)
      await flushAgentConversationWorkspaceState()

      setSection.mockClear()
      setSection.mockResolvedValueOnce({ success: false, retryFullConversationSnapshot: true })
      await agent.restoreArchivedConversation(id)
      expect(setSection.mock.calls[0][2].conversations[id]).toMatchObject({
        messageDelta: true,
        messages: [],
        archivedAt: null,
      })
      const full = setSection.mock.calls[1][2].conversations[id]
      expect(full.messageDelta).toBeUndefined()
      expect(full.messages.map((m: { id: string }) => m.id)).toEqual(messageIds)
      expect(useAgentStore.getState().conversations[id].archivedAt).toBeNull()
    })

    it('普通保存只发送变化过的会话，顺序和活动会话完整；全未变时不发送', async () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      const agent = useAgentStore.getState()
      const first = agent.activeConversationId
      agent.addUserMessage('会话一消息', first)
      const second = agent.createConversation({ activate: true })
      useAgentStore.getState().addUserMessage('会话二消息', second)
      await flushPendingWorkspaceStateWrites()
      setSection.mockClear()

      // 只修改第一个会话：payload.conversations 只含 first，顺序与 active 仍完整
      useAgentStore.getState().addUserMessage('会话一新增', first)
      await flushPendingWorkspaceStateWrites()
      expect(setSection).toHaveBeenCalledTimes(1)
      expect(Object.keys(setSection.mock.calls[0]![2].conversations)).toEqual([first])
      expect(setSection.mock.calls[0]![2].conversationOrder).toEqual([first, second])
      expect(setSection.mock.calls[0]![2].activeConversationId).toBe(second)

      // 切换活动会话：无会话体变化，发送空 conversations 更新 activeConversationId
      setSection.mockClear()
      useAgentStore.getState().switchConversation(first)
      await flushPendingWorkspaceStateWrites()
      expect(setSection).toHaveBeenCalledTimes(1)
      expect(setSection.mock.calls[0]![2].conversations).toEqual({})
      expect(setSection.mock.calls[0]![2].activeConversationId).toBe(first)

      // 没有任何变化时 flush 不再重复发送
      setSection.mockClear()
      await flushAgentConversationWorkspaceState()
      expect(setSection).not.toHaveBeenCalled()
    })

    it('部分批失败时已成功会话记为已确认，后续重试只重发失败会话', async () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      const agent = useAgentStore.getState()
      const c1 = agent.activeConversationId
      agent.addUserMessage('会话一内容'.repeat(20), c1)
      const c2 = agent.createConversation({ activate: false })
      useAgentStore.getState().addUserMessage('会话二内容'.repeat(20), c2)
      const c3 = useAgentStore.getState().createConversation({ activate: false })
      useAgentStore.getState().addUserMessage('会话三内容'.repeat(20), c3)

      const sampleSnapshot = buildAgentConversationWorkspaceSnapshot(
        useAgentStore.getState(),
        null,
        { includeConversationIds: new Set([c1]) },
      )
      setConversationSaveBatchLimitsForTests({
        maxBytes: utf8ByteLength(JSON.stringify(sampleSnapshot)) + 30,
      })

      setSection
        .mockResolvedValueOnce({ success: true })
        .mockResolvedValueOnce({
          success: false,
          errorCode: 'agent_conversations_too_large',
          error: '第二批失败',
        })
        .mockResolvedValueOnce({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      await expect(flushAgentConversationWorkspaceState()).rejects.toThrow('第二批失败')
      expect(setSection).toHaveBeenCalledTimes(3)
      expect(
        useConversationSaveStatusStore.getState().buckets[conversationSaveBucketKey(null)],
      ).toEqual({
        failedConversationIds: [c2],
        savingCount: 0,
      })

      // 重试保存：c1 与 c3 已确认，只重发 c2，成功后失败状态清空
      setSection.mockClear()
      setSection.mockResolvedValue({ success: true })
      await retryFailedConversationSaves([null])
      expect(setSection).toHaveBeenCalledTimes(1)
      expect(Object.keys(setSection.mock.calls[0]![2].conversations)).toEqual([c2])
      expect(
        useConversationSaveStatusStore.getState().buckets[conversationSaveBucketKey(null)],
      ).toBeUndefined()
    })

    it('删除会话后后续保存与退出 flush 不会把已删除会话带回 payload', async () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      const first = useAgentStore.getState().activeConversationId
      useAgentStore.getState().addUserMessage('保留会话', first)
      const doomed = useAgentStore.getState().createConversation({ activate: false })
      useAgentStore.getState().addUserMessage('将被删除', doomed)
      await flushPendingWorkspaceStateWrites()

      setSection.mockClear()
      await useAgentStore.getState().deleteConversation(doomed)
      await flushPendingWorkspaceStateWrites()

      expect(setSection).toHaveBeenCalled()
      for (const call of setSection.mock.calls) {
        expect(call[2].conversationOrder).toContain(first)
        expect(call[2].conversations).toEqual({})
        expect(call[2].conversations[doomed]).toBeUndefined()
        expect(call[2].conversationOrder).not.toContain(doomed)
      }

      setSection.mockClear()
      useAgentStore.getState().addUserMessage('删除后继续聊天', first)
      await flushAgentConversationWorkspaceState()
      expect(setSection).toHaveBeenCalledTimes(1)
      expect(Object.keys(setSection.mock.calls[0]![2].conversations)).toEqual([first])
      expect(setSection.mock.calls[0]![2].conversationOrder).toEqual([first])
    })

    it('hydrate 登记已恢复会话引用，且切换身份 ownerKey 时为新身份发送完整会话', async () => {
      const setSection = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      setWorkspaceStateOwnerKey('owner-a')

      const c1 = createAgentConversationState('conv-1')
      const c2 = createAgentConversationState('conv-2')
      beginWorkspaceStateRestore()
      try {
        useAgentStore.getState().hydrateFromWorkspaceState({
          conversations: {
            'conv-1': { ...c1, title: '恢复一', createdAt: 100, updatedAt: 100 },
            'conv-2': { ...c2, title: '恢复二', createdAt: 200, updatedAt: 200 },
          },
          conversationOrder: ['conv-1', 'conv-2'],
          activeConversationId: 'conv-1',
        })
      } finally {
        endWorkspaceStateRestore()
      }

      // 恢复后未改动时 flush 不重发；只改 conv-2 时不重发 conv-1
      await flushAgentConversationWorkspaceState()
      expect(setSection).not.toHaveBeenCalled()

      useAgentStore.getState().addUserMessage('仅改恢复二', 'conv-2')
      await flushPendingWorkspaceStateWrites()
      expect(setSection).toHaveBeenCalledTimes(1)
      expect(Object.keys(setSection.mock.calls[0]![2].conversations)).toEqual(['conv-2'])

      // 切换到 owner-b：新身份桶无确认记录，flush 会发送完整 conv-1 与 conv-2
      setSection.mockClear()
      setWorkspaceStateOwnerKey('owner-b')
      await flushAgentConversationWorkspaceState()
      expect(setSection).toHaveBeenCalledTimes(1)
      expect(setSection.mock.calls[0]![3]).toBe('owner-b')
      expect(Object.keys(setSection.mock.calls[0]![2].conversations).sort()).toEqual([
        'conv-1',
        'conv-2',
      ])
    })

    it('flushAgentConversationWorkspaceState 会等待已在飞的保存完成且不重复写已确认会话', async () => {
      let resolveInFlight!: (value: { success: boolean }) => void
      const setSection = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<{ success: boolean }>((resolve) => {
              resolveInFlight = resolve
            }),
        )
        .mockResolvedValue({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      const id = useAgentStore.getState().activeConversationId
      useAgentStore.getState().addUserMessage('在飞保存', id)
      expect(setSection).toHaveBeenCalledTimes(1)

      let flushed = false
      const flushing = flushAgentConversationWorkspaceState().then(() => {
        flushed = true
      })
      await Promise.resolve()
      expect(flushed).toBe(false)

      resolveInFlight({ success: true })
      await flushing
      expect(flushed).toBe(true)
      expect(setSection).toHaveBeenCalledTimes(1)
    })
  })
})
