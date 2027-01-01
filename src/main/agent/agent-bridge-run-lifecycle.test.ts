import { createDefaultAgentConversationConfiguration } from '../../shared/agent-conversation'
import { LocalCodexBackend } from '../agent-core/backends/local-codex-backend'
import { AiReviews } from '../agent-core/tools/ai-review'
import * as selection from './automatic-agent-selection'
import { DELEGATED_TURN_GUIDANCE } from '../agent-core/runtime/local-delegation-guidance'
import { MemoryStore, saveNote } from '../personal-memory/store'
import { MemoryAgent } from '../personal-memory/agent'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalClaudeCodeBackend } from '../agent-core/backends/local-claude-code-backend'
import { installDefaultClaudeTransport } from '../agent-core/runtime/claude-transport'
import { createMockClaudeTransport } from '../agent-core/runtime/claude-transport-test-helper'
import {
  agentIpcEvents,
  parseAgentExternalRunEvent,
  parseAgentRunStatusEvent,
} from '../../shared/ipc/agent'
import { AgentBridge, type AgentBridgeOptions } from './agent-bridge'
import { SessionOpenCoordinator } from './session-open-coordinator'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'
import { registerHostAgentExposure } from '../hosts/host-agent-exposure'

const claudeConfigDir = await mkdtemp(join(tmpdir(), 'studio-claude-bridge-test-'))
afterAll(() => {
  installDefaultClaudeTransport(null)
  return rm(claudeConfigDir, { recursive: true, force: true })
})

const queryMock = vi.hoisted(() => vi.fn())
const temporaryDirectories: string[] = []
installDefaultClaudeTransport(createMockClaudeTransport(queryMock))

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

function createBlockingQuery(): AsyncIterable<unknown> & {
  close: ReturnType<typeof vi.fn>
  releaseDone: () => void
} {
  let resolveNext: ((result: IteratorResult<unknown>) => void) | null = null
  const iterator = {
    next: () =>
      new Promise<IteratorResult<unknown>>((resolve) => {
        resolveNext = resolve
      }),
    return: vi.fn(async () => ({ done: true as const, value: undefined })),
  }
  return {
    close: vi.fn(),
    releaseDone: () => resolveNext?.({ done: true, value: undefined }),
    [Symbol.asyncIterator]() {
      return iterator
    },
  }
}

function createCancellationRaceQuery(): AsyncIterable<unknown> & {
  close: ReturnType<typeof vi.fn>
  releaseResult: () => void
  releaseDone: () => void
  getContextUsage: ReturnType<typeof vi.fn>
} {
  const pending: Array<(result: IteratorResult<unknown>) => void> = []
  const iterator = {
    next: () =>
      new Promise<IteratorResult<unknown>>((resolve) => {
        pending.push(resolve)
      }),
    return: vi.fn(async () => ({ done: true as const, value: undefined })),
  }
  return {
    close: vi.fn(),
    releaseResult: () =>
      pending.shift()?.({
        done: false,
        value: { type: 'result', subtype: 'success', is_error: false, result: 'done' },
      }),
    releaseDone: () => pending.shift()?.({ done: true, value: undefined }),
    getContextUsage: vi.fn(async () => null),
    [Symbol.asyncIterator]() {
      return iterator
    },
  }
}

function createBridge(
  permissionManager: {
    cancelForRun: ReturnType<typeof vi.fn>
    reviews?: AiReviews
    getMode?: () => 'auto' | 'strict' | 'full'
  },
  runtimeStateStore?: AgentRuntimeStateStore,
  cancelToolSession: ReturnType<typeof vi.fn> = vi.fn(),
  syncAddressContext?: (path: string) => Promise<string | undefined>,
  personalMemory?: MemoryAgent,
  onUserMessage?: (id: string) => void,
  reserveReplay?: AgentBridgeOptions['reserveReplay'],
): {
  bridge: AgentBridge
  send: ReturnType<typeof vi.fn>
} {
  const send = vi.fn()
  return {
    bridge: new AgentBridge(
      { isDestroyed: () => false, webContents: { send } } as never,
      null,
      {
        getPort: () => 39876,
        getAllTools: () => [],
        getToolSessionTools: () => [],
        createToolSession: vi.fn(() => 'mcp-session'),
        releaseToolSession: vi.fn(),
        cancelToolSession,
      } as never,
      { getMode: () => 'auto', ...permissionManager } as never,
      { composeMcpConfig: () => ({ mcpServers: {} }) } as never,
      null,
      {
        apiKey: 'test-key',
        claudeCodePath: '/usr/local/bin/claude',
        syncAddressContext,
        personalMemory,
        onUserMessage,
        reserveReplay,
        claudeConfigDir,
        sessionCompatibilityFingerprint: 'runtime-fingerprint',
        ...(runtimeStateStore ? { runtimeStateStore } : {}),
      },
    ),
    send,
  }
}

// Load the actual renderer through Vitest without adding renderer sources to the node TS project.
async function rendererChat(local = false) {
  const stores = '../../renderer/src/stores/agent-store'
  const payload = '../../renderer/src/features/agent-conversations/payload'
  const { useAgentStore } = await import(stores)
  const { buildConversationContinuity } = await import(payload)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  const store = useAgentStore.getState
  const id = local
    ? store().createConversation({
        id: 'agent-1-boundary',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: { kind: 'local', path: claudeConfigDir },
        },
        runtimeBinding: { kind: 'claude-code' },
      })
    : store().activeConversationId
  return { id, store, chat: () => store().conversations[id], buildConversationContinuity }
}

