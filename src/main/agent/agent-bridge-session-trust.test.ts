import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { AffairDirectoryService } from '../owner/affair-directory'
import { OwnerRuntime } from '../owner/owner-runtime'
import { OwnerMemoryService } from '../owner/owner-memory'
import { AgentBridge } from './agent-bridge'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'
import { createDefaultAgentConversationConfiguration } from '../../shared/agent-role'
import { installDefaultClaudeTransport } from '../agent-core/runtime/claude-transport'
import { createMockClaudeTransport } from '../agent-core/runtime/claude-transport-test-helper'
import { LocalCodexBackend } from '../agent-core/backends/local-codex-backend'

const claudeConfigDir = await mkdtemp(join(tmpdir(), 'studio-claude-bridge-test-'))
afterAll(() => {
  installDefaultClaudeTransport(null)
  return rm(claudeConfigDir, { recursive: true, force: true })
})

const queryMock = vi.hoisted(() => vi.fn())
vi.mock('./claude-code-detector', () => ({ detectLocalClaudeForOwnLogin: vi.fn() }))
vi.mock('./automatic-agent-selection', () => ({
  selectAutomaticTaskAgent: vi.fn(async () => ({
    binding: { kind: 'codex' },
    reason: 'CODEX_READY',
  })),
}))

installDefaultClaudeTransport(createMockClaudeTransport(queryMock))

function createMockQuery(
  sessionId: string,
  result: Record<string, unknown> = {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'ok',
  },
): AsyncIterable<unknown> & {
  close: ReturnType<typeof vi.fn>
  getContextUsage: ReturnType<typeof vi.fn>
} {
  return {
    close: vi.fn(),
    getContextUsage: vi.fn(async () => null),
    async *[Symbol.asyncIterator]() {
      yield { type: 'system', subtype: 'init', session_id: sessionId }
      yield result
    },
  }
}

function createBridge(
  runtimeStateStore?: AgentRuntimeStateStore,
  apiKey = 'test-key',
  send = vi.fn(),
  openCode?: import('../runtime-components/opencode-manager').OpenCodeManager,
  pdfEnabled = true,
): AgentBridge {
  return new AgentBridge(
    {
      isDestroyed: () => false,
      webContents: { send },
    } as never,
    null,
    {
      getPort: () => 39876,
      isModuleEnabled: (name: string) => name !== 'pdf' || pdfEnabled,
      getAllTools: () => [],
      getToolSessionTools: () => [],
      createToolSession: vi.fn(() => 'mcp-session'),
      releaseToolSession: vi.fn(),
      cancelToolSession: vi.fn(),
    } as never,
    { getMode: () => 'auto', requestConfirmation: vi.fn() } as never,
    {
      composeMcpConfig: () => ({
        mcpServers: {
          cclink_studio: { type: 'http', url: 'http://127.0.0.1:39876/mcp' },
        },
      }),
    } as never,
    null,
    {
      apiKey,
      claudeCodePath: '/usr/local/bin/claude',
      claudeConfigDir,
      sessionCompatibilityFingerprint: 'runtime-fingerprint',
      runtimeStateStore,
      openCode,
    },
  )
}

