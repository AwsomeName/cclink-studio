import { fixture } from '../session-delegation/local-test-fixture'
import { describe, expect, it, vi } from 'vitest'
import type {
  CodexHostSessionChangedEvent,
  CodexHostSessionSummary,
  CodexHostSessionView,
} from '../../shared/codexhost-session'
import type { CodexHostMachine } from '../../shared/codexhost-workspace'
import {
  CodexHostDelegationService,
  type CodexHostDelegationSessionsPort,
} from './codexhost-delegation-service'
import { sessionKey } from './codexhost-session-key'
import { CodexHostSessionError } from './codexhost-session-service'

const MAC_B = '11111111-1111-4111-8111-111111111111'
const LINUX_C = '22222222-2222-4222-8222-222222222222'
const LOCAL_LOOP = '33333333-3333-4333-8333-333333333333'

function createHarness(
  options: {
    wake?: import('../session-delegation/wake').DelegationWake
    isThisMachine?: (id: string) => boolean
  } = {},
) {
  const machines: CodexHostMachine[] = [
    { id: MAC_B, name: '副Mac-Pro', originKind: 'lan' },
    { id: LINUX_C, name: '编译机 Linux', originKind: 'https' },
    { id: LOCAL_LOOP, name: '本机测试', originKind: 'loopback' },
  ]
  const allowed = new Set<string>([MAC_B])
  const production = new Set<string>()
  const chatEnabled = new Set<string>([MAC_B, LINUX_C])
  const listeners = new Set<(event: CodexHostSessionChangedEvent) => void>()
  const pinned = new Map<string, number>()

  const views = new Map<string, CodexHostSessionView>()
  const workspaceSessions = new Map<string, CodexHostSessionSummary[]>()
  let nextSeq = 1

  const emit = (event: CodexHostSessionChangedEvent) => {
    for (const listener of listeners) listener(event)
  }

  const sessions: CodexHostDelegationSessionsPort = {
    isChatEnabled: (id) => chatEnabled.has(id),
    sessionMachineId: (id) => views.get(id)?.session.machineId ?? null,
    pinMachine: (id) => {
      pinned.set(id, (pinned.get(id) ?? 0) + 1)
      return () => {
        const next = (pinned.get(id) ?? 1) - 1
        if (next <= 0) pinned.delete(id)
        else pinned.set(id, next)
      }
    },
    ensureMachineOnline: vi.fn(async () => {}),
    listHarnesses: vi.fn(async () => [
      { id: 'codex', name: 'Codex', ready: true, verified: true },
      { id: 'claude-code', name: 'Claude Code', ready: true, verified: true },
    ]),
    listWorkspace: vi.fn(async (ref) => ({
      sessions: workspaceSessions.get(`${ref.endpointId}:${ref.path}`) ?? [],
      chatEnabled: chatEnabled.has(ref.endpointId),
      link: 'online',
    })),
    createSession: vi.fn(async ({ ref, harness, text }) => {
      const rawId = `thread-${nextSeq++}`
      const summary: CodexHostSessionSummary = {
        id: rawId,
        machineId: ref.endpointId,
        workspacePath: ref.path,
        title: text.slice(0, 30),
        harness,
        createdAt: 100,
        updatedAt: 100,
      }
      const key = sessionKey(summary)
      views.set(key, {
        session: summary,
        link: 'online',
        epoch: 'epoch-1',
        activeTurnId: 'turn-1',
        turns: [{ id: 'turn-1', state: 'running', items: [{ kind: 'user', id: 'u1', text }] }],
        interactions: [],
      })
      const wsKey = `${ref.endpointId}:${ref.path}`
      workspaceSessions.set(wsKey, [summary, ...(workspaceSessions.get(wsKey) ?? [])])
      return { ...summary, turnId: 'turn-1' }
    }),
    sendMessage: vi.fn(async ({ sessionId, text }) => {
      const view = views.get(sessionId)
      if (!view) throw new CodexHostSessionError('NOT_FOUND', '找不到会话')
      const turnId = `turn-${view.turns.length + 1}`
      view.activeTurnId = turnId
      view.turns.push({
        id: turnId,
        state: 'running',
        items: [{ kind: 'user', id: `u-${turnId}`, text }],
      })
      return { turnId }
    }),
    readSession: vi.fn(async (sessionId) => {
      const view = views.get(sessionId)
      if (!view) throw new CodexHostSessionError('NOT_FOUND', '找不到会话')
      return structuredClone(view)
    }),
    interrupt: vi.fn(async ({ sessionId }) => {
      const view = views.get(sessionId)
      if (!view) return
      view.activeTurnId = undefined
      const last = view.turns.at(-1)
      if (last) last.state = 'interrupted'
    }),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }

  const provider = {
    listMachines: () => machines,
    listProjects: vi.fn(async (machineId: string) => ({
      machineId,
      machineName: machines.find((m) => m.id === machineId)?.name ?? machineId,
      hostname: machineId === MAC_B ? 'sub-mac.local' : 'linux-c',
      version: '0.55.0',
      filesAvailable: true,
      projects: [
        { name: 'cclink-studio', path: '/Users/apple/Desktop/cclink-studio', threadCount: 2 },
        { name: 'sszz-cloud', path: '/Users/apple/work/sszz-cloud', threadCount: 1 },
      ],
    })),
    prepareOpen: vi.fn(async (_machineId: string, path: string) => ({
      ok: true as const,
      path,
      machineName: '副Mac-Pro',
      filesAvailable: true,
    })),
  }

  const hosts = {
    isCodexHostAllowedForAi: (id: string) => allowed.has(id),
    getCodexHostPolicy: (id: string) => ({
      allowAi: allowed.has(id),
      production: production.has(id),
    }),
    linkedAliasesForCodexHost: (id: string) => (id === MAC_B ? ['副Mac'] : []),
  }

  const service = new CodexHostDelegationService({
    provider: () => provider,
    sessions: () => sessions,
    hosts: () => hosts,
    ...options,
  })

  return { service, sessions, provider, allowed, production, chatEnabled, views, pinned, emit }
}

