import { withAuthorization } from '../mcp/modules/session/authorization-fixture'
import { DelegationRefusal } from './delegation'
import { describe, expect, it, vi } from 'vitest'
import { DelegationRecords } from './records'
import { fixture } from './local-test-fixture'
describe('local delegation', () => {
  it('starts, reads, waits, follows up on the same session and interrupts the exact turn', async () => {
    const { c, service, state, startStudioRun, abort, inspect, open } = await fixture()
    const first = await service.submit(c, { task: '执行', wait: false })
    expect(first).toMatchObject({ status: 'running', parallelSessions: [c.id] })
    const id = first.sessionId
    expect(startStudioRun.mock.calls[0][0].context.workspaceRef.path).toBe(c.path)
    await expect(service.submit(c, { sessionId: id, message: '追问' })).rejects.toThrow('正忙')
    for (const waiting of ['waiting_question', 'waiting_approval'] as const) {
      inspect.mockResolvedValueOnce({ ...(await open.inspect(id, c.path))!, waiting })
      expect(await service.read(c, id)).toMatchObject({
        status: waiting,
        reply: '',
        pendingInteractions: [],
      })
    }
    await state.finishRun(id, first.activeTurnId!, 'succeeded')
    expect(await service.wait(c, [id, id], {})).toMatchObject([
      { status: 'completed', reply: '结果' },
    ])
    const next = await service.submit(c, { sessionId: id, message: '追问', wait: false })
    expect(next.sessionId).toBe(id)
    expect(next.activeTurnId).not.toBe(first.activeTurnId)
    expect((await service.interrupt(c, id)).status).toBe('interrupted')
    expect(abort).toHaveBeenCalledWith(id, next.activeTurnId)
    expect(
      (await service.submit(c, { task: '复用', reuseSession: true, wait: false })).sessionId,
    ).toBe(id)
  })
  it('rejects special sessions, stale callers and foreign workspaces before reading content', async () => {
    const { c, service, state, inspect, startStudioRun } = await fixture()
    const foreign = 'agent-3-foreign'
    await state.beginRun({ conversationId: foreign, workspaceKey: '/other', runId: 'f' })
    for (const id of [
      foreign,
      c.id,
      'bot-worker-1',
      'owner-desk-a',
      'owner-affair-a',
      'work-task-1',
      'bot-decide-1',
    ]) {
      await expect(service.read(c, id)).rejects.toThrow()
      await expect(service.submit(c, { sessionId: id, message: 'x' })).rejects.toThrow()
      await expect(service.interrupt(c, id)).rejects.toThrow()
    }
    await expect(service.submit({ ...c, runId: 'stale' }, { task: 'x' })).rejects.toThrow('授权')
    expect(inspect).not.toHaveBeenCalled()
    expect(startStudioRun).not.toHaveBeenCalled()
  })
  it('rejects ancestors and fourth levels even under concurrent admission', async () => {
    const records = new DelegationRecords()
    const [a, b, c, d] = ['agent-1-a', 'agent-2-b', 'agent-3-c', 'agent-4-d']
    await records.reserve({ parent: a, child: b, turn: 'a' })
    await records.reserve({ parent: b, child: c, turn: 'b' })
    await expect(records.assertInterruptTarget(c, a)).rejects.toThrow('上级')
    await expect(records.reserve({ parent: c, child: d, turn: 'c' })).rejects.toThrow('3 层')
    await expect(records.reserve({ parent: d, child: a, turn: 'd' })).rejects.toThrow('3 层')
    const concurrent = new DelegationRecords()
    expect(
      (
        await Promise.allSettled([
          concurrent.reserve({ parent: a, child: b, turn: 'x' }),
          concurrent.reserve({ parent: b, child: a, turn: 'y' }),
        ])
      ).map((x) => x.status),
    ).toEqual(['fulfilled', 'rejected'])
  })
  it('never resubmits after a failed read and never changes AI on launch failure', async () => {
    const { c, service, inspect, startStudioRun } = await fixture()
    inspect.mockRejectedValueOnce(Error('窗口关闭'))
    const result = await service.submit(c, { task: '执行', harness: 'opencode' })
    expect(result).toMatchObject({ status: 'unknown', sessionId: expect.stringMatching(/^agent-/) })
    expect(startStudioRun).toHaveBeenCalledTimes(1)
    startStudioRun.mockRejectedValueOnce(Error('未登录'))
    await expect(service.submit(c, { task: '执行', harness: 'claude-local' })).rejects.toThrow(
      '未登录',
    )
    expect(startStudioRun).toHaveBeenCalledTimes(2)
  })
  it('carries history into a follow-up, names the review source and never re-parents', async () => {
    const { c, open, service, state, inspect, startStudioRun } = await fixture()
    const id = 'agent-5-existing'
    await state.beginRun({ conversationId: id, runId: 'old', workspaceKey: c.path })
    await state.finishRun(id, 'old', 'succeeded')
    const continuity = { recentMessages: [{ role: 'user' as const, text: '早先' }], tasks: [] }
    inspect.mockResolvedValueOnce({ ...(await open.inspect(id, c.path))!, continuity })
    await service.submit(c, { sessionId: id, message: '追问', wait: false })
    await service.submit(c, { task: '新任务', wait: false })
    const [followUp, created] = startStudioRun.mock.calls.map(([input]) => input)
    expect(followUp).toMatchObject({
      source: { kind: 'delegation', from: c.id },
      context: { continuity },
    })
    expect(followUp.parentId).toBeUndefined()
    expect(created).toMatchObject({ source: { kind: 'delegation', from: c.id }, parentId: c.id })
  })
  it('keeps readable results when another local session in the same wait is gone', async () => {
    const { c, service, state } = await fixture()
    const { sessionId, activeTurnId } = await service.submit(c, { task: '甲', wait: false })
    await state.finishRun(sessionId, activeTurnId!, 'succeeded')
    expect(await service.wait(c, [sessionId, 'agent-6-gone'], {})).toMatchObject([
      { status: 'completed', reply: '结果' },
      { status: 'unknown', error: expect.any(String) },
    ])
    await expect(service.wait(c, ['agent-6-gone'], {})).rejects.toThrow('无法核验')
  })
})

