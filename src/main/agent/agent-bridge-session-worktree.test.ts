import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { it, vi, expect } from 'vitest'
import { handoffBinding, type HandoffKind } from '../../shared/agent-handoff'
import { createDefaultAgentConversationConfiguration } from '../../shared/agent-conversation'
import { agentIpcEvents } from '../../shared/ipc/agent'
import { withAuthorization } from '../mcp/modules/session/authorization-fixture'
import { SessionWorktreeRegistry } from '../session-delegation/session-worktrees'
import { hashText } from '../git/workspace-worktree-service'
import { MemoryAgent } from '../personal-memory/agent'
import { DEFAULT_SETTINGS } from '../settings/types'
import { AgentBridge } from './agent-bridge'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'
import * as native from './conversation-branch'

vi.mock('./claude-code-detector', () => ({
  detectLocalClaudeForOwnLogin: async () => ({ installed: true, path: '/test/claude' }),
}))
vi.mock('./automatic-agent-selection', () => ({
  selectAutomaticTaskAgent: async () => ({ binding: { kind: 'codex' } }),
}))
vi.mock('../agent-core/backends/local-acp-backend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agent-core/backends/local-acp-backend')>()),
  probeAcpRuntime: async () => ({ state: 'ready' }),
}))

type Fixture = Parameters<Parameters<typeof withAuthorization>[0]>[0]
async function setup(f: Fixture) {
  const root = f.c.path
  f.git('commit', '-qm', 'initial', '--allow-empty')
  const workspaceRef = { kind: 'local' as const, path: root }
  const requestId = randomUUID(),
    id = 'agent-' + requestId
  const source = { kind: 'delegation' as const, from: f.c.id }
  const unused = vi.fn(async () => true)
  const data = join(f.home, 'data')
  async function boot() {
    const state = new AgentRuntimeStateStore(join(data, 'state.json'))
    await state.load()
    const registry = new SessionWorktreeRegistry(data, state, {
      parent: join(f.home, 'trees'),
      unused,
    })
    await registry.load()
    const send = vi.fn()
    const identity = vi.fn(async () => 'workspace')
    const personalMemory = new MemoryAgent(
      { read: async () => ({ sessions: {} }) } as never,
      identity,
      () => true,
    )
    const bridge = new AgentBridge(
      { isDestroyed: () => false, webContents: { send } } as never,
      null,
      f.host,
      f.manager,
      {} as never,
      null,
      {
        personalMemory,
        runtimeStateStore: state,
        sessionWorktrees: registry,
        claudeConfigDir: join(f.home, 'profile'),
        sessionCompatibilityFingerprint: 'studio',
        apiKey: 'test',
        claudeCodePath: '/test/claude',
        openCode: {
          action: async () => ({ version: 'test', configured: true, model: 'test' }),
          revoke: vi.fn(),
        } as never,
      },
    )
    const beforeRun = vi.fn(async () => {})
    bridge.setRunObserver({ beforeRun, afterRun: vi.fn(async () => {}) })
    const runtime = bridge['runtime']
    const finish = async (runId: string) => {
      await bridge['persistAndDeliverTerminalEvent'](
        { conversationId: id, runId, type: 'complete', data: {} },
        state.getRun(id, runId)!,
      )
    }
    const sent = vi
      .spyOn(runtime, 'sendMessage')
      .mockImplementation(async (_message, conversation, opts) => {
        expect(conversation).toBe(id)
        await writeFile(join(opts!.workspacePath!, opts!.runId!), 'done')
        await finish(opts!.runId!)
      })
    const compact = vi
      .spyOn(runtime, 'compactConversation')
      .mockImplementation(async (_id, _instructions, opts) => finish(opts!.runId!))
    const resume = vi.spyOn(runtime, 'restoreConversation')
    const start = (kind: HandoffKind, runId: string) =>
      bridge.startStudioRun({
        origin: 'session-delegation',
        source,
        conversationId: id,
        text: runId,
        title: 'test',
        context: {
          runId,
          workspaceRef,
          runtimeBinding: handoffBinding(kind),
          interactiveLocalMessage: true,
        },
      })
    return {
      state,
      registry,
      bridge,
      personalMemory,
      identity,
      beforeRun,
      sent,
      send,
      start,
      resume,
      compact,
    }
  }
  const live = await boot()
  await live.state.beginRun({ conversationId: f.c.id, runId: 'parent', workspaceKey: root })
  const { tree } = await live.registry.create(
    { projectRoot: root, sourceId: f.c.id, requestId, worktree: 'branch' },
    async () => ({ ok: true, requestId, sessionId: id }),
  )
  return { id, root, workspaceRef, tree, live, boot, data, unused }
}