describe('AgentBridge run lifecycle', () => {
  beforeEach(() => queryMock.mockReset())

  it('R2 records streamed execution even when the renderer disconnects', async () => {
    const state = new AgentRuntimeStateStore()
    const { bridge } = createBridge({ cancelForRun: vi.fn() }, state)
    const id = 'agent-1-stream',
      runId = 'lost-renderer'
    const send = vi
      .spyOn(LocalClaudeCodeBackend.prototype, 'sendMessage')
      .mockImplementationOnce(async () => {
        bridge['handleRuntimeEvent']({
          conversationId: id,
          runId,
          type: 'stream',
          data: {
            protocol: 'studio-agent-event-v1',
            event: { type: 'text-delta', text: 'partial' },
          },
        })
        throw Error('failed after output')
      })
    try {
      bridge['mainWindow'] = null
      await expect(
        bridge.sendMessage('test', id, { runId, callerHandlesFailure: true }),
      ).resolves.toMatchObject({ runId })
      expect(state.getRun(id, runId)).toMatchObject({ status: 'failed' })
      expect(state.getRun(id, runId)).not.toHaveProperty('startRejected')
    } finally {
      send.mockRestore()
      await bridge.destroy()
    }
  })

  it.each(['early', 'stream', 'tool', 'metadata', 'direct'])(
    'persists a single %s failure and pairs observers',
    async (stage) => {
      const state = new AgentRuntimeStateStore()
      const { bridge, send } = createBridge({ cancelForRun: vi.fn() }, state)
      const afterRun = vi.fn(async () => {})
      bridge.setRunObserver({ beforeRun: async () => {}, afterRun })
      const id = 'agent-1-audit',
        runId = 'audit'
      const fail = vi.spyOn(bridge as never, 'failActiveBrowserTask')
      try {
        vi.spyOn(LocalClaudeCodeBackend.prototype, 'sendMessage').mockImplementationOnce(
          async () => {
            if (stage === 'tool' || stage === 'metadata')
              bridge['handleRuntimeEvent']({
                conversationId: id,
                runId,
                type: 'stream',
                data: {
                  type: 'stream_event',
                  event: {
                    type: 'content_block_start',
                    content_block:
                      stage === 'tool'
                        ? { type: 'tool_use', id: 'tool-id', name: 'Read' }
                        : { type: 'text', text: '' },
                  },
                },
              })
            if (stage === 'stream')
              bridge['handleRuntimeEvent']({
                conversationId: id,
                runId,
                type: 'stream',
                data: {
                  protocol: 'studio-agent-event-v1',
                  event: { type: 'text-delta', text: 'partial' },
                },
              })
            throw Error("Error invoking remote method 'send': Error: broken")
          },
        )
        const pending = bridge.sendMessage('test', id, {
          runId,
          workspaceRef: { kind: 'local', path: claudeConfigDir },
          callerHandlesFailure: stage !== 'direct',
        })
        const visible = stage === 'stream' || stage === 'tool'
        if (visible) await expect(pending).resolves.toMatchObject({ runId })
        else await expect(pending).rejects.toThrow('broken')
        expect(state.getRun(id, runId)).toMatchObject({ status: 'failed', errorMessage: 'broken' })
        const statuses = send.mock.calls.filter(
          ([name, r]) => name === agentIpcEvents.runStatus && r.status === 'failed',
        )
        expect(statuses).toHaveLength(1)
        expect(statuses[0][1].errorMessage).toBe('broken')
        expect(send.mock.calls.filter(([name]) => name === agentIpcEvents.error)).toHaveLength(
          visible ? 1 : 0,
        )
        expect(fail).toHaveBeenCalledOnce()
        expect(afterRun).toHaveBeenCalledOnce()
      } finally {
        await bridge.destroy()
        vi.restoreAllMocks()
      }
    },
  )
  it.each(['sendMessage', 'compact', 'scheduled'] as const)(
    'prioritizes cancellation over %s rejection while markCancelling persists',
    async (operation) => {
      const state = new AgentRuntimeStateStore(),
        cancelForRun = vi.fn()
      const { bridge, send } = createBridge({ cancelForRun }, state)
      const id = 'agent-1-race',
        runId = 'race'
      const original = state.markCancelling.bind(state)
      let release!: () => void, reject!: (error: Error) => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      vi.spyOn(state, 'markCancelling').mockImplementationOnce(async (...args) => {
        const record = await original(...args)
        await gate
        return record
      })
      if (operation === 'scheduled')
        vi.spyOn(selection, 'selectAutomaticTaskAgent').mockResolvedValue({
          binding: { kind: 'claude-code' },
          reason: 'CLAUDE_READY',
        })
      const fail = vi
        .spyOn(
          LocalClaudeCodeBackend.prototype,
          operation === 'scheduled' ? 'sendMessage' : operation,
        )
        .mockImplementationOnce(
          () =>
            new Promise((_, fail) => {
              reject = fail
            }),
        )
      const cancel = vi.spyOn(bridge as never, 'cancelActiveBrowserTask')
      try {
        const status = bridge.getStatus(id)
        const workspaceRef = { kind: 'local' as const, path: claudeConfigDir }
        if (operation === 'compact')
          await state.rememberSession({
            conversationId: id,
            sessionId: 'existing',
            compatibilityFingerprint: status.sessionCompatibilityFingerprint!,
            workspaceKey: workspaceRef.path,
            runtimeBindingKey: 'claude-code',
            updatedAt: Date.now(),
          })
        const pending =
          operation === 'compact'
            ? bridge.compactConversation(id, {
                runId,
                sessionId: 'existing',
                workspaceRef,
                configuration: status.conversationConfiguration,
                sessionCompatibilityFingerprint: status.sessionCompatibilityFingerprint,
              })
            : operation === 'scheduled'
              ? bridge.sendScheduledTaskMessage({
                  conversationId: id,
                  runId,
                  workspacePath: claudeConfigDir,
                  taskId: 'task',
                  taskRevision: 1,
                  readRoots: [],
                  message: 'first',
                })
              : bridge.sendMessage('first', id, { runId, callerHandlesFailure: true })
        await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce())
        const stop = bridge.abort(id, runId, true)
        reject(Error('stopped'))
        await expect(pending).rejects.toThrow('stopped')
        expect(state.getRun(id, runId)?.status).toBe('cancelled')
        release()
        await stop
        expect(
          send.mock.calls.filter(
            ([name, r]) => name === agentIpcEvents.runStatus && r.status === 'cancelled',
          ),
        ).toHaveLength(1)
        expect(cancelForRun).toHaveBeenCalledOnce()
        expect(cancel).toHaveBeenCalledOnce()
        expect(bridge['runtime'].hasCancellationReservation(id, runId)).toBe(false)
        vi.spyOn(LocalClaudeCodeBackend.prototype, 'sendMessage').mockResolvedValueOnce(undefined)
        await bridge.sendMessage('second', id, { runId: 'next' })
        await bridge.abort(id, 'next', true)
        expect(state.getRun(id, 'next')?.status).toBe('cancelled')
      } finally {
        release()
        await bridge.destroy()
        vi.restoreAllMocks()
      }
    },
  )
  it('R1 rejects the real credential-less Claude start and forwards its reason', async () => {
    const { bridge, send } = createBridge({ cancelForRun: vi.fn() })
    bridge.reconfigure({ apiKey: '', sessionCompatibilityFingerprint: 'no-key' })
    try {
      const id = 'agent-1-credentials',
        runId = 'no-key'
      await expect(
        bridge.sendMessage('hello', id, {
          runId,
          callerHandlesFailure: true,
          interactiveLocalMessage: true,
          runtimeBinding: { kind: 'claude-code' },
        }),
      ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' })
      expect(queryMock).not.toHaveBeenCalled()
      expect(bridge.isBusy(id)).toBe(false)
      expect(send).toHaveBeenCalledWith(
        agentIpcEvents.runStatus,
        expect.objectContaining({
          runId,
          status: 'failed',
          errorCode: 'AUTH_REQUIRED',
          errorMessage: expect.stringContaining('API Key'),
        }),
      )
      expect(send.mock.calls.filter(([name]) => name === agentIpcEvents.error)).toHaveLength(0)
    } finally {
      await bridge.destroy()
    }
  })
  it.each(['once', 'persistent', 'handoff'])(
    'R1 revokes the trusted session before settling stop (%s)',
    async (fault) => {
      const path = join(claudeConfigDir, fault + '.json')
      const state = new AgentRuntimeStateStore(path)
      await state.load()
      let release!: () => void
      const prepare = vi.fn(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ reset: true, prompt: '' })
          }),
      )
      const { bridge, send } = createBridge(
        { cancelForRun: vi.fn() },
        state,
        undefined,
        undefined,
        { prepare } as never,
      )
      const id = 'agent-1-revoke',
        runId = 'stop',
        configuration = createDefaultAgentConversationConfiguration()
      const workspaceRef = { kind: 'local' as const, path: claudeConfigDir }
      bridge.restoreConversation(id, null, configuration, null, [], { kind: 'codex' })
      const fingerprint = bridge.getStatus(id).sessionCompatibilityFingerprint!
      if (fault !== 'handoff')
        await state.rememberSession({
          conversationId: id,
          sessionId: 'old',
          runtimeBindingKey: 'codex',
          workspaceKey: workspaceRef.path,
          compatibilityFingerprint: fingerprint,
          updatedAt: Date.now(),
        })
      const context = {
        workspaceRef,
        interactiveLocalMessage: true as const,
        configuration,
        sessionCompatibilityFingerprint: fingerprint,
      }
      try {
        const pending = bridge.sendMessage('stop', id, {
          ...context,
          runId,
          sessionId: fault === 'handoff' ? null : 'old',
        })
        await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce())
        await Promise.all([bridge.abort(id, runId), bridge.abort(id, runId)])
        const cancelling = send.mock.calls.filter(
          ([name, r]) => name === agentIpcEvents.runStatus && r.status === 'cancelling',
        )
        const write = vi.spyOn(state as never, 'persist')
        if (fault === 'once') write.mockRejectedValueOnce(Error('disk'))
        if (fault === 'persistent') write.mockRejectedValue(Error('disk'))
        release()
        const error = await pending.catch((e) => e as Error)
        expect(cancelling).toHaveLength(1)
        expect(state.getSession(id)).toBeNull()
        expect(send).toHaveBeenCalledWith(
          agentIpcEvents.stream,
          expect.objectContaining({
            subtype: 'runtime-selected',
            runId,
            sessionCompatibilityFingerprint: null,
          }),
        )
        expect(state.getRun(id, runId)?.status).toBe('cancelled')
        if (fault === 'persistent') {
          expect(error).toMatchObject({ message: expect.stringContaining('撤销') })
          expect(write).toHaveBeenCalledTimes(2)
        } else {
          expect(write).toHaveBeenCalledTimes(fault === 'once' ? 2 : 1)
          const cold = new AgentRuntimeStateStore(path)
          await cold.load()
          expect(cold.getSession(id)).toBeNull()
          expect(cold.getRun(id, runId)).toMatchObject({ contextReset: true, status: 'cancelled' })
        }
        write.mockRestore()
        await expect(
          bridge.sendMessage('retry', id, { ...context, sessionId: 'old' }),
        ).rejects.toThrow('无法在当前工作区')
      } finally {
        release?.()
        vi.restoreAllMocks()
        await bridge.destroy()
      }
    },
  )
  it.each(['design', 'work'] as const)(
    'retains ordinary per-turn access for capability %s',
    async (mode) => {
      let permission: 'full' | 'auto' | 'strict' = 'full'
      const { bridge } = createBridge(
        { getMode: () => permission, cancelForRun: vi.fn() },
        undefined,
        undefined,
        async () => 'SYNC_ADDRESS',
      )
      const id = 'agent-1-cap'
      const executionRoot =
        mode === 'design' ? join(claudeConfigDir, '.cclink-studio/capabilities/demo') : undefined
      const finishRun = vi.fn(async () => {})
      bridge.setRunBindings([
        {
          prepareRun: async () => ({
            kind: 'capability',
            capability: { id: 'demo', mode },
            executionRoot,
            contextText: 'CAPABILITY_CONTEXT',
          }),
          finishRun,
        },
      ])
      const send = vi
        .spyOn(LocalClaudeCodeBackend.prototype, 'sendMessage')
        .mockImplementation(async function (this: LocalClaudeCodeBackend) {
          this['emit']('complete', { result: 'ok' })
        })
      try {
        for (const next of ['full', 'auto', 'strict'] as const) {
          permission = next
          const runId = 'run-' + next
          await bridge.sendMessage('请给我项目同步地址', id, {
            runId,
            interactiveLocalMessage: true,
            workspaceRef: { kind: 'local', path: claudeConfigDir },
          })
          const [text, options] = send.mock.calls.at(-1)!
          expect(text).toContain('CAPABILITY_CONTEXT')
          expect(text).toContain('SYNC_ADDRESS')
          expect(options).toMatchObject({
            permissionMode: next,
            workspacePath: executionRoot ?? claudeConfigDir,
          })
          expect(options?.execution).toBe(executionRoot ? 'capability-definition' : undefined)
          expect(options).not.toHaveProperty('affairDiscussion')
          await vi.waitFor(() =>
            expect(finishRun).toHaveBeenCalledWith(
              expect.objectContaining({ runId, failed: false }),
            ),
          )
        }
        expect(finishRun).toHaveBeenCalledTimes(3)
      } finally {
        send.mockRestore()
        await bridge.destroy()
      }
    },
  )
  it.each(['failed', 'succeeded', 'cancelled'] as const)(
    'R1 pairs hooks once when %s cannot persist',
    async (status) => {
      const state = new AgentRuntimeStateStore()
      const { bridge, send } = createBridge({ cancelForRun: vi.fn() }, state)
      const id = 'agent-1-disk',
        runId = 'disk'
      const finishRun = vi.fn(async () => {}),
        afterRun = vi.fn(async () => {})
      bridge.setRunObserver({ beforeRun: async () => {}, afterRun })
      bridge.setRunBindings([
        {
          prepareRun: async () => ({
            kind: 'affair-discussion' as const,
            policy: {} as never,
            contextText: '',
          }),
          finishRun,
        },
      ])
      const persist = state['persist'].bind(state)
      vi.spyOn(state as never, 'persist').mockImplementation(async () => {
        if (state.getRun(id, runId)?.status === status) throw Error('disk')
        return persist()
      })
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(LocalClaudeCodeBackend.prototype, 'sendMessage').mockImplementationOnce(async () => {
        if (status === 'failed') throw Error('startup')
        if (status === 'succeeded')
          await bridge['handleRuntimeEvent']({
            conversationId: id,
            runId,
            type: 'complete',
            data: { result: 'ok' },
          })
      })
      try {
        await bridge
          .sendMessage('test', id, {
            runId,
            workspaceRef: { kind: 'local', path: claudeConfigDir },
          })
          .catch(() => {})
        if (status === 'cancelled') await bridge.abort(id, runId, true).catch(() => {})
        expect(state.getRun(id, runId)?.status).toBe(status)
        expect(finishRun).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ runId, failed: status !== 'succeeded' }),
        )
        expect(afterRun).toHaveBeenCalledExactlyOnceWith({ runId })
        expect(bridge['runCleanups'].size).toBe(0)
        expect(log).toHaveBeenCalled()
        expect(
          send.mock.calls.filter(
            ([name, r]) => name === agentIpcEvents.runStatus && r.status === status,
          ),
        ).toHaveLength(1)
      } finally {
        vi.restoreAllMocks()
        await bridge.destroy()
      }
    },
  )
  it.each([4000, 4001])('R1 bounds and cleans external failures of length %i', async (length) => {
    const state = new AgentRuntimeStateStore()
    const { bridge, send } = createBridge({ cancelForRun: vi.fn() }, state)
    await state.beginRun({
      conversationId: 'agent-1-parent',
      runId: 'parent',
      workspaceKey: claudeConfigDir,
    })
    const reason = 'x'.repeat(length)
    const fail = vi
      .spyOn(LocalClaudeCodeBackend.prototype, 'sendMessage')
      .mockRejectedValueOnce(Error("Error invoking remote method 'a': Error: " + reason))
    try {
      await expect(
        bridge.startStudioRun({
          origin: 'session-delegation',
          source: { kind: 'delegation', from: 'agent-1-parent' },
          conversationId: 'agent-1-child',
          title: '委派',
          text: '检查',
          context: {
            workspaceRef: { kind: 'local', path: claudeConfigDir },
            interactiveLocalMessage: true,
          },
        }),
      ).rejects.toThrow('xxx')
      const events = send.mock.calls.filter(([name]) => name === agentIpcEvents.externalRun)
      expect(parseAgentExternalRunEvent(events.at(-1)?.[1])?.failed).toBe(reason.slice(0, 4000))
    } finally {
      fail.mockRestore()
      await bridge.destroy()
    }
  })
  it('R1 keeps fixed Claude trust on default rotation and cold restore', async () => {
    const path = join(claudeConfigDir, 'fixed.json')
    const id = 'agent-1-pin',
      configuration = createDefaultAgentConversationConfiguration()
    const selection = {
      id: 'agent:connection:anthropic',
      generation: 'g1',
      provider: 'anthropic',
      model: 'fixed',
      effort: 'default',
    } as const
    const binding = { kind: 'claude-code', selection } as const
    for (const cold of [false, true]) {
      const state = new AgentRuntimeStateStore(path)
      await state.load()
      const { bridge } = createBridge({ cancelForRun: vi.fn() }, state)
      bridge['deps'].openCode = {
        connections: {
          preferred: () => selection,
          resolve: () => ({ item: { label: 'fixture' } }),
        },
      } as never
      try {
        bridge.restoreConversation(id, null, configuration, null, [], binding)
        const fingerprint = bridge.getStatus(id).sessionCompatibilityFingerprint!
        if (!cold)
          await state.rememberSession({
            conversationId: id,
            sessionId: 'native',
            runtimeBindingKey: 'claude-code',
            workspaceKey: null,
            compatibilityFingerprint: fingerprint,
            selection,
            updatedAt: Date.now(),
          })
        bridge.restoreConversation(id, 'native', configuration, fingerprint, [], binding)
        bridge.reconfigure({ apiKey: 'updated', sessionCompatibilityFingerprint: 'changed' })
        await state.flush()
        expect(bridge.getStatus(id).sessionId).toBe('native')
        expect(state.getSession(id)?.sessionId).toBe('native')
        bridge.restoreConversation(id, 'native', configuration, fingerprint, [], binding)
      } finally {
        await bridge.destroy()
      }
    }
  })
  it.each(['takeover', 'abort', 'failure'])(
    'R1 owns a Bot run during beginRun persistence %s',
    async (action) => {
      const state = new AgentRuntimeStateStore()
      const { bridge } = createBridge({ cancelForRun: vi.fn() }, state)
      const id = 'bot-worker-acad7b32-0450-491d-8832-641dfc6b6098',
        runId = 'bot-start'
      const supervisorRef = { scope: 'project', taskId: 'task-1', stepId: 'S1' } as const
      const workspaceRef = { kind: 'local', path: claudeConfigDir } as const
      let generation = 0
      bridge.setBotSessionTakeoverGuard({
        getManagedSession: () => ({
          ...supervisorRef,
          managedBy: 'bot',
          rootPath: workspaceRef.path,
          generation,
          enabled: true,
          mode: 'inplace-locked',
        }),
        assertDispatchable: vi.fn(),
        pauseOnUserTakeover: () => {
          generation++
        },
      })
      const input = {
        origin: 'bot-supervisor',
        conversationId: id,
        supervisorRef,
        generation,
        title: '任务',
        text: 'bot',
        context: { workspaceRef, runId, runtimeBinding: { kind: 'claude-code' } },
      } as const
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      vi.spyOn(state as never, 'persist').mockImplementationOnce(async () => {
        await gate
        if (action === 'failure') throw Error('disk')
      })
      const start = vi
        .spyOn(LocalClaudeCodeBackend.prototype, 'sendMessage')
        .mockResolvedValue(undefined)
      const first = bridge.startStudioRun(input).catch((e) => e as Error)
      try {
        await vi.waitFor(() => expect(state.getActiveRun(id)?.runId).toBe(runId))
        if (action === 'abort')
          expect((await bridge.abortBotRun(id, runId, input)).accepted).toBe(true)
        const second =
          action === 'takeover'
            ? bridge
                .sendMessage('user', id, {
                  workspaceRef,
                  interactiveLocalMessage: true,
                  runId: 'user',
                })
                .catch((e) => e as Error)
            : null
        release()
        expect(await first).toBeInstanceOf(Error)
        if (second) expect(await second).toMatchObject({ runId: 'user' })
        expect(bridge['botRuns'].has(id)).toBe(false)
        expect(start).toHaveBeenCalledTimes(second ? 1 : 0)
      } finally {
        release()
        await first
        vi.restoreAllMocks()
        await bridge.destroy()
      }
    },
  )
  it.each([1, 2])(
    'R2 drains memory and persists session reset across %i stopped preparations',
    async (count) => {
      const path = join(claudeConfigDir, 'runtime-' + count + '.json')
      const state = new AgentRuntimeStateStore(path)
      await state.load()
      const id = 'agent-1-memory'
      const confirmReset = vi.fn(async () => {
        expect(state.getSession(id)).toBeNull()
      })
      const confirmSent = vi.fn(async () => {})
      const prepare = vi.fn()
      const { bridge, send } = createBridge(
        { cancelForRun: vi.fn() },
        state,
        undefined,
        undefined,
        { prepare, confirmSent, confirmReset } as never,
      )
      const config = createDefaultAgentConversationConfiguration()
      const workspaceRef = { kind: 'local' as const, path: claudeConfigDir }
      bridge.restoreConversation(id, null, config, null, [], { kind: 'codex' })
      const fingerprint = bridge.getStatus(id).sessionCompatibilityFingerprint!
      await state.rememberSession({
        conversationId: id,
        sessionId: 'original',
        runtimeBindingKey: 'codex',
        workspaceKey: workspaceRef.path,
        compatibilityFingerprint: fingerprint,
        updatedAt: Date.now(),
      })
      const start = vi
        .spyOn(LocalCodexBackend.prototype, 'sendMessage')
        .mockResolvedValue(undefined)
      const context = {
        workspaceRef,
        interactiveLocalMessage: true as const,
        configuration: config,
        sessionCompatibilityFingerprint: fingerprint,
      }
      try {
        for (let i = 0; i < count; i++) {
          let release!: () => void
          const gate = new Promise<void>((resolve) => {
            release = resolve
          })
          prepare.mockImplementationOnce(async () => {
            await gate
            return { reset: true, prompt: '' }
          })
          const runId = 'stop-' + i
          const pending = bridge
            .sendMessage('stop', id, {
              ...context,
              runId,
              sessionId: i === 0 ? 'original' : null,
            })
            .catch((error: unknown) => error)
          try {
            await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(i + 1))
            await bridge.abort(id, runId)
            expect(bridge.isBusy(id)).toBe(true)
            expect(state.getRun(id, runId)?.status).toBe('cancelling')
            await expect(bridge.sendMessage('overlap', id, context)).rejects.toThrow('活动任务')
            await expect(bridge.handoff(id, { workspaceRef } as never, () => true)).rejects.toThrow(
              '已停止',
            )
            expect(() => bridge.resetSession(id)).toThrow('活动任务')
          } finally {
            release()
            await pending
          }
          expect(await pending).toMatchObject({ message: expect.stringContaining('取消') })
          expect(state.getRun(id, runId)?.status).toBe('cancelled')
          expect(bridge.isBusy(id)).toBe(false)
          expect(state.getSession(id)).toBeNull()
          expect(confirmReset).toHaveBeenCalledTimes(i + 1)
          expect(confirmSent).not.toHaveBeenCalled()
        }
        expect(start).not.toHaveBeenCalled()
        expect(send).toHaveBeenCalledWith(
          agentIpcEvents.stream,
          expect.objectContaining({
            subtype: 'runtime-selected',
            retiredSessionId: 'original',
            runId: 'stop-0',
          }),
        )
        const continuity = {
          recentMessages: [{ role: 'user' as const, text: 'PRE-RESET' }],
          tasks: [],
        }
        const reloaded = new AgentRuntimeStateStore(path)
        await reloaded.load()
        const restarted = createBridge({ cancelForRun: vi.fn() }, reloaded).bridge
        try {
          expect(reloaded.getSession(id)).toBeNull()
          const retry = {
            ...context,
            continuity,
            sessionId: null,
            runtimeBinding: { kind: 'codex' as const },
          }
          start.mockRejectedValueOnce(Error('startup failed'))
          await expect(
            restarted.sendMessage('failed', id, { ...retry, runId: 'failed' }),
          ).rejects.toThrow('startup failed')
          await restarted.sendMessage('after reload', id, { ...retry, runId: 'after' })
          expect(start.mock.calls.map(([, o]) => o?.continuity)).toEqual([undefined, undefined])
          expect(reloaded.getRun(id, 'stop-0')).toMatchObject({
            status: 'cancelled',
            contextReset: true,
          })
          start.mockClear()
          expect(() =>
            restarted.restoreConversation(
              id,
              'original',
              config,
              fingerprint,
              [],
              { kind: 'codex' },
              workspaceRef.path,
            ),
          ).toThrow('无法在当前工作区')
        } finally {
          await restarted.destroy()
        }
        await expect(
          bridge.sendMessage('forged', id, { ...context, sessionId: 'forged' }),
        ).rejects.toThrow('无法在当前工作区')
        prepare.mockResolvedValueOnce({ reset: false, prompt: '' })
        await expect(
          bridge.sendMessage('next', id, {
            ...context,
            continuity,
            sessionId: null,
            runId: 'next',
          }),
        ).resolves.toMatchObject({ runtimeSessionMode: 'new' })
        expect(start).toHaveBeenCalledOnce()
        expect(bridge.getStatus(id).sessionId).toBeNull()
        expect(start.mock.calls[0][1]?.continuity).toBeUndefined()
        expect(confirmSent).not.toHaveBeenCalled()
        await bridge['handleRuntimeEvent']({
          type: 'stream',
          conversationId: id,
          runId: 'next',
          data: { protocol: 'studio-agent-event-v1', event: { type: 'text-delta', text: 'ok' } },
        })
        expect(confirmSent).toHaveBeenCalledWith(id, 'next')
      } finally {
        start.mockRestore()
        await bridge.destroy()
      }
    },
  )

  it.each(['cancelled', 'fresh', 'failed'])(
    'R3 reconciles a missed reset with ledger trust on reload and restart: %s',
    async (mode) => {
      const initial = await rendererChat()
      const { id } = initial
      initial.store().addUserMessage('PRE-RESET', id)
      initial.store().submitUserMessage('TRIGGER', id, [])
      const runId = initial.store().beginRun(id)
      const snapshot = initial.chat()
      const path = join(claudeConfigDir, mode + '-r3.json')
      const state = new AgentRuntimeStateStore(path)
      await state.load()
      await state.beginRun({ conversationId: id, runId, workspaceKey: null })
      await state.clearConversation(id, runId)
      const fresh = mode === 'fresh'
      if (fresh)
        await state.rememberSession({
          conversationId: id,
          sessionId: 'fresh',
          compatibilityFingerprint: 'a'.repeat(64),
          workspaceKey: null,
          runtimeBindingKey: 'codex',
          updatedAt: Date.now(),
        })
      await state.finishRun(id, runId, mode === 'failed' ? 'failed' : 'cancelled')
      const cold = new AgentRuntimeStateStore(path)
      await cold.load()
      for (const ledger of [state, cold]) {
        const { store, chat, buildConversationContinuity } = await rendererChat()
        store().hydrateFromWorkspaceState({
          conversations: { [id]: snapshot },
          conversationOrder: [id],
          activeConversationId: id,
        })
        store().setSessionId(fresh ? 'fresh' : 'old', id, 'a'.repeat(64))
        store().applyRuntimeRunStatus(ledger.getRun(id, runId))
        expect(chat().sessionId).toBe(fresh ? 'fresh' : null)
        expect(chat().sessionCompatibilityFingerprint).toBe(fresh ? 'a'.repeat(64) : null)
        store().addUserMessage('AFTER', id)
        const history = JSON.stringify(buildConversationContinuity(chat(), 'next'))
        expect(history).toContain('TRIGGER')
        expect(history).toContain('AFTER')
        expect(history).not.toContain('PRE-RESET')
      }
    },
  )

  it.each([false, true])(
    'R3 delivers post-reset requirements, todos and recent messages on handoff (quota %s)',
    async (quota) => {
      const state = new AgentRuntimeStateStore()
      const prepare = vi
        .fn()
        .mockResolvedValueOnce({ reset: true, prompt: '' })
        .mockResolvedValue({ reset: false, prompt: '' })
      const { bridge, send } = createBridge(
        { cancelForRun: vi.fn() },
        state,
        undefined,
        undefined,
        {
          prepare,
        } as never,
      )
      const { store, chat, id, buildConversationContinuity } = await rendererChat(true)
      if (quota) {
        await state.beginRun({ conversationId: id, runId: 'prior', workspaceKey: claudeConfigDir })
        await state.clearConversation(id, 'prior')
        await state.finishRun(id, 'prior', 'cancelled')
        store().reconcileRuntimeStatus(bridge.getStatus(id), id)
      }
      store().addUserMessage('PRE-RESET', id)
      store().submitUserMessage('NEW-REQUIREMENT', id, [])
      const resetId = store().beginRun(id)
      const workspaceRef = { kind: 'local' as const, path: claudeConfigDir }
      const continuity = buildConversationContinuity(chat(), 'reset')
      const codex = vi
        .spyOn(LocalCodexBackend.prototype, 'sendMessage')
        .mockResolvedValue(undefined)
      vi.spyOn(selection, 'selectAutomaticTaskAgent').mockResolvedValue({
        binding: { kind: 'codex' },
        reason: 'CODEX_READY',
      })
      queryMock.mockReturnValue({
        close: vi.fn(),
        getContextUsage: async () => null,
        async *[Symbol.asyncIterator]() {
          yield { type: 'system', subtype: 'init', session_id: 'fresh' }
          yield {
            type: 'result',
            subtype: 'success',
            is_error: false,
            session_id: 'fresh',
            result: 'ok',
          }
        },
      })
      try {
        await bridge.sendMessage('reset', id, {
          workspaceRef,
          continuity,
          runId: resetId,
          sessionId: null,
          interactiveLocalMessage: true,
        })
        await vi.waitFor(() => expect(bridge.getRunStatus(id, resetId)?.status).toBe('succeeded'))
        expect(state.getSession(id)?.sessionId).toBe('fresh')
        if (!quota) store().setSessionId(null, id, null)
        store().startStreamingMessage('reply', id)
        store().appendContentBlock({ type: 'text', text: 'NEW-REPLY' }, id)
        store().appendContentBlock(
          {
            type: 'tool_use',
            id: 't',
            name: 'TodoWrite',
            input: { todos: [{ content: 'NEW-TASK', status: 'pending' }] },
          },
          id,
        )
        if (quota) {
          for (let i = 0; i < 501; i++) {
            await state.beginRun({ conversationId: 'other', workspaceKey: null, runId: String(i) })
            await state.finishRun('other', String(i), 'succeeded')
          }
          expect(state.getRun(id, 'prior')).toBeNull()
          // A reloading view may catch complete before its reconciliation response.
          // The normal adapter ignores terminal runStatus after complete clears activeRunId.
          const events = '../../renderer/src/bootstrap/use-agent-stream-events'
          const { applyAgentCompleteToStore, applyAgentRunStatusToStore } = await import(events)
          for (const [channel, data] of send.mock.calls) {
            if (channel === agentIpcEvents.complete) applyAgentCompleteToStore(data)
            if (channel === agentIpcEvents.runStatus)
              applyAgentRunStatusToStore(parseAgentRunStatusEvent(data))
          }
        } else store().applyRuntimeRunStatus(bridge.getRunStatus(id, resetId))
        store().finishStreamingMessage(id)
        const receipt = await bridge.sendMessage('resume', id, {
          workspaceRef,
          continuity: buildConversationContinuity(chat(), 'resume'),
          runId: 'resume',
          sessionId: 'fresh',
          sessionCompatibilityFingerprint: bridge.getStatus(id).sessionCompatibilityFingerprint,
          interactiveLocalMessage: true,
        })
        expect(receipt.runtimeSessionMode).toBe('resumed')
        await vi.waitFor(() => expect(bridge.getRunStatus(id, 'resume')?.status).toBe('succeeded'))
        if (quota) {
          const quotaRun = await state.beginRun({
            conversationId: id,
            runId: 'quota',
            workspaceKey: workspaceRef.path,
          })
          bridge['turnSources'].register(
            state,
            quotaRun,
            'after',
            { kind: 'user' },
            { messages: [], forward: [] },
          )
          await state.finishRun(id, 'quota', 'failed', { code: 'quota_exhausted' })
        }
        await bridge.handoff(
          id,
          {
            workspaceRef,
            from: 'claude-code',
            targets: ['codex'],
            quotaRunId: quota ? 'quota' : undefined,
          },
          () => true,
        )
        store().updateHandoff(id, { sessionId: null, runtimeBinding: { kind: 'codex' } })
        store().addSystemMessage('handoff', id, { origin: 'handoff' })
        const context = {
          workspaceRef,
          continuity: buildConversationContinuity(chat(), 'after'),
          sessionId: null,
          interactiveLocalMessage: true as const,
          runtimeBinding: { kind: 'codex' as const },
        }
        await bridge.sendMessage('after', id, context)
        await bridge.sendMessage('ordinary', 'agent-2-other', context)
        expect(codex.mock.calls[1][1]?.continuity).toEqual(context.continuity)
        const passed = JSON.stringify(codex.mock.calls[0][1]?.continuity ?? {})
        expect(passed).not.toContain('PRE-RESET')
        for (const text of ['NEW-REQUIREMENT', 'NEW-REPLY', 'NEW-TASK'])
          expect(passed).toContain(text)
      } finally {
        vi.restoreAllMocks()
        await bridge.destroy()
      }
    },
  )
  it('R2 finishes and drains a stopped turn despite a failed cancelling write', async () => {
    const state = new AgentRuntimeStateStore(),
      cancelForRun = vi.fn(),
      drain = vi.fn(async () => {})
    const { bridge, send } = createBridge({ cancelForRun }, state, drain)
    const id = 'agent-1-disk-stop',
      runId = 'stop'
    const query = createBlockingQuery()
    queryMock.mockReturnValueOnce(query)
    const afterRun = vi.fn(async () => {})
    bridge.setRunObserver({ beforeRun: async () => {}, afterRun })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await bridge.sendMessage('first', id, {
        runId,
        sessionId: null,
        workspaceRef: { kind: 'local', path: claudeConfigDir },
      })
      vi.spyOn(state as never, 'persist').mockRejectedValueOnce(Error('disk'))
      await expect(bridge.abort(id, runId)).resolves.toMatchObject({ accepted: true })
      expect(state.getRun(id, runId)?.status).toBe('cancelling')
      query.releaseDone()
      await vi.waitFor(() => expect(state.getRun(id, runId)?.status).toBe('cancelled'))
      expect(afterRun).toHaveBeenCalledOnce()
      expect(cancelForRun).toHaveBeenCalledOnce()
      expect(drain).toHaveBeenCalledOnce()
      expect(log).toHaveBeenCalled()
      expect(
        send.mock.calls.filter(
          ([name, r]) => name === agentIpcEvents.runStatus && r.status === 'cancelled',
        ),
      ).toHaveLength(1)
      vi.spyOn(LocalClaudeCodeBackend.prototype, 'sendMessage').mockResolvedValueOnce(undefined)
      await expect(bridge.sendMessage('retry', id, { runId: 'next' })).resolves.toMatchObject({
        runId: 'next',
      })
    } finally {
      query.releaseDone()
      vi.restoreAllMocks()
      await bridge.destroy()
    }
  })
  it.each(['throw', 'error', 'complete'])(
    'R2 sanitizes %s before receipt, terminal broadcast and disk',
    async (kind) => {
      const path = join(claudeConfigDir, 'redact-' + kind + '.json')
      const state = new AgentRuntimeStateStore(path)
      await state.load()
      const { bridge, send } = createBridge({ cancelForRun: vi.fn() }, state)
      const id = 'agent-1-redact',
        runId = 'redact'
      const message =
        'network http://127.0.0.1/mcp?session=MOCK_PARAMETER Authorization: Bearer MOCK_HEADER'
      vi.spyOn(LocalClaudeCodeBackend.prototype, 'sendMessage').mockImplementationOnce(async () => {
        if (kind === 'throw')
          throw Object.assign(Error(message), { code: 'MANAGED_RUNTIME_MISSING' })
        await bridge['handleRuntimeEvent']({
          conversationId: id,
          runId,
          type: kind === 'error' ? 'error' : 'complete',
          data:
            kind === 'error'
              ? { type: 'error', message }
              : { type: 'result', is_error: true, result: message, errors: [message] },
        })
      })
      try {
        const result = await bridge
          .sendMessage('first', id, { runId, callerHandlesFailure: true })
          .catch((e) => e)
        const cold = new AgentRuntimeStateStore(path)
        await cold.load()
        const record = cold.getRun(id, runId)
        expect(record?.status).toBe('failed')
        expect(
          [String(result), JSON.stringify(send.mock.calls), JSON.stringify(record)].join(' '),
        ).not.toMatch(/MOCK_PARAMETER|MOCK_HEADER/)
        if (kind === 'throw')
          expect(record).toMatchObject({
            startRejected: true,
            errorCode: 'MANAGED_RUNTIME_MISSING',
          })
        else expect(record).not.toHaveProperty('startRejected')
      } finally {
        vi.restoreAllMocks()
        await bridge.destroy()
      }
    },
  )

  it.each(['observer', 'work'])('pairs a late %s registration exactly once', async (stage) => {
    const { bridge } = createBridge({ cancelForRun: vi.fn() })
    const id = 'agent-1-work',
      runId = 'late'
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const beforeRun = vi.fn(async () => {
      if (stage === 'observer') await gate
    })
    const afterRun = vi.fn(async () => {})
    let running = false
    const prepareRun = vi.fn(async () => {
      await gate
      running = true
      return { kind: 'affair-discussion' as const, policy: {} as never, contextText: '' }
    })
    const finishRun = vi.fn(async () => {
      running = false
    })
    bridge.setRunObserver({ beforeRun, afterRun })
    bridge.setRunBindings([{ prepareRun, finishRun }])
    try {
      const pending = bridge.sendMessage('stop', id, {
        runId,
        workspaceRef: { kind: 'local', path: claudeConfigDir },
      })
      await vi.waitFor(() =>
        expect(stage === 'observer' ? beforeRun : prepareRun).toHaveBeenCalledOnce(),
      )
      const rejection = expect(pending).rejects.toThrow('取消')
      await bridge.abort(id, runId, true)
      await rejection
      expect(bridge.getRunStatus(id, runId)?.status).toBe('cancelled')
      release()
      await vi.waitFor(() =>
        expect(stage === 'observer' ? afterRun : finishRun).toHaveBeenCalledOnce(),
      )
      expect(afterRun).toHaveBeenCalledExactlyOnceWith({ runId })
      if (stage === 'work')
        expect(finishRun).toHaveBeenCalledExactlyOnceWith({
          runId,
          failed: true,
          message: '已取消',
        })
      else expect(finishRun).not.toHaveBeenCalled()
      expect(running).toBe(false)
    } finally {
      release()
      await bridge.destroy()
    }
  })
  it('keeps the original session when the handoff selection no longer resolves', async () => {
    const state = new AgentRuntimeStateStore()
    const { bridge } = createBridge({ cancelForRun: vi.fn() }, state)
    const id = 'agent-default',
      workspaceRef = { kind: 'local' as const, path: claudeConfigDir }
    const selection = {
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      effort: 'off',
      id: 'agent:connection:deepseek',
      generation: 'g1',
    }
    bridge['deps'].openCode = {
      action: async () => ({
        configured: true,
        version: '2.6.4',
        model: selection.model,
        selection,
      }),
      connections: {
        preferred: () => selection,
        resolve: () => {
          throw Error('connection changed')
        },
      },
    } as never
    try {
      const configuration = createDefaultAgentConversationConfiguration()
      bridge.restoreConversation(
        id,
        null,
        configuration,
        null,
        [],
        { kind: 'codex' },
        workspaceRef.path,
      )
      const compatibilityFingerprint = bridge.getStatus(id).sessionCompatibilityFingerprint!
      await state.rememberSession({
        conversationId: id,
        sessionId: 'old',
        workspaceKey: workspaceRef.path,
        runtimeBindingKey: 'codex',
        compatibilityFingerprint,
        updatedAt: Date.now(),
      })
      bridge.restoreConversation(
        id,
        'old',
        configuration,
        compatibilityFingerprint,
        [],
        { kind: 'codex' },
        workspaceRef.path,
      )
      await expect(
        bridge.handoff(id, { from: 'codex', targets: ['opencode'], workspaceRef }, () => true),
      ).rejects.toThrow('connection changed')
      expect(state.getSession(id)?.sessionId).toBe('old')
      expect(bridge.getStatus(id).sessionId).toBe('old')
    } finally {
      await bridge.destroy()
    }
  })
  it('starts a UI background turn through the ordinary local bridge without a parent run', async () => {
    queryMock.mockImplementation(async function* () {
      yield { type: 'result', subtype: 'success', is_error: false, result: 'done' }
    })
    const state = new AgentRuntimeStateStore()
    const { bridge, send } = createBridge({ cancelForRun: vi.fn() }, state)
    const sessions: SessionOpenCoordinator = new SessionOpenCoordinator({
      state: () => state,
      bridge: () => bridge,
      getWindow: () =>
        ({
          isDestroyed: () => false,
          webContents: {
            send: (_: string, req: { requestId: string }) => {
              sessions.resolveOpenSession({
                ok: true,
                requestId: req.requestId,
                sessionId: 'agent-' + req.requestId,
              })
            },
          },
        }) as never,
    })
    try {
      const { conversationId, runId } = await sessions.startBackgroundSession(
        '/tmp',
        '后台开发',
        '检查当前实现',
        () => {},
      )
      expect(state.getRun(conversationId, runId)?.workspaceKey).toBe('/tmp')
      const event = send.mock.calls.find(([name]) => name === agentIpcEvents.externalRun)?.[1]
      expect(parseAgentExternalRunEvent(event)).toMatchObject({
        conversationId,
        runId,
        workspacePath: '/tmp',
        managedBy: 'user',
      })
      await vi.waitFor(() => expect(state.getRun(conversationId, runId)?.status).toBe('succeeded'))
    } finally {
      sessions.dispose()
      await bridge.destroy()
    }
  })

  it('binds a delegated user chat and refuses Bot and foreign sessions', async () => {
    queryMock.mockImplementation(async function* () {
      yield { type: 'result', subtype: 'success', is_error: false, result: 'done' }
    })
    const state = new AgentRuntimeStateStore()
    const { bridge, send } = createBridge({ cancelForRun: vi.fn() }, state)
    const input = {
      origin: 'session-delegation',
      source: { kind: 'delegation', from: 'agent-1-parent' },
      conversationId: 'agent-1-child',
      title: '委派',
      text: '检查',
      context: { workspaceRef: { kind: 'local', path: '/tmp' }, interactiveLocalMessage: true },
    } as const
    try {
      for (const conversationId of ['bot-worker-x', 'owner-desk-1', 'task-1'])
        await expect(bridge.startStudioRun({ ...input, conversationId })).rejects.toThrow(
          '普通用户',
        )
      await state.beginRun({
        conversationId: input.source.from,
        runId: 'parent',
        workspaceKey: '/tmp',
      })
      const { runId } = await bridge.startStudioRun(input)
      expect(state.getRun(input.conversationId, runId)?.workspaceKey).toBe('/tmp')
      const event = send.mock.calls.find(([name]) => name === agentIpcEvents.externalRun)?.[1]
      expect(parseAgentExternalRunEvent(event)).toMatchObject({
        origin: input.origin,
        text: input.text,
        workspacePath: '/tmp',
        managedBy: 'user',
      })
      expect(parseAgentExternalRunEvent({ ...event, managedBy: 'bot' })).toBeNull()
      await expect(
        bridge.startStudioRun({
          ...input,
          context: { workspaceRef: { kind: 'local', path: '/other' } },
        }),
      ).rejects.toThrow('其他工作空间')
    } finally {
      await bridge.destroy()
    }
  })

  it.each(['all', 'browser'] as const)(
    're-reads scope after async preparation before mounting terminals (%s)',
    async (scopeAfterPreparation) => {
      const { bridge } = createBridge({ cancelForRun: vi.fn() })
      const runtime = (
        bridge as unknown as {
          runtime: { getScope(id: string): unknown; sendMessage(...args: unknown[]): Promise<void> }
        }
      ).runtime
      const sent = vi.spyOn(runtime, 'sendMessage').mockResolvedValue(undefined)
      await bridge.sendMessage('看下报错', 'agent-default', {
        interactiveLocalMessage: true,
        runtimeBinding: { kind: 'claude-code' },
        workspaceRef: { kind: 'local', path: tmpdir() },
        resources: [
          {
            id: 'terminal:t',
            kind: 'terminal',
            label: 't',
            ref: { type: 'terminal', tabId: 'tab-t', terminalMount: 'key-t' },
          },
        ],
        onRunPrepared: async () => {
          vi.spyOn(runtime, 'getScope').mockReturnValue(
            scopeAfterPreparation === 'all'
              ? { kind: 'all' }
              : { kind: 'browser', instanceId: 'browser-a' },
          )
        },
      })
      expect(sent).toHaveBeenCalledOnce()
      expect((sent.mock.calls[0]![2] as { terminalMounts?: unknown }).terminalMounts).toEqual(
        scopeAfterPreparation === 'all' ? [{ ref: 't1', tabId: 'tab-t', key: 'key-t' }] : undefined,
      )
    },
  )

  it('retains the native session and hides memory tools through two unreadable turns', async () => {
    const workspace = await realpath(claudeConfigDir)
    const file = join(workspace, 'unreadable.json')
    await writeFile(file, '{')
    const memory = new MemoryAgent(
      new MemoryStore(file),
      async () => 'registered',
      () => true,
    )
    const { bridge } = createBridge(
      { cancelForRun: vi.fn() },
      undefined,
      undefined,
      undefined,
      memory,
    )
    const conversationId = 'agent-123-memory'
    const reset = vi.spyOn(bridge, 'resetSession')
    queryMock.mockReturnValue({
      close: vi.fn(),
      getContextUsage: async () => null,
      async *[Symbol.asyncIterator]() {
        yield { type: 'system', subtype: 'init', session_id: 'native-memory' }
        yield {
          type: 'result',
          subtype: 'success',
          is_error: false,
          session_id: 'native-memory',
          result: 'ok',
        }
      },
    })
    try {
      for (const runId of ['one', 'two']) {
        await bridge.sendMessage('继续', conversationId, {
          workspaceRef: { kind: 'local', path: workspace },
          runId,
          interactiveLocalMessage: true,
        })
        await vi.waitFor(
          () => expect(bridge.getRunStatus(conversationId, runId)?.status).toBe('succeeded'),
          { timeout: 5000 },
        )
        expect(bridge.getStatus(conversationId).sessionId).toBe('native-memory')
        expect(
          memory.isVisible({
            conversationId,
            agentRunId: runId,
            trustedWorkspace: { kind: 'local', workspaceKey: workspace, rootPath: workspace },
          }),
        ).toBe(false)
      }
      expect(reset).not.toHaveBeenCalled()
    } finally {
      await bridge.destroy()
    }
  })
  it('only injects personal references in the selected interactive runtime and workspace', async () => {
    const workspace = await realpath(claudeConfigDir)
    const store = new MemoryStore(join(workspace, 'memory.json'))
    await store.update((s) => {
      const folder = s.folders[0]
      folder.search = true
      saveNote(
        s,
        {
          folder: folder.id,
          title: '偏好',
          text: '先写结论',
          enabled: true,
          inject: true,
          agent: 'claude-code',
          workspace: 'registered',
        },
        '手写',
      )
    })
    const memory = new MemoryAgent(
      store,
      async (root) => (root === workspace ? 'registered' : 'other'),
      (b) => bridge.getRunStatus(b.conversation, b.run)?.status === 'running',
    )
    const { bridge } = createBridge(
      { cancelForRun: vi.fn() },
      undefined,
      undefined,
      undefined,
      memory,
    )
    queryMock.mockReturnValue({
      close: vi.fn(),
      getContextUsage: async () => null,
      async *[Symbol.asyncIterator]() {
        yield { type: 'result', subtype: 'success', is_error: false, session_id: 'q', result: 'ok' }
      },
    })
    try {
      for (const [i, interactive] of [true, false].entries()) {
        const conversation = 'agent-12' + i + '-memory'
        await bridge.sendMessage('记住，内容精简', conversation, {
          workspaceRef: { kind: 'local', path: workspace },
          runId: 'r' + i,
          ...(interactive ? { interactiveLocalMessage: true as const } : {}),
        })
        await vi.waitFor(() => expect(queryMock).toHaveBeenCalledTimes(i + 1))
        const prompt = queryMock.mock.calls[i][0].prompt
        const content = (await prompt[Symbol.asyncIterator]().next()).value.message.content
        expect(content.includes('先写结论')).toBe(interactive)
        expect(!!memory.review(conversation, 'r' + i, workspace)).toBe(interactive)
      }
    } finally {
      await bridge.destroy()
    }
  })
  it('supplies the verified sync address only for an explicit interactive local question', async () => {
    const workspace = await realpath(claudeConfigDir)
    const resolve = vi.fn(async () => 'https://github.com/example/diary.git')
    const { bridge } = createBridge({ cancelForRun: vi.fn() }, undefined, undefined, resolve)
    queryMock.mockReturnValue({
      close: vi.fn(),
      getContextUsage: async () => null,
      async *[Symbol.asyncIterator]() {
        yield { type: 'result', subtype: 'success', is_error: false, session_id: 'q', result: 'ok' }
      },
    })
    try {
      const context = {
        workspaceRef: { kind: 'local' as const, path: workspace },
        interactiveLocalMessage: true as const,
      }
      await bridge.sendMessage('我们这个空间的git地址是？', 'agent-123-ask', context)
      expect(resolve).toHaveBeenCalledWith(workspace)
      await vi.waitFor(() => expect(queryMock).toHaveBeenCalled())
      const prompt = queryMock.mock.calls[0][0].prompt
      expect((await prompt[Symbol.asyncIterator]().next()).value.message.content).toContain(
        'https://github.com/example/diary.git',
      )
      await bridge.sendMessage('看看今天的日记', 'agent-124-notes', context)
      expect(resolve).toHaveBeenCalledTimes(1)
    } finally {
      await bridge.destroy()
    }
  })

  it('projects the suggestion separately from the completed local run and transcript', async () => {
    const workspace = await realpath(claudeConfigDir)
    const { bridge, send } = createBridge({ cancelForRun: vi.fn() })
    const id = 'agent-123-abc'
    queryMock.mockReturnValue({
      close: vi.fn(),
      getContextUsage: async () => null,
      async *[Symbol.asyncIterator]() {
        yield { type: 'system', subtype: 'init', session_id: 's' }
        yield { type: 'result', subtype: 'success', is_error: false, session_id: 's', result: 'ok' }
        yield { type: 'prompt_suggestion', session_id: 's', suggestion: '检查布局' }
      },
    })
    try {
      await bridge.sendMessage('调整登录页', id, {
        workspaceRef: { kind: 'local', path: workspace },
        runId: 'source',
        interactiveLocalMessage: true,
      })
      await vi.waitFor(() =>
        expect(send).toHaveBeenCalledWith('agent:stream', {
          type: 'prompt_suggestion',
          runId: 'source',
          workspaceKey: workspace,
          conversationId: id,
          suggestion: '检查布局',
        }),
      )
      expect(bridge.getRunStatus(id, 'source')?.status).toBe('succeeded')
      expect(send.mock.calls.filter(([channel]) => channel === 'agent:complete')).toHaveLength(1)
    } finally {
      await bridge.destroy()
    }
  })

  it('publishes the canonical running record before a main-owned run can stream', async () => {
    const query = createBlockingQuery()
    queryMock.mockReturnValue(query)
    const { bridge, send } = createBridge({ cancelForRun: vi.fn() })

    await bridge.sendMessage('publish article', 'article-publishing-affair-1', {
      runId: 'run-launch-operation-1',
      workspaceRef: { kind: 'local', path: '/workspace/article' },
      sessionId: null,
    })

    expect(send).toHaveBeenCalledWith(
      'agent:runStatus',
      expect.objectContaining({
        conversationId: 'article-publishing-affair-1',
        runId: 'run-launch-operation-1',
        workspaceKey: '/workspace/article',
        status: 'running',
      }),
    )

    query.releaseDone()
    await bridge.destroy()
  })

  it('publishes a failed terminal record when a main-owned run cannot start', async () => {
    const { bridge, send } = createBridge({ cancelForRun: vi.fn() })
    const runtime = (bridge as never as { runtime: { isBusy: (id: string) => boolean } }).runtime
    vi.spyOn(runtime, 'isBusy').mockReturnValue(true)

    await expect(
      bridge.sendMessage('publish article', 'article-publishing-affair-1', {
        runId: 'run-launch-operation-failed',
        workspaceRef: { kind: 'local', path: '/workspace/article' },
        sessionId: null,
      }),
    ).rejects.toThrow('已有活动任务')

    await vi.waitFor(() =>
      expect(
        send.mock.calls
          .filter(([channel]) => channel === 'agent:runStatus')
          .map(([, record]) => record.status),
      ).toEqual(['running', 'failed']),
    )
    await bridge.destroy()
  })

  it('keeps each conversation on its starting mode until the next run', async () => {
    const queries = [createBlockingQuery(), createBlockingQuery(), createBlockingQuery()]
    for (const query of queries) queryMock.mockReturnValueOnce(query)
    let mode: 'strict' | 'full' | 'auto' = 'strict'
    const { bridge } = createBridge({ cancelForRun: vi.fn(), getMode: () => mode })
    const start = (id: string, runId: string) =>
      bridge.sendMessage('hello', id, {
        runId,
        workspaceRef: { kind: 'global' },
        sessionId: null,
      })
    try {
      await start('conversation-1', 'run-1')
      mode = 'full'
      await start('conversation-2', 'run-2')
      mode = 'auto'
      expect(bridge.getStatus('conversation-1').permissionMode).toBe('strict')
      expect(bridge.getStatus('conversation-2').permissionMode).toBe('full')
      await bridge.abort('conversation-1', 'run-1')
      queries[0].releaseDone()
      await vi.waitFor(() =>
        expect(bridge.getRunStatus('conversation-1', 'run-1')?.status).toBe('cancelled'),
      )
      await start('conversation-1', 'run-3')
      expect(bridge.getStatus('conversation-1').permissionMode).toBe('auto')
      expect(bridge.getStatus('conversation-2').permissionMode).toBe('full')
    } finally {
      for (const query of queries) query.releaseDone()
      await bridge.destroy()
    }
  })

  it('keeps an exact cancelled run occupied until the Runtime read loop exits', async () => {
    const query = createBlockingQuery()
    queryMock.mockReturnValue(query)
    const permissionManager = { cancelForRun: vi.fn(), requestConfirmation: vi.fn() }
    const { bridge, send } = createBridge(permissionManager)

    await bridge.sendMessage('first', 'conversation-1', {
      runId: 'run-1',
      workspaceRef: { kind: 'global' },
      sessionId: null,
    })
    await expect(bridge.abort('conversation-1', 'run-1')).resolves.toMatchObject({
      accepted: true,
      run: { status: 'cancelling' },
    })
    expect(bridge.getRunStatus('conversation-1', 'run-1')).toMatchObject({
      status: 'cancelling',
    })
    await expect(
      bridge.sendMessage('must be rejected', 'conversation-1', {
        runId: 'run-2',
        workspaceRef: { kind: 'global' },
        sessionId: null,
      }),
    ).rejects.toThrow('run-1')
    await expect(bridge.abort('conversation-1', 'run-1')).resolves.toMatchObject({
      accepted: true,
      run: { status: 'cancelling' },
    })
    expect(permissionManager.cancelForRun).toHaveBeenCalledWith('conversation-1', 'run-1')
    expect(query.close).toHaveBeenCalledTimes(1)

    query.releaseDone()
    await vi.waitFor(() =>
      expect(bridge.getRunStatus('conversation-1', 'run-1')).toMatchObject({
        status: 'cancelled',
        completedAt: expect.any(Number),
      }),
    )
    expect(send).toHaveBeenCalledWith(
      'agent:runStatus',
      expect.objectContaining({ runId: 'run-1', status: 'cancelled' }),
    )
    await bridge.destroy()
  })

  it('R3 drains a result received while abort is still rejecting', async () => {
    const query = createCancellationRaceQuery()
    queryMock.mockReturnValue(query)
    const { bridge } = createBridge({ cancelForRun: vi.fn() })
    const id = 'agent-1-race',
      runId = 'race'
    let refuse!: () => void
    const abort = vi.spyOn(LocalClaudeCodeBackend.prototype, 'abort').mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = () => reject(Error('late refusal'))
        }),
    )
    try {
      await bridge.sendMessage('first', id, { runId, workspaceRef: { kind: 'global' } })
      await bridge.abort(id, runId)
      query.releaseResult()
      await vi.waitFor(() => expect(query.getContextUsage).toHaveBeenCalled())
      query.releaseDone()
      await vi.waitFor(() => expect(bridge.getStatus(id).connected).toBe(false))
      refuse()
      await vi.waitFor(() => expect(bridge.getRunStatus(id, runId)?.status).toBe('cancelled'))
      expect(bridge.hasActiveWork()).toBe(false)
    } finally {
      refuse?.()
      abort.mockRestore()
      query.releaseDone()
      await bridge.destroy()
    }
  })
  it('R3 closes a rejected stop on natural completion without a second abort', async () => {
    const query = createCancellationRaceQuery()
    queryMock.mockReturnValue(query)
    const cancelForRun = vi.fn()
    const { bridge } = createBridge({ cancelForRun })
    const id = 'agent-1-stop',
      runId = 'retry-stop'
    const abort = vi
      .spyOn(LocalClaudeCodeBackend.prototype, 'abort')
      .mockRejectedValueOnce(Error('still running'))
    try {
      await bridge.sendMessage('first', id, {
        runId,
        sessionId: null,
        workspaceRef: { kind: 'global' },
      })
      await expect(bridge.abort(id, runId, true)).rejects.toThrow('still running')
      query.releaseResult()
      await vi.waitFor(() => expect(query.getContextUsage).toHaveBeenCalled())
      query.releaseDone()
      await vi.waitFor(() => expect(bridge.getStatus(id).connected).toBe(false))
      expect(bridge.getRunStatus(id, runId)?.status).toBe('succeeded')
      expect(bridge.canAbortRun(id, runId)).toBe(false)
      expect(abort).toHaveBeenCalledOnce()
      expect(bridge.hasActiveWork()).toBe(false)
      expect(cancelForRun).toHaveBeenCalledOnce()
    } finally {
      abort.mockRestore()
      query.releaseDone()
      await bridge.destroy()
    }
  })
  it('R3 reports a refused stop and restores the same exclusive running turn for retry', async () => {
    const query = createBlockingQuery()
    queryMock.mockReturnValue(query)
    const { bridge, send } = createBridge({ cancelForRun: vi.fn() })
    const { store, chat, id } = await rendererChat()
    send.mockImplementation((channel, record) => {
      if (channel === agentIpcEvents.runStatus) store().applyRuntimeRunStatus(record)
    })
    const runId = store().beginRun(id)
    const abort = vi
      .spyOn(LocalClaudeCodeBackend.prototype, 'abort')
      .mockRejectedValueOnce(Error('backend refused'))
    try {
      await bridge.sendMessage('first', id, {
        runId,
        workspaceRef: { kind: 'global' },
        sessionId: null,
      })
      await bridge.abort(id, runId)
      await vi.waitFor(() =>
        expect(bridge.getRunStatus(id, runId)).toMatchObject({
          status: 'running',
          errorCode: 'abort_failed',
          errorMessage: expect.stringContaining('backend refused'),
        }),
      )
      await vi.waitFor(() =>
        expect(chat()).toMatchObject({ loading: true, activeRunId: runId, runStatus: 'running' }),
      )
      expect(chat().messages.at(-1)?.rawText).toContain('backend refused')
      await expect(bridge.sendMessage('overlap', id, { runId: 'other' })).rejects.toThrow(runId)
      expect(bridge.canAbortRun(id, runId)).toBe(true)
      expect(bridge.canAbortRun(id, 'other')).toBe(false)
      await bridge.abort(id, runId)
      expect(bridge.canAbortRun(id, runId)).toBe(false)
      expect(abort).toHaveBeenCalledTimes(2)
      expect(chat().runStatus).toBe('cancelling')
      query.releaseDone()
      await vi.waitFor(() => expect(bridge.getRunStatus(id, runId)?.status).toBe('cancelled'))
      expect(bridge.canAbortRun(id, runId)).toBe(false)
    } finally {
      abort.mockRestore()
      query.releaseDone()
      await bridge.destroy()
    }
  })

  it('waits for Runtime exit and tool drain when cancellation races with a Runtime result', async () => {
    const query = createCancellationRaceQuery()
    queryMock.mockReturnValue(query)
    const runtimeStateStore = new AgentRuntimeStateStore()
    const originalMarkCancelling = runtimeStateStore.markCancelling.bind(runtimeStateStore)
    let releaseCancellingPersist!: () => void
    vi.spyOn(runtimeStateStore, 'markCancelling').mockImplementationOnce(
      async (conversationId, runId) => {
        const result = await originalMarkCancelling(conversationId, runId)
        await new Promise<void>((resolve) => {
          releaseCancellingPersist = resolve
        })
        return result
      },
    )
    let finishToolDrain!: () => void
    const cancelToolSession = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishToolDrain = resolve
        }),
    )
    const { bridge, send } = createBridge(
      { cancelForRun: vi.fn() },
      runtimeStateStore,
      cancelToolSession,
    )

    await bridge.sendMessage('first', 'conversation-1', {
      runId: 'run-1',
      workspaceRef: { kind: 'global' },
      sessionId: null,
    })
    const firstAbort = bridge.abort('conversation-1', 'run-1')
    await vi.waitFor(() =>
      expect(bridge.getRunStatus('conversation-1', 'run-1')).toMatchObject({
        status: 'cancelling',
      }),
    )

    expect(bridge.canAbortRun('conversation-1', 'run-1')).toBe(false)
    query.releaseResult()
    await vi.waitFor(() => expect(query.getContextUsage).toHaveBeenCalled())
    await Promise.resolve()

    expect(bridge.getRunStatus('conversation-1', 'run-1')).toMatchObject({
      status: 'cancelling',
      completedAt: null,
    })
    expect(
      send.mock.calls.some(
        ([channel, record]) => channel === 'agent:runStatus' && record?.status === 'cancelled',
      ),
    ).toBe(false)
    expect(bridge.getStatus('conversation-1').runId).toBe('run-1')

    releaseCancellingPersist()
    await expect(firstAbort).resolves.toMatchObject({
      accepted: true,
      run: { status: 'cancelling' },
    })
    await expect(bridge.abort('conversation-1', 'run-1')).resolves.toMatchObject({
      accepted: true,
      run: { status: 'cancelling' },
    })
    await expect(
      bridge.sendMessage('must remain blocked', 'conversation-1', {
        runId: 'run-2',
        workspaceRef: { kind: 'global' },
        sessionId: null,
      }),
    ).rejects.toThrow('run-1')

    query.releaseDone()
    await Promise.resolve()
    expect(bridge.getRunStatus('conversation-1', 'run-1')).toMatchObject({
      status: 'cancelling',
      completedAt: null,
    })

    finishToolDrain()
    await vi.waitFor(() =>
      expect(bridge.getRunStatus('conversation-1', 'run-1')).toMatchObject({
        status: 'cancelled',
        completedAt: expect.any(Number),
      }),
    )

    const cancelledEvents = send.mock.calls.filter(
      ([channel, record]) => channel === 'agent:runStatus' && record?.status === 'cancelled',
    )
    expect(cancelledEvents).toHaveLength(1)
    await bridge.destroy()
  })

  it('does not start cancellation when natural completion wins before cancelling is recorded', async () => {
    const query = createBlockingQuery()
    queryMock.mockReturnValue(query)
    const runtimeStateStore = new AgentRuntimeStateStore()
    const originalMarkCancelling = runtimeStateStore.markCancelling.bind(runtimeStateStore)
    const markCancelling = vi.spyOn(runtimeStateStore, 'markCancelling')
    const { bridge } = createBridge({ cancelForRun: vi.fn() }, runtimeStateStore)

    await bridge.sendMessage('first', 'conversation-1', {
      runId: 'run-1',
      workspaceRef: { kind: 'global' },
      sessionId: null,
    })
    markCancelling.mockImplementationOnce(async (conversationId, runId) => {
      await runtimeStateStore.finishRun(conversationId, runId, 'succeeded')
      return originalMarkCancelling(conversationId, runId)
    })

    await expect(bridge.abort('conversation-1', 'run-1')).resolves.toMatchObject({
      accepted: false,
      run: { status: 'succeeded' },
      error: '目标任务已自然结束',
    })
    query.releaseDone()
    await bridge.destroy()
  })

  it('keeps the run cancelling until in-flight Studio tools have drained', async () => {
    const query = createBlockingQuery()
    queryMock.mockReturnValue(query)
    let finishToolDrain!: () => void
    const cancelToolSession = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishToolDrain = resolve
        }),
    )
    const { bridge } = createBridge({ cancelForRun: vi.fn() }, undefined, cancelToolSession)

    await bridge.sendMessage('first', 'conversation-1', {
      runId: 'run-1',
      workspaceRef: { kind: 'global' },
      sessionId: null,
    })
    await bridge.abort('conversation-1', 'run-1')
    query.releaseDone()
    await Promise.resolve()

    expect(bridge.getRunStatus('conversation-1', 'run-1')).toMatchObject({
      status: 'cancelling',
      completedAt: null,
    })

    finishToolDrain()
    await vi.waitFor(() =>
      expect(bridge.getRunStatus('conversation-1', 'run-1')).toMatchObject({
        status: 'cancelled',
        completedAt: expect.any(Number),
      }),
    )
    await bridge.destroy()
  })

  it('lets App shutdown detach an unresponsive tool and repairs the run on restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cclink-agent-exit-'))
    temporaryDirectories.push(directory)
    const filePath = join(directory, 'state.json')
    const runtimeStateStore = new AgentRuntimeStateStore(filePath)
    await runtimeStateStore.load()
    const query = createBlockingQuery()
    queryMock.mockReturnValue(query)
    const cancelToolSession = vi.fn(() => new Promise<void>(() => undefined))
    const { bridge } = createBridge({ cancelForRun: vi.fn() }, runtimeStateStore, cancelToolSession)

    await bridge.sendMessage('first', 'conversation-1', {
      runId: 'run-never-settles',
      workspaceRef: { kind: 'global' },
      sessionId: null,
    })
    await bridge.abort('conversation-1', 'run-never-settles')
    query.releaseDone()
    await Promise.resolve()

    await expect(bridge.destroy({ waitForActiveRuns: false })).resolves.toBeUndefined()
    expect(runtimeStateStore.getRun('conversation-1', 'run-never-settles')).toMatchObject({
      status: 'cancelling',
      completedAt: null,
    })

    const restarted = new AgentRuntimeStateStore(filePath)
    await restarted.load()
    expect(restarted.getRun('conversation-1', 'run-never-settles')).toMatchObject({
      status: 'failed',
      errorCode: 'runtime_owner_lost',
      completedAt: expect.any(Number),
    })
  })

  it('forwards workspaceRef and exclusion flags so only ordinary Hosts-page chats receive host focus', async () => {
    const hostsDir = await mkdtemp(join(tmpdir(), 'cclink-hosts-ws-'))
    const projectDir = await mkdtemp(join(tmpdir(), 'cclink-project-ws-'))
    temporaryDirectories.push(hostsDir, projectDir)
    const unregister = registerHostAgentExposure({
      focusContext: (path) => (path === hostsDir ? 'HOST_FOCUS_HINT' : ''),
      environment: () => ({}),
      production: () => ({ known: true, any: false, match: () => null }),
    })
    const { bridge } = createBridge({ cancelForRun: vi.fn() })
    const runCompleted = async () => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'result', subtype: 'success', is_error: false, result: 'ok' }
      },
      close: vi.fn(),
    })
    queryMock.mockImplementation(() => runCompleted())
    try {
      const readSentContent = async (callIndex: number): Promise<string> => {
        const prompt = queryMock.mock.calls[callIndex][0].prompt
        return (await prompt[Symbol.asyncIterator]().next()).value.message.content
      }

      // 1. Ordinary interactive chat inside the Hosts workspace gets the focus hint
      await bridge.sendMessage('看看状态', 'agent-100-hosts', {
        runId: 'run-hosts',
        interactiveLocalMessage: true,
        workspaceRef: { kind: 'local', path: hostsDir },
        sessionId: null,
      })
      expect(await readSentContent(0)).toContain('HOST_FOCUS_HINT')

      // 2. Ordinary interactive chat in another project gets NO host focus hint
      await bridge.sendMessage('看看状态', 'agent-101-proj', {
        runId: 'run-proj',
        interactiveLocalMessage: true,
        workspaceRef: { kind: 'local', path: projectDir },
        sessionId: null,
      })
      expect(await readSentContent(1)).not.toContain('HOST_FOCUS_HINT')

      // 3. Restricted / non-ordinary runs even in the Hosts workspace get NO host focus hint
      await bridge.sendMessage('看看状态', 'agent-102-restricted', {
        runId: 'run-restricted',
        workspaceRef: { kind: 'local', path: hostsDir },
        disableBuiltinTools: true,
        allowedTools: [],
        sessionId: null,
      })
      expect(await readSentContent(2)).not.toContain('HOST_FOCUS_HINT')
    } finally {
      unregister()
      await bridge.destroy()
    }
  })
})