function row(sessionId: string, updatedAt = 1, title = sessionId) {
  return { sessionId, updatedAt, title, runtimeBinding: { kind: 'codex' as const }, busy: false }
}
it('rechecks the target binding after waiting for the renderer', async () => {
  const { c, state, open, service, inspect, indexed } = await fixture()
  const id = 'agent-2-target'
  indexed.add(id)
  const view = await open.inspect(id, c.path)
  inspect.mockImplementationOnce(async () => {
    await state.rememberSession({
      conversationId: id,
      workspaceKey: '/else',
      runtimeBindingKey: 'codex',
      sessionId: 'foreign',
      compatibilityFingerprint: 'fp',
      updatedAt: 1,
    })
    return view
  })
  await expect(service.read(c, id)).rejects.toMatchObject({ reason: 'workspace' })
})
it('requires independent ownership for each item and its parent, including evicted runs', async () => {
  const { c, state, open, indexed, service, inspect } = await fixture()
  const [old, missing, foreign, conflict, child, forged] = [
    'agent-2-old',
    'agent-3-gone',
    'agent-4-foreign',
    'agent-5-conflict',
    'agent-6-child',
    'agent-7-fake',
  ]
  for (const id of [old, missing]) {
    await state.beginRun({ conversationId: id, workspaceKey: c.path, runId: 'old' })
    await state.finishRun(id, 'old', 'succeeded')
  }
  for (let i = 0; i < 500; i++) {
    await state.beginRun({ conversationId: 'other', workspaceKey: c.path, runId: String(i) })
    await state.finishRun('other', String(i), 'succeeded')
  }
  expect(state.latestRunId(old)).toBeUndefined()
  expect(state.latestRunId(missing)).toBeUndefined()
  for (const id of [old, foreign, conflict, child, 'bot-worker-1']) indexed.add(id)
  await state.beginRun({ conversationId: foreign, workspaceKey: '/else', runId: 'other' })
  await state.beginRun({ conversationId: conflict, workspaceKey: c.path, runId: 'home' })
  await state.rememberSession({
    conversationId: conflict,
    workspaceKey: '/else',
    runtimeBindingKey: 'codex',
    sessionId: 'other',
    compatibilityFingerprint: 'fp',
    updatedAt: 1,
  })
  await open.records.reserve({ parent: foreign, child: old, turn: '1' })
  await open.records.reserve({ parent: c.id, child, turn: '2' })
  const hidden = [
    foreign,
    missing,
    forged,
    conflict,
    'bot-worker-1',
    'owner-desk-x',
    'work-task-2',
    'owner-affair-x',
  ]
  vi.spyOn(open, 'list').mockResolvedValue([
    ...hidden.map((id) => row(id, 10, '绝密')),
    row(c.id),
    row(old, 3),
    row(child, 2),
  ])
  const result = await service.list(c)
  expect(result).toMatchObject({
    truncated: false,
    sessions: [
      { sessionId: old, status: 'idle', addressable: true, isSelf: false, isWorktree: false },
      { sessionId: child, parentSessionId: c.id },
      { sessionId: c.id, isSelf: true, busy: true, addressable: false, reason: 'cycle' },
    ],
  })
  for (const value of [...hidden, '绝密', '结果'])
    expect(JSON.stringify(result)).not.toContain(value)
  expect(inspect).not.toHaveBeenCalled()
  expect(await service.read(c, old)).toMatchObject({ reply: '结果' })
  await expect(service.read(c, missing)).rejects.toMatchObject({ reason: 'workspace' })
})

it('deduplicates and limits after validation, scrubs titles and separates busy from addressable', async () => {
  const { c, service, open, state, indexed } = await fixture()
  const rows = Array.from({ length: 201 }, (_, i) => row('agent-' + i + '-old', i))
  for (const r of rows) indexed.add(r.sessionId)
  const id = rows[0].sessionId
  await state.beginRun({ conversationId: id, runId: 'r', workspaceKey: c.path })
  const ancestor = rows[200].sessionId
  await open.records.reserve({ parent: ancestor, child: c.id, turn: '1' })
  vi.spyOn(open, 'list').mockResolvedValue([
    ...rows,
    {
      ...row(id, 300, '\u202e\n\u0000\u2066\u2028' + '甲'.repeat(90)),
      waiting: 'waiting_approval',
    },
    row('agent-9-forged', 500),
  ])
  const result = await service.list(c)
  expect(result.truncated).toBe(true)
  expect(result.sessions).toHaveLength(200)
  expect(result.sessions[0]).toMatchObject({
    sessionId: id,
    title: '甲'.repeat(80),
    addressable: true,
    busy: true,
    status: 'waiting_approval',
  })
  expect(result.sessions[1]).toMatchObject({
    sessionId: ancestor,
    addressable: true,
  })
  expect(new Set(result.sessions.map((r) => r.sessionId)).size).toBe(200)
})

