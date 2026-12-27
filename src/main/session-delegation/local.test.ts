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
    await expect(records.assertTarget(c, a)).rejects.toThrow('上级')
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
    addressable: false,
    reason: 'cycle',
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