describe('CodexHostDelegationService', () => {
  it('resolves host by fuzzy name, enforces authorization, blocks loopback self-loop, and completes task', async () => {
    const { service, views, emit, pinned } = createHarness()

    await expect(service.listRemoteProjects({ host: '编译机 Linux' })).rejects.toThrow('尚未授权')
    await expect(service.listRemoteProjects({ host: '本机测试' })).rejects.toThrow('自我委派')

    const startPromise = service.startTask({
      host: '副 Mac',
      project: 'cclink-studio',
      task: '检查 pnpm typecheck 编译情况',
      timeoutMs: 5_000,
    })

    // Simulate remote Codex completing the compile check and pushing a change event.
    setTimeout(() => {
      const [sessionId, view] = [...views.entries()][0]!
      view.activeTurnId = undefined
      view.turns[0] = {
        id: 'turn-1',
        state: 'completed',
        items: [
          {
            kind: 'command',
            id: 'c1',
            command: 'pnpm typecheck',
            status: 'completed',
            exitCode: 0,
            output: 'Done in 2.1s',
          },
          { kind: 'assistant', id: 'a1', text: '编译检查通过，0 处类型错误。' },
        ],
      }
      emit({ machineId: MAC_B, link: 'online', sessionIds: [sessionId] })
    }, 30)

    const result = await startPromise
    expect(result.status).toBe('completed')
    expect(result.machineId).toBe(MAC_B)
    expect(result.workspacePath).toBe('/Users/apple/Desktop/cclink-studio')
    expect(result.reply).toContain('编译检查通过')
    expect(result.recentCommands[0]).toMatchObject({ command: 'pnpm typecheck', exitCode: 0 })
    expect(pinned.size).toBe(0)
  })

  it('supports follow-up, interrupt, waiting_approval surfacing, and parallel multi-host wait', async () => {
    const { service, allowed, views, emit } = createHarness()
    allowed.add(LINUX_C)

    // Launch two tasks in parallel without blocking (wait: false)
    const [s1, s2] = await Promise.all([
      service.startTask({
        host: '副Mac-Pro',
        project: 'cclink-studio',
        task: '检查 web 编译',
        wait: false,
      }),
      service.startTask({
        host: '编译机 Linux',
        project: 'sszz-cloud',
        task: '跑单测',
        harness: 'claude-code',
        wait: false,
      }),
    ])
    expect(s1.status).toBe('running')
    expect(s2.status).toBe('running')

    // Host 1 finishes; Host 2 hits a remote approval prompt
    setTimeout(() => {
      const v1 = views.get(s1.sessionId)!
      v1.activeTurnId = undefined
      v1.turns[0]!.state = 'completed'
      v1.turns[0]!.items.push({ kind: 'assistant', id: 'a1', text: 'web 编译通过' })

      const v2 = views.get(s2.sessionId)!
      v2.turns[0]!.state = 'waiting-approval'
      v2.interactions = [
        {
          requestId: 'req-1',
          epoch: 'epoch-1',
          title: '允许执行 rm -rf dist?',
          description: '删除构建产物',
          native: true,
          actions: [{ id: 'approve', label: '允许', effect: 'allow', stopsTurn: false }],
        },
      ]
      emit({ machineId: MAC_B, link: 'online', sessionIds: [s1.sessionId] })
      emit({ machineId: LINUX_C, link: 'online', sessionIds: [s2.sessionId] })
    }, 30)

    const results = await service.waitSessions({
      sessionIds: [s1.sessionId, s2.sessionId],
      timeoutMs: 5_000,
    })
    expect(results[0]).toMatchObject({ status: 'completed', reply: 'web 编译通过' })
    expect(results[1]).toMatchObject({ status: 'waiting_approval' })
    expect(results[1]!.pendingInteractions[0]!.title).toContain('rm -rf dist')
    expect(results[1]!.actionHint).toContain('审批')

    // Follow-up on s1 and then interrupt
    const followUp = await service.sendFollowUp({
      sessionId: s1.sessionId,
      message: '再检查一下 lint',
      wait: false,
    })
    expect(followUp.status).toBe('running')

    const stopped = await service.interruptSession({ sessionId: s1.sessionId })
    expect(stopped.status).toBe('interrupted')
  })

  it('recovers across transient OFFLINE errors during wait and blocks nested delegation tag', async () => {
    const { service, sessions, views, emit } = createHarness()

    await expect(
      service.startTask({
        host: '副Mac-Pro',
        project: 'cclink-studio',
        task: '[CCLink Studio 跨主机任务] 嵌套循环测试',
      }),
    ).rejects.toThrow('防止循环委派')

    const started = await service.startTask({
      host: '副Mac-Pro',
      project: 'cclink-studio',
      task: '检查构建',
      wait: false,
    })

    let failedOnce = false
    const origRead = sessions.readSession
    sessions.readSession = vi.fn(async (id, includeHistory, automatic) => {
      if (!failedOnce) {
        failedOnce = true
        throw new CodexHostSessionError('OFFLINE', '网络短暂断开')
      }
      return origRead(id, includeHistory, automatic)
    })

    setTimeout(() => {
      const view = views.get(started.sessionId)!
      view.activeTurnId = undefined
      view.turns[0]!.state = 'completed'
      view.turns[0]!.items.push({ kind: 'assistant', id: 'a2', text: '重连后拿到完整结果' })
      emit({ machineId: MAC_B, link: 'online', sessionIds: [started.sessionId] })
    }, 40)

    const [after] = await service.waitSessions({
      sessionIds: [started.sessionId],
      timeoutMs: 5_000,
    })
    expect(after).toMatchObject({ status: 'completed', reply: '重连后拿到完整结果' })
  })

  it('never calls remote readSession for a session belonging to an unauthorized host', async () => {
    const { service, sessions, views } = createHarness()
    const summary = {
      id: 'unauth-thread',
      machineId: LINUX_C,
      workspacePath: '/srv/secret',
      title: 'secret',
      harness: 'codex',
      createdAt: 1,
      updatedAt: 1,
    }
    const unauthKey = sessionKey(summary)
    views.set(unauthKey, {
      session: summary,
      link: 'online',
      turns: [],
      interactions: [],
    })

    await expect(service.readSessionSnapshot({ sessionId: unauthKey })).rejects.toThrow('尚未授权')
    await expect(service.sendFollowUp({ sessionId: unauthKey, message: 'hi' })).rejects.toThrow(
      '尚未授权',
    )
    expect(sessions.readSession).not.toHaveBeenCalled()
  })

  it('waits for expectedTurnId on follow-up instead of returning the previous completed turn from stale cache', async () => {
    const { service, sessions, views, emit } = createHarness()

    const started = await service.startTask({
      host: '副Mac-Pro',
      project: 'cclink-studio',
      task: '第一轮',
      wait: false,
    })
    const view = views.get(started.sessionId)!
    view.activeTurnId = undefined
    view.turns[0] = {
      id: 'turn-1',
      state: 'completed',
      items: [{ kind: 'assistant', id: 'a1', text: '旧的回复' }],
    }

    // Override sendMessage to return turn-2 before the snapshot reflects turn-2 (simulating stale cache)
    sessions.sendMessage = vi.fn(async () => ({ turnId: 'turn-2' }))
    const followPromise = service.sendFollowUp({
      sessionId: started.sessionId,
      message: '第二轮追问',
      wait: true,
      timeoutMs: 5_000,
    })

    setTimeout(() => {
      view.turns.push({
        id: 'turn-2',
        state: 'completed',
        items: [{ kind: 'assistant', id: 'a2', text: '新的第二轮回复' }],
      })
      emit({ machineId: MAC_B, link: 'online', sessionIds: [started.sessionId] })
    }, 50)

    const result = await followPromise
    expect(result.status).toBe('completed')
    expect(result.reply).toBe('新的第二轮回复')

    await expect(
      service.sendFollowUp({
        sessionId: started.sessionId,
        message: '[CCLink Studio 跨主机任务] 嵌套追问',
      }),
    ).rejects.toThrow('防止循环委派')
  })

  it('resolves production host conservatively on substring match for broker policy', () => {
    const { service, production } = createHarness()
    production.add(LINUX_C)
    expect(service.resolveTargetMachineId({ host: 'Linux' })).toBe(LINUX_C)
  })

  const start = (service: CodexHostDelegationService, extra: object = {}) =>
    service.startTask({
      host: '副Mac-Pro',
      project: 'cclink-studio',
      task: '检查构建',
      wait: false,
      ...extra,
    })

  it('does not report an older finished turn when wait is called separately after a reuse', async () => {
    const { service, sessions, views } = createHarness()
    const first = await start(service)
    const view = views.get(first.sessionId)!
    view.activeTurnId = undefined
    view.turns = [
      { id: 'turn-1', state: 'completed', items: [{ kind: 'assistant', id: 'a', text: '旧结果' }] },
    ]
    sessions.sendMessage = vi.fn(async () => ({ turnId: 'turn-2' }))
    const again = await start(service, { reuseSession: true })
    expect(again).toMatchObject({ sessionId: first.sessionId, status: 'running', reply: '' })
    expect(await service.readSessionSnapshot({ sessionId: first.sessionId })).toMatchObject({
      status: 'running',
      reply: '',
    })
    setTimeout(() => {
      view.turns.push({
        id: 'turn-2',
        state: 'completed',
        items: [{ kind: 'assistant', id: 'b', text: '新结果' }],
      })
    }, 20)
    const [done] = await service.waitSessions({ sessionIds: [first.sessionId], timeoutMs: 5_000 })
    expect(done).toMatchObject({ status: 'completed', reply: '新结果' })
  })

  it('keeps the sessionId when the turn was accepted but cannot be read back', async () => {
    const { service, sessions } = createHarness()
    sessions.readSession = vi.fn(async () => {
      throw new CodexHostSessionError('OFFLINE', '网络断开')
    })
    const result = await start(service)
    expect(result.sessionId).toMatch(/^ch1:/)
    expect(result).toMatchObject({ status: 'unknown', error: '网络断开' })
    expect(result.actionHint).toContain('不要重新发起')
  })

  it('submits nothing once the run is cancelled or access is withdrawn while connecting', async () => {
    const { service, sessions, allowed } = createHarness()
    const controller = new AbortController()
    sessions.ensureMachineOnline = vi.fn(async () => controller.abort())
    await expect(start(service, { signal: controller.signal })).rejects.toThrow('已取消')
    sessions.ensureMachineOnline = vi.fn(async () => {
      allowed.delete(MAC_B)
    })
    await expect(start(service)).rejects.toThrow('尚未授权')
    expect(sessions.createSession).not.toHaveBeenCalled()
  })

  it('stops reading a host as soon as its AI access is withdrawn during a wait', async () => {
    const { service, sessions, allowed, emit, pinned } = createHarness()
    const { sessionId } = await start(service)
    vi.mocked(sessions.readSession).mockClear()
    const waiting = service.waitSessions({ sessionIds: [sessionId], timeoutMs: 5_000 })
    setTimeout(() => {
      allowed.delete(MAC_B)
      emit({ machineId: MAC_B, link: 'online', sessionIds: [sessionId] })
    }, 20)
    expect((await waiting)[0]).toMatchObject({ status: 'failed', reply: '' })
    expect(sessions.readSession).toHaveBeenCalledOnce()
    expect(pinned.size).toBe(0)
  })

  it('reports a lost connection as offline, not as still running', async () => {
    const { service, sessions } = createHarness()
    const { sessionId } = await start(service)
    sessions.readSession = vi.fn(async () => {
      throw new CodexHostSessionError('OFFLINE', '网络断开')
    })
    const [later] = await service.waitSessions({ sessionIds: [sessionId], timeoutMs: 1_000 })
    expect(later).toMatchObject({ status: 'offline' })
    expect(later!.actionHint).toContain('不要重新发起')
  })

  it('never matches a host by punctuation only, by a removed id, or on this computer', async () => {
    const { service, provider } = createHarness({ isThisMachine: (id) => id === LINUX_C })
    expect(() => service.resolveAuthorizedMachine('-')).toThrow('未找到')
    expect(() => service.resolveAuthorizedMachine(LINUX_C)).toThrow('地址就是本机')
    const { sessionId } = await start(service)
    // A card whose name contains the removed id must not inherit its sessions.
    provider.listMachines().splice(0, 1, { id: LINUX_C, name: MAC_B, originKind: 'lan' })
    await expect(service.readSessionSnapshot({ sessionId })).rejects.toThrow('已移除')
  })
})