it('checks the caller again after the window responds', async () => {
  const { c, service, open, state } = await fixture()
  const list = vi.spyOn(open, 'list').mockImplementation(async () => {
    await state.finishRun(c.id, c.runId, 'succeeded')
    return [row(c.id)]
  })
  await expect(service.list({ ...c, path: '/else' })).rejects.toMatchObject({ reason: 'source' })
  expect(list).not.toHaveBeenCalled()
  await expect(service.list(c)).rejects.toMatchObject({ reason: 'source' })
})

it('marks stale and retired runtimes unaddressable and skips unverified drafts on index errors', async () => {
  const { state, service, open, c } = await fixture()
  const id = 'agent-2-stale',
    retired = 'agent-3-retired',
    unknown = 'agent-4-draft'
  for (const conversationId of [id, retired]) {
    await state.beginRun({ conversationId, workspaceKey: c.path, runId: 'now' })
    await state.finishRun(conversationId, 'now', 'succeeded')
  }
  vi.spyOn(open, 'indexed').mockRejectedValue(Error('index unavailable'))
  vi.spyOn(open, 'list').mockResolvedValue([
    { ...row(id, 3), lastRunId: 'before' },
    { ...row(retired, 2), runtimeBinding: { kind: 'acp', implementationId: 'codex-acp' } },
    row(unknown),
  ])
  expect((await service.list(c)).sessions).toMatchObject([
    { sessionId: id, status: 'completed', addressable: false, reason: 'stale' },
    { sessionId: retired, status: 'completed', addressable: false, reason: 'unavailable' },
  ])
  await expect(service.read(c, unknown)).rejects.toMatchObject({ reason: 'workspace' })
})

it('returns the submitted turn without retry or raw diagnostics when registration fails', async () => {
  const { open, service, c, startStudioRun, state } = await fixture()
  vi.spyOn(open.records, 'trackBatch').mockRejectedValueOnce(Error('ENOSPC private path'))
  const result = await service.submit(c, { task: 'check' })
  expect(result).toMatchObject({
    status: 'running',
    sessionId: expect.stringMatching(/^agent-/),
    watchError: 'execution-failed',
    actionHint: expect.stringMatching(/不要重新发起.*studio_delegate_read/),
  })
  expect(JSON.stringify(result)).not.toContain('private path')
  expect(startStudioRun).toHaveBeenCalledOnce()
  expect(state.latestRunId(result.sessionId)).toBe(result.activeTurnId)
  expect(await service.read(c, result.sessionId)).toMatchObject({ status: 'running' })
})
it('keeps a capacity refusal after submission distinct from failure before starting', async () => {
  const { open, service, c, startStudioRun } = await fixture()
  await open.records.trackBatch({
    parent: c.id,
    members: Array.from({ length: 500 }, (_, i) => ({
      child: 'agent-2-other',
      turn: String(i),
      kind: 'delegated',
      origin: 'local',
    })),
  })
  await expect(service.submit(c, { task: 'check' })).resolves.toMatchObject({
    status: 'running',
    watchError: 'capacity',
    actionHint: expect.stringContaining('已满'),
  })
  vi.spyOn(open.records, 'reserve').mockRejectedValueOnce(new DelegationRefusal('depth', '3 层'))
  await expect(service.submit(c, { task: 'check' })).rejects.toMatchObject({ reason: 'depth' })
  expect(startStudioRun).toHaveBeenCalledOnce()
})
it.each(['done', 'advanced'])(
  'rechecks the original turn after a registration race (%s)',
  async (scenario) => {
    vi.useFakeTimers()
    try {
      const { open, service, c, startStudioRun, state } = await fixture()
      const register = open.records.trackBatch.bind(open.records)
      vi.spyOn(open.records, 'trackBatch').mockImplementationOnce(async (input) => {
        const { child, turn } = input.members[0]
        const done = (await state.finishRun(child, turn, 'succeeded'))!
        open.wake.run(done)
        if (scenario === 'advanced')
          await state.beginRun({ conversationId: child, workspaceKey: c.path, runId: 'other' })
        return register(input)
      })
      const result = await service.submit(c, { task: 'check', wait: false })
      if (scenario === 'advanced')
        expect(result).toMatchObject({ watchError: 'stale', status: 'unknown' })
      else expect(result).toMatchObject({ status: 'completed' })
      open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
      await vi.advanceTimersByTimeAsync(500)
      expect(startStudioRun).toHaveBeenCalledTimes(scenario === 'done' ? 2 : 1)
      open.dispose()
    } finally {
      vi.useRealTimers()
    }
  },
)

vi.mock('electron', () => ({
  Notification: { isSupported: () => false },
  shell: { beep: vi.fn() },
}))
it('uses real broker decisions and persists disabled watches without restoring them on re-enable', () =>
  withAuthorization(async (f) => {
    const token = f.issue('strict')
    const before = await f.effects()
    expect(await f.call(token, 'studio_delegate_start')).toMatchObject({ denied: true })
    expect(await f.effects()).toEqual(before)
    f.decide('allow')
    const submitted = await f.call(token, 'studio_delegate_start')
    expect(submitted.ok).toBe(true)
    const pending = JSON.parse((await f.effects()).records!)
    expect(pending).toMatchObject({
      version: 2,
      relations: [{ source: 'created' }],
      wakes: [{ outcome: 'pending', generation: 1 }],
    })
    f.host.setModuleEnabled('studio-session', false)
    f.host.setModuleEnabled('studio-session', true)
    const disabled = JSON.parse((await f.effects()).records!)
    expect(disabled.wakes).toMatchObject([{ id: pending.wakes[0].id, outcome: 'disabled' }])
    const full = await f.nextTurn('full')
    await f.prepare('studio_delegate_send')
    vi.spyOn(f.open.records, 'trackBatch').mockRejectedValueOnce(Error('private failure'))
    expect(await f.call(full, 'studio_delegate_send')).toMatchObject({
      ok: true,
      status: 'running',
      sessionId: 'agent-2-target',
      watchError: 'execution-failed',
    })
    expect(JSON.parse((await f.effects()).records!).relations).toMatchObject([
      { source: 'created' },
    ])
    expect(f.cards).toHaveLength(2)
    expect(f.startStudioRun).toHaveBeenCalledTimes(2)
  }))

