import { describe, expect, it, vi } from 'vitest'
import type { AcpDelegationOptions, AcpReadiness } from '../agent-core/backends/local-acp-backend'
import type { AgentEventHandler, IAgentBackend } from '../agent-core/backends/types'
import { AgyDelegationService, type AgyDelegationDiagnosticEntry } from './agy-delegation-service'

const PROJECT_ROOT = '/Users/dev/project-a'

function createFakeBackend(
  run?: (ctx: {
    message: string
    delegation: AcpDelegationOptions
    emit: AgentEventHandler
  }) => Promise<void>,
) {
  let handler: AgentEventHandler | null = null
  const abort = vi.fn(async () => undefined)
  const destroy = vi.fn(async () => undefined)
  let delegation!: AcpDelegationOptions

  const factory = vi.fn((options: AcpDelegationOptions): IAgentBackend => {
    delegation = options
    return {
      onEvent: (next) => {
        handler = next
      },
      sendMessage: async (message) => {
        if (run) {
          await run({
            message,
            delegation,
            emit: (type, data) => handler?.(type, data),
          })
        }
      },
      abort,
      destroy,
      getStatus: () => ({ connected: false, sessionId: 'session-1' }),
      resetSession: () => undefined,
      getSessionId: () => 'session-1',
    }
  })

  return { factory, abort, destroy }
}

const readyProbe = async (): Promise<AcpReadiness> => ({
  state: 'ready',
  version: '1.5.18',
  executable: '/usr/local/bin/agy',
  message: 'ready',
})