it.each(['delegation', 'omitted', 'user', 'new-session', 'wake'] as const)(
  'preserves the verified %s basis and prompt through a quota handoff',
  async (kind) => {
    const state = new AgentRuntimeStateStore()
    const reviews = new AiReviews(
      join(claudeConfigDir, 'audit'),
      async () => '',
      () => {},
    )
    const remember = vi.spyOn(reviews, 'remember')
    const begin = vi.spyOn(reviews, 'begin')
    const takeover = vi.fn()
    const open = new SessionOpenCoordinator({ getWindow: () => null, state: () => state })
    const memory = new MemoryAgent(
      new MemoryStore(join(claudeConfigDir, 'replay-memory.json')),
      async () => 'workspace',
      () => true,
    )
    const prepare = vi.spyOn(memory, 'prepare')
    const { bridge, send } = createBridge(
      { cancelForRun: vi.fn(), reviews },
      state,
      undefined,
      undefined,
      memory,
      takeover,
      open.reserveReplay.bind(open),
    )
    const runtime = bridge['runtime']
    const sent = vi.spyOn(runtime, 'sendMessage').mockResolvedValue(undefined)
    const choose = vi
      .spyOn(selection, 'selectAutomaticTaskAgent')
      .mockResolvedValue({ binding: { kind: 'codex' }, reason: 'ready' })
    const id = 'agent-9-child',
      from = 'agent-9-parent'
    const workspaceRef = { kind: 'local', path: '/tmp' } as const
    const context = {
      workspaceRef,
      interactiveLocalMessage: true,
      runId: 'quota',
      runtimeBinding: { kind: 'claude-code' },
    } as const
    const text = kind === 'user' ? '记住，回答简洁' : '记住，模型生成内容'
    const delegated = kind === 'delegation' || kind === 'omitted'
    try {
      await state.beginRun({ conversationId: from, runId: 'origin', workspaceKey: '/tmp' })
      reviews.remember(from, '授权范围')
      reviews.begin(from, 'origin', reviews.own(from))
      reviews.remember(id, '本人限制')
      remember.mockClear()
      if (kind === 'user') await bridge.sendMessage(text, id, context)
      else
        await bridge.startStudioRun({
          origin: 'session-delegation',
          conversationId: id,
          title: '检查',
          text,
          context,
          source:
            kind === 'wake'
              ? { kind: 'wake' }
              : { kind: kind === 'new-session' ? 'new-session' : 'delegation', from },
        })
      expect(memory.review(id, 'quota', workspaceRef.path)?.source).toBe(
        kind === 'user' ? '用户要求记住' : undefined,
      )
      const basis = begin.mock.calls.at(-1)![2].messages
      expect(basis).toEqual(
        kind === 'wake' ? ['本人限制'] : ['本人限制', kind === 'user' ? text : '授权范围'],
      )
      expect(
        send.mock.calls
          .filter(([event]) => event === agentIpcEvents.externalRun)
          .map(([, event]) => event.text),
      ).toEqual(kind === 'user' ? [] : [text])
      const failure = (await state.finishRun(id, 'quota', 'failed', { code: 'quota_exhausted' }))!
      bridge['forwardRunStatus'](failure)
      await bridge.handoff(
        id,
        { workspaceRef, from: 'claude-code', targets: ['codex'], quotaRunId: 'quota' },
        () => true,
      )
      reviews.forget(from)
      const replay = {
        ...context,
        runId: 'retry',
        runtimeBinding: { kind: 'codex' } as const,
        resendOf: 'quota',
      }
      await expect(bridge.sendMessage('篡改', id, replay)).rejects.toThrow('现场已变化')
      await expect(bridge.sendMessage(text, id, { ...replay, resendOf: 'origin' })).rejects.toThrow(
        '现场已变化',
      )
      expect(state.latestRunId(id)).toBe('quota')
      expect(sent).toHaveBeenCalledOnce()
      const guard = open.wake.guard
      guard.merge(from, id)
      guard.reserve(id, 'wake')
      await bridge.sendMessage('  ' + text, id, {
        ...replay,
        resendOf: kind === 'omitted' ? undefined : 'quota',
      })
      expect(guard.automatic(id, 'retry')).toBe(kind !== 'user')
      expect(guard['scopes'].get(id)?.advances.size).toBe(1)
      expect(sent).toHaveBeenCalledTimes(2)
      for (const [message] of sent.mock.calls)
        expect(message.includes(DELEGATED_TURN_GUIDANCE)).toBe(delegated)
      expect(begin.mock.calls.at(-1)![2].messages).toEqual(basis)
      expect(prepare.mock.calls.map((call) => call[2])).toEqual([kind === 'user' ? text : '', ''])
      expect(memory.review(id, 'retry', workspaceRef.path)).toBeUndefined()
      expect(takeover).toHaveBeenCalledTimes(kind === 'user' ? 1 : 0)
      expect(remember).toHaveBeenCalledTimes(kind === 'user' ? 1 : 0)
      expect(JSON.stringify(reviews.own(id))).not.toContain('模型生成内容')
      await state.finishRun(id, 'retry', 'succeeded')
      await expect(bridge.sendMessage(text, id, replay)).rejects.toThrow('现场已变化')
    } finally {
      open.dispose()
      choose.mockRestore()
      sent.mockRestore()
      await bridge.destroy()
    }
  },
)

