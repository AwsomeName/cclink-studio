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
  expect(wake.text).toContain(a.sessionId + ' · 轮次 ' + a.activeTurnId + ' · completed')
  expect(wake.text).toContain(b.sessionId + ' · 轮次 ' + b.activeTurnId + ' · failed')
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
    expect(startStudioRun.mock.calls[1][0].text).toContain(
      sessionId + ' · 轮次 ' + activeTurnId + ' · completed',
    )
  },
)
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
      expect(startStudioRun.mock.calls[1][0].text).toContain(
        sessionId + ' · 轮次 ' + activeTurnId + ' · interrupted',
      )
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
    if (scenario !== 'resumed') expect(notify).toHaveBeenCalledWith(c, 1, 'stopped')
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
  expect(wake.text).toContain(child + ' · 轮次 ' + second.activeTurnId + ' · completed')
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

async function watching(count = 3) {
  const f = await fixture()
  const { open, state, c, service } = f
  const ids = Array.from({ length: count }, (_, i) => 'agent-2-member' + i)
  for (const conversationId of ids)
    await state.beginRun({ conversationId, workspaceKey: c.path, runId: 'turn' })
  const group = (sessionIds = ids) => service.watch(c, { sessionIds })
  const idle = async (parent = c.id) =>
    open.wake.run((await state.finishRun(parent, state.latestRunId(parent)!, 'succeeded'))!)
  const done = async (i: number, status: 'succeeded' | 'failed' | 'cancelled' = 'succeeded') =>
    open.wake.run((await state.finishRun(ids[i], 'turn', status))!)
  return { ...f, ids, group, done, idle }
}

it.each(['succeeded', 'failed'] as const)(
  'delivers three simultaneous terminals ending in %s once for one advance',
  async (last) => {
    const { open, group, idle, done, startStudioRun, ids, c } = await watching()
    const reserve = vi.spyOn(open.wake['guard'], 'reserve')
    await group()
    await idle()
    await Promise.all([done(0), done(1), done(2, last)])
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(reserve).toHaveBeenCalledExactlyOnceWith(c.id, 'wake', 'ok')
    const wake = startStudioRun.mock.calls[0][0]
    expect(wake.delegationLinks).toEqual(ids)
    expect(wake.text).not.toMatch(/提前|结果/)
    for (const id of ids)
      expect(wake.text).toContain('studio_delegate_read ' + id + ' · 轮次 turn · ')
    open.dispose()
  },
)

it.each([false, true])(
  'sends at most one early failure, then all unread results (read=%s)',
  async (read) => {
    const { open, group, idle, done, startStudioRun, ids, c, state, service } = await watching()
    await group()
    await idle()
    await done(0, 'failed')
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(startStudioRun.mock.calls[0][0].text).toContain('提前提醒')
    expect(startStudioRun.mock.calls[0][0].text).toContain(ids[0])
    if (read) await service.read({ ...c, runId: state.latestRunId(c.id)! }, ids[0])
    await idle()
    await done(1, 'failed')
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledOnce()
    await done(2)
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledTimes(2)
    const final = startStudioRun.mock.calls[1][0]
    expect(final.delegationLinks).toEqual(read ? ids.slice(1) : ids)
    expect(final.text).not.toContain('提前')
    expect(final.text.includes(ids[0] + ' · 轮次 turn · failed')).toBe(!read)
    open.dispose()
  },
)

function permissions(open: Awaited<ReturnType<typeof fixture>>['open'], conversationId: string) {
  const pending = new Map<string, import('../mcp/permission').PendingPermission>()
  let send!: (e: import('../mcp/permission').PermissionEvent) => void
  open.connectPermissions({
    subscribePending: (listener) => {
      send = listener
      return vi.fn()
    },
    pendingFor: (id, turn) =>
      id === conversationId && turn === 'turn' ? [...pending.values()] : [],
  })
  return {
    add(id: string) {
      const request = { id, conversationId, runId: 'turn', since: Date.now(), question: false }
      pending.set(id, request)
      send({ type: 'opened', request })
    },
    close(id: string) {
      const request = pending.get(id)!
      pending.delete(id)
      send({ type: 'closed', request, outcome: 'approved' })
    },
  }
}

