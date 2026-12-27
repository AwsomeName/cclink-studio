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
it('limits automatic rounds to five until a real user message and wakes on approval only once', async () => {
  const { open, c, state, startStudioRun, notify } = await fixture()
  open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
  for (let i = 0; i < 7; i++) {
    if (i === 6) open.wake.takeover(c.id)
    const id = 'agent-2-child' + i
    await open.wake.track(c, id, 'turn', 'local')
    open.wake.status(id, 'turn', 'waiting_approval')
    await vi.advanceTimersByTimeAsync(300)
    open.wake.status(id, 'turn', 'completed')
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
    await open.wake.track(c, 'agent-2-pending', 'pending-turn', 'local')
    open.dispose()
    await open.records.flush()
    const restored = await fixture(file)
    await restored.open.records.load()
    expect(await restored.open.records.children(c.id)).toEqual([child])
    expect(
      await new DelegationRecords(file).track({ parent: c.id, child, turn, origin: 'local' }),
    ).toBe(false)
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