const configuration = createDefaultAgentConversationConfiguration()
it.each(['codex', 'claude-local', 'claude-code', 'agy', 'opencode'] as const)(
  'routes %s on delegation, cold follow-up, manual send, compression, branching and switch',
  (kind) =>
    withAuthorization(async (f) => {
      const { id, root, workspaceRef, tree, live, boot } = await setup(f)
      const runtimeBinding = handoffBinding(kind)
      const expected = {
        workspacePath: tree.path,
        execution: 'session-worktree',
        resourceContext: { workspace: { key: root, rootPath: tree.path, ref: workspaceRef } },
      }
      const nativeId = randomUUID()
      let fingerprint: string
      try {
        await live.start(kind, 'first')
        expect(live.sent.mock.calls[0][2]).toMatchObject(expected)
        const memoryContext = {
          conversationId: id,
          agentRunId: 'first',
          workspaceKey: root,
          trustedWorkspace: {
            kind: 'local' as const,
            workspaceKey: root,
            rootPath: tree.path,
            execution: 'session-worktree' as const,
          },
        }
        expect(live.personalMemory.isVisible(memoryContext)).toBe(false)
        await expect(
          live.personalMemory.execute('personal_memory_search', { query: 'test' }, memoryContext),
        ).rejects.toThrow('没有个人记忆权限')
        expect(live.identity).not.toHaveBeenCalled()
        expect(live.beforeRun).toHaveBeenCalledWith(
          expect.objectContaining({ workspacePath: tree.path }),
        )
        expect(live.registry.turnFacts(id, root, 'first')).toMatchObject({
          changedFiles: ['first'],
          totalChangedFiles: 1,
        })
        fingerprint = live.bridge.getStatus(id).sessionCompatibilityFingerprint!
        expect(fingerprint).toBeTruthy()
        await live.state.rememberSession({
          conversationId: id,
          workspaceKey: root,
          runtimeBindingKey:
            runtimeBinding.kind === 'acp' ? 'acp:' + runtimeBinding.implementationId : kind,
          sessionId: nativeId,
          compatibilityFingerprint: fingerprint,
          updatedAt: Date.now(),
        })
      } finally {
        await live.bridge.destroy()
      }
      const cold = await boot()
      const { bridge } = cold
      try {
        await cold.state.beginRun({
          conversationId: f.c.id,
          runId: 'parent-after-restart',
          workspaceKey: root,
        })
        await cold.start(kind, 'follow')
        expect(cold.resume).toHaveBeenCalledWith(id, nativeId)
        expect(cold.sent.mock.calls[0][2]).toMatchObject(expected)
        expect(cold.registry.turnFacts(id, root, 'follow')).toMatchObject({
          changedFiles: ['follow'],
          totalChangedFiles: 2,
        })
        await bridge.sendMessage('manual', id, {
          workspaceRef,
          runtimeBinding,
          runId: 'manual',
          interactiveLocalMessage: true,
        })
        expect(cold.sent.mock.calls.at(-1)![2]).toMatchObject(expected)
        const payload = {
          workspaceRef,
          configuration,
          sessionId: nativeId,
          sessionCompatibilityFingerprint: fingerprint,
          runId: 'compact',
        }
        if (kind === 'agy' || kind === 'opencode') {
          await expect(bridge.compactConversation(id, payload)).rejects.toThrow('暂不支持手动压缩')
          await expect(
            native.forkNativeConversation(
              { ...cold.state.getSession(id)!, branchPoints: [{ runId: 'r', nativeId: 'n' }] },
              'r',
              '',
              tree.path,
            ),
          ).rejects.toThrow('不支持精确分支')
        } else {
          await bridge.compactConversation(id, payload)
          expect(cold.compact.mock.calls[0][2]).toMatchObject(expected)
        }
        // Switch away and back. Handoff may clear the native session but never the checkout.
        const intermediate = kind === 'codex' ? 'claude-local' : 'codex'
        await bridge.handoff(id, { from: kind, targets: [intermediate], workspaceRef }, () => true)
        const { provider, modelName, apiBaseUrl } = DEFAULT_SETTINGS
        await bridge.handoff(
          id,
          {
            from: intermediate,
            targets: [kind],
            workspaceRef,
            api: { provider, modelName, apiBaseUrl },
          },
          () => true,
        )
        await bridge.sendMessage('after', id, {
          workspaceRef,
          runtimeBinding,
          runId: 'after',
          interactiveLocalMessage: true,
        })
        expect(cold.sent.mock.calls.at(-1)![2]).toMatchObject(expected)
        for (const name of ['first', 'follow', 'manual', 'after'])
          expect(await readFile(join(tree.path, name), 'utf8')).toBe('done')
        expect(await readdir(root)).toEqual(['.git'])
      } finally {
        await bridge.destroy()
      }
    }),
  30000,
)