it('pins and subscribes to the submitted remote turn, merging it into a local wake only once', async () => {
  const { open, c, state, startStudioRun } = await fixture()
  const { service, views, emit, pinned } = createHarness({ wake: open.wake })
  try {
    const remote = await service.startTask({
      host: '副 Mac',
      project: 'cclink-studio',
      task: '检查',
      wait: false,
      caller: c,
    })
    expect(pinned.get(MAC_B)).toBe(1)
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    const view = views.get(remote.sessionId)!
    view.activeTurnId = undefined
    view.turns[0].state = 'completed'
    for (let i = 0; i < 3; i++)
      emit({ machineId: MAC_B, link: 'online', sessionIds: [remote.sessionId] })
    await vi.waitFor(() => expect(startStudioRun).toHaveBeenCalledOnce(), { timeout: 2500 })
    expect(startStudioRun.mock.calls[0][0]).toMatchObject({
      conversationId: c.id,
      text: expect.stringContaining('codexhost_delegate_read ' + remote.sessionId),
    })
    expect(pinned.size).toBe(0)
  } finally {
    open.dispose()
  }
})
it('releases the background subscription when the initiator already read the remote result', async () => {
  const { open, c, state, startStudioRun } = await fixture()
  const { service, views, pinned } = createHarness({ wake: open.wake })
  try {
    const { sessionId } = await service.startTask({
      host: '副 Mac',
      project: 'cclink-studio',
      task: '检查',
      wait: false,
      caller: c,
    })
    const view = views.get(sessionId)!
    view.activeTurnId = undefined
    view.turns[0].state = 'completed'
    await service.readSessionSnapshot({ sessionId, caller: c })
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    expect(pinned.size).toBe(0)
    expect(startStudioRun).not.toHaveBeenCalled()
  } finally {
    open.dispose()
  }
})