it('accepts only confirmed user supplements for takeover and review', async () => {
  const state = new AgentRuntimeStateStore()
  const reviews = new AiReviews(
    join(claudeConfigDir, 'audit'),
    async () => '',
    () => {},
  )
  const takeover = vi.fn()
  const { bridge } = createBridge(
    { cancelForRun: vi.fn(), reviews },
    state,
    undefined,
    undefined,
    undefined,
    takeover,
  )
  const runtime = bridge['runtime']
  const id = 'agent-8-user',
    runId = 'original'
  const status = vi.spyOn(runtime, 'getStatus').mockReturnValue({ ...runtime.getStatus(id), runId })
  const supplement = vi.fn()
  const backend = vi.spyOn(runtime, 'getBackend').mockReturnValue({ supplement } as never)
  try {
    await state.beginRun({ conversationId: id, workspaceKey: '/tmp', runId })
    reviews.begin(id, runId, reviews.own(id))
    for (const result of ['rejected', 'unknown', 'received']) {
      supplement.mockResolvedValueOnce({ status: result })
      expect(
        await bridge.supplement(id, { runId, messageId: crypto.randomUUID(), content: result }),
      ).toEqual({ status: result })
    }
    expect(takeover).toHaveBeenCalledExactlyOnceWith(id)
    expect(reviews.own(id).messages).toEqual(['received'])
    expect(reviews.inherit(id, runId, 'child').messages).toEqual(['received'])
  } finally {
    status.mockRestore()
    backend.mockRestore()
    await bridge.destroy()
  }
})