it('fails before announcing an invalid checkout and never sends a manual turn in the main directory', () =>
  withAuthorization(async (f) => {
    const { id, root, data, live, workspaceRef } = await setup(f)
    try {
      await unlink(join(data, 'session-worktrees', hashText(id) + '.json'))
      await expect(live.start('codex', 'missing')).rejects.toMatchObject({ reason: 'worktree' })
      expect(live.send.mock.calls.some(([name]) => name === agentIpcEvents.externalRun)).toBe(false)
      await expect(
        live.bridge.sendMessage('manual', id, {
          workspaceRef,
          runId: 'manual',
          interactiveLocalMessage: true,
        }),
      ).rejects.toMatchObject({ reason: 'worktree' })
      expect(live.state.getRun(id, 'manual')?.status).toBe('failed')
      expect(live.beforeRun).not.toHaveBeenCalled()
      expect(live.sent).not.toHaveBeenCalled()
      expect(await readdir(root)).toEqual(['.git'])
    } finally {
      await live.bridge.destroy()
    }
  }))

it('releases only the unsaved inherited branch and rolls back failed inheritance', () =>
  withAuthorization(async (f) => {
    const { id, root, workspaceRef, tree, live } = await setup(f)
    const { bridge, state, registry } = live
    const fork = vi
      .spyOn(native, 'forkNativeConversation')
      .mockResolvedValue({ sessionId: 'child', points: [{ runId: 'r', nativeId: 'n' }] })
    try {
      await bridge.restoreConversation(id, null, configuration, null, [], { kind: 'codex' }, root)
      const fingerprint = bridge.getStatus(id).sessionCompatibilityFingerprint!
      const request = { workspaceRef, sessionId: 'native', fingerprint, runId: 'r' }
      await state.rememberSession({
        conversationId: id,
        workspaceKey: root,
        sessionId: 'native',
        runtimeBindingKey: 'codex',
        compatibilityFingerprint: fingerprint,
        branchPoints: [{ runId: 'r', nativeId: 'n' }],
        updatedAt: 1,
      })
      const result = await bridge.branchConversation(id, request, () => true)
      if (!result.success) throw Error(result.error)
      expect(fork.mock.calls[0][3]).toBe(tree.path)
      expect(state.getSession(result.conversationId)?.workspaceKey).toBe(root)
      expect(registry.matches(result.conversationId, root, tree.path)).toBe(true)
      await bridge.closeConversation(result.conversationId)
      expect(registry.isBound(result.conversationId)).toBe(false)
      expect(state.getSession(result.conversationId)).toBeNull()
      const inherit = vi.spyOn(registry, 'inherit').mockRejectedValueOnce(Error('disk'))
      expect(await bridge.branchConversation(id, request, () => true)).toMatchObject({
        success: false,
      })
      expect(state.getSession(inherit.mock.calls[0][1])).toBeNull()
      expect(await registry.resolve(id, root)).toMatchObject({ kind: 'bound', cwd: tree.path })
      expect(state.getSession(id)?.sessionId).toBe('native')
    } finally {
      fork.mockRestore()
      await bridge.destroy()
    }
  }))