it.each(['existing', 'new', 'replaced', 'reactivated', 'parallel'])(
  'uses the exact original approval clock for %s requests and preserves pending members',
  async (scenario) => {
    const { open, c, ids, group, service, idle, done, startStudioRun } = await watching(1)
    const p = permissions(open, ids[0])
    if (scenario === 'existing') p.add('sensitive')
    await vi.advanceTimersByTimeAsync(1000)
    await group()
    if (scenario !== 'existing') p.add('sensitive')
    if (scenario === 'parallel') p.add('second')
    if (scenario === 'reactivated' || scenario === 'replaced') {
      await vi.advanceTimersByTimeAsync(25000)
      if (scenario === 'reactivated') await service.watch(c, { sessionIds: ids, unwatch: true })
      p.close('sensitive')
      p.add('second')
      if (scenario === 'reactivated') await group()
    }
    await idle()
    await vi.advanceTimersByTimeAsync(scenario === 'existing' ? 28000 : 29000)
    if (scenario === 'parallel') p.close('sensitive')
    expect(startStudioRun).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(startStudioRun).toHaveBeenCalledOnce()
    const text = startStudioRun.mock.calls[0][0].text
    expect(text).toContain('请用户前往子会话处理')
    expect(text).not.toMatch(/sensitive|second|delegate_read/)
    const { existing } = await open.records.trackBatch({
      parent: c.id,
      group: crypto.randomUUID(),
      members: [{ origin: 'local', child: ids[0], turn: 'turn', kind: 'observed' }],
    })
    expect(existing).toMatchObject([
      { outcome: 'pending', generation: scenario === 'reactivated' ? 2 : 1 },
    ])
    await idle()
    await done(0)
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledTimes(2)
    open.dispose()
  },
)

it.each(['default', 'each', 'disabled', 'unwatched'])(
  'does not wake for pending approvals on %s watches',
  async (mode) => {
    const { open, c, ids, group, service, idle, startStudioRun } = await watching(1)
    const p = permissions(open, ids[0])
    if (mode === 'default') await open.wake.track(c, ids[0], 'turn', 'local')
    else if (mode === 'each') await service.watch(c, { sessionIds: ids, mode: 'each' })
    else await group()
    p.add('first')
    if (mode === 'disabled') open.disableLocal()
    if (mode === 'unwatched') await service.watch(c, { sessionIds: ids, unwatch: true })
    await idle()
    await vi.advanceTimersByTimeAsync(31000)
    expect(startStudioRun).not.toHaveBeenCalled()
    open.dispose()
  },
)

it.each(['unwatch', 'takeover'])(
  'recomputes a barrier immediately when %s removes its last running delegated member',
  async (mode) => {
    const { open, c, ids, group, done, idle, startStudioRun } = await watching(2)
    await open.wake.track(c, ids[1], 'turn', 'local')
    await group()
    await idle()
    await done(0)
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).not.toHaveBeenCalled()
    if (mode === 'takeover') open.wake.takeover(ids[1])
    else await open.wake.unwatch(c, [ids[1]])
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(startStudioRun.mock.calls[0][0].delegationLinks).toEqual([ids[0]])
    open.dispose()
  },
)

it('keeps observed turns across takeover and isolates two parents while one cancels a busy result', async () => {
  const { open, c, ids, group, done, service, idle, state, startStudioRun } = await watching(2)
  const peer = { ...c, id: 'agent-3-observer' }
  await state.beginRun({ conversationId: peer.id, runId: peer.runId, workspaceKey: c.path })
  await group()
  await service.watch(peer, { sessionIds: ids, mode: 'each' })
  open.wake.takeover(ids[0])
  await done(0)
  await done(1)
  await service.watch(c, { sessionIds: [ids[1]], unwatch: true })
  await idle()
  await idle(peer.id)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledTimes(2)
  for (const [input] of startStudioRun.mock.calls)
    expect(input.delegationLinks).toEqual(input.conversationId === peer.id ? ids : [ids[0]])
  open.dispose()
})

it.each(['budget', 'burst', 'circuit'])(
  'notifies once per chain for %s and resets only on a local user message',
  async (reason) => {
    const limit = reason === 'budget' ? 12 : reason === 'burst' ? 4 : 1
    const { open, c, ids, done, idle, startStudioRun, notify } = await watching(limit + 3)
    await idle()
    for (const [i, id] of ids.entries()) {
      await open.wake.track(c, id, 'turn', 'local')
      if (reason === 'budget') await vi.advanceTimersByTimeAsync(120000)
      if (i === limit + 1) open.wake.takeover(c.id, 'codexhost')
      if (i === limit + 2) open.wake.takeover(c.id)
      open.wake.status(id, 'turn', 'waiting_approval')
      await vi.advanceTimersByTimeAsync(500)
      expect(startStudioRun).toHaveBeenCalledTimes(Math.min(i, limit))
      await done(i, reason === 'circuit' && i <= limit ? 'failed' : 'succeeded')
      await vi.advanceTimersByTimeAsync(500)
      if (i === limit || i === limit + 1) {
        expect(notify).toHaveBeenLastCalledWith(c, 1, reason)
        expect(startStudioRun).toHaveBeenCalledTimes(limit)
      } else await idle()
    }
    expect(startStudioRun).toHaveBeenCalledTimes(limit + 1)
    expect(notify).toHaveBeenCalledTimes(1)
    open.dispose()
  },
)