it('validates every local target before registration and returns snapshots without arming future turns', async () => {
  const { c, state, indexed, service, open } = await fixture()
  const track = vi.spyOn(open.records, 'trackBatch')
  const [idle, done, running, foreign] = [
    'agent-1-idle',
    'agent-2-done',
    'agent-3-running',
    'agent-4-foreign',
  ]
  indexed.add(idle)
  for (const conversationId of [done, running, foreign])
    await state.beginRun({
      conversationId,
      runId: 'turn',
      workspaceKey: conversationId === foreign ? '/other' : c.path,
    })
  await state.finishRun(done, 'turn', 'succeeded')
  for (const id of [foreign, 'missing', 'agent-3-missing', c.id, 'bot-worker-x', 'ch1:remote']) {
    await expect(service.watch(c, { sessionIds: [running, id] })).rejects.toThrow()
  }
  expect(await service.watch(c, { sessionIds: [idle, done] })).toMatchObject({
    registered: 0,
    sessions: [
      { sessionId: idle, status: 'idle' },
      { sessionId: done, status: 'completed', reply: '结果' },
    ],
  })
  expect(track).not.toHaveBeenCalled()
  expect(await service.watch(c, { sessionIds: [idle, running, done, running] })).toMatchObject({
    registered: 1,
  })
  expect(track).toHaveBeenCalledExactlyOnceWith({
    parent: c.id,
    group: expect.any(String),
    members: [{ child: running, turn: 'turn', origin: 'local', kind: 'observed' }],
  })
  open.dispose()
})

it('promotes each and default watches in one transaction, rejects partial overlap and cancels archived targets without inspection', async () => {
  const { open, service, c, state, inspect, abort } = await fixture()
  const b = (await service.submit(c, { task: 'one', wait: false })).sessionId
  const [d, e] = ['agent-3-d', 'agent-4-e']
  for (const conversationId of [d, e])
    await state.beginRun({ conversationId, runId: 'turn', workspaceKey: c.path })
  await service.watch(c, { sessionIds: [d], mode: 'each' })
  const watch = (sessionIds: string[]) => service.watch(c, { sessionIds })
  const group = await watch([b, d])
  expect(group).toMatchObject({ registered: 2, group: expect.any(String) })
  for (const args of [{ sessionIds: [d, e] }, { sessionIds: [d, b], mode: 'each' as const }]) {
    await expect(service.watch(c, args)).rejects.toMatchObject({
      reason: 'overlap',
      message: expect.stringContaining(b + '、' + d),
    })
  }
  expect(await watch([b, d])).toEqual(group)
  const again = await watch([d, b])
  expect('group' in again && again.group).toBe('group' in group && group.group)
  inspect.mockClear().mockResolvedValue(null)
  expect(await service.watch(c, { sessionIds: [b, d, e], unwatch: true })).toMatchObject({
    unwatched: 2,
  })
  expect(inspect).not.toHaveBeenCalled()
  expect(abort).not.toHaveBeenCalled()
  expect(state.hasActiveRuns(b)).toBe(true)
  open.dispose()
})

it('does not register either submission with watch=false and retains the original relationship', async () => {
  vi.useFakeTimers()
  try {
    const { c, open, service, state, startStudioRun } = await fixture()
    const track = vi.spyOn(open.records, 'trackBatch')
    const first = await service.submit(c, { task: 'task', watch: false, wait: false })
    const id = first.sessionId
    open.wake.run((await state.finishRun(id, first.activeTurnId!, 'succeeded'))!)
    const next = await service.submit(c, {
      sessionId: id,
      message: 'message',
      watch: false,
      wait: false,
    })
    open.wake.run((await state.finishRun(id, next.activeTurnId!, 'succeeded'))!)
    open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
    await vi.advanceTimersByTimeAsync(500)
    expect(await open.records.children(c.id)).toEqual([id])
    expect(track).not.toHaveBeenCalled()
    expect(startStudioRun).toHaveBeenCalledTimes(2)
    open.dispose()
  } finally {
    vi.useRealTimers()
  }
})

async function peers() {
  const f = await fixture()
  const [a, b, c] = [f.c.id, 'agent-2-peer', 'agent-3-peer'].map((id, i) => ({
    id,
    runId: 'run-' + (i + 1),
    path: f.c.path,
  }))
  for (const { id, runId, path } of [b, c])
    await f.state.beginRun({ conversationId: id, runId, workspaceKey: path })
  const node = ({ id, runId }: typeof a) => ({ id, turn: runId })
  return { ...f, a, b, c, node }
}

