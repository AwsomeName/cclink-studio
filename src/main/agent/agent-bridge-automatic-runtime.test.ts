import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentBridge } from './agent-bridge'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'
import { selectAutomaticTaskAgent } from './automatic-agent-selection'
import { createDefaultAgentConversationConfiguration } from '../../shared/agent-conversation'
import type {
  AgentEventHandler,
  AgentSendOptions,
  BackendConfig,
} from '../agent-core/backends/types'

const fixture = vi.hoisted(() => ({
  messages: [] as string[],
  sends: [] as Array<{ type: string; options?: AgentSendOptions }>,
  pending: false,
  exhausted: false,
  result: '# Generated',
  failure: false,
  errorResult: false,
  afterComplete: null as Promise<void> | null,
}))
vi.mock('./automatic-agent-selection', () => ({ selectAutomaticTaskAgent: vi.fn() }))
vi.mock('../agent-core/backends/backend-factory', () => ({
  createBackend: (config: BackendConfig) => {
    let handler: AgentEventHandler
    let sessionId: string | null = null
    return {
      onEvent: (callback: AgentEventHandler) => {
        handler = callback
      },
      setScope: vi.fn(),
      getStatus: () => ({ connected: false, sessionId }),
      getSessionId: () => sessionId,
      setSessionId: (id: string | null) => {
        sessionId = id
      },
      resetSession: () => {
        sessionId = null
      },
      abort: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
      sendMessage: async (message: string, options: AgentSendOptions) => {
        fixture.messages.push(message)
        fixture.sends.push({ type: config.type, options })
        if (fixture.failure) throw new Error('model request failed')
        if (fixture.pending) return
        if (fixture.exhausted) {
          handler('error', { type: 'error', code: 'quota_exhausted', message: '额度耗尽' })
          return
        }
        handler('complete', {
          model: 'backend-v1',
          result: fixture.errorResult ? 'provider refused' : fixture.result,
          is_error: fixture.errorResult,
        })
        await fixture.afterComplete
      },
    }
  },
}))

const probe = vi.hoisted(() => vi.fn(async () => ({ state: 'ready', message: '' })))
vi.mock('../agent-core/backends/local-acp-backend', async (load) => ({
  ...(await load<object>()),
  probeAcpRuntime: probe,
}))

const select = vi.mocked(selectAutomaticTaskAgent)
let bridge: AgentBridge
let state: AgentRuntimeStateStore
let send: ReturnType<typeof vi.fn>
let permissionMode: 'auto' | 'strict' | 'full' = 'auto'
beforeEach(() => {
  fixture.messages = []
  fixture.sends = []
  fixture.pending = false
  fixture.exhausted = false
  fixture.result = '# Generated'
  fixture.failure = false
  fixture.errorResult = false
  fixture.afterComplete = null
  permissionMode = 'auto'
  select.mockReset().mockResolvedValue({ binding: { kind: 'codex' }, reason: 'CODEX_READY' })
  state = new AgentRuntimeStateStore()
  send = vi.fn()
  bridge = new AgentBridge(
    { isDestroyed: () => false, webContents: { send } } as never,
    null,
    { cancelToolSession: vi.fn() } as never,
    { getMode: () => permissionMode, cancelForRun: vi.fn() } as never,
    {} as never,
    null,
    {
      getWorkspacePath: () => '/current-project',
      runtimeStateStore: state,
      apiKey: 'configured',
      claudeCodePath: process.execPath,
    },
  )
})
afterEach(async () => {
  await bridge.destroy()
})

const context = {
  automaticRuntime: true,
  runId: 'run-1',
  workspaceRef: { kind: 'local' as const, path: '/workspace/task' },
  allowedTools: ['mcp__cclink_studio__editor_read'],
  disableBuiltinTools: true,
}

