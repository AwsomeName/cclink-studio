import { describe, expect, it } from 'vitest'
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
    expect(followUp).toMatchObject({ reviewSourceId: c.id, context: { continuity } })
    expect(followUp.parentId).toBeUndefined()
    expect(created).toMatchObject({ reviewSourceId: c.id, parentId: c.id })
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