it('stops observing a remote turn when machine access is revoked', async () => {
  const { open, c, state, startStudioRun } = await fixture()
  const { service, sessions, emit, allowed, pinned } = createHarness({ wake: open.wake })
  try {
    const { sessionId } = await service.startTask({
      host: '副 Mac',
      project: 'cclink-studio',
      task: '检查',
      wait: false,
      caller: c,
    })
    allowed.delete(MAC_B)
    vi.mocked(sessions.readSession).mockClear()
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    emit({
      machineId: MAC_B,
      link: 'online',
      sessionIds: [sessionId],
      urgent: true,
      contentOnly: true,
    })
    await vi.waitFor(() => expect(pinned.size).toBe(0), { timeout: 2000 })
    expect(sessions.readSession).not.toHaveBeenCalled()
    expect(startStudioRun).not.toHaveBeenCalled()
  } finally {
    open.dispose()
  }
})

it('keeps the accepted id when the initial wait cannot read a remote turn', async () => {
  const { service, sessions } = createHarness()
  vi.mocked(sessions.readSession).mockRejectedValueOnce(Error('读进度失败'))
  const result = await service.startTask({ host: '副 Mac', project: 'cclink-studio', task: '检查' })
  expect(result).toMatchObject({ status: 'unknown', sessionId: expect.stringMatching(/^ch1:/) })
  expect(sessions.createSession).toHaveBeenCalledOnce()
})