it('combines each, final and early into one advance and clears a prior failure on success', async () => {
  const { open, ids, group, c, service, done, idle, startStudioRun, notify } = await watching(6)
  await service.watch(c, { sessionIds: [ids[0], ids[1], ids[5]], mode: 'each' })
  await group([ids[2]])
  await group([ids[3], ids[4]])
  await idle()
  await done(0, 'failed')
  await vi.advanceTimersByTimeAsync(500)
  await done(1, 'failed')
  await done(2)
  await done(3, 'failed')
  await idle()
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun.mock.calls[1][0].delegationLinks).toEqual(ids.slice(1, 4))
  await idle()
  await done(4, 'failed')
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun.mock.calls[2][0].delegationLinks).toEqual(ids.slice(3, 5))
  expect(notify).not.toHaveBeenCalled()
  await idle()
  await done(5, 'failed')
  await vi.advanceTimersByTimeAsync(500)
  expect(notify).toHaveBeenCalledWith(c, 1, 'circuit')
  open.dispose()
})

it.each(['early', 'final'])(
  'releases the reservation and retries an unprepared %s launch',
  async (mode) => {
    const { open, group, idle, done, startStudioRun, notify } = await watching(2)
    await group()
    await idle()
    startStudioRun.mockRejectedValueOnce(Error('busy'))
    await done(0, 'failed')
    if (mode === 'final') await done(1, 'failed')
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(5500)
    expect(startStudioRun).toHaveBeenCalledTimes(2)
    expect(startStudioRun.mock.calls[1][0].text).toBe(startStudioRun.mock.calls[0][0].text)
    expect(notify).not.toHaveBeenCalled()
    open.dispose()
  },
)

it('keeps a prepared but ambiguous claim, consumes its reservation and never replays', async () => {
  const { open, ids, c, group, idle, done, startStudioRun, notify } = await watching(2)
  await group([ids[0]])
  await group([ids[1]])
  await idle()
  startStudioRun.mockImplementationOnce(async ({ context }) => {
    await context.onRunPrepared({ runId: 'unknown' })
    throw Error('no receipt')
  })
  await done(0, 'failed')
  await vi.advanceTimersByTimeAsync(10000)
  const { existing } = await open.records.trackBatch({
    parent: c.id,
    group: crypto.randomUUID(),
    members: [{ origin: 'local', child: ids[0], turn: 'turn', kind: 'observed' }],
  })
  expect(existing[0].outcome).toBe('claimed')
  await done(1, 'failed')
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledOnce()
  expect(notify).toHaveBeenCalledWith(c, 1, 'circuit')
  open.dispose()
})

it('serializes delivery and rebuilds a claim when more members finish during access issuance', async () => {
  const { open, ids, c, service, idle, done, startStudioRun } = await watching(2)
  await service.watch(c, { sessionIds: ids, mode: 'each' })
  await idle()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const access = vi.fn().mockImplementationOnce(() => gate)
  open['options'].issueAccess = access
  await done(0)
  await vi.advanceTimersByTimeAsync(500)
  await done(1)
  await vi.advanceTimersByTimeAsync(500)
  expect(access).toHaveBeenCalledOnce()
  expect(startStudioRun).not.toHaveBeenCalled()
  release()
  await vi.advanceTimersByTimeAsync(1000)
  expect(startStudioRun).toHaveBeenCalledOnce()
  expect(startStudioRun.mock.calls[0][0].delegationLinks).toEqual(ids)
  open.dispose()
})

it('does not roll back a winning claim for a late read or cancellation', async () => {
  const { open, ids, c, group, idle, done, startStudioRun } = await watching(1)
  await group()
  await idle()
  open['options'].issueAccess = vi.fn().mockImplementationOnce(async () => {
    open.wake.read(c.id, ids[0], 'turn', 'completed')
    await open.wake.unwatch(c, ids)
  })
  await done(0)
  await vi.advanceTimersByTimeAsync(1000)
  await idle()
  await vi.advanceTimersByTimeAsync(1000)
  expect(startStudioRun).toHaveBeenCalledOnce()
  const rows = await open.records.trackBatch({
    parent: c.id,
    members: [{ child: ids[0], turn: 'turn', kind: 'observed', origin: 'local' }],
  })
  expect(rows.existing[0].outcome).toBe('delivered')
  open.dispose()
})

