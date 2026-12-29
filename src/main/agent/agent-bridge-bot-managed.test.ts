import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { handoffBinding, type HandoffKind } from '../../shared/agent-handoff'
import { agentIpcEvents, parseAgentExternalRunEvent } from '../../shared/ipc/agent'
import { agentExternalRunEventSchema } from '../../shared/ipc/agent-schema'
import { AcpChatBackend } from '../agent-core/backends/acp-chat-backend'
import { BotProjectStateStore } from '../bot-supervisor/bot-project-store'
import { AgentBridge } from './agent-bridge'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'
import type {
  AgentEventHandler,
  AgentSendOptions,
  BackendConfig,
} from '../agent-core/backends/types'

const fixture = vi.hoisted(() => ({
  sends: [] as { type: string; options: AgentSendOptions }[],
  abort: vi.fn(),
  finish: () => {},
}))
vi.mock('./claude-code-detector', () => ({
  detectLocalClaudeForOwnLogin: async () => ({ installed: true, path: process.execPath }),
}))
vi.mock('../agent-core/backends/backend-factory', () => ({
  createBackend: (config: BackendConfig) => {
    let handler: AgentEventHandler
    return {
      onEvent: (h: AgentEventHandler) => {
        handler = h
      },
      setScope: vi.fn(),
      getStatus: () => ({ connected: false, sessionId: null }),
      getSessionId: () => null,
      setSessionId: vi.fn(),
      resetSession: vi.fn(),
      abort: fixture.abort,
      destroy: vi.fn(),
      sendMessage: async (_: string, options: AgentSendOptions) => {
        fixture.sends.push({ type: config.type, options })
        if (options.runId === 'in-flight-worker') return
        if (options.runId === 'async-decision') {
          fixture.finish = () => handler('complete', { result: 'later' })
          return
        }
        handler('complete', { result: 'done' })
      },
    }
  },
}))
const id = 'bot-worker-' + randomUUID()
const ref = { scope: 'project', taskId: 'task-1', stepId: 'S1' } as const
const workspaceRef = { kind: 'local', path: '/workspace/task' } as const
const input = {
  origin: 'bot-supervisor',
  conversationId: id,
  supervisorRef: ref,
  generation: 0,
  title: '复核',
  text: '检查修改',
  context: { workspaceRef },
} as const
let bridge: AgentBridge, state: AgentRuntimeStateStore
let generation: number, mode: 'full' | 'strict' | 'auto'
const send = vi.fn()
const pause = vi.fn(() => {
  generation++
})
beforeEach(() => {
  vi.clearAllMocks()
  fixture.sends = []
  generation = 0
  mode = 'full'
  state = new AgentRuntimeStateStore()
  bridge = new AgentBridge(
    { isDestroyed: () => false, webContents: { send } } as never,
    null,
    { cancelToolSession: vi.fn() } as never,
    { getMode: () => mode, cancelForRun: vi.fn() } as never,
    {} as never,
    null,
    {
      getWorkspacePath: () => '/different-project',
      runtimeStateStore: state,
      apiKey: 'configured',
      claudeCodePath: process.execPath,
    },
  )
  bridge.setBotSessionTakeoverGuard({
    getManagedSession: (conversationId) =>
      conversationId === id
        ? {
            ...ref,
            managedBy: 'bot',
            rootPath: workspaceRef.path,
            generation,
            enabled: true,
            mode: 'inplace-locked',
          }
        : undefined,
    assertDispatchable: vi.fn(),
    pauseOnUserTakeover: pause,
  })
})
afterEach(async () => {
  await bridge.destroy()
})