it('notifies once per remote approval or question and still wakes after read and wait see the hold', async () => {
  vi.useFakeTimers()
  const { open, c, state, startStudioRun, notifyRemoteWaiting, notify } = await fixture()
  const { service, views, emit, pinned } = createHarness({ wake: open.wake })
  try {
    const { sessionId } = await service.startTask({
      host: '副 Mac',
      project: 'cclink-studio',
      task: '检查',
      wait: false,
      caller: c,
    })
    const view = views.get(sessionId)!
    const refresh = async () => {
      emit({
        machineId: MAC_B,
        link: 'online',
        sessionIds: [sessionId],
        urgent: true,
        contentOnly: true,
      })
      await vi.advanceTimersByTimeAsync(500)
    }
    const request = { requestId: 1, title: '审批', description: '', native: true, actions: [] }
    view.interactions = [request]
    view.turns[0].state = 'waiting-approval'
    await refresh()
    expect(notifyRemoteWaiting).toHaveBeenCalledWith(sessionId, 'waiting_approval')
    expect((await service.readSessionSnapshot({ sessionId, caller: c })).status).toBe(
      'waiting_approval',
    )
    await refresh()
    expect(notifyRemoteWaiting).toHaveBeenCalledOnce()
    // A different request may arrive without an intervening running snapshot.
    view.interactions = [{ ...request, requestId: '1' }]
    await refresh()
    expect(notifyRemoteWaiting).toHaveBeenCalledTimes(2)
    view.interactions = [{ ...request, requestId: 2, questions: [] }]
    view.turns[0].state = 'waiting-question'
    expect((await service.waitSessions({ sessionIds: [sessionId], caller: c }))[0].status).toBe(
      'waiting_question',
    )
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    await refresh()
    expect(notifyRemoteWaiting).toHaveBeenLastCalledWith(sessionId, 'waiting_question')
    expect(notifyRemoteWaiting).toHaveBeenCalledTimes(3)
    expect(pinned.get(MAC_B)).toBe(1)
    expect(startStudioRun).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    view.interactions = []
    view.turns[0].state = 'completed'
    view.activeTurnId = undefined
    await refresh()
    await refresh()
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(startStudioRun.mock.calls[0][0].text).toContain(sessionId + ' completed')
    expect(pinned.size).toBe(0)
  } finally {
    open.dispose()
    vi.useRealTimers()
  }
})