it.each(['before-send', 'disconnect', 'accepted', 'returned'] as const)(
  'settles a real resume independently of beginRun and the eventual terminal result (%s)',
  async (phase) => {
    const { fixture } = await import('../session-delegation/local-test-fixture')
    const { open, c, state } = await fixture(undefined, '/tmp')
    const takeover = vi.fn()
    const { bridge } = createBridge(
      { cancelForRun: vi.fn(), getMode: () => 'strict' },
      state,
      undefined,
      undefined,
      undefined,
      takeover,
    )
    const runtime = bridge['runtime']
    const child = 'agent-2-child'
    const runId = 'resume'
    await state.finishRun(c.id, c.runId, 'succeeded')
    await state.beginRun({ conversationId: child, runId: 'target', workspaceKey: c.path })
    await state.finishRun(child, 'target', 'succeeded')
    const member = { child, turn: 'target', origin: 'local' as const, kind: 'delegated' as const }
    const {
      added: [row],
    } = await open.records.trackBatch({ parent: c.id, members: [member] })
    await open.records.transition([row.id], ['pending'], 'restart')
    const request = { operationId: 'resume', ids: [row.id] }
    const scope = { ...c, check: () => {} }
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const dispatch = vi.spyOn(runtime, 'sendMessage').mockImplementation(async () => {
      if (phase === 'accepted') {
        bridge['handleRuntimeEvent']({
          conversationId: c.id,
          runId,
          type: 'system',
          data: { subtype: 'supplement_ready' },
        })
        await blocked
      }
      if (phase !== 'returned') throw Error('disconnected')
    })
    const submit = (
      message: string,
      resumeAttempt: import('../session-delegation/restart-resume').ResumeAttempt,
    ) =>
      bridge.sendMessage(message, c.id, {
        runId: resumeAttempt.runId,
        interactiveLocalMessage: true,
        workspaceRef: { kind: 'local', path: c.path },
        runtimeBinding: { kind: 'codex' },
        sessionId: null,
        resumeAttempt,
      })
    try {
      if (phase === 'before-send') vi.spyOn(runtime, 'isBusy').mockReturnValueOnce(true)
      const resume = open.wake.resumptions
      const result = await resume.send(scope, runId, request, submit)
      release()
      expect(state.getRun(c.id, runId)?.permissionMode).toBe('strict')
      expect(takeover).toHaveBeenCalledWith(c.id)
      expect(dispatch).toHaveBeenCalledTimes(phase === 'before-send' ? 0 : 1)
      if (phase !== 'returned')
        await vi.waitFor(() => expect(state.getRun(c.id, runId)?.status).toBe('failed'))
      const { existing } = await open.records.trackBatch({ parent: c.id, members: [member] })
      if (phase === 'before-send') {
        expect(result.success).toBe(false)
        expect(existing[0].outcome).toBe('restart')
        dispatch.mockResolvedValueOnce()
        expect(
          (await resume.send(scope, 'retry', { ...request, operationId: 'retry' }, submit)).success,
        ).toBe(true)
      } else if (phase === 'disconnect') {
        expect(result).toMatchObject({ success: false, reason: 'unknown' })
        expect(existing[0].outcome).toBe('resume-unknown')
        expect(
          (await resume.send(scope, 'retry', { ...request, operationId: 'retry' }, submit)).success,
        ).toBe(false)
        expect(dispatch).toHaveBeenCalledOnce()
      } else {
        expect(result).toMatchObject({ success: true, configurationReceipt: { runId } })
        expect(existing[0].outcome).toBe('resumed')
      }
    } finally {
      release()
      open.dispose()
      await bridge.destroy({ waitForActiveRuns: false })
    }
  },
)

it('recognizes the built-in Claude preflight refusal even when sendMessage resolves', async () => {
  const { ResumeAttempt } = await import('../session-delegation/restart-resume')
  const conversationId = 'agent-1-parent'
  const runId = 'resume'
  const attempt = new ResumeAttempt(conversationId, runId, [], () => {})
  const backend = new LocalClaudeCodeBackend({} as never, {} as never, {} as never, {} as never, {
    credentialMode: 'studio-api-key',
  })
  backend.onEvent((type, data) => attempt.event({ conversationId, runId, type, data }))
  attempt.dispatch('claude-code', { conversationId, runId } as never)
  await backend.sendMessage('resume', { conversationId, runId })
  attempt.returned()
  expect((await attempt.result).outcome).toBe('restart')
})