it('retains both sibling parents, original depth and reuse candidates after a follow-up', async () => {
  const { a, b, c, state, open, service, abort, startStudioRun } = await peers()
  for (const child of [b, c])
    await open.records.reserve({ parent: a.id, child: child.id, turn: child.runId })
  await state.finishRun(c.id, c.runId, 'succeeded')
  const result = await service.submit(b, {
    sessionId: c.id,
    message: '追问',
    wait: false,
    watch: false,
  })
  c.runId = result.activeTurnId!
  vi.spyOn(open, 'list').mockResolvedValue([row(a.id), row(b.id), row(c.id)])
  expect((await service.list(a)).sessions.slice(1).map((r) => r.parentSessionId)).toEqual([
    a.id,
    a.id,
  ])
  expect(await open.records.children(a.id)).toEqual([c.id, b.id])
  expect(await open.records.children(b.id)).toEqual([])
  const grandchild = await service.submit(c, { task: '第三层', wait: false, watch: false })
  const d = { id: grandchild.sessionId, runId: grandchild.activeTurnId!, path: c.path }
  await expect(service.submit(d, { task: '第四层' })).rejects.toMatchObject({ reason: 'depth' })
  for (const sessionId of [a.id, c.id])
    await expect(service.interrupt(d, sessionId)).rejects.toMatchObject({ reason: 'cycle' })
  expect(abort).not.toHaveBeenCalled()
  expect((await service.interrupt(c, d.id)).status).toBe('interrupted')
  expect(abort).toHaveBeenCalledExactlyOnceWith(d.id, d.runId)
  await state.finishRun(a.id, a.runId, 'succeeded')
  await state.finishRun(b.id, b.runId, 'succeeded')
  expect((await service.read(c, a.id)).status).toBe('completed')
  for (const sessionId of [a.id, b.id])
    expect(
      (await service.submit(c, { sessionId, message: '反向', wait: false, watch: false })).status,
    ).toBe('running')
  expect(startStudioRun).toHaveBeenCalledTimes(4)
  expect(await open.records.parentOf(c.id)).toBe(a.id)
  expect(await open.records.parentOf(a.id)).toBeUndefined()
  open.dispose()
})

it.each(['create', 'send'])(
  'reserves exactly once before %s can immediately wait back',
  async (kind) => {
    const { c, service, open, state, startStudioRun, indexed } = await fixture()
    const reserve = vi.spyOn(open.waits, 'reserve')
    const target = 'agent-9-existing'
    indexed.add(target)
    const start = startStudioRun.getMockImplementation()!
    startStudioRun.mockImplementationOnce(async (input) => {
      open.runChanged()
      const result = await start(input)
      const child = { id: input.conversationId, runId: result.runId, path: c.path }
      await expect(service.wait(child, [c.id], {})).rejects.toMatchObject({ reason: 'cycle' })
      await expect(
        service.submit(child, { sessionId: c.id, message: '反向' }),
      ).rejects.toMatchObject({
        reason: 'busy',
        message: '对方正在等你，请直接结束本轮并给出结论。',
      })
      await state.finishRun(child.id, child.runId, 'succeeded')
      return result
    })
    const args = kind === 'create' ? { task: '任务' } : { sessionId: target, message: '追问' }
    const result = await service.submit(c, { ...args, watch: false })
    expect(result.status).toBe('completed')
    expect(reserve).toHaveBeenCalledTimes(2)
    expect(startStudioRun).toHaveBeenCalledOnce()
    open.dispose()
  },
)

it('never adds waits for watches or background submissions', async () => {
  const { a, b, c, service, open, state } = await peers()
  const reserve = vi.spyOn(open.waits, 'reserve')
  await service.watch(a, { sessionIds: [b.id] })
  await service.submit(a, { task: '任务', wait: false })
  await state.finishRun(c.id, c.runId, 'succeeded')
  await service.submit(a, { sessionId: c.id, message: '追问', wait: false })
  expect(reserve).not.toHaveBeenCalled()
  open.dispose()
})

it.each(['completed', 'waiting_approval', 'waiting_question', 'unavailable', 'workspace'] as const)(
  'releases only the %s target while the rest still block the caller',
  async (reason) => {
    vi.useFakeTimers()
    const { a, b, c, node, service, open, state, inspect } = await peers()
    const controller = new AbortController()
    try {
      if (reason === 'completed') await state.finishRun(b.id, b.runId, 'succeeded')
      if (reason === 'waiting_approval' || reason === 'waiting_question')
        inspect.mockResolvedValueOnce({ ...(await open.inspect(b.id, b.path))!, waiting: reason })
      if (reason === 'unavailable') inspect.mockResolvedValueOnce(null)
      if (reason === 'workspace')
        await state.rememberSession({
          conversationId: b.id,
          workspaceKey: '/other',
          runtimeBindingKey: 'codex',
          sessionId: 'foreign',
          compatibilityFingerprint: 'fp',
          updatedAt: 1,
        })
      const waiting = service.wait({ ...a, signal: controller.signal }, [b.id, c.id], {})
      await vi.advanceTimersByTimeAsync(1)
      const reverse = open.waits.reserve(node(b), [node(a)])
      reverse.release()
      await expect(service.wait(c, [a.id], {})).rejects.toMatchObject({ reason: 'cycle' })
      expect(open.waits.waitsFor(node(a), node(c))).toBe(true)
      controller.abort()
      expect(open.waits.waitsFor(node(a), node(c))).toBe(false)
      const [first, last] = await waiting
      expect(first.status).toBe(
        reason === 'unavailable' || reason === 'workspace' ? 'unknown' : reason,
      )
      expect(last.actionHint).toContain('取消')
      open.waits.reserve(node(c), [node(a)]).release()
    } finally {
      controller.abort()
      open.dispose()
      vi.useRealTimers()
    }
  },
)