it(
  'rejects registration changes during preparation before notifying the caller or sending',
  () =>
    withAuthorization(async (f) => {
      const { id, root, data, live, workspaceRef } = await setup(f)
      const file = join(data, 'session-worktrees', hashText(id) + '.json')
      const prepared = vi.fn()
      try {
        live.beforeRun.mockImplementationOnce(() => unlink(file))
        await expect(
          live.bridge.sendMessage('go', id, {
            workspaceRef,
            runId: 'race',
            interactiveLocalMessage: true,
            onRunPrepared: prepared,
          }),
        ).rejects.toMatchObject({ reason: 'worktree' })
        expect(prepared).not.toHaveBeenCalled()
        expect(live.sent).not.toHaveBeenCalled()
        expect(live.state.getRun(id, 'race')?.status).toBe('failed')
        expect(await readdir(root)).toEqual(['.git'])
      } finally {
        await live.bridge.destroy()
      }
    }),
  30000,
)

it(
  'rejects switching to another valid checkout in a preparation callback',
  () =>
    withAuthorization(async (f) => {
      const { id, root, data, live, workspaceRef } = await setup(f)
      try {
        const requestId = randomUUID()
        const other = await live.registry.create(
          { sourceId: f.c.id, requestId, projectRoot: root, worktree: 'other' },
          async () => ({ ok: true, requestId, sessionId: 'agent-' + requestId }),
        )
        const file = join(data, 'session-worktrees', hashText(id) + '.json')
        const binding = JSON.parse(await readFile(file, 'utf8'))
        await expect(
          live.bridge.sendMessage('go', id, {
            workspaceRef,
            runId: 'swapped',
            interactiveLocalMessage: true,
            onRunPrepared: async () =>
              writeFile(file, JSON.stringify({ ...binding, tree: other.tree })),
          }),
        ).rejects.toMatchObject({ reason: 'worktree' })
        expect(live.sent).not.toHaveBeenCalled()
        expect(await readdir(root)).toEqual(['.git'])
      } finally {
        await live.bridge.destroy()
      }
    }),
  30000,
)

it(
  'keeps the registered directory through wake, quota handoff and replay',
  () =>
    withAuthorization(async (f) => {
      const { id, tree, live, workspaceRef } = await setup(f)
      const { bridge, sent, state } = live
      try {
        sent.mockImplementationOnce(async () => {})
        await bridge.startStudioRun({
          origin: 'session-delegation',
          source: { kind: 'wake' },
          conversationId: id,
          text: 'results',
          title: 'wake',
          context: {
            workspaceRef,
            runId: 'quota',
            runtimeBinding: { kind: 'claude-code' },
            interactiveLocalMessage: true,
          },
        })
        const failure = await state.finishRun(id, 'quota', 'failed', { code: 'quota_exhausted' })
        bridge['forwardRunStatus'](failure!)
        await bridge.handoff(
          id,
          { workspaceRef, from: 'claude-code', targets: ['codex'], quotaRunId: 'quota' },
          () => true,
        )
        await bridge.sendMessage('results', id, {
          workspaceRef,
          runId: 'replay',
          runtimeBinding: { kind: 'codex' },
          resendOf: 'quota',
          interactiveLocalMessage: true,
        })
        expect(sent).toHaveBeenCalledTimes(2)
        for (const [, , options] of sent.mock.calls)
          expect(options).toMatchObject({ workspacePath: tree.path, execution: 'session-worktree' })
        expect(await readFile(join(tree.path, 'replay'), 'utf8')).toBe('done')
      } finally {
        await bridge.destroy()
      }
    }),
  30000,
)