it('caps wake text at twenty items, retaining all links and omitting replies', async () => {
  const { open, ids, c, service, idle, done, startStudioRun } = await watching(22)
  for (const sessionIds of [ids.slice(0, 12), ids.slice(12)])
    await service.watch(c, { sessionIds, mode: 'each' })
  for (const i of ids.keys()) await done(i)
  await idle()
  await vi.advanceTimersByTimeAsync(500)
  const wake = startStudioRun.mock.calls[0][0]
  expect(wake.delegationLinks).toEqual(ids)
  expect(wake.text.match(/studio_delegate_read/g)).toHaveLength(20)
  expect(wake.text).toContain('另有 2 个，请用 list 查看')
  expect(wake.text).not.toContain('结果')
  open.dispose()
})

it('treats returned terminal snapshots as reads, even when repeating a partially finished group', async () => {
  const { open, ids, group, idle, done, startStudioRun } = await watching(2)
  const initial = await group()
  await done(0)
  const repeated = await group()
  expect(repeated).toMatchObject({ registered: 1, group: 'group' in initial && initial.group })
  expect(repeated.sessions[0]).toMatchObject({
    sessionId: ids[0],
    status: 'completed',
    reply: '结果',
  })
  await done(1)
  expect(await group()).toMatchObject({ registered: 0 })
  await idle()
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).not.toHaveBeenCalled()
  open.dispose()
})

it('rolls back a stale group promotion without losing a default watch or following a new turn', async () => {
  const { open, c, ids, group, state, idle, done, startStudioRun, service } = await watching(2)
  await open.wake.track(c, ids[0], 'turn', 'local')
  const track = open.records.trackBatch.bind(open.records)
  vi.spyOn(open.records, 'trackBatch').mockImplementationOnce(async (input) => {
    const result = await track(input)
    await done(1)
    await state.beginRun({ conversationId: ids[1], workspaceKey: c.path, runId: 'next' })
    return result
  })
  await expect(group()).rejects.toMatchObject({ reason: 'stale' })
  expect(await service.watch(c, { sessionIds: [ids[0]], mode: 'each' })).toMatchObject({
    registered: 1,
  })
  await done(0)
  await idle(ids[1])
  await idle()
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledOnce()
  expect(startStudioRun.mock.calls[0][0].delegationLinks).toEqual([ids[0]])
  open.dispose()
})

it('drops an approval that closes while access is issued and can still send a later reminder', async () => {
  const { open, ids, group, idle, done, startStudioRun } = await watching(2)
  const p = permissions(open, ids[0])
  await group()
  await idle()
  open['options'].issueAccess = vi.fn().mockImplementationOnce(async () => p.close('one'))
  p.add('one')
  await vi.advanceTimersByTimeAsync(31000)
  expect(startStudioRun).not.toHaveBeenCalled()
  await done(1, 'failed')
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledOnce()
  expect(startStudioRun.mock.calls[0][0].text).toContain('提前提醒')
  open.dispose()
})

it('uses up an ambiguous early reminder without claiming or losing its final batch', async () => {
  const { open, ids, group, done, idle, startStudioRun } = await watching()
  await group()
  await idle()
  startStudioRun.mockImplementationOnce(async ({ context }) => {
    await context.onRunPrepared({ runId: 'uncertain' })
    throw Error('no receipt')
  })
  await done(0, 'failed')
  await vi.advanceTimersByTimeAsync(500)
  await done(1, 'failed')
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledOnce()
  await done(2)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledTimes(2)
  expect(startStudioRun.mock.calls[1][0].delegationLinks).toEqual(ids)
  open.dispose()
})

it('refreshes a terminal snapshot while a slower sibling is being inspected', async () => {
  const { open, inspect, group, ids, idle, done, startStudioRun } = await watching(2)
  const original = inspect.getMockImplementation()!
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  inspect.mockImplementation(async (id, path) => {
    if (id === ids[1]) await pending
    const view = await original(id, path)
    return { ...view!, reply: view?.busy ? 'partial' : 'complete' }
  })
  const result = group()
  await vi.advanceTimersByTimeAsync(1)
  await done(0)
  release()
  expect(await result).toMatchObject({
    registered: 1,
    sessions: [{ status: 'completed', reply: 'complete' }, { status: 'running' }],
  })
  await idle()
  await done(1)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledOnce()
  expect(startStudioRun.mock.calls[0][0].delegationLinks).toEqual([ids[1]])
  open.dispose()
})

it('rejects a watch when the initiating turn ends during the registration write', async () => {
  const { open, group, idle, done, startStudioRun } = await watching(1)
  const track = open.records.trackBatch.bind(open.records)
  vi.spyOn(open.records, 'trackBatch').mockImplementationOnce(async (input) => {
    const result = await track(input)
    await idle()
    return result
  })
  await expect(group()).rejects.toMatchObject({ reason: 'source' })
  await done(0)
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).not.toHaveBeenCalled()
  open.dispose()
})