describe('AgentBridge main-process Claude session trust', () => {
  beforeEach(() => {
    queryMock.mockReset()
  })

  it('branches only an idle, trusted session in its active project, never a sibling or a Bot', async () => {
    const store = new AgentRuntimeStateStore()
    const bridge = createBridge(store)
    const native = await import('./conversation-branch')
    const fork = vi
      .spyOn(native, 'forkNativeConversation')
      .mockResolvedValue({ sessionId: 'child', points: [{ runId: 'r1', nativeId: 'first' }] })
    const id = 'agent-default'
    const workspaceRef = { kind: 'local' as const, path: '/project' }
    const configuration = createDefaultAgentConversationConfiguration()
    try {
      await bridge.restoreConversation(id, null, configuration, null, [], { kind: 'codex' })
      const fingerprint = bridge.getStatus(id).sessionCompatibilityFingerprint!
      const request = { workspaceRef, sessionId: 'parent', runId: 'r1', fingerprint }
      await store.rememberSession({
        conversationId: id,
        workspaceKey: workspaceRef.path,
        runtimeBindingKey: 'codex',
        compatibilityFingerprint: fingerprint,
        sessionId: 'parent',
        updatedAt: 1,
      })
      await store.beginRun({ conversationId: id, runId: 'r1', workspaceKey: workspaceRef.path })
      await store.finishRun(id, 'r1', 'succeeded', undefined, {
        sessionId: 'parent',
        nativeId: 'first',
      })
      await store.beginRun({ conversationId: id, runId: 'r2', workspaceKey: workspaceRef.path })
      await expect(bridge.branchConversation(id, request, () => true)).resolves.toMatchObject({
        success: false,
      })
      await store.finishRun(id, 'r2', 'failed', undefined, {
        sessionId: 'parent',
        nativeId: 'failed',
      })
      for (const override of [
        { sessionId: 'other' },
        { fingerprint: 'b'.repeat(64) },
        { runId: 'r2' },
        { workspaceRef: { ...workspaceRef, path: '/elsewhere' } },
      ]) {
        await expect(
          bridge.branchConversation(id, { ...request, ...override }, () => true),
        ).resolves.toMatchObject({ success: false })
      }
      await expect(
        bridge.branchConversation('owner-desk-1', request, () => true),
      ).resolves.toMatchObject({ success: false })
      await expect(bridge.branchConversation(id, request, () => false)).resolves.toMatchObject({
        success: false,
      })
      expect(fork).not.toHaveBeenCalled()
      const result = await bridge.branchConversation(id, request, () => true)
      expect(result.success).toBe(true)
      if (!result.success) throw Error(result.error)
      expect(store.getSession(result.conversationId)).toMatchObject({
        sessionId: 'child',
        branchPoints: [{ runId: 'r1', nativeId: 'first' }],
      })
      expect(store.getSession(id)?.sessionId).toBe('parent')
      const changed = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
      await expect(bridge.branchConversation(id, request, changed)).resolves.toMatchObject({
        success: false,
      })
      expect(fork).toHaveBeenCalledTimes(2)
    } finally {
      fork.mockRestore()
      await bridge.destroy()
    }
  })

  it.each([
    [true, true],
    [false, true],
    [true, false],
  ])(
    'keeps full tools and native access during board design while preserving PDF mounts (mount=%s, enabled=%s)',
    async (mount, enabled) => {
      const bridge = createBridge(undefined, undefined, undefined, undefined, enabled)
      const send = vi.spyOn(LocalCodexBackend.prototype, 'sendMessage').mockResolvedValue()
      const path = '/workspace/manual.pdf'
      try {
        await bridge.sendMessage('复刻这块 PCB', 'agent-default', {
          workspaceRef: { kind: 'local', path: '/workspace' },
          interactiveLocalMessage: true,
          runtimeBinding: { kind: 'codex' },
          resources: mount
            ? [{ id: 'manual', kind: 'file', label: '手册', ref: { type: 'file', path } }]
            : [],
        })
        const [message, options] = send.mock.calls[0]
        expect(options?.disableBuiltinTools).toBeFalsy()
        expect(options?.allowedTools).toBeUndefined()
        expect(options?.boardDesign).toEqual({})
        if (mount && enabled) {
          expect(options?.pdfMounts).toEqual([{ ref: 'pdf1', path, workspaceKey: '/workspace' }])
          expect(message).toContain('pdf_search')
          expect(message).toContain('pdf1')
        } else {
          expect(message).not.toContain('pdf_search')
          expect(options?.pdfMounts).toBeUndefined()
        }
      } finally {
        send.mockRestore()
        await bridge.destroy()
      }
    },
  )
  it('keeps board questions and subsequent firmware work in ordinary chat', async () => {
    const store = new AgentRuntimeStateStore()
    const bridge = createBridge(store)
    queryMock.mockImplementation(() => createMockQuery('firmware-session'))
    const id = 'agent-default'
    const workspaceRef = { kind: 'local' as const, path: '/workspace' }
    try {
      for (const message of ['不要改板，只分析 PCB 布线', '给控制板固件添加串口日志']) {
        const runId = randomUUID()
        await bridge.sendMessage(message, id, {
          runId,
          workspaceRef,
          interactiveLocalMessage: true,
          runtimeBinding: { kind: 'claude-code' },
        })
        await vi.waitFor(() => expect(store.getActiveRun(id)).toBeFalsy())
        expect(queryMock.mock.calls.at(-1)?.[0].options.tools).toBeUndefined()
        expect(store.hasBoardDesign(id, workspaceRef.path)).toBe(false)
      }
      expect(queryMock).toHaveBeenCalledTimes(2)
    } finally {
      await bridge.destroy()
    }
  })

  it('does not lock or downgrade a conversation that had legacy persisted boardDesign state', async () => {
    const file = join(claudeConfigDir, randomUUID())
    const store = new AgentRuntimeStateStore(file)
    await store.load()
    const codexId = 'agent-legacy-board-codex'
    const claudeId = 'agent-legacy-board-claude'
    const workspaceRef = { kind: 'local' as const, path: '/workspace' }
    await store.beginRun({
      conversationId: codexId,
      runId: 'first-codex',
      workspaceKey: workspaceRef.path,
      boardDesign: true,
    })
    await store.finishRun(codexId, 'first-codex', 'succeeded')
    await store.beginRun({
      conversationId: claudeId,
      runId: 'first-claude',
      workspaceKey: workspaceRef.path,
      boardDesign: true,
    })
    await store.finishRun(claudeId, 'first-claude', 'failed')
    const restored = new AgentRuntimeStateStore(file)
    await restored.load()
    const bridge = createBridge(restored)
    const send = vi.spyOn(LocalCodexBackend.prototype, 'sendMessage').mockResolvedValue()
    queryMock.mockImplementation(() => createMockQuery('resumed-claude'))
    try {
      await bridge.sendMessage('记录到日记里', codexId, {
        workspaceRef,
        interactiveLocalMessage: true,
        runtimeBinding: { kind: 'codex' },
      })
      const [, codexOptions] = send.mock.calls[0]
      expect(codexOptions?.disableBuiltinTools).toBeFalsy()
      expect(codexOptions?.allowedTools).toBeUndefined()
      expect(codexOptions?.boardDesign).toBeUndefined()

      await bridge.sendMessage('继续', claudeId, {
        workspaceRef,
        interactiveLocalMessage: true,
        runtimeBinding: { kind: 'claude-code' },
      })
      await vi.waitFor(() => expect(restored.getActiveRun(claudeId)).toBeFalsy())
      expect(queryMock).toHaveBeenCalledTimes(1)
    } finally {
      send.mockRestore()
      await bridge.destroy()
    }
  })

  it('returns the committed OpenCode selection so a handoff draft can retain it', async () => {
    const selection = {
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      effort: 'off',
      id: 'agent:connection:deepseek',
      generation: 'g1',
    } as const
    const manager = {
      connections: { resolve: vi.fn(), preferred: () => selection },
      action: async () => ({
        configured: true,
        version: '2.6.4',
        model: selection.model,
        selection,
      }),
    }
    const bridge = createBridge(undefined, undefined, undefined, manager as never)
    try {
      const result = await bridge.handoff(
        'agent-default',
        {
          from: 'codex',
          targets: ['opencode'],
          workspaceRef: { kind: 'local', path: '/workspace' },
        },
        () => true,
      )
      expect(result).toMatchObject({
        target: 'opencode',
        binding: { kind: 'acp', implementationId: 'opencode', selection },
      })
    } finally {
      await bridge.destroy()
    }
  })

  it('refuses a different saved model before restoring a trusted OpenCode conversation', async () => {
    const store = new AgentRuntimeStateStore()
    const selection = {
      id: 'agent:connection:legacy-openai',
      provider: 'openai',
      model: 'gpt-5.4',
      generation: 'v1-old',
      effort: 'high',
    } as const
    await store.rememberSession({
      conversationId: 'persisted',
      sessionId: 'session',
      workspaceKey: null,
      runtimeBindingKey: 'acp:opencode',
      selection,
      updatedAt: Date.now(),
      compatibilityFingerprint: 'a'.repeat(64),
    })
    const resolve = vi.fn()
    const bridge = createBridge(store, undefined, undefined, { connections: { resolve } } as never)
    try {
      const restore = (model: string) =>
        bridge.restoreConversation(
          'persisted',
          null,
          createDefaultAgentConversationConfiguration(),
          null,
          [],
          { kind: 'acp', implementationId: 'opencode', selection: { ...selection, model } },
        )
      expect(() => restore('gpt-5')).toThrow('新建会话')
      expect(resolve).not.toHaveBeenCalled()
      restore(selection.model)
      expect(resolve).toHaveBeenCalledWith('opencode', selection)
    } finally {
      await bridge.destroy()
    }
  })

  it.each(['claude-code', 'claude-local'] as const)(
    'isolates manual predictions on %s without session, workspace, tools or new native history',
    async (kind) => {
      const { detectLocalClaudeForOwnLogin } = await import('./claude-code-detector')
      vi.mocked(detectLocalClaudeForOwnLogin).mockResolvedValue({
        installed: true,
        path: '/local/claude',
        source: 'known-path',
      })
      const state = new AgentRuntimeStateStore()
      const bridge = createBridge(state, kind === 'claude-local' ? '' : 'test-key')
      const conversationId = 'agent-default'
      const workspaceKey = '/workspace/task'
      try {
        queryMock.mockImplementationOnce(() => createMockQuery('original'))
        await bridge.sendMessage('hello', conversationId, {
          runId: 'r',
          workspaceRef: { kind: 'local', path: workspaceKey },
          interactiveLocalMessage: true,
          runtimeBinding: { kind },
        })
        await vi.waitFor(() => expect(state.getActiveRun(conversationId)).toBeNull())
        const original = state.getSession(conversationId)
        queryMock.mockImplementationOnce(() => createMockQuery('temporary'))
        const result = await bridge.requestPromptSuggestion(
          {
            requestId: randomUUID(),
            conversationId,
            workspaceKey,
            runId: 'r',
            recentTurns: [{ role: 'assistant', text: 'hello' }],
          },
          1,
        )
        expect(result).toEqual({ status: 'ok', suggestion: 'ok' })
        const options = queryMock.mock.calls[1][0].options
        expect(options).toMatchObject({
          lane: kind === 'claude-local' ? 'own-login' : 'studio-api-key',
          persistSession: false,
          tools: [],
          allowedTools: [],
          mcpServers: {},
        })
        expect(Object.keys(options.mcpServers)).toHaveLength(0)
        expect(options.resume).toBeUndefined()
        expect(options.cwd).not.toBe(workspaceKey)
        expect(state.getSession(conversationId)).toEqual(original)
        expect(bridge.getStatus(conversationId).sessionId).toBe('original')
      } finally {
        await bridge.destroy()
      }
    },
  )

  it('binds own-login Claude independently from Studio credentials and session trust', async () => {
    const { detectLocalClaudeForOwnLogin } = await import('./claude-code-detector')
    vi.mocked(detectLocalClaudeForOwnLogin).mockResolvedValue({
      installed: true,
      path: '/local/claude',
      source: 'known-path',
    })
    const bridge = createBridge(undefined, '')
    try {
      queryMock.mockImplementationOnce(() => createMockQuery('local-session'))
      await bridge.sendMessage('hello', 'local', { runtimeBinding: { kind: 'claude-local' } })
      const options = queryMock.mock.calls[0][0].options
      expect(options.pathToClaudeCodeExecutable).toBe('/local/claude')
      expect(options.env.CLAUDE_CONFIG_DIR).toBe(process.env.CLAUDE_CONFIG_DIR)
      expect(options.model).toBeUndefined()
      expect(bridge.getStatus('local').sessionCompatibilityFingerprint).not.toBe(
        bridge.getStatus('studio').sessionCompatibilityFingerprint,
      )
    } finally {
      await bridge.destroy()
    }
  })

  it('runs scheduled tasks with the new local default without a Claude key and preserves the read-only policy', async () => {
    const bridge = createBridge(undefined, '')
    const nativeSend = vi.spyOn(LocalCodexBackend.prototype, 'sendMessage').mockResolvedValue()
    const input = {
      message: 'Generate Markdown from the bound file',
      conversationId: 'scheduled-task:run-1',
      runId: 'run-1',
      workspacePath: '/workspace/report',
      taskId: 'task-1',
      taskRevision: 25,
      readRoots: ['/workspace/report/source.md'],
    }
    try {
      const first = bridge.sendScheduledTaskMessage(input)
      await expect(
        bridge.sendScheduledTaskMessage({ ...input, runId: 'overlapping-run' }),
      ).rejects.toThrow('run-1')
      await first
      expect(nativeSend).toHaveBeenCalledExactlyOnceWith(input.message, {
        permissionMode: 'auto',
        conversationId: input.conversationId,
        runId: input.runId,
        workspacePath: input.workspacePath,
        allowedTools: ['mcp__cclink_studio__editor_read', 'mcp__cclink_studio__editor_list'],
        disableBuiltinTools: true,
        scheduledTaskPolicy: {
          origin: 'scheduled-task',
          taskId: input.taskId,
          taskRevision: input.taskRevision,
          runId: input.runId,
          workspaceRoot: input.workspacePath,
          readRoots: input.readRoots,
          allowedTools: ['editor_read', 'editor_list'],
        },
      })
      expect(bridge.getStatus(input.conversationId).runtimeBinding).toEqual({ kind: 'codex' })
      expect(queryMock).not.toHaveBeenCalled()
    } finally {
      nativeSend.mockRestore()
      await bridge.destroy()
    }
  })

  it('keeps a selected scheduled runtime fixed if its launch fails after readiness selection', async () => {
    const bridge = createBridge()
    const nativeSend = vi
      .spyOn(LocalCodexBackend.prototype, 'sendMessage')
      .mockRejectedValue(new Error('Codex 未登录'))
    try {
      await expect(
        bridge.sendScheduledTaskMessage({
          message: 'Generate Markdown',
          conversationId: 'scheduled-task:failed-run',
          runId: 'failed-run',
          workspacePath: '/workspace/report',
          taskId: 'task-1',
          taskRevision: 25,
          readRoots: ['/workspace/report'],
        }),
      ).rejects.toThrow('Codex 未登录')
      expect(bridge.getRunStatus('scheduled-task:failed-run', 'failed-run')).toMatchObject({
        status: 'failed',
        errorMessage: 'Codex 未登录',
      })
      expect(queryMock).not.toHaveBeenCalled()
    } finally {
      nativeSend.mockRestore()
      await bridge.destroy()
    }
  })

  it.each(['send', 'restore'] as const)(
    'keeps the requested native Codex backend when a stale ACP %s overlaps startup',
    async (action) => {
      const bridge = createBridge()
      const nativeSend = vi.spyOn(LocalCodexBackend.prototype, 'sendMessage').mockResolvedValue()
      try {
        const first = bridge.sendMessage('native request', 'overlapping-start', {
          runtimeBinding: { kind: 'codex' },
        })
        // Attach rejection handling immediately: the regression fails the first request
        // with the ACP key error despite its explicit native Codex binding.
        const firstResult = first.then(
          () => 'accepted',
          (error: Error) => error.message,
        )
        expect(await bridge.beginConfigurationChange()).toBe(false)
        if (action === 'send') {
          await expect(
            bridge.sendMessage('stale request', 'overlapping-start', {
              runtimeBinding: { kind: 'acp', implementationId: 'codex-acp' },
            }),
          ).rejects.toThrow(/已有活动任务|正在启动|不能切换/)
        } else {
          expect(() =>
            bridge.restoreConversation(
              'overlapping-start',
              null,
              createDefaultAgentConversationConfiguration(),
              null,
              [],
              { kind: 'acp', implementationId: 'codex-acp' },
            ),
          ).toThrow('不能切换')
        }
        expect(await firstResult).toBe('accepted')
        expect(nativeSend).toHaveBeenCalledOnce()
        expect(bridge.getStatus('overlapping-start').runtimeBinding).toEqual({ kind: 'codex' })
      } finally {
        nativeSend.mockRestore()
        await bridge.destroy()
      }
    },
  )

  it('refuses to run retired Codex ACP and moves a restored ACP conversation to a fresh native session', async () => {
    const bridge = createBridge()
    try {
      await expect(
        bridge.sendMessage('first', 'retry-runtime', {
          runtimeBinding: { kind: 'acp', implementationId: 'codex-acp' },
        }),
      ).rejects.toThrow('Codex ACP 已停用')
      bridge.restoreConversation(
        'old-acp',
        'acp-session',
        createDefaultAgentConversationConfiguration(),
        null,
        [],
        { kind: 'acp', implementationId: 'codex-acp' },
      )
      expect(bridge.getStatus('old-acp').sessionId).toBeNull()
      await expect(
        bridge.sendMessage('again', 'old-acp', {
          runtimeBinding: { kind: 'acp', implementationId: 'codex-acp' },
        }),
      ).rejects.toThrow('Codex ACP 已停用')
      queryMock.mockImplementationOnce(() => createMockQuery('retry-session'))
      await bridge.sendMessage('retry', 'old-acp', { runtimeBinding: { kind: 'claude-code' } })
      expect(bridge.getStatus('old-acp').sessionId).toBe('retry-session')
      await expect(
        bridge.sendMessage('switch', 'old-acp', { runtimeBinding: { kind: 'codex' } }),
      ).rejects.toThrow(/不能切换|已有活动任务/)
    } finally {
      await bridge.destroy()
    }
  })

  it('keeps Codex session trust when Claude credentials are reconfigured', async () => {
    const stateStore = new AgentRuntimeStateStore()
    const bridge = createBridge(stateStore)
    const configuration = createDefaultAgentConversationConfiguration()
    const binding = { kind: 'codex' } as const
    const conversationId = 'codex-conversation'
    bridge.restoreConversation(conversationId, null, configuration, null, [], binding)
    const fingerprint = bridge.getStatus(conversationId).sessionCompatibilityFingerprint!
    await stateStore.rememberSession({
      conversationId,
      sessionId: 'native-codex-session',
      compatibilityFingerprint: fingerprint,
      workspaceKey: null,
      runtimeBindingKey: 'codex',
      updatedAt: Date.now(),
    })
    bridge.restoreConversation(
      conversationId,
      'native-codex-session',
      configuration,
      fingerprint,
      [],
      binding,
    )

    bridge.reconfigure({
      apiKey: 'changed-claude-key',
      sessionCompatibilityFingerprint: 'new-claude-fingerprint',
    })

    expect(stateStore.getSession(conversationId)?.sessionId).toBe('native-codex-session')
    expect(bridge.getStatus(conversationId)).toMatchObject({
      sessionId: 'native-codex-session',
      runtimeBinding: binding,
      sessionCompatibilityFingerprint: fingerprint,
    })
    expect(() =>
      bridge.restoreConversation(
        conversationId,
        'native-codex-session',
        configuration,
        fingerprint,
        [],
        binding,
      ),
    ).not.toThrow()
    await bridge.destroy()
  })

  it('rejects a renderer-paired old session and resumes only a session observed by this runtime', async () => {
    queryMock
      .mockImplementationOnce(() => createMockQuery('current-session'))
      .mockImplementationOnce(() => createMockQuery('current-session'))
    const bridge = createBridge()
    const conversationId = 'conversation-1'
    const fingerprint = bridge.getStatus(conversationId).sessionCompatibilityFingerprint

    await expect(
      bridge.sendMessage('untrusted', conversationId, {
        workspaceRef: { kind: 'global' },
        sessionId: 'old-session',
        sessionCompatibilityFingerprint: fingerprint,
      }),
    ).rejects.toThrow('Runtime Session')

    const firstReceipt = await bridge.sendMessage('first', conversationId, {
      workspaceRef: { kind: 'global' },
      sessionId: null,
      sessionCompatibilityFingerprint: fingerprint,
    })

    expect(firstReceipt.runtimeSessionMode).toBe('new')
    await vi.waitFor(() => expect(bridge.isBusy(conversationId)).toBe(false))
    expect(queryMock.mock.calls[0]?.[0].options.resume).toBeUndefined()
    expect(bridge.getStatus(conversationId).sessionId).toBe('current-session')

    const secondReceipt = await bridge.sendMessage('second', conversationId, {
      workspaceRef: { kind: 'global' },
      sessionId: 'current-session',
      sessionCompatibilityFingerprint: fingerprint,
    })

    expect(secondReceipt.runtimeSessionMode).toBe('resumed')
    await vi.waitFor(() => expect(bridge.isBusy(conversationId)).toBe(false))
    expect(queryMock.mock.calls[1]?.[0].options.resume).toBe('current-session')
    await bridge.destroy()
  })

  it('rejects a previously trusted session when a backend switch drops sessions', async () => {
    queryMock
      .mockImplementationOnce(() => createMockQuery('current-session'))
      .mockImplementationOnce(() => createMockQuery('replacement-session'))
    const bridge = createBridge()
    const conversationId = 'conversation-1'
    const fingerprint = bridge.getStatus(conversationId).sessionCompatibilityFingerprint

    await bridge.sendMessage('first', conversationId, {
      workspaceRef: { kind: 'global' },
      sessionCompatibilityFingerprint: fingerprint,
    })
    await vi.waitFor(() => expect(bridge.isBusy(conversationId)).toBe(false))

    bridge.switchBackend(
      {
        type: 'local-claude-code',
        claudeCode: {
          hostContext: {
            hostName: 'CCLink Studio',
            mcpServerName: 'cclink_studio',
            androidControllerName: 'CCLink Studio',
          },
        },
      },
      false,
    )
    await expect(
      bridge.sendMessage('stale', conversationId, {
        workspaceRef: { kind: 'global' },
        sessionId: 'current-session',
        sessionCompatibilityFingerprint: fingerprint,
      }),
    ).rejects.toThrow('Runtime Session')
    const receipt = await bridge.sendMessage('second', conversationId, {
      workspaceRef: { kind: 'global' },
      sessionId: null,
      sessionCompatibilityFingerprint: fingerprint,
    })

    expect(receipt.runtimeSessionMode).toBe('new')
    await vi.waitFor(() => expect(bridge.isBusy(conversationId)).toBe(false))
    expect(queryMock.mock.calls[1]?.[0].options.resume).toBeUndefined()
    await bridge.destroy()
  })

  it('revokes process trust when the backend invalidates an observed session', async () => {
    queryMock
      .mockImplementationOnce(() => createMockQuery('current-session'))
      .mockImplementationOnce(() =>
        createMockQuery('current-session', {
          type: 'result',
          subtype: 'error',
          is_error: true,
          result: 'API Error: 400 invalid_request_error',
        }),
      )
      .mockImplementationOnce(() => createMockQuery('replacement-session'))
    const bridge = createBridge()
    const conversationId = 'conversation-1'
    const fingerprint = bridge.getStatus(conversationId).sessionCompatibilityFingerprint

    await bridge.sendMessage('first', conversationId, {
      workspaceRef: { kind: 'global' },
      sessionCompatibilityFingerprint: fingerprint,
    })
    await vi.waitFor(() => expect(bridge.isBusy(conversationId)).toBe(false))

    const invalidReceipt = await bridge.sendMessage('invalid', conversationId, {
      workspaceRef: { kind: 'global' },
      sessionId: 'current-session',
      sessionCompatibilityFingerprint: fingerprint,
    })
    expect(invalidReceipt.runtimeSessionMode).toBe('resumed')
    await vi.waitFor(() => expect(bridge.isBusy(conversationId)).toBe(false))
    expect(bridge.getStatus(conversationId).sessionId).toBeNull()

    await expect(
      bridge.sendMessage('stale retry', conversationId, {
        workspaceRef: { kind: 'global' },
        sessionId: 'current-session',
        sessionCompatibilityFingerprint: fingerprint,
      }),
    ).rejects.toThrow('Runtime Session')
    const retryReceipt = await bridge.sendMessage('retry', conversationId, {
      workspaceRef: { kind: 'global' },
      sessionId: null,
      sessionCompatibilityFingerprint: fingerprint,
    })
    expect(retryReceipt.runtimeSessionMode).toBe('new')
    await vi.waitFor(() => expect(bridge.isBusy(conversationId)).toBe(false))
    expect(queryMock.mock.calls[2]?.[0].options.resume).toBeUndefined()
    await bridge.destroy()
  })

  it('sends a stale Bot message exactly once in a fresh native session and announces recovery', async () => {
    const send = vi.fn()
    const bridge = createBridge(undefined, undefined, send)
    const id = 'owner-' + randomUUID() + '-chat'
    queryMock.mockImplementation(() => createMockQuery('fresh-id'))
    try {
      const receipt = await bridge.sendMessage('continue', id, {
        sessionId: 'revoked-id',
        workspaceRef: { kind: 'global' },
      })
      expect(receipt.runtimeSessionMode).toBe('new')
      await vi.waitFor(() => expect(bridge.isBusy(id)).toBe(false))
      expect(queryMock).toHaveBeenCalledTimes(1)
      expect(queryMock.mock.calls[0][0].options.resume).toBeUndefined()
      expect(send).toHaveBeenCalledWith(
        'agent:stream',
        expect.objectContaining({
          conversationId: id,
          subtype: 'owner-session-invalidated',
          retiredSessionId: 'revoked-id',
          recovered: true,
        }),
      )
    } finally {
      await bridge.destroy()
    }
  })

  it.each(['reassign', 'revoke-rule', 'change-role'])(
    'starts a fresh Studio run after a cold %s',
    async (operation) => {
      const directory = await mkdtemp(join(tmpdir(), 'owner-cold-session-'))
      try {
        const file = join(directory, 'runtime.json')
        const oldStore = new AgentRuntimeStateStore(file)
        await oldStore.load()
        const initial = createBridge(oldStore)
        const id = randomUUID(),
          ownerId = randomUUID()
        const conversation = 'owner-' + id + '-main'
        const start = (bridge: AgentBridge) =>
          bridge.startStudioRun({
            conversationId: conversation,
            title: '整理',
            text: '继续',
            origin: 'owner',
            context: { disableBuiltinTools: true, allowedTools: [] },
          })
        queryMock.mockImplementation(() => createMockQuery('old-session'))
        await start(initial)
        await vi.waitFor(() => expect(initial.isBusy(conversation)).toBe(false))
        await initial.destroy()
        const trust = oldStore.getSession(conversation)!
        expect(trust.sessionId).toBe('old-session')
        const desk = 'owner-desk-' + ownerId
        for (const key of [desk, 'owner-' + id + '-chat', 'owner-' + id + '-b', 'unrelated']) {
          await oldStore.rememberSession({ ...trust, conversationId: key })
        }
        const coldStore = new AgentRuntimeStateStore(file)
        await coldStore.load()
        const send = vi.fn()
        const cold = createBridge(coldStore, undefined, send)
        const affairs = new AffairDirectoryService(
          join(directory, 'index'),
          async () => directory,
          undefined,
          async () => ({ kind: 'personal' }),
          undefined,
          (key) => runtime.forgetAffairSessions(key),
        )
        const runtime: OwnerRuntime = new OwnerRuntime({
          identity: { notes: async () => ({ text: '', used: [] }) },
          affairs,
          profiles: {} as never,
          window: () => null,
          sessionsFile: join(directory, 'kinds.json'),
          bridge: () => cold,
          activeRuns: () => coldStore.activeRuns(),
        })
        const record = await affairs.save(
          {
            id,
            ownerId,
            research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
            title: '调研',
            goal: '调研',
            sources: [],
            updated: 1,
            confirmed: false,
            attempt: null,
            run: null,
            issue: '',
            result: null,
            method: null,
          },
          0,
        )
        if (operation === 'reassign') {
          await affairs.assign(id, randomUUID(), record.directory!.revision)
        } else if (operation === 'change-role') {
          await runtime.changeRole(ownerId, async () => {
            await expect(start(cold)).rejects.toThrow('Bot 类型正在切换')
            await expect(cold.sendMessage('继续', 'owner-desk-' + ownerId)).rejects.toThrow(
              'Bot 类型正在切换',
            )
          })
        } else {
          const memory = new OwnerMemoryService(
            join(directory, 'memory'),
            async () => directory,
            Date.now,
            (owner, commit) =>
              runtime.forgetOwnerSessions(owner, async () => {
                await expect(cold.sendMessage('continue', desk)).rejects.toThrow('正在切换')
                await expect(start(cold)).rejects.toThrow('正在切换')
                await commit()
              }),
          )
          const rule = await memory.propose(ownerId, {
            kind: 'rule',
            text: '先列结论',
            trust: 'user',
            source: { affairId: null, note: '测试' },
          })
          await memory.confirm(ownerId, rule.id)
          await memory.remove(ownerId, rule.id)
        }
        expect(send).toHaveBeenCalledWith(
          'agent:stream',
          expect.objectContaining({
            subtype: 'owner-session-invalidated',
            conversationId: conversation,
            retiredSessionId: 'old-session',
          }),
        )
        const disk = new AgentRuntimeStateStore(file)
        await disk.load()
        if (operation === 'change-role') {
          expect(disk.getSession('owner-' + id + '-b')?.sessionId).toBe('old-session')
        }
        for (const mode of operation === 'change-role' ? ['main', 'chat'] : ['main', 'chat', 'b'])
          expect(disk.getSession('owner-' + id + '-' + mode)).toBeNull()
        expect(disk.getSession(desk)?.sessionId ?? null).toBe(
          operation === 'revoke-rule' || operation === 'change-role' ? null : 'old-session',
        )
        expect(disk.getSession('unrelated')?.sessionId).toBe('old-session')
        queryMock.mockImplementation(() => createMockQuery('new-session'))
        const { receipt } = await start(cold)
        await vi.waitFor(() => expect(cold.isBusy(conversation)).toBe(false))
        expect(receipt.runtimeSessionMode).toBe('new')
        expect(queryMock.mock.calls.at(-1)?.[0].options.resume).toBeUndefined()
        await cold.destroy()
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },
  )
  it('restores persisted trust only for the original workspace and runtime binding', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'studio-agent-session-trust-'))
    const filePath = join(directory, 'state.json')
    try {
      queryMock
        .mockImplementationOnce(() => createMockQuery('persisted-session'))
        .mockImplementationOnce(() => createMockQuery('persisted-session'))
      const firstStore = new AgentRuntimeStateStore(filePath)
      await firstStore.load()
      const firstBridge = createBridge(firstStore)
      const fingerprint = firstBridge.getStatus('conversation-1').sessionCompatibilityFingerprint
      await firstBridge.sendMessage('first', 'conversation-1', {
        workspaceRef: { kind: 'global' },
        sessionId: null,
      })
      await vi.waitFor(() => expect(firstBridge.isBusy('conversation-1')).toBe(false))
      await firstBridge.destroy()

      const restartedStore = new AgentRuntimeStateStore(filePath)
      await restartedStore.load()
      const restartedBridge = createBridge(restartedStore)
      await expect(
        restartedBridge.sendMessage('wrong workspace', 'conversation-1', {
          runId: 'wrong-workspace-run',
          workspaceRef: { kind: 'local', path: '/different-workspace' },
          sessionId: 'persisted-session',
          sessionCompatibilityFingerprint: fingerprint,
        }),
      ).rejects.toThrow('Runtime Session')

      await expect(
        restartedBridge.sendMessage('resume', 'conversation-1', {
          runId: 'resume-run',
          workspaceRef: { kind: 'global' },
          sessionId: 'persisted-session',
          sessionCompatibilityFingerprint: fingerprint,
        }),
      ).resolves.toMatchObject({ runtimeSessionMode: 'resumed' })
      await vi.waitFor(() => expect(restartedBridge.isBusy('conversation-1')).toBe(false))
      expect(queryMock.mock.calls[1]?.[0].options.resume).toBe('persisted-session')
      await restartedBridge.destroy()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