describe('AgyDelegationService', () => {
  it('returns AGY_NO_LOCAL_WORKSPACE when projectRoot is missing without probing', async () => {
    const probe = vi.fn(readyProbe)
    const logs: AgyDelegationDiagnosticEntry[] = []
    const service = new AgyDelegationService({
      probe,
      realpath: async (p) => p,
      log: (entry) => logs.push(entry),
    })

    const result = await service.delegate({
      parentConversationId: 'conv-1',
      projectRoot: null,
      task: '评估目录结构',
      mode: 'review',
    })

    expect(result).toMatchObject({ ok: false, code: 'AGY_NO_LOCAL_WORKSPACE' })
    expect(probe).not.toHaveBeenCalled()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      event: 'agent.delegation.agy',
      outcome: 'AGY_NO_LOCAL_WORKSPACE',
      readiness: 'skipped',
    })
  })

  it('maps missing and not-logged-in probe states to structured error codes and hints', async () => {
    const { factory } = createFakeBackend()

    const missingService = new AgyDelegationService({
      probe: async () => ({ state: 'missing', message: '未找到 agy' }),
      createBackend: factory,
      realpath: async (p) => p,
      log: () => undefined,
    })
    const missing = await missingService.delegate({
      parentConversationId: 'conv-1',
      projectRoot: PROJECT_ROOT,
      task: '看看这个项目',
      mode: 'review',
    })
    expect(missing).toMatchObject({ ok: false, code: 'AGY_MISSING' })
    if (!missing.ok) {
      expect(missing.actionHint).toContain('1.5.0')
    }

    const loggedOutService = new AgyDelegationService({
      probe: async () => ({
        state: 'not-logged-in',
        version: '1.5.18',
        message: '请在终端运行 agy 登录',
      }),
      createBackend: factory,
      realpath: async (p) => p,
      log: () => undefined,
    })
    const loggedOut = await loggedOutService.delegate({
      parentConversationId: 'conv-1',
      projectRoot: PROJECT_ROOT,
      task: '看看这个项目',
      mode: 'review',
    })
    expect(loggedOut).toMatchObject({ ok: false, code: 'AGY_NOT_LOGGED_IN' })
    if (!loggedOut.ok) {
      expect(loggedOut.actionHint).toContain('agy')
    }
    expect(factory).not.toHaveBeenCalled()
  })

  it('completes delegation and aggregates changedFiles, commands, deniedActions, and sanitized diagnostics', async () => {
    let clock = 1_000
    const logs: AgyDelegationDiagnosticEntry[] = []
    let turn = 0
    const { factory, destroy } = createFakeBackend(async ({ message, delegation, emit }) => {
      turn += 1
      if (turn === 1) {
        expect(message).toContain(PROJECT_ROOT)
        expect(message).toContain('修复构建文档')
        expect(message).toContain('之前讨论了目录约定')

        delegation.onPermission?.({
          kind: 'edit',
          allowed: true,
          reason: 'in-project',
          paths: [`${PROJECT_ROOT}/docs/build.md`, `${PROJECT_ROOT}/docs/build.md`],
        })
        delegation.onPermission?.({
          kind: 'move',
          allowed: true,
          reason: 'in-project',
          paths: [`${PROJECT_ROOT}/docs/old.md`, `${PROJECT_ROOT}/docs/new.md`],
        })
        delegation.onToolCall?.({
          kind: 'execute',
          title: 'pnpm test',
          input: { command: 'pnpm test -- secret-token' },
        })
        delegation.onPermission?.({
          kind: 'execute',
          allowed: true,
          reason: 'execute-allowed',
          paths: [],
        })
        delegation.onPermission?.({
          kind: 'execute',
          allowed: true,
          reason: 'execute-allowed',
          paths: [],
        })
        delegation.onToolCall?.({
          kind: 'execute',
          title: null,
          input: { command: 'git status --short' },
        })
        delegation.onToolCall?.({
          kind: 'execute',
          title: 'rm -rf /outside',
          input: null,
        })
        delegation.onPermission?.({
          kind: 'execute',
          allowed: false,
          reason: 'review-mode',
          paths: [],
        })
        delegation.onPermission?.({
          kind: 'edit',
          allowed: false,
          reason: 'outside-project',
          paths: ['/etc/hosts'],
        })

        emit('complete', {
          protocol: 'studio-agent-event-v1',
          event: {
            type: 'complete',
            sessionId: 'session-1',
            stopReason: 'end_turn',
            text: '',
            usage: null,
          },
          result: '',
        })
        return
      }

      clock = 2_450
      emit('complete', {
        protocol: 'studio-agent-event-v1',
        event: {
          type: 'complete',
          sessionId: 'session-1',
          stopReason: 'end_turn',
          text: '已更新构建说明并运行检查。',
          usage: null,
        },
        result: '已更新构建说明并运行检查。',
      })
    })

    const service = new AgyDelegationService({
      probe: readyProbe,
      createBackend: factory,
      realpath: async (p) => p,
      now: () => clock,
      log: (entry) => logs.push(entry),
    })

    const result = await service.delegate({
      parentConversationId: 'conv-edit',
      projectRoot: PROJECT_ROOT,
      task: '修复构建文档',
      context: '之前讨论了目录约定',
      mode: 'edit',
    })

    expect(result).toEqual({
      ok: true,
      agyVersion: '1.5.18',
      durationMs: 1_450,
      reply: '已更新构建说明并运行检查。',
      changedFiles: ['docs/build.md', 'docs/old.md', 'docs/new.md'],
      commands: ['pnpm test', 'git status --short'],
      deniedActions: [
        { kind: 'execute', reason: 'review-mode', paths: [] },
        { kind: 'edit', reason: 'outside-project', paths: ['/etc/hosts'] },
      ],
    })
    expect(destroy).toHaveBeenCalledTimes(1)

    expect(logs).toHaveLength(1)
    const serializedLog = JSON.stringify(logs[0])
    expect(logs[0]).toMatchObject({
      event: 'agent.delegation.agy',
      parentConversationId: 'conv-edit',
      mode: 'edit',
      agyVersion: '1.5.18',
      readiness: 'ready',
      outcome: 'ok',
      changedFilesCount: 3,
      commandsRun: 2,
      continuations: 1,
    })
    expect(serializedLog).not.toContain('修复构建文档')
    expect(serializedLog).not.toContain('之前讨论了目录约定')
    expect(serializedLog).not.toContain('已更新构建说明并运行检查')
    expect(serializedLog).not.toContain('pnpm test')
    expect(serializedLog).not.toContain('/etc/hosts')
    expect(serializedLog).not.toContain('docs/build.md')
  })

  it('continues on the same backend when a permission is denied and collects the continuation reply', async () => {
    const sentMessages: string[] = []
    const logs: AgyDelegationDiagnosticEntry[] = []
    const { factory, destroy } = createFakeBackend(async ({ message, delegation, emit }) => {
      sentMessages.push(message)
      if (sentMessages.length === 1) {
        delegation.onPermission?.({
          kind: 'edit',
          allowed: false,
          reason: 'outside-project',
          paths: ['/etc/hosts'],
        })
        emit('complete', {
          event: { type: 'complete', stopReason: 'end_turn', text: '' },
          result: '',
        })
        return
      }

      emit('complete', {
        event: {
          type: 'complete',
          stopReason: 'end_turn',
          text: '外部修改已被拒绝，已完成项目内其余步骤。',
        },
        result: '外部修改已被拒绝，已完成项目内其余步骤。',
      })
    })

    const service = new AgyDelegationService({
      probe: readyProbe,
      createBackend: factory,
      realpath: async (p) => p,
      log: (entry) => logs.push(entry),
    })

    const result = await service.delegate({
      parentConversationId: 'conv-continue-once',
      projectRoot: PROJECT_ROOT,
      task: '修改文件并汇报',
      mode: 'edit',
    })

    expect(factory).toHaveBeenCalledTimes(1)
    expect(destroy).toHaveBeenCalledTimes(1)
    expect(sentMessages).toHaveLength(2)
    expect(sentMessages[1]).toContain('被 CCLink Studio 拒绝')
    expect(sentMessages[1]).toContain('edit（目标在项目文件夹之外）')
    expect(result).toMatchObject({
      ok: true,
      reply: '外部修改已被拒绝，已完成项目内其余步骤。',
      deniedActions: [{ kind: 'edit', reason: 'outside-project', paths: ['/etc/hosts'] }],
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      outcome: 'ok',
      continuations: 1,
    })
  })

  it('caps continuations at 3 when every turn triggers a denial and joins non-empty replies', async () => {
    const sentMessages: string[] = []
    const logs: AgyDelegationDiagnosticEntry[] = []
    const turnDenials = [
      { kind: 'edit', reason: 'outside-project' as const, reply: '第一轮进展。' },
      { kind: 'execute', reason: 'review-mode' as const, reply: '' },
      { kind: 'delete', reason: 'no-location' as const, reply: '第三轮进展。' },
      { kind: 'custom', reason: 'kind-denied' as const, reply: '第四轮总结。' },
    ]

    const { factory, destroy } = createFakeBackend(async ({ message, delegation, emit }) => {
      const turnIndex = sentMessages.length
      sentMessages.push(message)
      const current = turnDenials[turnIndex]
      if (current) {
        delegation.onPermission?.({
          kind: current.kind,
          allowed: false,
          reason: current.reason,
          paths: [],
        })
        emit('complete', {
          event: { type: 'complete', stopReason: 'end_turn', text: current.reply },
          result: current.reply,
        })
      }
    })

    const service = new AgyDelegationService({
      probe: readyProbe,
      createBackend: factory,
      realpath: async (p) => p,
      log: (entry) => logs.push(entry),
    })

    const result = await service.delegate({
      parentConversationId: 'conv-continue-cap',
      projectRoot: PROJECT_ROOT,
      task: '执行多步检查',
      mode: 'review',
    })

    expect(factory).toHaveBeenCalledTimes(1)
    expect(destroy).toHaveBeenCalledTimes(1)
    expect(sentMessages).toHaveLength(4)
    expect(sentMessages[1]).toContain('edit（目标在项目文件夹之外）')
    expect(sentMessages[2]).toContain('execute（当前是只读评估模式）')
    expect(sentMessages[3]).toContain('delete（没有给出目标路径）')
    expect(result).toMatchObject({
      ok: true,
      reply: '第一轮进展。\n\n第三轮进展。\n\n第四轮总结。',
    })
    if (result.ok) {
      expect(result.deniedActions).toHaveLength(4)
    }
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      outcome: 'ok',
      continuations: 3,
    })
  })

  it('does not continue when no permission is denied', async () => {
    const sentMessages: string[] = []
    const logs: AgyDelegationDiagnosticEntry[] = []
    const { factory } = createFakeBackend(async ({ message, delegation, emit }) => {
      sentMessages.push(message)
      delegation.onPermission?.({
        kind: 'read',
        allowed: true,
        reason: 'in-project',
        paths: [`${PROJECT_ROOT}/README.md`],
      })
      emit('complete', {
        event: { type: 'complete', stopReason: 'end_turn', text: '评估完成。' },
        result: '评估完成。',
      })
    })

    const service = new AgyDelegationService({
      probe: readyProbe,
      createBackend: factory,
      realpath: async (p) => p,
      log: (entry) => logs.push(entry),
    })

    const result = await service.delegate({
      parentConversationId: 'conv-no-denial',
      projectRoot: PROJECT_ROOT,
      task: '读取 README',
      mode: 'review',
    })

    expect(sentMessages).toHaveLength(1)
    expect(result).toMatchObject({
      ok: true,
      reply: '评估完成。',
      deniedActions: [],
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      outcome: 'ok',
      continuations: 0,
    })
  })

  it('enforces total timeout across continuations and formats kind-denied reason', async () => {
    const sentMessages: string[] = []
    const logs: AgyDelegationDiagnosticEntry[] = []
    const backend = createFakeBackend(async ({ message, delegation, emit }) => {
      sentMessages.push(message)
      if (sentMessages.length === 1) {
        delegation.onPermission?.({
          kind: 'other',
          allowed: false,
          reason: 'kind-denied',
          paths: [],
        })
        emit('complete', {
          event: { type: 'complete', stopReason: 'end_turn', text: '' },
          result: '',
        })
        return
      }
      await new Promise<void>(() => {
        // Hang during continuation until total timeout fires.
      })
    })

    const service = new AgyDelegationService({
      probe: readyProbe,
      createBackend: backend.factory,
      realpath: async (p) => p,
      timeoutMs: 30,
      log: (entry) => logs.push(entry),
    })

    const result = await service.delegate({
      parentConversationId: 'conv-continue-timeout',
      projectRoot: PROJECT_ROOT,
      task: '执行慢任务',
      mode: 'edit',
    })

    expect(sentMessages).toHaveLength(2)
    expect(sentMessages[1]).toContain('other（该类操作不允许）')
    expect(result).toMatchObject({ ok: false, code: 'AGY_TIMEOUT' })
    expect(backend.abort).toHaveBeenCalledTimes(1)
    expect(backend.destroy).toHaveBeenCalledTimes(1)
    expect(logs[0]).toMatchObject({
      outcome: 'AGY_TIMEOUT',
      continuations: 1,
    })
  })

  it('rejects concurrent delegations on the same conversation with AGY_BUSY and frees slot afterwards', async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const { factory, destroy } = createFakeBackend(async ({ emit }) => {
      await firstGate
      emit('complete', { event: { text: 'done' } })
    })

    const service = new AgyDelegationService({
      probe: readyProbe,
      createBackend: factory,
      realpath: async (p) => p,
      log: () => undefined,
    })

    const first = service.delegate({
      parentConversationId: 'conv-busy',
      projectRoot: PROJECT_ROOT,
      task: 'task 1',
      mode: 'review',
    })

    const second = await service.delegate({
      parentConversationId: 'conv-busy',
      projectRoot: PROJECT_ROOT,
      task: 'task 2',
      mode: 'review',
    })
    expect(second).toMatchObject({ ok: false, code: 'AGY_BUSY' })

    releaseFirst()
    await expect(first).resolves.toMatchObject({ ok: true, reply: 'done' })
    expect(destroy).toHaveBeenCalledTimes(1)

    const third = await service.delegate({
      parentConversationId: 'conv-busy',
      projectRoot: PROJECT_ROOT,
      task: 'task 3',
      mode: 'review',
    })
    expect(third).toMatchObject({ ok: true, reply: 'done' })
    expect(destroy).toHaveBeenCalledTimes(2)
  })

  it('aborts backend, destroys it, and returns AGY_CANCELLED when signal aborts', async () => {
    const { factory, abort, destroy } = createFakeBackend(
      () =>
        new Promise<void>(() => {
          // Hang until aborted.
        }),
    )
    const service = new AgyDelegationService({
      probe: readyProbe,
      createBackend: factory,
      realpath: async (p) => p,
      log: () => undefined,
    })

    const controller = new AbortController()
    const pending = service.delegate({
      parentConversationId: 'conv-cancel',
      projectRoot: PROJECT_ROOT,
      task: 'long task',
      mode: 'review',
      signal: controller.signal,
    })

    await vi.waitFor(() => expect(factory).toHaveBeenCalledTimes(1))
    controller.abort()

    const result = await pending
    expect(result).toMatchObject({ ok: false, code: 'AGY_CANCELLED' })
    expect(abort).toHaveBeenCalledTimes(1)
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('aborts backend, destroys it, and returns AGY_TIMEOUT on timeout', async () => {
    const { factory, abort, destroy } = createFakeBackend(
      () =>
        new Promise<void>(() => {
          // Hang until timeout fires.
        }),
    )
    const service = new AgyDelegationService({
      probe: readyProbe,
      createBackend: factory,
      realpath: async (p) => p,
      timeoutMs: 25,
      log: () => undefined,
    })

    const result = await service.delegate({
      parentConversationId: 'conv-timeout',
      projectRoot: PROJECT_ROOT,
      task: 'slow task',
      mode: 'review',
    })

    expect(result).toMatchObject({ ok: false, code: 'AGY_TIMEOUT' })
    expect(abort).toHaveBeenCalledTimes(1)
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('maps quota exhaustion errors to AGY_QUOTA_EXHAUSTED and always destroys backend in finally', async () => {
    const { factory, destroy } = createFakeBackend(async () => {
      throw new Error('RPC error: RESOURCE_EXHAUSTED: model quota exceeded')
    })
    const service = new AgyDelegationService({
      probe: readyProbe,
      createBackend: factory,
      realpath: async (p) => p,
      log: () => undefined,
    })

    const result = await service.delegate({
      parentConversationId: 'conv-quota',
      projectRoot: PROJECT_ROOT,
      task: 'review code',
      mode: 'review',
    })

    expect(result).toMatchObject({ ok: false, code: 'AGY_QUOTA_EXHAUSTED' })
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('aborts and destroys all in-flight delegations on dispose()', async () => {
    const { factory, abort, destroy } = createFakeBackend(
      () =>
        new Promise<void>(() => {
          // Hang until service is disposed.
        }),
    )
    const service = new AgyDelegationService({
      probe: readyProbe,
      createBackend: factory,
      realpath: async (p) => p,
      log: () => undefined,
    })

    const pending = service.delegate({
      parentConversationId: 'conv-dispose',
      projectRoot: PROJECT_ROOT,
      task: 'in progress',
      mode: 'review',
    })

    await vi.waitFor(() => expect(factory).toHaveBeenCalledTimes(1))
    await service.dispose()

    await expect(pending).resolves.toMatchObject({ ok: false, code: 'AGY_CANCELLED' })
    expect(abort).toHaveBeenCalledTimes(1)
    expect(destroy).toHaveBeenCalledTimes(1)
  })
})