it.each(['confirmed', 'pending', 'already-completed', 'other-caller'] as const)(
  'consumes only the initiating caller’s confirmed remote interrupt (%s)',
  async (outcome) => {
    vi.useFakeTimers()
    const { open, c, state, startStudioRun } = await fixture()
    const { service, sessions, views, emit, pinned } = createHarness({ wake: open.wake })
    try {
      const { sessionId } = await service.startTask({
        host: '副 Mac',
        project: 'cclink-studio',
        task: '检查',
        wait: false,
        caller: c,
      })
      const view = views.get(sessionId)!
      if (outcome === 'pending')
        vi.mocked(sessions.interrupt).mockImplementationOnce(async () => {
          view.turns[0].state = 'stopping'
        })
      if (outcome === 'already-completed') {
        view.activeTurnId = undefined
        view.turns[0].state = 'completed'
      }
      const caller = outcome === 'other-caller' ? { ...c, id: 'agent-2-other' } : c
      const result = await service.interruptSession({ sessionId, caller })
      expect(result.status).toBe(
        outcome === 'pending'
          ? 'running'
          : outcome === 'already-completed'
            ? 'completed'
            : 'interrupted',
      )
      const shouldWake = outcome === 'pending' || outcome === 'other-caller'
      expect(pinned.size).toBe(shouldWake ? 1 : 0)
      open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
      if (outcome === 'pending') {
        await vi.advanceTimersByTimeAsync(500)
        expect(startStudioRun).not.toHaveBeenCalled()
        view.activeTurnId = undefined
        view.turns[0].state = 'interrupted'
      }
      emit({ machineId: MAC_B, link: 'online', sessionIds: [sessionId] })
      await vi.advanceTimersByTimeAsync(550)
      expect(startStudioRun).toHaveBeenCalledTimes(shouldWake ? 1 : 0)
      expect(pinned.size).toBe(0)
    } finally {
      open.dispose()
      vi.useRealTimers()
    }
  },
)