it('merges members finishing during registration into one final delivery', async () => {
  const { open, ids, group, idle, done, startStudioRun } = await watching()
  const track = open.records.trackBatch.bind(open.records)
  vi.spyOn(open.records, 'trackBatch').mockImplementationOnce(async (input) => {
    const result = await track(input)
    await Promise.all([done(0, 'failed'), done(1), done(2)])
    return result
  })
  await group()
  await idle()
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledOnce()
  expect(startStudioRun.mock.calls[0][0].delegationLinks).toEqual(ids)
  expect(startStudioRun.mock.calls[0][0].text).not.toContain('提前')
  open.dispose()
})

it('checks the runtime barrier even before the last terminal event is forwarded', async () => {
  const { open, state, ids, group, idle, done, startStudioRun } = await watching(2)
  await group()
  await idle()
  open['options'].issueAccess = async () => {
    await state.finishRun(ids[1], 'turn', 'succeeded')
    return undefined
  }
  await done(0, 'failed')
  await vi.advanceTimersByTimeAsync(1000)
  expect(startStudioRun).toHaveBeenCalledOnce()
  expect(startStudioRun.mock.calls[0][0].delegationLinks).toEqual(ids)
  open.wake.run(state.getRun(ids[1], 'turn')!)
  await idle()
  await vi.advanceTimersByTimeAsync(1000)
  expect(startStudioRun).toHaveBeenCalledOnce()
  open.dispose()
})

it.each(['approval', 'disable', 'complete', 'unchanged'])(
  'revalidates an approval wake at preparation after beginRun (%s)',
  async (change) => {
    const { open, c, ids, state, group, idle, done, startStudioRun } = await watching(1)
    const p = permissions(open, ids[0])
    await group()
    await idle()
    let accepted = false
    startStudioRun.mockImplementationOnce(async ({ context }) => {
      const runId = context.runId ?? 'preparing'
      await state.beginRun({ conversationId: c.id, runId, workspaceKey: c.path })
      if (change === 'approval') p.close('approval')
      if (change === 'disable') open.disableLocal()
      if (change === 'complete') await done(0)
      try {
        await context.onRunPrepared({ runId })
        accepted = true
        return { runId }
      } finally {
        open.wake.run((await state.finishRun(c.id, runId, accepted ? 'succeeded' : 'failed'))!)
      }
    })
    p.add('approval')
    await vi.advanceTimersByTimeAsync(31000)
    expect(accepted).toBe(change === 'unchanged')
    if (change !== 'complete') await done(0)
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledTimes(change === 'disable' ? 1 : 2)
    if (change !== 'disable') expect(startStudioRun.mock.calls[1][0].text).toContain('completed')
    open.dispose()
  },
)

it.each(['early', 'final', 'after-begin', 'claim'])(
  'bounds repeated pre-launch failures and preserves unread results (%s)',
  async (mode) => {
    const { open, c, group, idle, done, ids, state, startStudioRun, notify } = await watching(2)
    await group()
    await idle()
    const original = startStudioRun.getMockImplementation()!
    const transition = open.records.transition.bind(open.records)
    const claim = vi.spyOn(open.records, 'transition')
    if (mode === 'claim') {
      claim.mockImplementation((...args) =>
        args[2] === 'claimed' ? Promise.reject(Error('disk full')) : transition(...args),
      )
    }
    startStudioRun.mockImplementation(async ({ context }) => {
      if (mode === 'after-begin') {
        const runId = context.runId ?? 'attempt-' + startStudioRun.mock.calls.length
        await state.beginRun({ conversationId: c.id, runId, workspaceKey: c.path })
        open.wake.run((await state.finishRun(c.id, runId, 'failed'))!)
      }
      throw Error('cannot prepare')
    })
    await done(0, 'failed')
    if (mode !== 'early') await done(1, 'failed')
    await vi.advanceTimersByTimeAsync(26000)
    expect(startStudioRun).toHaveBeenCalledTimes(mode === 'claim' ? 0 : 3)
    if (mode === 'claim')
      expect(claim.mock.calls.filter((args) => args[2] === 'claimed')).toHaveLength(3)
    expect(notify).toHaveBeenCalledExactlyOnceWith(c, mode === 'early' ? 1 : 2, 'unavailable')
    expect(vi.getTimerCount()).toBe(0)
    const { existing } = await open.records.trackBatch({
      parent: c.id,
      group: crypto.randomUUID(),
      members: ids.map((child) => ({ child, turn: 'turn', origin: 'local', kind: 'observed' })),
    })
    expect(existing.map((w) => w.outcome)).toEqual(
      Array(2).fill(mode === 'early' ? 'pending' : 'notified'),
    )
    if (mode === 'early') {
      startStudioRun.mockImplementation(original)
      await done(1, 'failed')
      await vi.advanceTimersByTimeAsync(500)
      expect(startStudioRun.mock.calls[3][0].delegationLinks).toEqual(ids)
      expect(notify).toHaveBeenCalledOnce()
    }
    open.dispose()
  },
)