it.each(['timeout', 'error', 'dispose', 'disable', 'source', 'replacement'] as const)(
  'clears all blocking edges on %s and never follows a replacement turn',
  async (reason) => {
    vi.useFakeTimers()
    const { a, b, c, node, service, open, state, inspect } = await peers()
    try {
      if (reason === 'error') inspect.mockRejectedValueOnce(Error('窗口关闭'))
      const waiting = service.wait(a, reason === 'error' ? [b.id] : [b.id, c.id], {
        timeoutMs: 1000,
      })
      expect(open.waits.waitsFor(node(a), node(b))).toBe(true)
      if (reason === 'error') await expect(waiting).rejects.toThrow('窗口关闭')
      else {
        await vi.advanceTimersByTimeAsync(1)
        if (reason === 'dispose') open.dispose()
        if (reason === 'disable') open.disableLocal()
        if (reason === 'source' || reason === 'replacement') {
          const ended = reason === 'source' ? a : b
          await state.finishRun(ended.id, ended.runId, 'succeeded')
          await state.beginRun({
            conversationId: ended.id,
            runId: 'replacement',
            workspaceKey: a.path,
          })
          open.runChanged()
          expect(open.waits.waitsFor(node(a), node(b))).toBe(false)
          expect(open.waits.waitsFor(node(a), node(c))).toBe(reason === 'replacement')
        }
        await vi.advanceTimersByTimeAsync(1100)
        const [snapshot] = await waiting
        if (reason === 'replacement')
          expect(snapshot).toMatchObject({
            status: 'unknown',
            error: expect.stringContaining('下一轮'),
          })
        if (reason === 'timeout') expect(snapshot.actionHint).toContain('超时')
      }
      for (const target of [b, c]) open.waits.reserve(node(target), [node(a)]).release()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      open.dispose()
      vi.useRealTimers()
    }
  },
)

it.each(['create', 'send'])(
  'rolls back failed %s preparation, including wait and direction',
  async (kind) => {
    const { a, b, service, open, startStudioRun, state, node } = await peers()
    await state.finishRun(b.id, b.runId, 'succeeded')
    startStudioRun.mockRejectedValueOnce(Error('启动失败'))
    const args = kind === 'create' ? { task: '任务' } : { sessionId: b.id, message: '追问' }
    await expect(service.submit(a, args)).rejects.toThrow('启动失败')
    const [{ conversationId, context }] = startStudioRun.mock.calls[0]
    open.waits.reserve({ id: conversationId, turn: context.runId }, [node(a)]).release()
    expect(await open.records.children(a.id)).toEqual([])
    await open.records.assertPeer(conversationId, a.id)
    open.dispose()
  },
)

it('lets B wait on A in the next turn while A still waits for C, then admits the same wait again', async () => {
  vi.useFakeTimers()
  const { a, b, c, service, state, open, node } = await peers()
  const controller = new AbortController()
  try {
    const first = service.wait(a, [b.id, c.id], {})
    await vi.advanceTimersByTimeAsync(1)
    await expect(service.wait(b, [a.id], {})).rejects.toMatchObject({ reason: 'cycle' })
    await state.finishRun(b.id, b.runId, 'succeeded')
    open.runChanged()
    await vi.advanceTimersByTimeAsync(400)
    expect(open.waits.waitsFor(node(a), node(b))).toBe(false)
    b.runId = 'next'
    await state.beginRun({ conversationId: b.id, runId: b.runId, workspaceKey: b.path })
    open.runChanged()
    const reverse = service.wait({ ...b, signal: controller.signal }, [a.id], {})
    await vi.advanceTimersByTimeAsync(1)
    expect(open.waits.waitsFor(node(b), node(a))).toBe(true)
    await expect(service.wait(c, [a.id], {})).rejects.toMatchObject({ reason: 'cycle' })
    controller.abort()
    await reverse
    await state.finishRun(c.id, c.runId, 'succeeded')
    open.runChanged()
    await vi.advanceTimersByTimeAsync(400)
    expect(await first).toMatchObject([{ status: 'completed' }, { status: 'completed' }])
    await state.finishRun(b.id, b.runId, 'succeeded')
    expect(await service.wait(a, [b.id, c.id], {})).toMatchObject([
      { status: 'completed' },
      { status: 'completed' },
    ])
  } finally {
    controller.abort()
    open.dispose()
    vi.useRealTimers()
  }
})

it('rejects a closing edge before a send can launch, register a watch or retain its direction', async () => {
  const { a, b, service, open, startStudioRun, state } = await peers()
  await state.finishRun(b.id, b.runId, 'succeeded')
  const track = vi.spyOn(open.wake, 'track')
  const reserve = open.reserveWait.bind(open)
  // Inject the opposite reservation for the main-issued run id at admission.
  vi.spyOn(open, 'reserveWait').mockImplementationOnce((from, targets, signal) => {
    const reverse = open.waits.reserve(targets[0], [from])
    try {
      return reserve(from, targets, signal)
    } finally {
      reverse.release()
    }
  })
  const args = { sessionId: b.id, message: '追问' }
  await expect(service.submit(a, args)).rejects.toMatchObject({ reason: 'cycle' })
  expect(startStudioRun).not.toHaveBeenCalled()
  expect(track).not.toHaveBeenCalled()
  expect(await open.records.parentOf(b.id)).toBeUndefined()
  await open.records.assertPeer(b.id, a.id)
  expect((await service.submit(a, { ...args, wait: false, watch: false })).status).toBe('running')
  open.dispose()
})

