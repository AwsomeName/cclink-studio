import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from '../session-delegation/local-test-fixture'
import { describe, expect, it, vi } from 'vitest'
import { createHarness, MAC_B, LINUX_C } from './codexhost-delegation-fixture'
import type { CodexHostDelegationService } from './codexhost-delegation-service'
import { sessionKey } from './codexhost-session-key'
import { CodexHostSessionError } from './codexhost-session-service'

const testCaller = { id: 'agent-1-source', path: '/project', runId: 'run' }
const authorized = { caller: testCaller, source: 'once' as const, check: () => {} }

describe('CodexHostDelegationService', () => {
  it('resolves host by fuzzy name, enforces authorization, blocks loopback self-loop, and completes task', async () => {
    const { service, views, emit, pinned } = createHarness()

    await expect(
      service.listRemoteProjects({ check: () => {}, host: '编译机 Linux' }),
    ).rejects.toThrow('已禁止')
    await expect(service.listRemoteProjects({ check: () => {}, host: '本机测试' })).rejects.toThrow(
      '自我委派',
    )

    const startPromise = service.startTask({
      ...authorized,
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
    const { service, allowed, views, emit, sessions } = createHarness()
    allowed.add(LINUX_C)

    // Launch two tasks in parallel without blocking (wait: false)
    const [s1, s2] = await Promise.all([
      service.startTask({
        ...authorized,
        host: '副Mac-Pro',
        project: 'cclink-studio',
        task: '检查 web 编译',
        wait: false,
      }),
      service.startTask({
        ...authorized,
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
      caller: testCaller,
      sessionIds: [s1.sessionId, s2.sessionId],
      timeoutMs: 5_000,
    })
    expect(results[0]).toMatchObject({ status: 'completed', reply: 'web 编译通过' })
    expect(results[1]).toMatchObject({ status: 'waiting_approval' })
    expect(results[1]!.pendingInteractions[0]!.title).toContain('rm -rf dist')
    expect(results[1]!.actionHint).toContain('审批')

    // Follow-up on s1 and then interrupt
    const followUp = await service.sendFollowUp({
      ...authorized,
      sessionId: s1.sessionId,
      message: '再检查一下 lint',
      wait: false,
    })
    expect(followUp.status).toBe('running')
    expect(sessions.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ studioDelegation: true }),
    )
    expect(vi.mocked(sessions.sendMessage).mock.calls[0]![0]).not.toHaveProperty('studioDelegation')

    const stopped = await service.interruptSession({ ...authorized, sessionId: s1.sessionId })
    expect(stopped.status).toBe('interrupted')
  })

  it('recovers across transient OFFLINE errors during wait and blocks nested delegation tag', async () => {
    const { service, sessions, views, emit } = createHarness()

    await expect(
      service.startTask({
        ...authorized,
        host: '副Mac-Pro',
        project: 'cclink-studio',
        task: '[CCLink Studio 跨主机任务] 嵌套循环测试',
      }),
    ).rejects.toThrow('防止循环委派')

    const started = await service.startTask({
      ...authorized,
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
      caller: testCaller,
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

    await expect(
      service.readSessionSnapshot({ caller: testCaller, sessionId: unauthKey }),
    ).rejects.toThrow('尚未授权')
    await expect(
      service.sendFollowUp({ ...authorized, sessionId: unauthKey, message: 'hi' }),
    ).rejects.toThrow('尚未授权')
    expect(sessions.readSession).not.toHaveBeenCalled()
  })

  it('waits for expectedTurnId on follow-up instead of returning the previous completed turn from stale cache', async () => {
    const { service, sessions, views, emit } = createHarness()

    const started = await service.startTask({
      ...authorized,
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
      ...authorized,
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
        ...authorized,
        sessionId: started.sessionId,
        message: '[CCLink Studio 跨主机任务] 嵌套追问',
      }),
    ).rejects.toThrow('防止循环委派')
  })

  it('resolves production host conservatively on substring match for broker policy', () => {
    const { service, production, allowed } = createHarness()
    allowed.add(LINUX_C)
    production.add(LINUX_C)
    expect(service.resolveAuthorizedMachine('Linux').machine.id).toBe(LINUX_C)
  })

  const start = (service: CodexHostDelegationService, extra: object = {}) =>
    service.startTask({
      ...authorized,
      host: '副Mac-Pro',
      project: 'cclink-studio',
      task: '检查构建',
      wait: false,
      ...extra,
    })

  it('O14 keeps the grant when a new thread is only briefly missing', async () => {
    vi.useFakeTimers()
    const notifyUnreadable = vi.fn()
    const { service, sessions, views } = createHarness({ notifyUnreadable })
    try {
      const missing = new CodexHostSessionError('NOT_FOUND', '不属于当前项目')
      vi.mocked(sessions.readSession).mockRejectedValueOnce(missing).mockRejectedValueOnce(missing)
      const { sessionId } = await start(service)
      await vi.advanceTimersByTimeAsync(5000)
      expect(service.usage()).toHaveLength(1)
      // A later miss starts a new count instead of adding to the recovered one.
      await vi.advanceTimersByTimeAsync(60000)
      vi.mocked(sessions.readSession).mockRejectedValueOnce(missing)
      await expect(service.readSessionSnapshot({ caller: testCaller, sessionId })).rejects.toThrow(
        '请稍后重试',
      )
      expect(service.usage()).toHaveLength(1)
      expect(notifyUnreadable).not.toHaveBeenCalled()
      const view = views.get(sessionId)!
      view.activeTurnId = undefined
      view.turns[0].state = 'completed'
      expect((await service.readSessionSnapshot({ caller: testCaller, sessionId })).status).toBe(
        'completed',
      )
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })

  it.each(['NOT_FOUND', 'removed'])(
    'O14 releases the pin, stops polling and wakes concurrent waits on %s',
    async (mode) => {
      vi.useFakeTimers()
      const notifyUnreadable = vi.fn()
      const { open, c, startStudioRun } = await fixture()
      const { service, sessions, pinned, views, emit } = createHarness({
        notifyUnreadable,
        wake: open.wake,
      })
      try {
        const { sessionId } = await start(service, { caller: c })
        expect(service.usage()[0]).toMatchObject({ conversationId: c.id, callerPath: c.path })
        const waiting = service.waitSessions({ caller: c, sessionIds: [sessionId] })
        await vi.advanceTimersByTimeAsync(0)
        if (mode === 'removed') views.get(sessionId)!.removed = true
        else views.delete(sessionId)
        const read = vi.mocked(sessions.readSession).mockClear()
        await vi.advanceTimersByTimeAsync(5000)
        expect(service.usage()).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(15000)
        expect(await waiting).toMatchObject([
          { status: 'unknown', actionHint: expect.stringContaining('请本人到远程会话核对') },
        ])
        expect(pinned.size).toBe(0)
        expect(service.usage()).toEqual([])
        await expect(
          service.sendFollowUp({ ...authorized, caller: c, sessionId, message: '继续' }),
        ).rejects.toThrow('授权已失效')
        read.mockClear()
        emit({ machineId: MAC_B, link: 'online', sessionIds: 'all' })
        await vi.advanceTimersByTimeAsync(120000)
        expect(read).not.toHaveBeenCalled()
        expect(notifyUnreadable).toHaveBeenCalledOnce()
        expect(startStudioRun).not.toHaveBeenCalled()
        expect(sessions.interrupt).not.toHaveBeenCalled()
      } finally {
        service.dispose()
        open.dispose()
        vi.useRealTimers()
      }
    },
  )

  it('R05 reports an unreadable turn as unknown without dropping access', async () => {
    const { service, sessions } = createHarness()
    try {
      const { sessionId } = await start(service)
      vi.mocked(sessions.readSession).mockRejectedValueOnce(Error('temporary'))
      const [result] = await service.waitSessions({ caller: testCaller, sessionIds: [sessionId] })
      expect(result.status).toBe('unknown')
      expect(service.usage()).toHaveLength(1)
      expect((await service.readSessionSnapshot({ caller: testCaller, sessionId })).status).toBe(
        'running',
      )
    } finally {
      service.dispose()
    }
  })

  it('R05 retries a lost terminal read with capped backoff and releases the pin', async () => {
    vi.useFakeTimers()
    const { service, sessions, views, pinned, emit } = createHarness()
    try {
      const { sessionId } = await start(service)
      await vi.advanceTimersByTimeAsync(400)
      const view = views.get(sessionId)!
      view.activeTurnId = undefined
      view.turns[0].state = 'completed'
      const read = vi.mocked(sessions.readSession).mockClear()
      const delays = [400, 800, 1600, 3200, 6400, 12800, 25600, 30000, 30000]
      for (const _delay of delays.slice(1)) read.mockRejectedValueOnce(Error('temporary'))
      emit({ machineId: MAC_B, link: 'online', sessionIds: [sessionId] })
      for (const [i, delay] of delays.entries()) {
        await vi.advanceTimersByTimeAsync(delay - 1)
        expect(read).toHaveBeenCalledTimes(i)
        expect(service.usage()).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(1)
      }
      expect(service.usage()).toHaveLength(0)
      expect(pinned.size).toBe(0)
      expect((await service.readSessionSnapshot({ sessionId, caller: testCaller })).status).toBe(
        'completed',
      )
      expect(read).toHaveBeenCalledTimes(delays.length)
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })

  it('R05 waits for reconnect while offline and cancels a scheduled retry on stop', async () => {
    vi.useFakeTimers()
    const { service, sessions, emit, pinned } = createHarness()
    try {
      await start(service)
      const read = vi.mocked(sessions.readSession).mockClear()
      read.mockRejectedValueOnce(new CodexHostSessionError('OFFLINE', 'offline'))
      await vi.advanceTimersByTimeAsync(60000)
      expect(read).toHaveBeenCalledOnce()
      expect(service.usage()).toHaveLength(1)
      read.mockRejectedValueOnce(Error('temporary'))
      emit({ machineId: MAC_B, sessionIds: 'all', link: 'online' })
      await vi.advanceTimersByTimeAsync(400)
      expect(read).toHaveBeenCalledTimes(2)
      service.dispose()
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(60000)
      expect(read).toHaveBeenCalledTimes(2)
      expect(pinned.size).toBe(0)
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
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
    await service.readSessionSnapshot({ caller: testCaller, sessionId: first.sessionId })
    const again = await start(service, { reuseSession: true })
    expect(again).toMatchObject({ sessionId: first.sessionId, status: 'running', reply: '' })
    expect(
      await service.readSessionSnapshot({ caller: testCaller, sessionId: first.sessionId }),
    ).toMatchObject({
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
    const [done] = await service.waitSessions({
      caller: testCaller,
      sessionIds: [first.sessionId],
      timeoutMs: 5_000,
    })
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
    await expect(start(service)).rejects.toThrow('已禁止')
    expect(sessions.createSession).not.toHaveBeenCalled()
  })

  it('stops reading a host as soon as its AI access is withdrawn during a wait', async () => {
    const { service, sessions, allowed, emit, pinned } = createHarness()
    const { sessionId } = await start(service)
    vi.mocked(sessions.readSession).mockClear()
    const waiting = service.waitSessions({
      caller: testCaller,
      sessionIds: [sessionId],
      timeoutMs: 5_000,
    })
    setTimeout(() => {
      allowed.delete(MAC_B)
      emit({ machineId: MAC_B, link: 'online', sessionIds: [sessionId] })
    }, 20)
    await expect(waiting).rejects.toThrow('任务授权已失效')
    expect(sessions.interrupt).not.toHaveBeenCalled()
    expect(sessions.readSession).toHaveBeenCalledOnce()
    expect(pinned.size).toBe(0)
  })

  it('reports a lost connection as offline, not as still running', async () => {
    const { service, sessions } = createHarness()
    const { sessionId } = await start(service)
    sessions.readSession = vi.fn(async () => {
      throw new CodexHostSessionError('OFFLINE', '网络断开')
    })
    const [later] = await service.waitSessions({
      caller: testCaller,
      sessionIds: [sessionId],
      timeoutMs: 1_000,
    })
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
    await expect(service.readSessionSnapshot({ caller: testCaller, sessionId })).rejects.toThrow(
      '已移除',
    )
  })
})

it('pins and subscribes to the submitted remote turn, merging it into a local wake only once', async () => {
  const { open, c, state, startStudioRun } = await fixture()
  const { service, views, emit, pinned } = createHarness({ wake: open.wake })
  try {
    const remote = await service.startTask({
      ...authorized,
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
      ...authorized,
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
      ...authorized,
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
  const result = await service.startTask({
    ...authorized,
    host: '副 Mac',
    project: 'cclink-studio',
    task: '检查',
  })
  expect(result).toMatchObject({ status: 'unknown', sessionId: expect.stringMatching(/^ch1:/) })
  expect(sessions.createSession).toHaveBeenCalledOnce()
})

it('notifies once per remote approval or question and still wakes after read and wait see the hold', async () => {
  vi.useFakeTimers()
  const { open, c, state, startStudioRun, notifyRemoteWaiting, notify } = await fixture()
  const { service, views, emit, pinned } = createHarness({ wake: open.wake })
  try {
    const { sessionId } = await service.startTask({
      ...authorized,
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
    view.approval = { mode: 'full', owned: true, outcome: '应答未确认' }
    await refresh()
    expect(notifyRemoteWaiting).not.toHaveBeenCalled()
    expect(await service.readSessionSnapshot({ sessionId, caller: c })).toMatchObject({
      status: 'running',
      pendingInteractions: [],
    })
    view.approval = { mode: 'strict', owned: true, outcome: '需确认' }
    await refresh()
    expect(notifyRemoteWaiting).toHaveBeenCalledWith(sessionId, 'waiting_approval', {
      turn: 'turn-1',
      requests: [1],
    })
    expect((await service.readSessionSnapshot({ sessionId, caller: c })).status).toBe(
      'waiting_approval',
    )
    await refresh()
    expect(notifyRemoteWaiting).toHaveBeenCalledOnce()
    // A different request may arrive without an intervening running snapshot.
    view.interactions = [{ ...request, requestId: '1' }]
    await refresh()
    expect(notifyRemoteWaiting).toHaveBeenCalledTimes(2)
    view.approval = { mode: 'full', owned: true, outcome: '完全访问' }
    view.interactions = [{ ...request, requestId: 2, questions: [] }]
    view.turns[0].state = 'waiting-question'
    expect((await service.waitSessions({ sessionIds: [sessionId], caller: c }))[0].status).toBe(
      'waiting_question',
    )
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    await refresh()
    expect(notifyRemoteWaiting).toHaveBeenLastCalledWith(sessionId, 'waiting_question', {
      turn: 'turn-1',
      requests: [2],
    })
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
    expect(startStudioRun.mock.calls[0][0].text).toContain(sessionId + ' completed · 轮次 turn-1')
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
        ...authorized,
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
      if (outcome === 'other-caller') {
        await expect(
          service.interruptSession({ sessionId, caller, check: () => {} }),
        ).rejects.toThrow('尚未授权')
        expect(sessions.interrupt).not.toHaveBeenCalled()
        view.activeTurnId = undefined
        view.turns[0].state = 'completed'
      }
      const result =
        outcome === 'other-caller'
          ? { status: 'completed' }
          : await service.interruptSession({ sessionId, caller, check: () => {} })
      expect(result.status).toBe(
        outcome === 'pending'
          ? 'running'
          : outcome === 'already-completed' || outcome === 'other-caller'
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
      ...authorized,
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
    expect(notify).toHaveBeenCalledWith(c, 2, 'stopped')
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(startStudioRun.mock.calls[0][0].conversationId).toBe(child.sessionId)
    expect(state.getActiveRun(c.id)).toBeNull()
    expect(pinned.size).toBe(0)
  } finally {
    open.dispose()
    vi.useRealTimers()
  }
})

it('returns the exact remote receipt and retains read access when wake registration fails', async () => {
  const { open, c } = await fixture()
  const { service, sessions, pinned } = createHarness({ wake: open.wake })
  try {
    vi.spyOn(open.records, 'trackBatch').mockRejectedValueOnce(Error('private error'))
    const result = await service.startTask({
      ...authorized,
      caller: c,
      host: '副 Mac',
      project: 'cclink-studio',
      task: 'check',
    })
    expect(result).toMatchObject({
      status: 'running',
      activeTurnId: 'turn-1',
      watchError: 'execution-failed',
      actionHint: expect.stringMatching(/不要重新发起.*codexhost_delegate_read/),
    })
    expect(JSON.stringify(result)).not.toContain('private error')
    expect(
      await service.readSessionSnapshot({ caller: c, sessionId: result.sessionId }),
    ).toMatchObject({ activeTurnId: 'turn-1' })
    expect(sessions.createSession).toHaveBeenCalledOnce()
  } finally {
    service.dispose()
    open.dispose()
    expect(pinned.size).toBe(0)
  }
})
it('disables only the remote watch on module disposal and releases the grant', async () => {
  const { open, c } = await fixture()
  const { service, pinned } = createHarness({ wake: open.wake })
  const remote = await service.startTask({
    ...authorized,
    caller: c,
    host: '副 Mac',
    project: 'cclink-studio',
    task: 'check',
    wait: false,
  })
  service.dispose()
  await open.records.flush()
  expect(service.usage()).toEqual([])
  expect(pinned.size).toBe(0)
  const result = await open.records.trackBatch({
    parent: c.id,
    members: [
      {
        child: remote.sessionId,
        turn: remote.activeTurnId!,
        origin: 'codexhost',
        kind: 'delegated',
      },
    ],
  })
  expect(result.reactivated).toMatchObject([{ generation: 2 }])
  open.dispose()
})

it('releases the remote pin if the listener cannot be installed after submission', async () => {
  const { open, c } = await fixture()
  const { service, pinned, sessions } = createHarness({ wake: open.wake })
  vi.spyOn(sessions, 'subscribe').mockImplementationOnce(() => {
    throw Error('offline')
  })
  try {
    const result = await service.startTask({
      ...authorized,
      caller: c,
      host: '副 Mac',
      project: 'cclink-studio',
      task: 'check',
    })
    expect(result).toMatchObject({ watchError: 'execution-failed', status: 'running' })
    expect(sessions.createSession).toHaveBeenCalledOnce()
    expect(pinned.size).toBe(0)
  } finally {
    service.dispose()
    open.dispose()
  }
})

it('does not follow a later remote turn that appeared during registration', async () => {
  const { open, c, state, startStudioRun } = await fixture()
  const { service, views } = createHarness({ wake: open.wake })
  const register = open.records.trackBatch.bind(open.records)
  vi.spyOn(open.records, 'trackBatch').mockImplementationOnce(async (input) => {
    const view = views.get(input.members[0].child)!
    view.turns[0].state = 'completed'
    view.activeTurnId = 'turn-2'
    view.turns.push({
      id: 'turn-2',
      state: 'running',
      items: [{ id: 'later', kind: 'assistant', text: 'private reply' }],
    })
    return register(input)
  })
  vi.useFakeTimers()
  try {
    const result = await service.startTask({
      ...authorized,
      caller: c,
      host: '副 Mac',
      project: 'cclink-studio',
      task: 'check',
      wait: false,
    })
    expect(result).toMatchObject({ watchError: 'stale', status: 'completed', reply: '' })
    expect(JSON.stringify(result)).not.toContain('private reply')
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    await vi.advanceTimersByTimeAsync(1000)
    expect(startStudioRun).not.toHaveBeenCalled()
  } finally {
    service.dispose()
    open.dispose()
    vi.useRealTimers()
  }
})

it.each(['running', 'completed'] as const)(
  'rechecks after a %s poll during slow registration, keeping MCP fields stable',
  async (status) => {
    vi.useFakeTimers()
    const { open, c, state, startStudioRun } = await fixture()
    const { service, views, sessions } = createHarness({ wake: open.wake })
    const register = open.records.trackBatch.bind(open.records)
    vi.spyOn(open.records, 'trackBatch').mockImplementationOnce(async (input) => {
      const view = views.get(input.members[0].child)!
      view.turns[0].state = status
      if (status === 'completed') view.activeTurnId = undefined
      await vi.advanceTimersByTimeAsync(450)
      expect(sessions.readSession).toHaveBeenCalled()
      view.turns[0].state = 'completed'
      view.activeTurnId = 'turn-2'
      view.turns.push({ id: 'turn-2', state: 'running', items: [] })
      return register(input)
    })
    try {
      const result = await service.startTask({
        ...authorized,
        caller: c,
        host: '副 Mac',
        project: 'cclink-studio',
        task: 'test',
        wait: false,
      })
      expect(result).toMatchObject({ watchError: 'stale', status: 'completed' })
      expect({ ok: true, ...result }).not.toHaveProperty('watchError')
      const read = await service.readSessionSnapshot({ caller: c, sessionId: result.sessionId })
      expect(read).not.toHaveProperty('watchError')
      open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
      await vi.advanceTimersByTimeAsync(500)
      expect(startStudioRun).not.toHaveBeenCalled()
    } finally {
      service.dispose()
      open.dispose()
      vi.useRealTimers()
    }
  },
)

it('shares the parent failure circuit across a local batch and a remote submission', async () => {
  vi.useFakeTimers()
  const { open, c, state, notify, startStudioRun, service: local } = await fixture()
  const { service, views, emit, pinned } = createHarness({ wake: open.wake })
  try {
    const first = await local.submit(c, { task: '本地', wait: false })
    open.wake.run((await state.finishRun(first.sessionId, first.activeTurnId!, 'failed'))!)
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    await vi.advanceTimersByTimeAsync(500)
    const caller = { ...c, runId: state.latestRunId(c.id)! }
    const { sessionId } = await service.startTask({
      ...authorized,
      host: '副 Mac',
      project: 'cclink-studio',
      task: '远程',
      wait: false,
      caller,
    })
    const view = views.get(sessionId)!
    view.turns[0].state = 'failed'
    view.activeTurnId = undefined
    emit({ machineId: MAC_B, link: 'online', sessionIds: [sessionId] })
    open.wake.run((await state.finishRun(c.id, caller.runId, 'succeeded'))!)
    await vi.advanceTimersByTimeAsync(1200)
    expect(notify).toHaveBeenCalledWith(caller, 1, 'circuit')
    expect(startStudioRun).toHaveBeenCalledTimes(2)
    expect(pinned.size).toBe(0)
  } finally {
    open.dispose()
    vi.useRealTimers()
  }
})

it('shares live slots with offline remote turns and releases them on revocation without restarting', async () => {
  const { open, c, service: local, state, notify } = await fixture()
  const { service, sessions, views, emit, pinned } = createHarness({ wake: open.wake })
  const start = () =>
    service.startTask({
      ...authorized,
      caller: c,
      host: MAC_B,
      project: 'cclink-studio',
      task: '任务',
      wait: false,
    })
  try {
    const result = await start()
    const view = views.get(result.sessionId)!
    view.link = 'offline'
    await service.readSessionSnapshot({ caller: c, sessionId: result.sessionId })
    const children = await Promise.all(
      Array.from({ length: 7 }, () => local.submit(c, { task: '占位', wait: false, watch: false })),
    )
    await expect(start()).rejects.toMatchObject({ reason: 'fanout' })
    expect(sessions.ensureMachineOnline).toHaveBeenCalledOnce()
    expect(sessions.createSession).toHaveBeenCalledOnce()
    open.wake.takeover(c.id)
    await expect(local.submit(c, { task: '第九次' })).rejects.toMatchObject({ reason: 'fanout' })
    service.accessChanged(MAC_B, c.id)
    expect(pinned.size).toBe(0)
    expect(service.usage()).toEqual([])
    await expect(
      service.sendFollowUp({
        ...authorized,
        caller: c,
        sessionId: result.sessionId,
        message: '追加',
      }),
    ).rejects.toThrow('失效')
    emit({ machineId: MAC_B, link: 'online', sessionIds: 'all' })
    await local.submit(c, { task: '可用', wait: false, watch: false })
    expect(sessions.sendMessage).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(2)
    open.wake.run(
      (await state.finishRun(children[0].sessionId, children[0].activeTurnId!, 'succeeded'))!,
    )
    await start()
  } finally {
    service.dispose()
    open.dispose()
  }
})

it('charges automatic remote follow-ups and reuse together, releasing explicit rejection but consuming an unknown receipt', async () => {
  const { open, c, service: local, state } = await fixture()
  const { service, sessions, views } = createHarness({ wake: open.wake })
  try {
    const first = await local.submit(c, { task: '委派', watch: false, wait: false })
    const caller = { ...c, id: first.sessionId, runId: first.activeTurnId! }
    const start = (reuseSession = false) =>
      service.startTask({
        ...authorized,
        caller,
        host: MAC_B,
        project: 'cclink-studio',
        task: '任务',
        wait: false,
        reuseSession,
      })
    const { sessionId } = await start()
    const send = () =>
      service.sendFollowUp({ ...authorized, caller, sessionId, message: '追加', wait: false })
    const complete = async () => {
      const view = views.get(sessionId)!
      view.activeTurnId = undefined
      view.turns.at(-1)!.state = 'completed'
      await service.readSessionSnapshot({ caller, sessionId })
    }
    await complete()
    vi.mocked(sessions.sendMessage).mockRejectedValueOnce(new CodexHostSessionError('BUSY', '忙'))
    await expect(send()).rejects.toThrow('忙')
    for (let i = 0; i < 3; i++) {
      expect((await (i % 2 ? send() : start(true))).sessionId).toBe(sessionId)
      await complete()
    }
    vi.mocked(sessions.sendMessage).mockRejectedValueOnce(
      new CodexHostSessionError('DELIVERY_UNKNOWN', '结果不明'),
    )
    await expect(send()).rejects.toThrow('结果不明')
    await expect(send()).rejects.toMatchObject({ reason: 'burst' })
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    await expect(local.submit(caller, { sessionId: c.id, message: '回问' })).rejects.toMatchObject({
      reason: 'burst',
    })
    await expect(start()).rejects.toMatchObject({ reason: 'burst' })
    expect(sessions.createSession).toHaveBeenCalledOnce()
    expect(sessions.sendMessage).toHaveBeenCalledTimes(5)
  } finally {
    service.dispose()
    open.dispose()
  }
})

it('rejects an automatic ninth creation before connecting and refuses stale remote callers after reset', async () => {
  const { open, c, state, service: local } = await fixture()
  const { service, sessions } = createHarness({ wake: open.wake })
  try {
    const first = await local.submit(c, { task: '首轮', wait: false, watch: false })
    const caller = { ...c, id: first.sessionId, runId: first.activeTurnId! }
    const pin = vi.spyOn(sessions, 'pinMachine')
    const start = (reuseSession = false) =>
      service.startTask({
        ...authorized,
        caller,
        reuseSession,
        host: MAC_B,
        project: 'cclink-studio',
        task: '新建',
        wait: false,
      })
    for (let i = 0; i < 8; i++) {
      const child = await local.submit(caller, { task: '任务', wait: false, watch: false })
      open.wake.run((await state.finishRun(child.sessionId, child.activeTurnId!, 'succeeded'))!)
    }
    await expect(start()).rejects.toMatchObject({ reason: 'fanout' })
    await expect(start(true)).rejects.toMatchObject({ reason: 'fanout' })
    expect(pin).not.toHaveBeenCalled()
    open.wake.run((await state.finishRun(caller.id, caller.runId, 'succeeded'))!)
    await state.beginRun({ conversationId: caller.id, runId: 'user', workspaceKey: c.path })
    open.wake.takeover(caller.id)
    await expect(start()).rejects.toMatchObject({ reason: 'source' })
    expect(sessions.createSession).not.toHaveBeenCalled()
    expect(sessions.ensureMachineOnline).not.toHaveBeenCalled()
  } finally {
    service.dispose()
    open.dispose()
  }
})

it('returns a pending slot immediately when revoked during connection and never submits on reconnect', async () => {
  const { open, c, service: local } = await fixture()
  const { service, sessions, pinned } = createHarness({ wake: open.wake })
  let resume!: () => void
  const online = new Promise<void>((resolve) => {
    resume = resolve
  })
  const request = service.request(c, { host: MAC_B })
  try {
    vi.mocked(sessions.ensureMachineOnline).mockReturnValueOnce(online)
    const pending = service.startTask({
      ...authorized,
      caller: c,
      host: MAC_B,
      project: 'cclink-studio',
      task: '待连接',
      wait: false,
      check: request.check,
      signal: request.signal,
      afterSubmit: request.afterSubmit,
    })
    const launch = () => local.submit(c, { task: '本地', watch: false, wait: false })
    await Promise.all(Array.from({ length: 7 }, launch))
    await expect(launch()).rejects.toMatchObject({ reason: 'fanout' })
    service.accessChanged(MAC_B, c.id)
    expect((await launch()).status).toBe('running')
    resume()
    await expect(pending).rejects.toThrow('取消')
    expect(sessions.createSession).not.toHaveBeenCalled()
    expect(pinned.size).toBe(0)
  } finally {
    resume()
    request.dispose()
    service.dispose()
    open.dispose()
  }
})

it('keeps path resolution read-only until reuse or fallback creation has a slot', async () => {
  const { open, c, service: local, state } = await fixture()
  const { service, provider, sessions, views } = createHarness({ wake: open.wake })
  const first = await local.submit(c, { task: '开始', wait: false, watch: false })
  const caller = { ...c, id: first.sessionId, runId: first.activeTurnId! }
  const start = (project: string, reuseSession = true) =>
    service.startTask({
      ...authorized,
      caller,
      host: MAC_B,
      project,
      task: '继续',
      wait: false,
      reuseSession,
    })
  const path = '/demo'
  try {
    const { sessionId } = await start(path, false)
    const view = views.get(sessionId)!
    view.activeTurnId = undefined
    view.turns[0].state = 'completed'
    await service.readSessionSnapshot({ caller, sessionId })
    for (let i = 0; i < 7; i++) {
      const child = await local.submit(caller, { task: '工作', wait: false, watch: false })
      open.wake.run((await state.finishRun(child.sessionId, child.activeTurnId!, 'succeeded'))!)
    }
    provider.prepareOpen.mockClear()
    await expect(start('/another')).rejects.toMatchObject({ reason: 'fanout' })
    expect(provider.prepareOpen.mock.calls).toEqual([
      [MAC_B, '/another', undefined, true, expect.any(Function)],
    ])
    expect(sessions.ensureMachineOnline).toHaveBeenCalledOnce()
    expect(sessions.createSession).toHaveBeenCalledOnce()
    expect((await start(path)).sessionId).toBe(sessionId)
    expect(provider.prepareOpen).toHaveBeenLastCalledWith(
      MAC_B,
      path,
      undefined,
      false,
      expect.any(Function),
    )
    expect(sessions.sendMessage).toHaveBeenCalledOnce()
  } finally {
    service.dispose()
    open.dispose()
  }
})

it('charges a lost receipt once and refunds a resend blocked by that earlier receipt', async () => {
  const { open, c } = await fixture()
  const { service, sessions, views } = createHarness({ wake: open.wake })
  const guard = open.wake.guard
  guard.waking(c.id, c.runId)
  try {
    const { sessionId } = await service.startTask({
      ...authorized,
      caller: c,
      host: MAC_B,
      project: 'cclink-studio',
      task: '开始',
      wait: false,
    })
    const view = views.get(sessionId)!
    view.activeTurnId = undefined
    view.turns[0].state = 'completed'
    await service.readSessionSnapshot({ caller: c, sessionId })
    const send = () =>
      service.sendFollowUp({ ...authorized, caller: c, sessionId, message: '继续', wait: false })
    vi.mocked(sessions.sendMessage)
      .mockRejectedValueOnce(
        new CodexHostSessionError('DELIVERY_UNKNOWN', '回执丢失', { pendingMessageId: 'id' }),
      )
      .mockRejectedValueOnce(
        new CodexHostSessionError('DELIVERY_UNKNOWN', '上次未确认，本次未发送', undefined, true),
      )
    await expect(send()).rejects.toThrow('回执丢失')
    await expect(send()).rejects.toThrow('上次未确认')
    expect(guard['scopes'].get(c.id)?.advances.size).toBe(1)
    expect(guard['flights'].size).toBe(0)
    vi.mocked(sessions.createSession).mockRejectedValueOnce(
      new CodexHostSessionError('THREAD_UNKNOWN', '创建结果不明'),
    )
    await expect(
      service.startTask({
        ...authorized,
        caller: c,
        host: MAC_B,
        project: 'cclink-studio',
        task: '继续',
        wait: false,
      }),
    ).rejects.toThrow('创建结果不明')
    expect(guard['scopes'].get(c.id)?.created.size).toBe(2)
    expect(guard['flights'].size).toBe(0)
  } finally {
    service.dispose()
    open.dispose()
  }
})

it('keeps the creation charge on a post-receipt error but frees it immediately on pre-submit revocation', async () => {
  const { open, c } = await fixture()
  const { service, sessions } = createHarness({ wake: open.wake })
  const guard = open.wake.guard
  guard.waking(c.id, c.runId)
  const request = service.request(c, { host: MAC_B })
  let resume!: () => void
  const online = new Promise<void>((resolve) => {
    resume = resolve
  })
  const start = () =>
    service.startTask({
      ...authorized,
      caller: c,
      host: MAC_B,
      project: 'cclink-studio',
      task: '准备',
      wait: false,
      check: request.check,
      signal: request.signal,
      afterSubmit: request.afterSubmit,
    })
  try {
    vi.mocked(sessions.createSession).mockImplementationOnce(async ({ onAccepted }) => {
      onAccepted?.()
      throw Error('本地登记失败')
    })
    await expect(start()).rejects.toThrow('本地登记失败')
    const scope = guard['scopes'].get(c.id)!
    expect(scope.created.size).toBe(1)
    expect(guard['flights'].size).toBe(0)
    vi.mocked(sessions.ensureMachineOnline).mockReturnValueOnce(online)
    const pending = start()
    expect(scope.created.size).toBe(2)
    service.accessChanged(MAC_B, c.id)
    expect(scope.created.size).toBe(1)
    expect(guard['flights'].size).toBe(0)
    resume()
    await expect(pending).rejects.toThrow('取消')
    expect(scope.created.size).toBe(1)
    expect(sessions.createSession).toHaveBeenCalledOnce()
  } finally {
    resume()
    request.dispose()
    service.dispose()
    open.dispose()
  }
})

it.each(['allowed', 'revoked', 'offline', 'other-project', 'advanced', 'chat-disabled'])(
  'treats a restored or forged remote row as review only (%s)',
  async (scenario) => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-remote-review-'))
    try {
      const file = join(dir, 'session-delegation.json')
      const { open, c, startStudioRun } = await fixture(file)
      const { service, sessions, allowed, chatEnabled, views } = createHarness({ wake: open.wake })
      const summary = {
        id: 'remote',
        machineId: MAC_B,
        workspacePath: '/project',
        title: 'private',
        harness: 'codex',
        createdAt: 1,
        updatedAt: 1,
      }
      const sessionId = sessionKey(summary)
      if (scenario === 'revoked') allowed.clear()
      if (scenario === 'chat-disabled') chatEnabled.clear()
      views.set(sessionId, {
        session: {
          ...summary,
          workspacePath: scenario === 'other-project' ? '/other' : '/project',
        },
        link: scenario === 'offline' ? 'offline' : 'online',
        turns: [{ id: scenario === 'advanced' ? 'next' : 'turn', state: 'completed', items: [] }],
        interactions: [],
      })
      const row = {
        id: crypto.randomUUID(),
        parent: c.id,
        origin: 'codexhost',
        child: sessionId,
        turn: 'turn',
        kind: 'delegated',
        generation: 1,
        outcome: 'pending',
      }
      await writeFile(file, JSON.stringify({ version: 2, relations: [], wakes: [row] }))
      const scope = { ...c, check: () => {} }
      const resume = open.wake.resumptions
      expect((await resume.query(scope)).items).toMatchObject([
        { id: row.id, action: 'review', reason: 'authorization' },
      ])
      const send = vi.fn()
      expect(
        await resume.send(scope, 'resume', { operationId: 'op', ids: [row.id] }, send),
      ).toMatchObject({ success: false })
      expect(send).not.toHaveBeenCalled()
      expect(startStudioRun).not.toHaveBeenCalled()
      const input = { ...authorized, caller: c, sessionId }
      await expect(service.readSessionSnapshot(input)).rejects.toThrow('尚未授权')
      await expect(service.waitSessions({ caller: c, sessionIds: [sessionId] })).rejects.toThrow(
        '尚未授权',
      )
      await expect(service.sendFollowUp({ ...input, message: 'write' })).rejects.toThrow('尚未授权')
      await expect(service.interruptSession(input)).rejects.toThrow('尚未授权')
      expect(sessions.ensureMachineOnline).not.toHaveBeenCalled()
      expect(sessions.readSession).not.toHaveBeenCalled()
      open.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
      await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  },
)