describe('manual prompt predictions', () => {
  const input = (conversationId = 'agent-default') => ({
    requestId: crypto.randomUUID(),
    workspaceKey: '/workspace/task',
    conversationId,
    runId: 'reply',
    recentTurns: [{ role: 'assistant' as const, text: '已完成' }],
  })
  function bind(id = 'agent-default', kind: 'codex' | 'claude-code' = 'claude-code') {
    bridge.restoreConversation(
      id,
      null,
      createDefaultAgentConversationConfiguration(),
      null,
      [],
      { kind },
      '/workspace/task',
    )
  }

  it('pins the source backend, keeps the entire ledger and emits no conversation events', async () => {
    bind()
    for (let i = 0; i < 500; i++) {
      await state.beginRun({ conversationId: 'real', runId: String(i), workspaceKey: '/real' })
      await state.finishRun('real', String(i), 'succeeded')
    }
    fixture.result = '**继续检查**'
    await expect(bridge.requestPromptSuggestion(input(), 1)).resolves.toEqual({
      status: 'ok',
      suggestion: '继续检查',
    })
    expect(select).not.toHaveBeenCalled()
    expect(fixture.sends).toHaveLength(1)
    const { type, options } = fixture.sends[0]
    expect(type).toBe('local-claude-code')
    expect(options).toMatchObject({
      ephemeral: true,
      allowedTools: [],
      disableBuiltinTools: true,
      resourceContext: { workspace: { ref: { kind: 'global' } } },
    })
    expect(options?.workspacePath).toBeUndefined()
    expect(options?.conversationId).toMatch(/^internal-prompt-suggestion-/)
    expect(state.latestRunId(options!.conversationId!)).toBeUndefined()
    expect(state.getRun('real', '0')).toBeTruthy()
    expect(state.hasActiveRuns()).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('routes agy manual prompt predictions to isolated text-only local-acp', async () => {
    bridge.restoreConversation(
      'agent-123-agy',
      null,
      createDefaultAgentConversationConfiguration(),
      null,
      [],
      { kind: 'acp', implementationId: 'agy' },
      '/workspace/task',
    )
    expect(
      await bridge.requestPromptSuggestion(
        {
          ...input('agent-123-agy'),
          expectedRuntime: 'codex',
        },
        1,
      ),
    ).toEqual({ status: 'unavailable' })
    expect(fixture.sends).toHaveLength(0)
    fixture.result = '补充 agy 测试'
    await expect(bridge.requestPromptSuggestion(input('agent-123-agy'), 1)).resolves.toEqual({
      status: 'ok',
      suggestion: '补充 agy 测试',
    })
    expect(fixture.sends).toHaveLength(1)
    expect(fixture.sends[0].type).toBe('local-acp')
    expect(fixture.sends[0].options).toMatchObject({
      ephemeral: true,
      allowedTools: [],
      disableBuiltinTools: true,
    })
  })

  it('rejects foreign workspaces and stale runs and never retries another provider', async () => {
    bind()
    await state.beginRun({
      conversationId: 'agent-default',
      runId: 'reply',
      workspaceKey: '/workspace/task',
    })
    await state.finishRun('agent-default', 'reply', 'failed')
    for (const patch of [
      { workspaceKey: '/elsewhere' },
      { runId: 'old' },
      { conversationId: 'owner-desk-aa' },
    ])
      expect((await bridge.requestPromptSuggestion({ ...input(), ...patch }, 1)).status).toBe(
        'unavailable',
      )
    expect(fixture.sends).toHaveLength(0)
    fixture.failure = true
    expect((await bridge.requestPromptSuggestion(input(), 1)).status).toBe('unavailable')
    expect(fixture.sends).toHaveLength(1)
    expect(select).not.toHaveBeenCalled()
    fixture.failure = false
    fixture.result = ''
    expect((await bridge.requestPromptSuggestion(input(), 1)).status).toBe('empty')
  })

  it('cancels before startup and drains only the requesting sender', async () => {
    bind()
    const request = input()
    const result = bridge.requestPromptSuggestion(request, 1)
    bridge.cancelPromptSuggestion(request.requestId, 1)
    expect(await result).toEqual({ status: 'cancelled' })
    expect(fixture.sends).toHaveLength(0)
    fixture.pending = true
    const other = input()
    const second = bridge.requestPromptSuggestion(other, 1)
    bridge.cancelPromptSuggestion(other.requestId, 2)
    await vi.waitFor(() => expect(fixture.sends).toHaveLength(1))
    expect(await bridge.beginConfigurationChange()).toBe(true)
    expect(await second).toEqual({ status: 'cancelled' })
    expect(state.hasActiveRuns()).toBe(false)
    expect((await bridge.requestPromptSuggestion(input(), 1)).status).toBe('unavailable')
    bridge.endConfigurationChange()
  })

  it.each(['local-codex', 'local-acp'])(
    'serializes across conversations to %s and drains on settings invalidation',
    async (backend) => {
      bind()
      if (backend === 'local-codex') bind('agent-123-next', 'codex')
      else
        bridge.restoreConversation(
          'agent-123-next',
          null,
          createDefaultAgentConversationConfiguration(),
          null,
          [],
          { kind: 'acp', implementationId: 'agy' },
          '/workspace/task',
        )
      fixture.pending = true
      const first = bridge.requestPromptSuggestion(input(), 1)
      await vi.waitFor(() => expect(fixture.sends).toHaveLength(1))
      const second = bridge.requestPromptSuggestion(input('agent-123-next'), 1)
      expect(await first).toEqual({ status: 'cancelled' })
      await vi.waitFor(() => expect(fixture.sends).toHaveLength(2))
      expect(fixture.sends[1].type).toBe(backend)
      expect(state.activeRuns()).toHaveLength(1)
      bridge.invalidatePromptSuggestions()
      expect(await second).toEqual({ status: 'cancelled' })
      expect(await bridge.drainPromptSuggestion()).toBe(true)
      expect(state.hasActiveRuns()).toBe(false)
    },
  )

  it('does not cancel an unrelated chat or let a prediction bypass its configuration guard', async () => {
    bind()
    fixture.pending = true
    await bridge.sendMessage('ordinary', 'agent-123-ordinary', {
      runId: 'chat',
      runtimeBinding: { kind: 'codex' },
    })
    const prediction = bridge.requestPromptSuggestion(input(), 1)
    await vi.waitFor(() => expect(state.activeRuns()).toHaveLength(2))
    expect(await bridge.beginConfigurationChange()).toBe(false)
    expect(await prediction).toEqual({ status: 'cancelled' })
    expect(state.activeRuns().map((r) => r.runId)).toEqual(['chat'])
    await bridge.abort('agent-123-ordinary', 'chat', true)
  })

  it('refuses configuration changes if native cleanup does not finish in time', async () => {
    vi.useFakeTimers()
    try {
      bind()
      let release!: () => void
      fixture.afterComplete = new Promise<void>((resolve) => {
        release = resolve
      })
      const pending = bridge.requestPromptSuggestion(input(), 1)
      await vi.advanceTimersByTimeAsync(1)
      const lock = bridge.beginConfigurationChange()
      await vi.advanceTimersByTimeAsync(1500)
      expect(await lock).toBe(false)
      expect(await pending).toEqual({ status: 'cancelled' })
      release()
      await vi.advanceTimersByTimeAsync(1)
      expect(await bridge.beginConfigurationChange()).toBe(true)
      bridge.endConfigurationChange()
    } finally {
      vi.useRealTimers()
    }
  })

  it('enforces the 20 second deadline and releases the runtime', async () => {
    vi.useFakeTimers()
    try {
      bind()
      fixture.pending = true
      const prediction = bridge.requestPromptSuggestion(input(), 1)
      await vi.advanceTimersByTimeAsync(19999)
      expect(state.hasActiveRuns()).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(await prediction).toEqual({ status: 'timeout' })
      expect(state.hasActiveRuns()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('main-owned automatic Agent tasks', () => {
  it('does not count the update guard itself as work and rejects new compaction during it', async () => {
    expect(await bridge.beginConfigurationChange()).toBe(true)
    expect(bridge.hasActiveWork()).toBe(false)
    await expect(
      bridge.compactConversation('chat', { sessionId: 'session' } as never),
    ).rejects.toThrow('配置正在切换')
    expect(state.hasActiveRuns()).toBe(false)
    bridge.endConfigurationChange()
  })

  it('does not give an unbound task the foreground project', async () => {
    await bridge.sendMessage('legacy', 'legacy', { automaticRuntime: true })
    expect(select).toHaveBeenLastCalledWith(expect.objectContaining({ workspacePath: undefined }))
    expect(fixture.sends.at(-1)?.options?.workspacePath).toBeUndefined()
    await bridge.sendMessage('global', 'global', {
      automaticRuntime: true,
      workspaceRef: { kind: 'global' },
    })
    expect(select).toHaveBeenLastCalledWith(expect.objectContaining({ workspacePath: undefined }))
    expect(fixture.sends.at(-1)?.options?.resourceContext?.workspace.ref.kind).toBe('global')
  })

  it('sends the mounted context to the model and the original message as the task goal', async () => {
    await bridge.sendMessage('查看文件', 'task', {
      ...context,
      resources: [
        {
          id: 'f',
          kind: 'file',
          label: 'notes',
          ref: { type: 'file', path: '/workspace/task/notes' },
        },
      ],
    })
    expect(fixture.messages[0]).toContain('CCLink Studio 会话上下文:')
    expect(fixture.sends[0].options?.agentGoal).toBe('查看文件')
  })

  it('binds the fallback before onRunPrepared and keeps the task permission context', async () => {
    select.mockResolvedValue({
      binding: { kind: 'claude-code' },
      reason: 'CODEX_UNAVAILABLE:CODEX_AUTH_REQUIRED',
    })
    const onRunPrepared = vi.fn(async () => {
      expect(bridge.getRuntimeIdentity('task').agentRuntimeBindingKey).toBe('claude-code')
    })
    const articlePublishingPolicy = {
      origin: 'article-publishing' as const,
      workspaceId: 'ws',
      affairId: 'a',
      attemptId: 'at',
      executionGeneration: 1,
      launchOperationId: 'op',
    }
    await bridge.sendMessage('execute', 'task', {
      ...context,
      onRunPrepared,
      articlePublishingPolicy,
    })
    expect(onRunPrepared).toHaveBeenCalledOnce()
    expect(fixture.sends).toEqual([
      {
        type: 'local-claude-code',
        options: expect.objectContaining({
          allowedTools: context.allowedTools,
          disableBuiltinTools: true,
          articlePublishingPolicy,
        }),
      },
    ])
    expect(send).toHaveBeenCalledWith(
      'agent:stream',
      expect.objectContaining({
        subtype: 'runtime-selected',
        runtimeBinding: { kind: 'claude-code' },
        runId: 'run-1',
      }),
    )
  })

  it('returns internal text through the selected backend, then releases the conversation', async () => {
    await expect(
      bridge.requestInternalText({
        purpose: 'media-storyboard',
        prompt: 'JSON',
        workspacePath: '/workspace/task',
      }),
    ).resolves.toBe('# Generated')
    expect(fixture.sends[0]).toMatchObject({
      type: 'local-codex',
      options: { allowedTools: [], disableBuiltinTools: true },
    })
    const id = fixture.sends[0].options!.conversationId!
    expect(state.getSession(id)).toBeNull()
    expect(state.hasActiveRuns()).toBe(false)
    expect(send.mock.calls.some(([channel]) => channel === 'agent:stream')).toBe(false)
  })

  it('reports both-unavailable failures without sending or leaving an internal run active', async () => {
    select.mockRejectedValue(new Error('Codex unavailable; Claude unavailable'))
    await expect(
      bridge.requestInternalText({ purpose: 'classification', prompt: 'classify' }),
    ).rejects.toThrow('Codex unavailable; Claude unavailable')
    expect(fixture.sends).toEqual([])
    expect(state.hasActiveRuns()).toBe(false)
  })

  it('waits for the selected backend to settle before releasing an internal conversation', async () => {
    let release!: () => void
    fixture.afterComplete = new Promise<void>((resolve) => {
      release = resolve
    })
    let returned = false
    const pending = bridge
      .requestInternalText({ purpose: 'cleanup', prompt: 'generate' })
      .then((text) => {
        returned = true
        return text
      })
    await vi.waitFor(() => expect(fixture.sends).toHaveLength(1))
    expect(returned).toBe(false)
    release()
    await expect(pending).resolves.toBe('# Generated')
  })

  it('does not return an error result as successful internal text', async () => {
    fixture.errorResult = true
    await expect(
      bridge.requestInternalText({ purpose: 'narration', prompt: 'generate' }),
    ).rejects.toThrow()
    expect(state.hasActiveRuns()).toBe(false)
  })

  it('does not retry after a model request fails', async () => {
    fixture.failure = true
    await expect(bridge.sendMessage('execute', 'task', context)).rejects.toThrow(
      'model request failed',
    )
    expect(select).toHaveBeenCalledOnce()
    expect(fixture.sends).toHaveLength(1)
    expect(bridge.getRunStatus('task', 'run-1')?.status).toBe('failed')
  })

  it('does not send after cancellation during product runtime binding', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const onRunPrepared = vi.fn(() => gate)
    const pending = bridge.sendMessage('execute', 'task', { ...context, onRunPrepared })
    const rejected = expect(pending).rejects.toThrow('取消')
    await vi.waitFor(() => expect(onRunPrepared).toHaveBeenCalledOnce())
    expect((await bridge.abort('task', 'run-1')).accepted).toBe(true)
    release()
    await rejected
    expect(fixture.sends).toEqual([])
    expect(state.hasActiveRuns()).toBe(false)
  })

  it('cancels an internal generation timeout without an unhandled result or late launch', async () => {
    vi.useFakeTimers()
    select.mockImplementation(async ({ signal }) => {
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      )
      signal.throwIfAborted()
      return { binding: { kind: 'codex' }, reason: 'unused' }
    })
    try {
      const pending = bridge.requestInternalText({
        purpose: 'timeout',
        prompt: 'generate',
        timeoutMs: 10_000,
      })
      const rejected = expect(pending).rejects.toThrow('生成超时')
      await vi.waitFor(() => expect(select).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(10_001)
      await rejected
      expect(fixture.sends).toEqual([])
      expect(state.hasActiveRuns()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps explicit chat choices and existing native sessions', async () => {
    await bridge.sendMessage('chat', 'explicit', { runtimeBinding: { kind: 'claude-code' } })
    bridge.restoreConversation(
      'existing',
      null,
      createDefaultAgentConversationConfiguration(),
      null,
      [],
      { kind: 'claude-code' },
    )
    // Persisted ownership must also survive a host restart without reselecting Codex.
    await state.rememberSession({
      conversationId: 'existing',
      sessionId: 'session',
      compatibilityFingerprint: 'fingerprint',
      workspaceKey: '/workspace/task',
      runtimeBindingKey: 'claude-code',
      updatedAt: 1,
    })
    await bridge.sendMessage('continue', 'existing', context)
    expect(select).not.toHaveBeenCalled()
    expect(fixture.sends.map((call) => call.type)).toEqual([
      'local-claude-code',
      'local-claude-code',
    ])
  })

  it('reselects for a new product operation that explicitly discards the old native session', async () => {
    bridge.restoreConversation(
      'repeat-task',
      null,
      createDefaultAgentConversationConfiguration(),
      null,
      [],
      { kind: 'claude-code' },
    )
    await state.rememberSession({
      conversationId: 'repeat-task',
      sessionId: 'old-session',
      compatibilityFingerprint: 'fingerprint',
      workspaceKey: '/workspace/task',
      runtimeBindingKey: 'claude-code',
      updatedAt: 1,
    })
    await bridge.sendMessage('new operation', 'repeat-task', { ...context, sessionId: null })
    expect(select).toHaveBeenCalledOnce()
    expect(fixture.sends).toEqual([
      { type: 'local-codex', options: expect.objectContaining({ runId: 'run-1' }) },
    ])
    expect(state.getSession('repeat-task')).toBeNull()
    expect(bridge.getStatus('repeat-task').runtimeBinding).toEqual({ kind: 'codex' })
  })

  it.each(['cancel', 'close', 'destroy'] as const)(
    'stops preparation on %s without a late send or fallback',
    async (action) => {
      select.mockImplementation(async ({ signal }) => {
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        )
        signal.throwIfAborted()
        return { binding: { kind: 'claude-code' }, reason: 'unused' }
      })
      const pending = bridge.sendMessage('execute', 'task', context)
      const rejected = expect(pending).rejects.toThrow(/取消|退出/)
      await vi.waitFor(() => expect(select).toHaveBeenCalledOnce())
      expect(bridge.hasActiveWork()).toBe(true)
      expect(await bridge.beginConfigurationChange()).toBe(false)
      expect(bridge.isBusy('task')).toBe(true)
      await expect(
        bridge.sendMessage('duplicate', 'task', { runtimeBinding: { kind: 'claude-code' } }),
      ).rejects.toThrow('已有活动任务')
      expect(() =>
        bridge.restoreConversation('task', null, createDefaultAgentConversationConfiguration()),
      ).toThrow('正在启动')
      if (action === 'cancel') expect((await bridge.abort('task', 'run-1')).accepted).toBe(true)
      if (action === 'close') await bridge.closeConversation('task')
      if (action === 'destroy') await bridge.destroy()
      await rejected
      expect(fixture.sends).toEqual([])
      expect(bridge.getRunStatus('task', 'run-1')?.status).toBe('cancelled')
      expect(state.hasActiveRuns()).toBe(false)
    },
  )
})

describe('ordinary chat handoff', () => {
  const id = 'agent-123-abc'
  const workspaceRef = { kind: 'local' as const, path: '/workspace/task' }
  const request = {
    from: 'codex' as const,
    targets: ['claude-code' as const],
    workspaceRef,
    api: {
      apiBaseUrl: 'https://api.anthropic.com',
      provider: 'anthropic',
      modelName: 'claude-sonnet-4-6',
    },
  }
  const selection = {
    id: 'agent:connection:demo',
    provider: 'deepseek',
    generation: 'g1',
    model: 'demo',
    effort: 'default',
  } as const
  const openCode = { conversationId: id, selection }
  const offer = { from: 'codex' as const, targets: ['opencode' as const], workspaceRef }
  function installOpenCode(patch = {}) {
    const preferred = vi.fn(
      (): import('../../shared/model-connections').ModelSelection => selection,
    )
    bridge['deps'].openCode = {
      connections: { preferred, resolve: vi.fn() },
      action: async () => ({
        configured: true,
        version: '1',
        model: selection.model,
        selection,
        ...patch,
      }),
    } as never
    return preferred
  }
  it('checks a conversation-specific OpenCode approval against the current connection before quota replay', async () => {
    const preferred = installOpenCode()
    const quotaRunId = 'quota'
    fixture.exhausted = true
    await bridge.sendMessage('first', id, {
      workspaceRef,
      runId: quotaRunId,
      runtimeBinding: { kind: 'codex' },
    })
    fixture.exhausted = false
    await vi.waitFor(() => expect(state.getRun(id, quotaRunId)?.errorCode).toBe('quota_exhausted'))
    for (const approval of [
      undefined,
      { ...openCode, conversationId: 'agent-default' },
      ...[{ generation: 'g2' }, { id: 'agent:connection:other' }, { model: 'other' }].map(
        (patch) => ({ conversationId: id, selection: { ...selection, ...patch } }),
      ),
    ]) {
      await expect(
        bridge.handoff(id, { ...offer, quotaRunId, openCode: approval }, () => true),
      ).rejects.toThrow('计费')
      expect(bridge.getStatus(id).runtimeBinding).toEqual({ kind: 'codex' })
    }
    await expect(
      bridge.handoff(id, { ...offer, quotaRunId, openCode }, () => true),
    ).resolves.toMatchObject({
      target: 'opencode',
      binding: { implementationId: 'opencode', selection },
    })
    const replay = {
      workspaceRef,
      interactiveLocalMessage: true,
      resendOf: quotaRunId,
      runtimeBinding: { kind: 'acp', implementationId: 'opencode', selection },
    } as const
    preferred.mockReturnValueOnce({ ...selection, model: 'different' })
    await expect(bridge.sendMessage('first', id, replay)).rejects.toThrow('重新授权')
    await expect(
      bridge.sendMessage('first', id, {
        ...replay,
        images: [{ id: 'card', name: 'card.png', mediaType: 'image/png', data: 'AQID', size: 3 }],
      }),
    ).rejects.toThrow('带图')
    expect(fixture.sends).toHaveLength(1)
    await bridge.sendMessage('first', id, replay)
    expect(fixture.sends[1].type).toBe('local-opencode')
  })
  it('checks even a single shortcut target but permits a direct manual OpenCode switch', async () => {
    installOpenCode()
    await expect(bridge.handoff(id, { ...offer, next: true }, () => true)).rejects.toThrow('计费')
    await expect(bridge.handoff(id, offer, () => true)).resolves.toMatchObject({
      target: 'opencode',
    })
    await expect(
      bridge.handoff(id, { from: 'opencode', targets: ['codex'], workspaceRef }, () => true),
    ).resolves.toMatchObject({ target: 'codex' })
  })
  it.each([{ version: undefined }, { configured: false }, { model: undefined }])(
    'skips unavailable OpenCode (%s)',
    async (patch) => {
      installOpenCode(patch)
      await expect(
        bridge.handoff(id, { ...offer, targets: ['opencode', 'agy'], openCode }, () => true),
      ).resolves.toMatchObject({
        target: 'agy',
        skipped: [expect.stringContaining('安装和配置')],
      })
    },
  )
  it('rejects a changed preferred model during the asynchronous handoff commit', async () => {
    const preferred = installOpenCode()
    const clear = state.clearSession.bind(state)
    vi.spyOn(state, 'clearSession').mockImplementationOnce(async (conversationId) => {
      preferred.mockReturnValue({ ...selection, model: 'different' })
      await clear(conversationId)
    })
    await expect(
      bridge.handoff(id, { ...offer, next: true, openCode }, () => true),
    ).rejects.toThrow('重新授权')
  })
  it('checks readiness before detaching, changes the backend and retains the logical conversation', async () => {
    await bridge.sendMessage('first', id, { workspaceRef, runtimeBinding: { kind: 'codex' } })
    select.mockRejectedValueOnce(Error('no key'))
    await expect(bridge.handoff(id, request, () => true)).rejects.toThrow('no key')
    expect(bridge.getStatus(id).runtimeBinding?.kind).toBe('codex')
    await expect(bridge.handoff(id, request, () => true)).resolves.toMatchObject({
      target: 'claude-code',
    })
    const continuity = { recentMessages: [{ role: 'user' as const, text: 'first' }], tasks: [] }
    await bridge.sendMessage('second', id, {
      workspaceRef,
      runtimeBinding: { kind: 'claude-code' },
      sessionId: null,
      continuity,
    })
    expect(fixture.sends.at(-1)).toMatchObject({
      type: 'local-claude-code',
      options: { conversationId: id, continuity },
    })
    await bridge.handoff(id, { ...request, from: 'claude-code', targets: ['codex'] }, () => true)
    expect(bridge.getStatus(id).runtimeBinding?.kind).toBe('codex')
  })
  it('applies full-access mode and subsequent mode switches across local handoffs', async () => {
    permissionMode = 'full'
    await bridge.sendMessage('first', id, { workspaceRef, runtimeBinding: { kind: 'codex' } })
    expect(fixture.sends.at(-1)).toMatchObject({
      type: 'local-codex',
      options: { permissionMode: 'full' },
    })

    await expect(bridge.handoff(id, request, () => true)).resolves.toMatchObject({
      target: 'claude-code',
    })
    await bridge.sendMessage('second', id, {
      workspaceRef,
      runtimeBinding: { kind: 'claude-code' },
      sessionId: null,
    })
    expect(fixture.sends.at(-1)).toMatchObject({
      type: 'local-claude-code',
      options: { permissionMode: 'full' },
    })

    await expect(
      bridge.handoff(id, { ...request, from: 'claude-code', targets: ['agy'] }, () => true),
    ).resolves.toMatchObject({ target: 'agy' })
    await bridge.sendMessage('third', id, {
      workspaceRef,
      interactiveLocalMessage: true,
      runtimeBinding: { kind: 'acp', implementationId: 'agy' },
      sessionId: null,
    })
    expect(fixture.sends.at(-1)).toMatchObject({
      type: 'local-agy',
      options: { permissionMode: 'full' },
    })

    permissionMode = 'strict'
    await bridge.sendMessage('fourth', id, {
      workspaceRef,
      interactiveLocalMessage: true,
      runtimeBinding: { kind: 'acp', implementationId: 'agy' },
      sessionId: null,
    })
    expect(fixture.sends.at(-1)).toMatchObject({
      type: 'local-agy',
      options: { permissionMode: 'strict' },
    })
  })
  it('switches automatically only on a verified latest hard quota', async () => {
    await bridge.sendMessage('first', id, { workspaceRef, runtimeBinding: { kind: 'codex' } })
    for (const code of ['quota_exhausted_review', 'quota_exhausted']) {
      await state.beginRun({ conversationId: id, runId: code, workspaceKey: workspaceRef.path })
      await state.finishRun(id, code, 'failed', { code })
      const offer = bridge.handoff(id, { ...request, quotaRunId: code }, () => true)
      if (code === 'quota_exhausted_review') {
        await expect(offer).rejects.toThrow('额度耗尽')
        expect(bridge.getStatus(id).runtimeBinding?.kind).toBe('codex')
      } else await expect(offer).resolves.toMatchObject({ target: 'claude-code' })
    }
    await state.beginRun({ conversationId: id, runId: 'later', workspaceKey: workspaceRef.path })
    await state.finishRun(id, 'later', 'succeeded')
    await expect(
      bridge.handoff(
        id,
        { ...request, from: 'claude-code', targets: ['codex'], quotaRunId: 'quota_exhausted' },
        () => true,
      ),
    ).rejects.toThrow('额度耗尽')
  })
  it.each([true, false])(
    'keeps image input external for tools and gates replay on additional external context (%s)',
    async (extra) => {
      await bridge.sendMessage('看图', id, {
        workspaceRef,
        interactiveLocalMessage: true,
        runtimeBinding: { kind: 'codex' },
        images: [{ id: 'card', name: 'card.png', mediaType: 'image/png', data: 'AQID', size: 3 }],
        externalInput: extra,
      })
      const options = fixture.sends[0].options
      expect(options?.externalInput).toBe(true)
      expect(!!options?.onlyImageAttachments).toBe(!extra)
    },
  )
  it('quotes remote results in turn input without changing the user goal or system instructions', async () => {
    await bridge.sendMessage('复述代号', id, {
      workspaceRef,
      interactiveLocalMessage: true,
      runtimeBinding: { kind: 'codex' },
      reviewContext: 'X/R127832',
    })
    expect(fixture.messages[0]).toContain('X/R127832')
    expect(fixture.messages[0]).toMatch(/本轮用户请求\n复述代号$/)
    expect(fixture.sends[0].options?.agentGoal).toBe('复述代号')
    expect(fixture.sends[0].options?.continuity).toBeUndefined()
    await bridge.sendMessage('only this', 'task', {
      workspaceRef,
      runtimeBinding: { kind: 'codex' },
      reviewContext: 'ignored',
    })
    expect(fixture.messages[1]).toBe('only this')
  })
  it('runs agy as a full chat backend, resumes its session and relays onwards on its quota', async () => {
    const agy = { kind: 'acp', implementationId: 'agy' } as const
    await bridge.sendMessage('first', id, { workspaceRef, runtimeBinding: { kind: 'codex' } })
    await expect(
      bridge.handoff(id, { ...request, targets: ['agy'] }, () => true),
    ).resolves.toMatchObject({ target: 'agy' })
    // A manual switch does not wait for the network login check; an automatic relay does.
    expect(probe).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), false)
    const chat = { workspaceRef, runtimeBinding: agy, interactiveLocalMessage: true as const }
    await bridge.sendMessage('second', id, chat)
    expect(fixture.sends.at(-1)?.type).toBe('local-agy')
    expect(fixture.sends.at(-1)?.options?.allowedTools).toBeUndefined()
    expect(fixture.sends.at(-1)?.options?.disableBuiltinTools).toBeFalsy()

    await state.beginRun({ conversationId: id, runId: 'spent', workspaceKey: workspaceRef.path })
    await state.finishRun(id, 'spent', 'failed', { code: 'quota_exhausted' })
    await expect(
      bridge.handoff(
        id,
        { ...request, from: 'agy', targets: ['codex'], quotaRunId: 'spent' },
        () => true,
      ),
    ).resolves.toMatchObject({ target: 'codex' })

    await expect(bridge.sendMessage('x', 'owner-desk-1', chat)).rejects.toThrow()
    await expect(
      bridge.sendMessage('x', 'agent-2-b', { workspaceRef, runtimeBinding: agy }),
    ).rejects.toThrow('普通本地会话')
    await expect(
      bridge.sendMessage('x', 'owner-x', {
        runtimeBinding: agy,
        allowedTools: [],
        disableBuiltinTools: true,
      }),
    ).rejects.toThrow('旧版 Bot')
  })
  it('refuses busy, product-owned, drifted and unapproved API switches', async () => {
    await expect(bridge.handoff('owner-desk-x', request, () => true)).rejects.toThrow()
    await expect(bridge.handoff(id, request, () => false)).rejects.toThrow()
    await expect(bridge.handoff(id, { ...request, api: undefined }, () => true)).rejects.toThrow(
      '计费',
    )
    await state.beginRun({ conversationId: id, runId: 'run', workspaceKey: workspaceRef.path })
    await expect(bridge.handoff(id, request, () => true)).rejects.toThrow()
  })
})
it('dispatches the first agy slot to text ACP and attributes its returned model', async () => {
  select.mockResolvedValueOnce({
    binding: { kind: 'acp', implementationId: 'agy' },
    reason: 'AGY_READY',
  })
  const result = await bridge.runTextWithFallback({
    purpose: 'rollup',
    prompt: 'test',
    signal: new AbortController().signal,
    order: ['agy', 'codex'],
    validate: () => true,
  })
  expect(result.engine).toMatchObject({ slot: 'agy', model: 'backend-v1' })
  expect(select).toHaveBeenCalledTimes(1)
  expect(fixture.sends).toEqual([
    {
      type: 'local-acp',
      options: expect.objectContaining({ disableBuiltinTools: true, allowedTools: [] }),
    },
  ])
})