describe('main-only Bot ownership', () => {
  it.each(['agent-default', 'bot-worker-' + randomUUID()])(
    'cannot dispatch or stop a manual or unregistered session %s',
    async (conversationId) => {
      await expect(bridge.startStudioRun({ ...input, conversationId })).rejects.toThrow('归属')
      await expect(bridge.abortBotRun(conversationId, 'manual', input)).rejects.toThrow('归属')
      await expect(
        bridge.startStudioRun({ ...input, origin: 'owner', conversationId } as never),
      ).rejects.toThrow('不支持的派工来源')
      expect(send).not.toHaveBeenCalled()
      expect(fixture.abort).not.toHaveBeenCalled()
      expect(fixture.sends).toEqual([])
    },
  )
  it('never pauses an ordinary user chat and checks project and step before announcing', async () => {
    await bridge.sendMessage('本人', 'agent-default', {
      interactiveLocalMessage: true,
      workspaceRef,
    })
    expect(pause).not.toHaveBeenCalled()
    await expect(
      bridge.startStudioRun({ ...input, supervisorRef: { ...ref, stepId: 'S2' } }),
    ).rejects.toThrow('归属')
    await expect(
      bridge.startStudioRun({ ...input, context: { workspaceRef: { kind: 'global' } } }),
    ).rejects.toThrow('项目')
    expect(fixture.sends).toHaveLength(1)
  })
  it('fences synchronously before beginRun, allows the user and revokes stale dispatch and abort', async () => {
    const begin = vi.spyOn(state, 'beginRun')
    const sending = bridge.sendMessage('接管', id, { workspaceRef, interactiveLocalMessage: true })
    expect(generation).toBe(1)
    expect(pause).toHaveBeenCalledWith(id)
    expect(pause.mock.invocationCallOrder[0]).toBeLessThan(begin.mock.invocationCallOrder[0])
    await sending
    expect(fixture.sends).toHaveLength(1)
    await expect(bridge.startStudioRun(input)).rejects.toThrow('代次')
    await expect(bridge.abortBotRun(id, 'manual', input)).rejects.toThrow('代次')
    await expect(bridge.abortBotRun(id, 'manual', { ...input, generation })).rejects.toThrow(
      '不属于 Bot',
    )
  })
  it('lets the user take over a worker still awaiting preparation without sending both messages', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const onRunPrepared = vi.fn(() => gate)
    const pending = bridge.startStudioRun({ ...input, context: { workspaceRef, onRunPrepared } })
    const rejected = expect(pending).rejects.toThrow()
    await vi.waitFor(() => expect(onRunPrepared).toHaveBeenCalledOnce())
    const user = bridge.sendMessage('接管', id, { workspaceRef, interactiveLocalMessage: true })
    expect(generation).toBe(1)
    release()
    await rejected
    await user
    expect(fixture.sends.map((s) => s.options.agentGoal)).toEqual(['接管'])
  })
  it.each(['unconfirmed commands', 'invalid YAML'])(
    'cancels an active worker and sends the user message despite %s',
    async (edit) => {
      const dir = mkdtempSync(join(tmpdir(), 'studio-bot-takeover-'))
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
      const root = join(realpathSync(dir), 'project')
      mkdirSync(root)
      const store = new BotProjectStateStore(join(dir, 'data'), 'project', root)
      store.setEnabled(true)
      const file = 'test.bot.md'
      const path = join(root, 'Bot', '督导事务', file)
      const source = `---
cclink: bot-supervision/1
id: task-1
scope: project
status: running
verify_commands: [pnpm test]
updated: 2026-12-27T11:30:00+08:00
---
<!-- bot:steps -->
- [ ] S1 | kind=session | mode=readonly | target= | attempts=0 | 检查
<!-- /bot:steps -->
<!-- bot:log -->
<!-- /bot:log -->`
      writeFileSync(path, source)
      store.confirmTask(file, store.readTask(file).hash)
      const conversationId = store.createManagedSession(file, 'S1')
      bridge.setBotSessionTakeoverGuard(store)
      const local = { kind: 'local', path: root } as const
      const { runId } = await bridge.startStudioRun({
        ...input,
        conversationId,
        context: { workspaceRef: local, runId: 'in-flight-worker' },
      })
      expect(state.getActiveRun(conversationId)?.runId).toBe(runId)
      const unconfirmed = edit === 'unconfirmed commands'
      const edited = source.replace('[pnpm test]', unconfirmed ? '[pnpm build]' : '[')
      writeFileSync(path, edited)
      const abort = vi.spyOn(bridge, 'abort')
      const user = await bridge.sendMessage('接管', conversationId, {
        workspaceRef: local,
        interactiveLocalMessage: true,
      })
      const session = store.getManagedSession(conversationId)
      expect(session).toMatchObject({ generation: 1, pausedAt: expect.any(String) })
      expect(abort).toHaveBeenCalledWith(conversationId, runId, true)
      expect(fixture.abort).toHaveBeenCalledOnce()
      expect(state.getRun(conversationId, runId)?.status).toBe('cancelled')
      expect(fixture.sends.at(-1)?.options).toMatchObject({ runId: user.runId, agentGoal: '接管' })
      expect(store.readTask(file)).toMatchObject({
        readOnly: true,
        error: { code: unconfirmed ? 'PRIVILEGE_ESCALATION_BLOCKED' : 'INVALID_LEDGER' },
      })
      expect(readFileSync(path, 'utf8')).toBe(
        unconfirmed
          ? edited
              .replace('status: running', 'status: paused_by_user')
              .replace('2026-12-27T11:30:00+08:00', session!.pausedAt!)
          : edited,
      )
    },
  )
  it.each(['worktree', 'readonly'] as const)(
    'keeps %s workers on their assigned directory without a machine grant',
    async (workerMode) => {
      const worktreePath = workerMode === 'worktree' ? '/workspace/isolated' : undefined
      const workspacePath = worktreePath ?? workspaceRef.path
      const beforeRun = vi.fn(async () => {})
      bridge.setRunObserver({ beforeRun, afterRun: async () => {} })
      bridge.setBotSessionTakeoverGuard({
        getManagedSession: () => ({
          ...ref,
          managedBy: 'bot',
          rootPath: workspaceRef.path,
          generation,
          enabled: true,
          mode: workerMode,
          worktreePath,
        }),
        assertDispatchable: vi.fn(),
        pauseOnUserTakeover: pause,
      })
      const { runId } = await bridge.startStudioRun({
        ...input,
        context: { workspaceRef, machineAccess: { protectedRoots: ['/private'] } },
      })
      expect(beforeRun).toHaveBeenCalledWith({ conversationId: id, runId, workspacePath })
      const options = fixture.sends[0].options
      expect(options.workspacePath).toBe(workspacePath)
      expect(options.resourceContext?.workspace.rootPath).toBe(workspacePath)
      expect(options.machineAccess).toBeUndefined()
    },
  )
  it('rechecks generation after asynchronous preparation', async () => {
    const pending = bridge.startStudioRun({
      ...input,
      context: {
        workspaceRef,
        onRunPrepared: async () => {
          generation++
        },
      },
    })
    await expect(pending).rejects.toThrow('代次')
    expect(fixture.sends).toEqual([])
  })
  it.each<[HandoffKind, string]>([
    ['codex', 'local-codex'],
    ['claude-code', 'local-claude-code'],
    ['claude-local', 'local-claude-code'],
    ['opencode', 'local-opencode'],
    ['agy', 'local-agy'],
  ])(
    'passes the ordinary local tool surface and per-turn permission snapshot to %s',
    async (kind, type) => {
      const runtimeBinding = handoffBinding(kind)
      for (const next of ['full', 'strict', 'auto'] as const) {
        mode = next
        await bridge.startStudioRun({
          ...input,
          context: { workspaceRef, runtimeBinding, automaticRuntime: true },
        })
        await state.flush()
        const last = fixture.sends.at(-1)!
        expect(last.type).toBe(type)
        expect(last.options).toMatchObject({
          verifiedBotWorker: true,
          interactiveLocalMessage: true,
          permissionMode: next,
          workspacePath: workspaceRef.path,
        })
        expect(last.options.allowedTools).toBeUndefined()
        expect(last.options.disableBuiltinTools).toBeFalsy()
      }
      expect(pause).not.toHaveBeenCalled()
      const announcement = send.mock.calls.find(
        ([channel]) => channel === agentIpcEvents.externalRun,
      )?.[1]
      expect(agentExternalRunEventSchema.parse(announcement)).toMatchObject({
        origin: 'bot-supervisor',
        managedBy: 'bot',
        supervisorRef: ref,
      })
      expect(
        parseAgentExternalRunEvent({
          ...announcement,
          supervisorRef: { ...ref, permission: 'full' },
        }),
      ).toBeNull()
    },
  )
  it('requires the bridge attestation at the shared ACP runtime boundary', async () => {
    class TestBackend extends AcpChatBackend {
      protected async turn() {
        this.announceSession('acp', false)
        this.createUpdateMapper()({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'ok' },
        })
        return { sessionId: 'acp', text: 'ok', stopReason: 'end_turn' }
      }
    }
    const backend = new TestBackend('ACP', 'agy', {} as never)
    const events = vi.fn()
    backend.onEvent(events)
    const turn = { conversationId: id, runId: 'runtime', interactiveLocalMessage: true } as const
    await expect(backend.sendMessage('invalid', turn)).rejects.toThrow()
    await backend.sendMessage('valid', { ...turn, verifiedBotWorker: true })
    expect(backend.getSessionId()).toBe('acp')
    expect(events).not.toHaveBeenCalledWith(
      'system',
      expect.objectContaining({ supplementViaRestart: true }),
    )
  })
  it('keeps an asynchronous Claude decision alive until the terminal event', async () => {
    const close = vi.spyOn(bridge, 'closeConversation')
    const conversationId = 'bot-decide-' + randomUUID()
    const run = bridge.startStudioRun({
      ...input,
      conversationId,
      context: { runtimeBinding: handoffBinding('claude-local'), runId: 'async-decision' },
    })
    await vi.waitFor(() => expect(fixture.sends).toHaveLength(1))
    expect(close).not.toHaveBeenCalled()
    expect(fixture.sends[0].options).toMatchObject({ allowedTools: [], disableBuiltinTools: true })
    fixture.finish()
    await run
    expect(close).toHaveBeenCalledWith(conversationId)
  })
  it('forces a fresh private decision with no tools or renderer events', async () => {
    const conversationId = 'bot-decide-' + randomUUID()
    const decision = {
      ...input,
      conversationId,
      context: {
        workspaceRef,
        interactiveLocalMessage: true as const,
        disableBuiltinTools: false,
        allowedTools: ['Bash'],
        sessionId: 'manual',
      },
    }
    await bridge.startStudioRun(decision)
    expect(fixture.sends[0].options).toMatchObject({ disableBuiltinTools: true, allowedTools: [] })
    expect(fixture.sends[0].options.interactiveLocalMessage).toBeUndefined()
    expect(send).not.toHaveBeenCalled()
    await expect(bridge.startStudioRun(decision)).rejects.toThrow('新的临时会话')
    await expect(
      bridge.sendMessage('伪造', conversationId, { interactiveLocalMessage: true }),
    ).rejects.toThrow('内部决策')
  })
})