it('waits for a renderer queue that became busy during access issuance', async () => {
  const { open, inspect, group, idle, done, startStudioRun, c } = await watching(1)
  await group()
  await idle()
  const view = (await open.inspect(c.id, c.path))!
  open['options'].issueAccess = vi.fn().mockImplementationOnce(() => {
    inspect.mockResolvedValue({ ...view, busy: true })
  })
  await done(0)
  await vi.advanceTimersByTimeAsync(21000)
  expect(startStudioRun).not.toHaveBeenCalled()
  inspect.mockResolvedValue(view)
  await vi.advanceTimersByTimeAsync(6000)
  expect(startStudioRun).toHaveBeenCalledOnce()
  open.dispose()
})

it.each(['takeover', 'unwatch', 'read'])('clears the delivery timer on %s', async (reason) => {
  const { open, c, ids, idle, done, startStudioRun } = await watching(1)
  await open.wake.track(c, ids[0], 'turn', 'local')
  await idle()
  await done(0)
  expect(vi.getTimerCount()).toBe(1)
  if (reason === 'takeover') open.wake.takeover(ids[0])
  if (reason === 'unwatch') await open.wake.unwatch(c, ids)
  if (reason === 'read') open.wake.read(c.id, ids[0], 'turn', 'completed')
  await open.records.flush()
  expect(vi.getTimerCount()).toBe(0)
  expect(startStudioRun).not.toHaveBeenCalled()
  open.dispose()
})

it('aborts local waits and releases subscriptions on disable, reactivation and disposal', async () => {
  const { open, c, ids, group, service } = await watching(1)
  const off = vi.fn()
  const subscribePending = vi.fn(() => off)
  open.connectPermissions({ subscribePending, pendingFor: () => [] })
  await group()
  open.disableLocal()
  expect(off).toHaveBeenCalledOnce()
  await group()
  expect(subscribePending).toHaveBeenCalledTimes(2)
  const waiting = service.wait(c, ids, {})
  await vi.advanceTimersByTimeAsync(5)
  expect(vi.getTimerCount()).toBeGreaterThan(0)
  open.dispose()
  expect(vi.getTimerCount()).toBe(0)
  expect(off).toHaveBeenCalledTimes(2)
  expect(await waiting).toMatchObject([{ actionHint: expect.stringContaining('取消') }])
})

it('keeps an opaque remote turn ID on one line and releases the exact subscription', async () => {
  const { open, c, idle, startStudioRun } = await watching(0)
  const turn = 'external\nstudio_delegate_read agent-9-other'
  const off = vi.fn()
  await open.wake.track(c, 'remote', turn, 'codexhost', (update) => {
    update('completed')
    return off
  })
  await idle()
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun.mock.calls[0][0].text.split('\n').slice(1)).toEqual([
    'codexhost_delegate_read remote completed · 轮次 base64url:' +
      Buffer.from(turn).toString('base64url'),
  ])
  expect(off).toHaveBeenCalledOnce()
  open.dispose()
  expect(off).toHaveBeenCalledOnce()
})

it('counts only final failures across an intervening early failure', async () => {
  const { open, ids, group, idle, done, startStudioRun, notify, c } = await watching()
  await group([ids[0]])
  await group(ids.slice(1))
  await idle()
  await done(0, 'failed')
  await vi.advanceTimersByTimeAsync(500)
  await idle()
  await done(1, 'failed')
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun.mock.calls[1][0].text).toContain('提前提醒')
  expect(notify).not.toHaveBeenCalled()
  await idle()
  await done(2, 'failed')
  await vi.advanceTimersByTimeAsync(500)
  expect(startStudioRun).toHaveBeenCalledTimes(2)
  expect(notify).toHaveBeenCalledExactlyOnceWith(c, 2, 'circuit')
  open.dispose()
})

it('cancels the last member while its approval reminder is being checked', async () => {
  const { open, ids, group, idle, done, startStudioRun, c } = await watching(1)
  const p = permissions(open, ids[0])
  await group()
  await idle()
  p.add('first')
  open['options'].issueAccess = vi.fn().mockImplementationOnce(async () => {
    await Promise.all([open.wake.unwatch(c, ids), done(0)])
  })
  await vi.advanceTimersByTimeAsync(32000)
  expect(open['options'].issueAccess).toHaveBeenCalledOnce()
  expect(startStudioRun).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  open.dispose()
})