it('allows sibling and cousin interrupts while protecting self and every ancestor', async () => {
  const { a, b, c, service, open, state, abort } = await peers()
  try {
    const [d, e, other] = ['agent-4-d', 'agent-5-e', 'agent-6-other'].map((id) => ({
      id,
      path: a.path,
      runId: id + '-run',
    }))
    for (const { id, runId } of [d, e, other])
      await state.beginRun({ conversationId: id, runId, workspaceKey: a.path })
    for (const [parent, child] of [
      [a, b],
      [a, c],
      [b, d],
      [c, e],
    ])
      await open.records.reserve({ parent: parent.id, child: child.id, turn: child.runId })
    for (const [from, target] of [
      [d, a],
      [d, b],
      [b, b],
    ])
      await expect(service.interrupt(from, target.id)).rejects.toMatchObject({ reason: 'cycle' })
    expect(abort).not.toHaveBeenCalled()
    expect((await service.interrupt(b, c.id)).status).toBe('interrupted')
    expect((await service.interrupt(d, e.id)).status).toBe('interrupted')
    expect((await service.interrupt(b, d.id)).status).toBe('interrupted')
    expect((await service.interrupt(a, other.id)).status).toBe('interrupted')
  } finally {
    open.dispose()
  }
})

it('stops only the taken-over waits, including same-turn supplements and wait without watch', async () => {
  vi.useFakeTimers()
  const { a, b, c, state, open, service, node } = await peers()
  try {
    const waiting = service.wait(a, [b.id, c.id], {})
    await vi.advanceTimersByTimeAsync(1)
    open.wake.takeover(b.id, 'codexhost')
    expect(open.waits.waitsFor(node(a), node(b))).toBe(true)
    open.wake.takeover(b.id)
    expect(open.waits.waitsFor(node(a), node(b))).toBe(false)
    expect(open.waits.waitsFor(node(a), node(c))).toBe(true)
    await state.finishRun(c.id, c.runId, 'succeeded')
    open.runChanged()
    await vi.advanceTimersByTimeAsync(401)
    expect(await waiting).toMatchObject([
      { actionHint: expect.stringContaining('接管') },
      { status: 'completed' },
    ])
    const second = service.wait(a, [b.id], {})
    await vi.advanceTimersByTimeAsync(1)
    expect(open.waits.waitsFor(node(a), node(b))).toBe(true)
    open.wake.takeover(a.id)
    expect(open.waits.waitsFor(node(a), node(b))).toBe(false)
    expect(await second).toMatchObject([{ actionHint: expect.stringContaining('取消') }])
    const submitted = service.submit(a, { task: '交办', watch: false })
    await vi.advanceTimersByTimeAsync(1)
    const [child] = await open.records.children(a.id)
    open.wake.takeover(child)
    expect(open.waits.waitsFor(node(a), { id: child, turn: state.latestRunId(child)! })).toBe(false)
    await vi.advanceTimersByTimeAsync(401)
    expect(await submitted).toMatchObject({ actionHint: expect.stringContaining('接管') })
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    open.dispose()
    vi.useRealTimers()
  }
})

it('refuses a follow-up if a manual turn ran while issuing access, before announcement', async () => {
  const { a, b, state, open, service, startStudioRun, node } = await peers()
  try {
    await state.finishRun(b.id, b.runId, 'succeeded')
    const reserve = vi.spyOn(open.waits, 'reserve')
    open['options'].issueAccess = async () => {
      await state.beginRun({ conversationId: b.id, runId: 'manual', workspaceKey: a.path })
      await state.finishRun(b.id, 'manual', 'succeeded')
      return undefined
    }
    await expect(
      service.submit(a, { sessionId: b.id, message: '旧问题', timeoutMs: 1000 }),
    ).rejects.toMatchObject({ reason: 'stale' })
    expect(startStudioRun).not.toHaveBeenCalled()
    expect(open.waits.waitsFor(node(a), reserve.mock.calls[0][1][0])).toBe(false)
    await open.records.assertPeer(b.id, a.id)
  } finally {
    open.dispose()
  }
})

it('expires even a stalled initial inspection and ignores its late result', async () => {
  vi.useFakeTimers()
  const { a, b, state, open, service, inspect, node } = await peers()
  try {
    const consume = vi.spyOn(open.wake, 'read')
    let finish!: () => void
    const view = await open.inspect(b.id, b.path)
    inspect.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return view
    })
    const result = service.wait(a, [b.id], { timeoutMs: 1000 })
    await vi.advanceTimersByTimeAsync(1001)
    expect(open.waits.waitsFor(node(a), node(b))).toBe(false)
    expect(await result).toMatchObject([
      { status: 'unknown', actionHint: expect.stringContaining('超时') },
    ])
    await state.finishRun(b.id, b.runId, 'succeeded')
    finish()
    await vi.advanceTimersByTimeAsync(1)
    expect(consume).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    open.dispose()
    vi.useRealTimers()
  }
})

it('keeps waiting for an indexed draft to get its first run, then pins that run', async () => {
  vi.useFakeTimers()
  const { a, state, open, service, indexed, node } = await peers()
  const id = 'agent-4-draft'
  try {
    indexed.add(id)
    const waiting = service.wait(a, [id], {})
    await vi.advanceTimersByTimeAsync(1)
    await state.beginRun({ conversationId: id, runId: 'first', workspaceKey: a.path })
    open.runChanged()
    await vi.advanceTimersByTimeAsync(401)
    expect(open.waits.waitsFor(node(a), { id, turn: 'first' })).toBe(true)
    await state.finishRun(id, 'first', 'succeeded')
    open.runChanged()
    await vi.advanceTimersByTimeAsync(401)
    expect(await waiting).toMatchObject([{ status: 'completed' }])
  } finally {
    open.dispose()
    vi.useRealTimers()
  }
})