it('only notifies once and releases remote subscriptions when the latest parent turn was stopped', async () => {
  vi.useFakeTimers()
  const { open, c, state, startStudioRun, notify, service: local } = await fixture()
  const { service, views, emit, pinned } = createHarness({ wake: open.wake })
  try {
    const { sessionId } = await service.startTask({
      host: '副 Mac',
      project: 'cclink-studio',
      task: '检查',
      wait: false,
      caller: c,
    })
    const child = await local.submit(c, { task: '检查本地', wait: false })
    open.wake.run((await state.finishRun(c.id, c.runId, 'cancelled'))!)
    const view = views.get(sessionId)!
    view.activeTurnId = undefined
    view.turns[0].state = 'completed'
    emit({ machineId: MAC_B, link: 'online', sessionIds: [sessionId] })
    await vi.advanceTimersByTimeAsync(410)
    open.wake.run((await state.finishRun(child.sessionId, child.activeTurnId!, 'failed'))!)
    await vi.advanceTimersByTimeAsync(500)
    emit({ machineId: MAC_B, link: 'online', sessionIds: [sessionId] })
    await vi.advanceTimersByTimeAsync(500)
    expect(notify).toHaveBeenCalledOnce()
    expect(notify).toHaveBeenCalledWith(c, 2)
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(startStudioRun.mock.calls[0][0].conversationId).toBe(child.sessionId)
    expect(state.getActiveRun(c.id)).toBeNull()
    expect(pinned.size).toBe(0)
  } finally {
    open.dispose()
    vi.useRealTimers()
  }
})