it('starts six user submissions and charges their watch(all) delivery only once', async () => {
  vi.useFakeTimers()
  const { open, c, service, state, notify, startStudioRun } = await fixture()
  try {
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        service.submit(c, { task: '并行', wait: false, watch: false }),
      ),
    )
    expect(results.every((r) => r.status === 'running')).toBe(true)
    const ids = results.map((r) => r.sessionId)
    expect(await service.watch(c, { sessionIds: ids, mode: 'all' })).toMatchObject({
      registered: 6,
    })
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    for (const result of results)
      open.wake.run((await state.finishRun(result.sessionId, result.activeTurnId!, 'succeeded'))!)
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledTimes(7)
    expect(startStudioRun.mock.calls[6][0].delegationLinks).toEqual(ids)
    expect(open.wake.guard['scopes'].get(c.id)?.advances.size).toBe(1)
    expect(notify).not.toHaveBeenCalled()
  } finally {
    open.dispose()
    vi.useRealTimers()
  }
})

it('rebuilds live delegated and wait edges but drops historical and observed links', async () => {
  const { open, c, state, service } = await fixture()
  const guard = open.wake.guard
  try {
    const [delegated, historical, observed, waiting] = await Promise.all(
      [true, false, false, false].map((watch) =>
        service.submit(c, { task: '任务', watch, wait: false }),
      ),
    )
    await service.watch(c, { sessionIds: [observed.sessionId] })
    for (const result of [delegated, historical, observed, waiting])
      open.wake.run((await state.finishRun(result.sessionId, result.activeTurnId!, 'succeeded'))!)
    await state.beginRun({
      conversationId: waiting.sessionId,
      runId: 'independent',
      workspaceKey: c.path,
    })
    const wait = open.reserveWait(
      { id: c.id, turn: c.runId },
      [{ id: waiting.sessionId, turn: 'independent' }],
      open.localSignal,
    )
    open.wake.takeover(historical.sessionId)
    for (const id of [delegated.sessionId, waiting.sessionId])
      expect(guard['scopes'].get(id)).toBe(guard['scopes'].get(c.id))
    for (const id of [observed.sessionId, historical.sessionId])
      expect(guard['scopes'].get(id)).not.toBe(guard['scopes'].get(c.id))
    wait.release()
    open.wake.takeover(c.id)
    expect(guard['scopes'].get(waiting.sessionId)).not.toBe(guard['scopes'].get(c.id))
  } finally {
    open.dispose()
  }
})

it('defers a concurrent second failure in the same chain until the first delivery is confirmed', async () => {
  const { open, c, ids, service, idle, done, state, startStudioRun, notify } = await watching(2)
  const peer = { ...c, id: 'agent-3-peer' }
  let resume!: () => void
  const ready = new Promise<void>((resolve) => {
    resume = resolve
  })
  try {
    await state.beginRun({ conversationId: peer.id, runId: peer.runId, workspaceKey: peer.path })
    open.wake.guard.merge(c.id, peer.id)
    await service.watch(c, { sessionIds: [ids[0]] })
    await service.watch(peer, { sessionIds: [ids[1]] })
    await idle()
    await idle(peer.id)
    const run = startStudioRun.getMockImplementation()!
    startStudioRun.mockImplementationOnce(async (input) => {
      await ready
      return run(input)
    })
    await done(0, 'failed')
    await done(1, 'failed')
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(notify).not.toHaveBeenCalled()
    resume()
    await vi.advanceTimersByTimeAsync(500)
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(notify).toHaveBeenCalledExactlyOnceWith(peer, 1, 'circuit')
  } finally {
    resume()
    open.dispose()
  }
})

it('holds a slot through wait timeout and cancellation, releasing once on the exact terminal event', async () => {
  const { open, c, state, service, abort } = await fixture()
  try {
    const waiting = service.submit(c, { task: '任务', watch: false, timeoutMs: 1000 })
    await vi.advanceTimersByTimeAsync(1100)
    const result = await waiting
    expect(result.actionHint).toContain('超时')
    const { sessionId, activeTurnId } = result
    const launch = () => service.submit(c, { task: '工作', wait: false, watch: false })
    await Promise.all(Array.from({ length: 7 }, launch))
    await expect(launch()).rejects.toMatchObject({ reason: 'fanout' })
    abort.mockImplementationOnce(async (id, turn) => ({
      accepted: true,
      run: await state.markCancelling(id, turn),
    }))
    await service.interrupt(c, sessionId)
    open.wake.run(state.getRun(sessionId, activeTurnId!)!)
    await expect(launch()).rejects.toMatchObject({ reason: 'fanout' })
    const terminal = (await state.finishRun(sessionId, activeTurnId!, 'cancelled'))!
    open.wake.run(terminal)
    expect((await launch()).status).toBe('running')
    open.wake.run(terminal)
    await expect(launch()).rejects.toMatchObject({ reason: 'fanout' })
  } finally {
    open.dispose()
  }
})