it('rejects opposite and multi-hop waits before inspection under concurrent tool calls', async () => {
  vi.useFakeTimers()
  const { a, b, c, node, open, service, inspect } = await peers()
  const controller = new AbortController()
  try {
    const first = service.wait({ ...a, signal: controller.signal }, [b.id], {})
    const reverse = service.wait(b, [a.id], {})
    const second = service.wait(b, [c.id], {})
    const indirect = service.wait(c, [a.id, b.id], {})
    await Promise.all(
      [reverse, indirect, service.wait(a, [a.id], {})].map((p) =>
        expect(p).rejects.toMatchObject({ reason: 'cycle' }),
      ),
    )
    await vi.advanceTimersByTimeAsync(1)
    expect(inspect).toHaveBeenCalledTimes(2)
    controller.abort()
    await first
    expect(open.waits.waitsFor(node(a), node(b))).toBe(false)
    expect(open.waits.waitsFor(node(b), node(c))).toBe(true)
    open.disableLocal()
    await second
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    open.dispose()
    vi.useRealTimers()
  }
})

it.each([
  [10_000, 4, 'burst'],
  [40_000, 12, 'budget'],
] as const)(
  'halts unwatched peer ping-pong every %i ms after %i automatic sends',
  async (interval, limit, reason) => {
    vi.useFakeTimers()
    const { a, b, c, open, service, state, startStudioRun, notify } = await peers()
    try {
      await state.finishRun(b.id, b.runId, 'succeeded')
      const send = async (from: typeof a, to: typeof a) => {
        const result = await service.submit(from, {
          sessionId: to.id,
          message: '继续',
          watch: false,
          wait: false,
        })
        to.runId = result.activeTurnId!
        open.wake.run((await state.finishRun(from.id, from.runId, 'succeeded'))!)
        vi.advanceTimersByTime(interval)
      }
      await send(a, b)
      await service.watch(c, { sessionIds: [b.id] })
      for (let i = 0; i < limit; i++) await send(i % 2 ? a : b, i % 2 ? b : a)
      open.wake.takeover(c.id)
      await expect(send(b, a)).rejects.toMatchObject({ reason })
      await expect(service.submit(b, { task: '换个子会话', wait: false })).rejects.toMatchObject({
        reason,
      })
      expect(notify).toHaveBeenCalledExactlyOnceWith(b, 1, reason)
      expect(startStudioRun).toHaveBeenCalledTimes(limit + 1)
      open.wake.takeover(a.id)
      await send(b, a)
      expect(open.wake.guard.automatic(a.id, a.runId)).toBe(true)
    } finally {
      open.dispose()
      vi.useRealTimers()
    }
  },
)

it('charges legacy reuse but not repeated supervision of a created child, and releases failed starts', async () => {
  const { a, b, c, open, service, state, startStudioRun } = await peers()
  try {
    await state.finishRun(b.id, b.runId, 'succeeded')
    await state.finishRun(c.id, c.runId, 'succeeded')
    const child = await service.submit(a, { task: '新建', watch: false, wait: false })
    const auto = { ...a, id: child.sessionId, runId: child.activeTurnId! }
    const finish = async (id: string, turn: string) =>
      open.wake.run((await state.finishRun(id, turn, 'succeeded'))!)
    for (let i = 0; i < 7; i++) {
      const result = await service.submit(auto, {
        task: '督导',
        reuseSession: true,
        wait: false,
        watch: false,
      })
      await finish(result.sessionId, result.activeTurnId!)
    }
    expect(await open.records.children(auto.id)).toHaveLength(1)
    open.records['data'].relations.push({
      parent: auto.id,
      child: b.id,
      source: 'legacy',
      turn: b.runId,
    })
    const reuse = () =>
      service.submit(auto, { task: '复用', reuseSession: true, wait: false, watch: false })
    for (let i = 0; i < 4; i++) {
      startStudioRun.mockRejectedValueOnce(Error('未启动'))
      await expect(reuse()).rejects.toThrow('未启动')
      const result = await reuse()
      expect(result.sessionId).toBe(b.id)
      await expect(service.submit(auto, { sessionId: b.id, message: '忙' })).rejects.toMatchObject({
        reason: 'busy',
      })
      await finish(result.sessionId, result.activeTurnId!)
    }
    await expect(reuse()).rejects.toMatchObject({ reason: 'burst' })
  } finally {
    open.dispose()
  }
})

it('counts automatic creations across descendants and blocks the ninth before opening a draft', async () => {
  const { c, open, service, state, startStudioRun } = await fixture()
  const opened = vi.spyOn(open, 'resolveOpenSession')
  try {
    const auto = await service.submit(c, { task: '发起', wait: false, watch: false })
    const caller = { ...c, id: auto.sessionId, runId: auto.activeTurnId! }
    for (let i = 0; i < 8; i++) {
      const result = await service.submit(caller, { task: '派发', wait: false, watch: false })
      open.wake.run((await state.finishRun(result.sessionId, result.activeTurnId!, 'succeeded'))!)
    }
    await expect(service.submit(caller, { task: '第九次' })).rejects.toMatchObject({
      reason: 'fanout',
      message: expect.stringContaining('请用户'),
    })
    expect(opened).toHaveBeenCalledTimes(9)
    expect(startStudioRun).toHaveBeenCalledTimes(9)
    expect(await open.records.children(caller.id)).toHaveLength(8)
    open.wake.takeover(c.id)
    expect(open.wake.guard.automatic(caller.id, caller.runId)).toBe(true)
    await service.submit(caller, { task: '继续', wait: false, watch: false })
    expect(await open.records.children(caller.id)).toHaveLength(9)
  } finally {
    open.dispose()
  }
})
