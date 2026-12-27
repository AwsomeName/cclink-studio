import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { fixture } from './local-test-fixture'
import { DelegationRecords } from './records'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('merges busy results into one wake and ignores duplicate and late terminal events', async () => {
  const { service, open, c, state, startStudioRun } = await fixture()
  const a = await service.submit(c, { task: '任务A', wait: false })
  const b = await service.submit(c, { task: '任务B', wait: false })
  const done = (await state.finishRun(a.sessionId, a.activeTurnId!, 'succeeded'))!
  open.wake.run(done)
  open.wake.run(done)
  open.wake.run((await state.finishRun(b.sessionId, b.activeTurnId!, 'failed'))!)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledTimes(2)
  open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledTimes(3)
  const wake = startStudioRun.mock.calls[2][0]
  expect(wake.source).toEqual({ kind: 'wake' })
  expect(wake.conversationId).toBe(c.id)
  expect(wake.text).toContain(a.sessionId + ' completed')
  expect(wake.text).toContain(b.sessionId + ' failed')
  expect(wake.text).not.toContain('任务A')
  open.wake.run(done)
  open.wake.run((await state.finishRun(c.id, state.latestRunId(c.id)!, 'succeeded'))!)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledTimes(3)
})
it.each(['read', 'wait', 'takeover', 'closed', 'shutdown'])(
  'suppresses a queued wake on %s',
  async (reason) => {
    const { service, open, c, state, startStudioRun, inspect, notify } = await fixture()
    const result = await service.submit(c, { task: '任务', wait: false })
    const id = result.sessionId
    open.wake.run((await state.finishRun(id, result.activeTurnId!, 'cancelled'))!)
    if (reason === 'read') await service.read(c, id)
    if (reason === 'wait') await service.wait(c, [id], {})
    if (reason === 'takeover') open.wake.takeover(id)
    if (reason === 'closed') inspect.mockResolvedValueOnce(null)
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    if (reason === 'shutdown') open.dispose()
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(notify).toHaveBeenCalledTimes(reason === 'closed' ? 1 : 0)
  },
)
it.each(['waiting_approval', 'waiting_question'] as const)(
  'returns %s from local read and wait without duplicating the permission notice or consuming the turn',
  async (waiting) => {
    const { open, c, service, inspect, state, startStudioRun, notify, notifyRemoteWaiting } =
      await fixture()
    const { sessionId, activeTurnId } = await service.submit(c, { task: '检查', wait: false })
    const view = { ...(await open.inspect(sessionId, c.path))!, waiting }
    inspect.mockResolvedValueOnce(view).mockResolvedValueOnce(view)
    expect((await service.read(c, sessionId)).status).toBe(waiting)
    expect((await service.wait(c, [sessionId], {}))[0].status).toBe(waiting)
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    open.wake.status(sessionId, activeTurnId!, waiting)
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(notifyRemoteWaiting).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    const done = (await state.finishRun(sessionId, activeTurnId!, 'succeeded'))!
    open.wake.run(done)
    open.wake.run(done)
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledTimes(2)
    expect(startStudioRun.mock.calls[1][0].text).toContain(sessionId + ' completed')
  },
)
it('counts only terminal wakes toward the five-round cap and resets on a real user message', async () => {
  const { open, c, state, startStudioRun, notify } = await fixture()
  open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
  for (let i = 0; i < 7; i++) {
    if (i === 6) open.wake.takeover(c.id)
    const id = 'agent-2-child' + i
    await state.beginRun({ conversationId: id, runId: 'turn', workspaceKey: c.path })
    await open.wake.track(c, id, 'turn', 'local')
    const before = startStudioRun.mock.calls.length
    open.wake.status(id, 'turn', 'waiting_approval')
    await vi.advanceTimersByTimeAsync(300)
    expect(startStudioRun).toHaveBeenCalledTimes(before)
    open.wake.status(id, 'turn', 'completed')
    await vi.advanceTimersByTimeAsync(300)
    if (i === 5) {
      expect(notify).toHaveBeenCalledOnce()
      expect(startStudioRun).toHaveBeenCalledTimes(5)
    } else {
      open.wake.run((await state.finishRun(c.id, state.latestRunId(c.id)!, 'succeeded'))!)
    }
    await vi.advanceTimersByTimeAsync(300)
  }
  expect(startStudioRun).toHaveBeenCalledTimes(6)
})
it('persists a claim before launch, stores no bodies and never replays after restart', async () => {
  vi.useRealTimers()
  const dir = await mkdtemp(join(tmpdir(), 'studio-delegation-'))
  try {
    const file = join(dir, 'records.json')
    const { open, c, state, service, startStudioRun } = await fixture(file)
    const result = await service.submit(c, { task: 'secret-prompt', wait: false })
    const child = result.sessionId,
      turn = result.activeTurnId!
    open.wake.run((await state.finishRun(child, turn, 'succeeded'))!)
    let disk = ''
    startStudioRun.mockImplementationOnce(async () => {
      disk = await readFile(file, 'utf8')
      return { runId: 'wake' }
    })
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    await vi.waitFor(() => expect(disk).toContain('claimed'))
    expect(disk).not.toMatch(/secret-prompt|结果/)
    await state.beginRun({
      conversationId: 'agent-2-pending',
      runId: 'pending-turn',
      workspaceKey: c.path,
    })
    await open.wake.track(c, 'agent-2-pending', 'pending-turn', 'local')
    open.dispose()
    await open.records.flush()
    const restored = await fixture(file)
    await restored.open.records.load()
    expect(await restored.open.records.children(c.id)).toEqual([child])
    expect(
      await new DelegationRecords(file).trackBatch({
        parent: c.id,
        members: [{ child, turn, origin: 'local', kind: 'delegated' }],
      }),
    ).toMatchObject({ added: [], existing: [{ outcome: 'delivered' }] })
    restored.open.wake.status('agent-2-pending', 'pending-turn', 'completed')
    restored.open.wake.run((await restored.state.finishRun(c.id, c.runId, 'succeeded'))!)
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(restored.startStudioRun).not.toHaveBeenCalled()
    restored.open.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it.each(['confirmed', 'pending', 'already-completed'] as const)(
  'consumes a local interrupt only on a terminal snapshot (%s)',
  async (outcome) => {
    const { open, service, c, abort, state, startStudioRun } = await fixture()
    const { sessionId, activeTurnId } = await service.submit(c, { task: '检查', wait: false })
    if (outcome === 'pending')
      abort.mockImplementationOnce(async (id, turn) => ({
        accepted: true,
        run: await state.markCancelling(id, turn),
      }))
    if (outcome === 'already-completed')
      open.wake.run((await state.finishRun(sessionId, activeTurnId!, 'succeeded'))!)
    const result = await service.interrupt(c, sessionId)
    expect(result.status).toBe(
      outcome === 'pending' ? 'running' : outcome === 'confirmed' ? 'interrupted' : 'completed',
    )
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    if (outcome === 'pending') await state.finishRun(sessionId, activeTurnId!, 'cancelled')
    open.wake.run(state.getRun(sessionId, activeTurnId!)!)
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledTimes(outcome === 'pending' ? 2 : 1)
    if (outcome === 'pending')
      expect(startStudioRun.mock.calls[1][0].text).toContain(sessionId + ' interrupted')
  },
)

it.each(['stopped', 'stopped-later', 'resumed'] as const)(
  'checks the latest parent turn before waking on local completion (%s)',
  async (scenario) => {
    const { open, service, c, state, startStudioRun, notify } = await fixture()
    const child = await service.submit(c, { task: '检查', wait: false })
    const initial = scenario === 'stopped-later' ? 'succeeded' : 'cancelled'
    open.wake.run((await state.finishRun(c.id, c.runId, initial))!)
    if (scenario !== 'stopped') {
      open.wake.takeover(c.id)
      await state.beginRun({ conversationId: c.id, runId: 'manual', workspaceKey: c.path })
    }
    const done = (await state.finishRun(child.sessionId, child.activeTurnId!, 'succeeded'))!
    open.wake.run(done)
    if (scenario !== 'stopped') {
      await vi.advanceTimersByTimeAsync(300)
      expect(notify).not.toHaveBeenCalled()
      open.wake.run(
        (await state.finishRun(
          c.id,
          'manual',
          scenario === 'resumed' ? 'succeeded' : 'cancelled',
        ))!,
      )
    }
    await vi.advanceTimersByTimeAsync(300)
    open.wake.run(done)
    await vi.advanceTimersByTimeAsync(300)
    expect(startStudioRun).toHaveBeenCalledTimes(scenario === 'resumed' ? 2 : 1)
    expect(notify).toHaveBeenCalledTimes(scenario === 'resumed' ? 0 : 1)
    if (scenario !== 'resumed') expect(notify).toHaveBeenCalledWith(c, 1)
  },
)

it('consumes only the specified turn when a parent reads a later result', async () => {
  const { service, open, c, state, startStudioRun } = await fixture()
  const first = await service.submit(c, { task: '甲', wait: false })
  open.wake.run((await state.finishRun(first.sessionId, first.activeTurnId!, 'succeeded'))!)
  const next = await service.submit(c, {
    sessionId: first.sessionId,
    message: '追问',
    wait: false,
  })
  open.wake.run((await state.finishRun(first.sessionId, next.activeTurnId!, 'succeeded'))!)
  await service.read(c, first.sessionId)
  open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledTimes(3)
  expect(startStudioRun.mock.calls[2][0].context).toBeDefined()
  expect(startStudioRun.mock.calls[2][0].delegationLinks).toEqual([first.sessionId])
  expect(startStudioRun.mock.calls[2][0].text).toContain(first.activeTurnId!)
  expect(startStudioRun.mock.calls[2][0].text).not.toContain('studio_delegate_read')
  const rows = await open.records.trackBatch({
    parent: c.id,
    members: [first, next].map((receipt) => ({
      child: first.sessionId,
      turn: receipt.activeTurnId!,
      origin: 'local',
      kind: 'delegated',
    })),
  })
  expect(rows.existing.map((row) => row.outcome)).toEqual(['delivered', 'read'])
  open.dispose()
})

it('carries history into a wake and polls a paused queue slowly', async () => {
  const { service, open, c, state, inspect, startStudioRun } = await fixture()
  const child = await service.submit(c, { task: '甲', wait: false })
  open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
  open.wake.run((await state.finishRun(child.sessionId, child.activeTurnId!, 'succeeded'))!)
  const continuity = { recentMessages: [{ role: 'user' as const, text: '早先' }], tasks: [] }
  const view = { ...(await open.inspect(c.id, c.path))!, continuity }
  inspect.mockClear()
  inspect.mockResolvedValue({ ...view, busy: true })
  await vi.advanceTimersByTimeAsync(20_000)
  expect(inspect.mock.calls.length).toBeLessThanOrEqual(5)
  expect(startStudioRun).toHaveBeenCalledOnce()
  inspect.mockResolvedValue(view)
  await vi.advanceTimersByTimeAsync(6_000)
  expect(startStudioRun).toHaveBeenCalledTimes(2)
  expect(startStudioRun.mock.calls[1][0].context.continuity).toEqual(continuity)
})

it('rebuilds a mixed wake if the local module is disabled while issuing access', async () => {
  const { open, c, state, startStudioRun, notify } = await fixture()
  await state.beginRun({
    conversationId: 'agent-4-local',
    runId: 'local-turn',
    workspaceKey: c.path,
  })
  await open.wake.track(c, 'agent-4-local', 'local-turn', 'local')
  await open.wake.track(c, 'remote', 'remote-turn', 'codexhost', (update) => {
    update('completed')
    return () => {}
  })
  open.wake.status('agent-4-local', 'local-turn', 'completed')
  open['options'].issueAccess = vi.fn().mockImplementationOnce(async () => {
    open.disableLocal()
  })
  open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
  await vi.advanceTimersByTimeAsync(1000)
  expect(startStudioRun).toHaveBeenCalledOnce()
  expect(startStudioRun.mock.calls[0][0].text).toContain('codexhost_delegate_read remote')
  expect(startStudioRun.mock.calls[0][0].text).not.toContain('agent-4-local')
  expect(notify).not.toHaveBeenCalled()
  open.dispose()
})

it('permanently cancels local watches, timers and waits while preserving remote delivery in v2', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-disabled-'))
  try {
    const file = join(dir, 'records.json')
    const { c, state, open, service, startStudioRun } = await fixture(file)
    const first = await service.submit(c, { task: '检查', wait: false })
    const second = await service.submit(c, { task: '等待', wait: false })
    const subscribed = vi.spyOn(open, 'subscribe')
    const waiting = service.wait(c, [second.sessionId], {})
    await vi.waitFor(() => expect(subscribed).toHaveBeenCalled())
    open.wake.run((await state.finishRun(first.sessionId, first.activeTurnId!, 'succeeded'))!)
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    open.disableLocal()
    expect(await waiting).toMatchObject([{ actionHint: expect.stringContaining('取消') }])
    open.wake.run((await state.finishRun(second.sessionId, second.activeTurnId!, 'succeeded'))!)
    await vi.advanceTimersByTimeAsync(6000)
    expect(startStudioRun).toHaveBeenCalledTimes(2)
    await open.records.flush()
    await new DelegationRecords(file).load()
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
      version: 2,
      wakes: [{ outcome: 'disabled' }, { outcome: 'disabled' }],
    })
    await open.wake.track(c, 'remote', 'task', 'codexhost', (update) => {
      update('completed')
      return () => {}
    })
    open.disableLocal()
    await vi.advanceTimersByTimeAsync(500)
    await vi.waitFor(() => expect(startStudioRun).toHaveBeenCalledTimes(3))
    await open.records.flush()
    open.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('isolates parents, origins and obsolete callbacks after disabling and re-registering', async () => {
  const { open, state, c, startStudioRun } = await fixture()
  const peer = { ...c, id: 'agent-3-peer' }
  const child = 'agent-2-child',
    turn = 'turn'
  await state.beginRun({ conversationId: peer.id, runId: peer.runId, workspaceKey: c.path })
  await state.beginRun({ conversationId: child, runId: turn, workspaceKey: c.path })
  await open.wake.track(c, child, turn, 'local')
  await open.wake.track(peer, child, turn, 'local')
  let stale!: () => void
  await open.wake.track(c, child, turn, 'codexhost', (update) => {
    stale = () => update('completed')
    return vi.fn()
  })
  open.wake.disable('codexhost')
  await open.wake.track(c, child, turn, 'codexhost')
  stale()
  open.wake.run((await state.finishRun(child, turn, 'succeeded'))!)
  open.wake.read(c.id, child, turn, 'completed')
  for (const caller of [c, peer])
    open.wake.run((await state.finishRun(caller.id, caller.runId, 'succeeded'))!)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledOnce()
  expect(startStudioRun.mock.calls[0][0].conversationId).toBe(peer.id)
  const { existing } = await open.records.trackBatch({
    parent: c.id,
    members: [{ child, turn, origin: 'codexhost', kind: 'delegated' }],
  })
  expect(existing).toMatchObject([{ generation: 2, outcome: 'pending' }])
  open.dispose()
})
it('does not launch after losing the conditional claim to a terminal read', async () => {
  const { open, state, c, startStudioRun, service } = await fixture()
  const { sessionId, activeTurnId } = await service.submit(c, { task: 'check', wait: false })
  open.wake.run((await state.finishRun(sessionId, activeTurnId!, 'succeeded'))!)
  await open.records.consume({
    parent: c.id,
    child: sessionId,
    turn: activeTurnId!,
    origin: 'local',
  })
  open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledOnce()
  open.dispose()
})
it('keeps claimed records lost and disabled rows inactive after restart until explicit registration', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-wake-restart-'))
  try {
    const file = join(dir, 'session-delegation.json')
    const { c, open } = await fixture(file)
    const members = ['claimed', 'disabled', 'pending'].map((turn) => ({
      child: 'agent-2-child',
      turn,
      origin: 'local' as const,
      kind: 'delegated' as const,
    }))
    const { added } = await open.records.trackBatch({ parent: c.id, members })
    await open.records.transition([added[0].id], ['pending'], 'claimed')
    await open.records.transition([added[1].id], ['pending'], 'disabled')
    open.dispose()
    const restored = await fixture(file)
    await restored.open.records.load()
    for (const { child, turn } of members) restored.open.wake.status(child, turn, 'completed')
    restored.open.wake.run((await restored.state.finishRun(c.id, c.runId, 'succeeded'))!)
    await vi.advanceTimersByTimeAsync(1000)
    expect(restored.startStudioRun).not.toHaveBeenCalled()
    restored.open.wake.read(c.id, members[2].child, 'pending', 'completed')
    await restored.open.records.flush()
    expect(JSON.parse(await readFile(file, 'utf8')).wakes).toMatchObject([
      { outcome: 'lost' },
      { outcome: 'disabled' },
      { outcome: 'read' },
    ])
    const { reactivated } = await restored.open.records.trackBatch({ parent: c.id, members })
    expect(reactivated).toMatchObject([{ turn: 'disabled', generation: 2 }])
    restored.open.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it('shares the outcome of an in-flight registration with duplicate callers', async () => {
  const { open, c } = await fixture()
  vi.spyOn(open.records, 'trackBatch').mockRejectedValueOnce(Error('write failed'))
  const register = () => open.wake.track(c, 'remote', 'turn', 'codexhost')
  const result = await Promise.allSettled([register(), register()])
  expect(result.map((r) => r.status)).toEqual(['rejected', 'rejected'])
  expect(open.records.trackBatch).toHaveBeenCalledOnce()
  open.dispose()
})

it('reports stale when the user takes over during registration and never follows the new turn', async () => {
  const { open, c, service, state, startStudioRun } = await fixture()
  const register = open.records.trackBatch.bind(open.records)
  vi.spyOn(open.records, 'trackBatch').mockImplementationOnce(async (input) => {
    const result = await register(input)
    const { child, turn } = input.members[0]
    open.wake.run((await state.finishRun(child, turn, 'succeeded'))!)
    await state.beginRun({ conversationId: child, workspaceKey: c.path, runId: 'manual' })
    open.wake.takeover(child)
    return result
  })
  const result = await service.submit(c, { task: 'task', wait: false })
  expect(result).toMatchObject({ watchError: 'stale', status: 'unknown' })
  open.wake.run((await state.finishRun(result.sessionId, 'manual', 'succeeded'))!)
  open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledOnce()
  open.dispose()
})

it('merges distinct unread turns without telling the parent to read the latest reply twice', async () => {
  const { open, c, service, state, startStudioRun } = await fixture()
  const first = await service.submit(c, { task: 'task', wait: false })
  const child = first.sessionId
  const done = (await state.finishRun(child, first.activeTurnId!, 'failed'))!
  open.wake.run(done)
  const second = await service.submit(c, { sessionId: child, message: 'again', wait: false })
  const later = (await state.finishRun(child, second.activeTurnId!, 'succeeded'))!
  open.wake.run(later)
  open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
  await vi.advanceTimersByTimeAsync(500)
  const wake = startStudioRun.mock.calls[2][0]
  expect(wake.delegationLinks).toEqual([child])
  expect(wake.text.match(/studio_delegate_read/g)).toHaveLength(1)
  expect(wake.text).toContain('failed')
  expect(wake.text).toContain(child + ' completed')
  open.wake.run(done)
  open.wake.run(later)
  open.wake.run((await state.finishRun(c.id, state.latestRunId(c.id)!, 'succeeded'))!)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledTimes(3)
  open.dispose()
})

it('consumes a terminal read that arrived before the registration write', async () => {
  const { open, c, state, startStudioRun } = await fixture()
  const child = 'agent-2-child'
  await state.beginRun({ conversationId: child, workspaceKey: c.path, runId: 'turn' })
  const register = open.records.trackBatch.bind(open.records)
  vi.spyOn(open.records, 'trackBatch').mockImplementationOnce(async (input) => {
    open.wake.run((await state.finishRun(child, 'turn', 'succeeded'))!)
    open.wake.read(c.id, child, 'turn', 'completed')
    return register(input)
  })
  await open.wake.track(c, child, 'turn', 'local')
  open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).not.toHaveBeenCalled()
  const result = await register({
    parent: c.id,
    members: [{ origin: 'local', child, turn: 'turn', kind: 'delegated' }],
  })
  expect(result.existing).toMatchObject([{ outcome: 'read' }])
  open.dispose()
})
