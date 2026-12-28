import { AiReviews } from '../agent-core/tools/ai-review'
import * as selection from './automatic-agent-selection'
import { DELEGATED_TURN_GUIDANCE } from '../agent-core/runtime/local-delegation-guidance'
import { MemoryStore, saveNote } from '../personal-memory/store'
import { MemoryAgent } from '../personal-memory/agent'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as claudeEnvironment from '../agent-core/runtime/claude-process-environment'
import { createDefaultAgentConversationConfiguration } from '../../shared/agent-role'
import { LocalClaudeCodeBackend } from '../agent-core/backends/local-claude-code-backend'
import { LocalCodexBackend } from '../agent-core/backends/local-codex-backend'
import { OwnerIdentityContext } from '../owner/owner-identity-context'
import { installDefaultClaudeTransport } from '../agent-core/runtime/claude-transport'
import { createMockClaudeTransport } from '../agent-core/runtime/claude-transport-test-helper'
import { agentIpcEvents, parseAgentExternalRunEvent } from '../../shared/ipc/agent'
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

describe('AgentBridge run lifecycle', () => {
  beforeEach(() => queryMock.mockReset())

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

  it('waits for pending Claude startup before releasing the old desk grant', async () => {
    let finishPreparation!: () => void
    const hold = new Promise<void>((resolve) => {
      finishPreparation = resolve
    })
    const preparing = vi
      .spyOn(claudeEnvironment, 'prepareClaudeConfigDirectory')
      .mockReturnValueOnce(hold)
    const { bridge } = createBridge({ cancelForRun: vi.fn() })
    const workspace = await realpath(claudeConfigDir)
    const ownerId = 'acad7b32-0450-491d-8832-641dfc6b6098'
    const id = 'owner-desk-' + ownerId
    bridge.setOwnerIdentity(
      new OwnerIdentityContext({
        profile: async () => ({ id: ownerId, status: 'active', name: '研究员', duty: '' }) as never,
        description: async () => '',
        memory: async () => ({ text: '', used: [] }),
        role: () => undefined,
        deskFiles: async () => ({
          workspace,
          readRoots: [join(workspace, 'report')],
          deniedRoots: [],
        }),
      }),
    )
    try {
      const run = bridge.sendMessage('查看报告', id, {
        runId: 'run-handoff',
        workspaceRef: { kind: 'local', path: workspace },
      })
      await vi.waitFor(() => expect(preparing).toHaveBeenCalled())
      const release = bridge.releaseOwnerDesk(id)
      await new Promise((resolve) => setImmediate(resolve))
      expect(bridge.getRunStatus(id, 'run-handoff')?.status).toBe('cancelling')
      finishPreparation()
      await Promise.all([run, release])
      expect(queryMock).not.toHaveBeenCalled()
      expect(bridge.getRunStatus(id, 'run-handoff')?.status).toBe('cancelled')
    } finally {
      finishPreparation()
      preparing.mockRestore()
      await bridge.destroy()
    }
  })

  it('passes the bound desk identity and physical project root to native Codex compaction', async () => {
    const store = new AgentRuntimeStateStore()
    const { bridge } = createBridge({ cancelForRun: vi.fn() }, store)
    const workspace = await realpath(claudeConfigDir)
    const workspaceKey = workspace + '/.'
    const ownerId = 'acad7b32-0450-491d-8832-641dfc6b6098'
    const id = 'owner-desk-' + ownerId
    const files = { workspace, readRoots: [join(workspace, 'report')], deniedRoots: [] }
    bridge.setOwnerIdentity(
      new OwnerIdentityContext({
        deskFiles: async () => files,
        profile: async () => undefined,
        role: () => undefined,
        description: async () => '',
        memory: async () => ({ text: '', used: [] }),
      }),
    )
    const compact = vi.spyOn(LocalCodexBackend.prototype, 'compact').mockResolvedValue()
    try {
      const configuration = createDefaultAgentConversationConfiguration()
      bridge.restoreConversation(id, null, configuration, null, [], { kind: 'codex' })
      const fingerprint = bridge.getStatus(id).sessionCompatibilityFingerprint!
      await store.rememberSession({
        conversationId: id,
        sessionId: 'codex-thread',
        compatibilityFingerprint: fingerprint,
        workspaceKey,
        runtimeBindingKey: 'codex',
        updatedAt: Date.now(),
      })
      await bridge.compactConversation(id, {
        runId: 'compact-desk',
        sessionId: 'codex-thread',
        configuration,
        sessionCompatibilityFingerprint: fingerprint,
        workspaceRef: { kind: 'local', path: workspaceKey },
      })
      expect(compact).toHaveBeenCalledWith(
        undefined,
        expect.objectContaining({
          conversationId: id,
          workspacePath: workspace,
          ownerSession: { ownerId, affairId: null },
          ownerDeskFiles: files,
        }),
      )
    } finally {
      compact.mockRestore()
      await bridge.destroy()
    }
  })

  it('drains a compaction still resolving desk grants and rejects new compactions during the commit', async () => {
    const store = new AgentRuntimeStateStore()
    const { bridge } = createBridge({ cancelForRun: vi.fn() }, store)
    const workspace = await realpath(claudeConfigDir)
    const id = 'owner-desk-test'
    const status = bridge.getStatus(id)
    const payload = {
      runId: 'compact-before-revocation',
      sessionId: 'old-native',
      sessionCompatibilityFingerprint: status.sessionCompatibilityFingerprint,
      workspaceRef: { kind: 'local' as const, path: workspace },
      configuration: status.conversationConfiguration,
    }
    await store.rememberSession({
      conversationId: id,
      sessionId: payload.sessionId,
      compatibilityFingerprint: status.sessionCompatibilityFingerprint!,
      runtimeBindingKey: 'claude-code',
      workspaceKey: workspace,
      updatedAt: Date.now(),
    })
    let resume!: () => void
    const gate = new Promise<void>((resolve) => {
      resume = resolve
    })
    const deskFiles = vi.fn(async () => {
      await gate
      return { workspace, readRoots: [join(workspace, 'old-grant')], deniedRoots: [] }
    })
    bridge.setOwnerIdentity(
      new OwnerIdentityContext({
        profile: async () => undefined,
        role: () => undefined,
        description: async () => '',
        memory: async () => ({ text: '', used: [] }),
        deskFiles,
      }),
    )
    try {
      const compact = bridge.compactConversation(id, payload)
      const rejected = expect(compact).rejects.toThrow('取消')
      await vi.waitFor(() => expect(deskFiles).toHaveBeenCalledOnce())
      const release = bridge.releaseOwnerDesk(id)
      await vi.waitFor(() => expect(store.getRun(id, payload.runId)?.status).toBe('cancelling'))
      resume()
      await Promise.all([rejected, release])
      expect(store.getRun(id, payload.runId)?.status).toBe('cancelled')
      await bridge.withClosedOwnerSessions([id], async () => {
        await expect(bridge.compactConversation(id, payload)).rejects.toThrow('正在切换')
      })
      expect(queryMock).not.toHaveBeenCalled()
    } finally {
      resume()
      await bridge.destroy()
    }
  })

  it('reports a failed desk cancellation and keeps the grant occupied', async () => {
    const query = createBlockingQuery()
    query.close.mockImplementationOnce(() => {
      throw Error('SDK close failed')
    })
    queryMock.mockReturnValue(query)
    const { bridge } = createBridge({ cancelForRun: vi.fn() })
    try {
      await bridge.sendMessage('start', 'conversation-1', {
        runId: 'run-close',
        workspaceRef: { kind: 'global' },
      })
      await expect(bridge.releaseOwnerDesk('conversation-1')).rejects.toThrow('SDK close failed')
      expect(bridge.getRunStatus('conversation-1', 'run-close')?.status).toBe('cancelling')
    } finally {
      query.releaseDone()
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

  it('permits a reviewed retry only after a failed cancellation releases the exact run', async () => {
    const query = createBlockingQuery()
    queryMock.mockReturnValue(query)
    const { bridge } = createBridge({ cancelForRun: vi.fn() })
    const id = 'agent-1-abc'
    const runId = 'run-retry'
    const abort = vi
      .spyOn(LocalClaudeCodeBackend.prototype, 'abort')
      .mockRejectedValueOnce(Error('backend refused'))
    try {
      await bridge.sendMessage('first', id, {
        runId,
        workspaceRef: { kind: 'global' },
        sessionId: null,
      })
      await expect(bridge.abort(id, runId, true)).rejects.toThrow('backend refused')
      expect(bridge.getRunStatus(id, runId)?.status).toBe('cancelling')
      expect(bridge.canAbortRun(id, runId)).toBe(true)
      expect(bridge.canAbortRun(id, 'other')).toBe(false)
      await bridge.abort(id, runId)
      expect(bridge.canAbortRun(id, runId)).toBe(false)
      expect(abort).toHaveBeenCalledTimes(2)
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

      await bridge.sendMessage('看看状态', 'agent-103-bot-affair', {
        runId: 'run-affair',
        workspaceRef: { kind: 'local', path: hostsDir },
        ownerExecutionId: 'exec-1',
        sessionId: null,
      })
      expect(await readSentContent(3)).not.toContain('HOST_FOCUS_HINT')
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