it('freezes before shutdown cancellation, approval and remote events, leaving both pending turns for restart', async () => {
  vi.useRealTimers()
  const dir = await mkdtemp(join(tmpdir(), 'studio-wake-freeze-'))
  try {
    const file = join(dir, 'records.json')
    const { open, c, state, service, startStudioRun, notifyRemoteWaiting } = await fixture(file)
    const child = 'agent-2-child'
    await state.beginRun({ conversationId: child, runId: 'child', workspaceKey: c.path })
    await service.watch(c, { sessionIds: [child] })
    let remote!: import('./wake').UpdateDelegation
    const off = vi.fn()
    await open.wake.track(c, 'remote', 'turn', 'codexhost', (update) => {
      remote = update
      return off
    })
    const frozen = open.wake.suspend()
    expect(open.wake.suspend()).toBe(frozen)
    await frozen
    open.wake.run((await state.finishRun(child, 'child', 'cancelled'))!)
    open.wake.read(c.id, child, 'child', 'interrupted')
    open.wake.permission({
      type: 'opened',
      request: { id: '1', conversationId: child, runId: 'child', since: 0 },
    } as never)
    remote('waiting_approval')
    remote('failed')
    open.wake.cancel(c.id, 'codexhost', 'remote', 'turn')
    open.wake.disable('codexhost')
    await expect(open.wake.track(c, 'other', 'turn', 'codexhost')).rejects.toThrow('停用')
    await open.records.flush()
    expect(off).toHaveBeenCalledOnce()
    expect(notifyRemoteWaiting).not.toHaveBeenCalled()
    expect(startStudioRun).not.toHaveBeenCalled()
    const restored = await fixture(file)
    expect((await restored.open.records.interrupted(c.id)).map((w) => w.outcome)).toEqual([
      'restart',
      'restart',
    ])
    expect(restored.startStudioRun).not.toHaveBeenCalled()
    restored.open.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it.each(['before-claim', 'claimed', 'timeout'])(
  'freezes a flush at %s without reverting claims',
  async (phase) => {
    const { open, c, state, inspect, startStudioRun } = await fixture()
    const child = 'agent-2-child'
    await state.beginRun({ conversationId: child, runId: 'turn', workspaceKey: c.path })
    await open.wake.track(c, child, 'turn', 'local')
    open.wake.run((await state.finishRun(child, 'turn', 'succeeded'))!)
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    if (phase === 'before-claim')
      inspect.mockImplementationOnce(async () => {
        await blocked
        return null
      })
    else
      startStudioRun.mockImplementationOnce(async () => {
        await blocked
        throw Error('shutdown')
      })
    await vi.advanceTimersByTimeAsync(100)
    const done = vi.fn()
    const suspended = open.wake.suspend().then(done)
    await vi.advanceTimersByTimeAsync(1999)
    expect(done).not.toHaveBeenCalled()
    if (phase === 'timeout') {
      await vi.advanceTimersByTimeAsync(1)
      expect(done).toHaveBeenCalledOnce()
    }
    release()
    await suspended
    await vi.advanceTimersByTimeAsync(10000)
    const { existing } = await open.records.trackBatch({
      parent: c.id,
      members: [{ child, turn: 'turn', origin: 'local', kind: 'delegated' }],
    })
    expect(existing[0].outcome).toBe(phase === 'before-claim' ? 'pending' : 'claimed')
    expect(startStudioRun).toHaveBeenCalledTimes(phase === 'before-claim' ? 0 : 1)
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('shares the turn and typed request ids without repeating remote wait events', async () => {
  const { open, c, notifyRemoteWaiting } = await fixture()
  let update!: import('./wake').UpdateDelegation
  try {
    await open.wake.track(c, 'remote', 'turn', 'codexhost', (cb) => {
      update = cb
      return () => {}
    })
    update('waiting_approval', [1])
    update('waiting_approval', [1])
    update('waiting_question', ['1'])
    expect(notifyRemoteWaiting.mock.calls).toEqual([
      ['remote', 'waiting_approval', { turn: 'turn', requests: [1] }],
      ['remote', 'waiting_question', { turn: 'turn', requests: ['1'] }],
    ])
  } finally {
    open.dispose()
  }
})
