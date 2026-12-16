import { afterEach, describe, expect, it, vi } from 'vitest'
import { ownerRuntimeIpc } from '../../shared/ipc/owner-runtime'
import type { Affair } from '../../shared/owner/affair'
import { createOwnerWork } from '../../shared/owner/research-work-core'
import { OwnerRuntime } from './owner-runtime'
import type { AgentRuntimeEvent } from '../agent-core/runtime/agent-runtime'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }))

afterEach(() => {
  vi.useRealTimers()
})

function setup(activeRuns = () => [] as { conversationId: string; runId: string }[]) {
  let listener: ((e: AgentRuntimeEvent) => void) | null = null
  const runs = new Map<string, { status: string }>()
  const unsubscribe = vi.fn(() => {
    listener = null
  })
  const bridge = {
    abort: vi.fn(async () => {}),
    isBusy: vi.fn(() => false),
    startStudioRun: vi.fn(async (input: { context: { runId: string }; conversationId: string }) => {
      runs.set(input.conversationId + input.context.runId, { status: 'running' })
      return { runId: input.context.runId, receipt: {} }
    }),
    onRuntimeEvent: vi.fn((l: (e: AgentRuntimeEvent) => void) => {
      listener = l
      return unsubscribe
    }),
    getRunStatus: vi.fn((id: string, runId: string) => {
      const state = runs.get(id + runId)
      return state ? { ...state, conversationId: id, runId } : null
    }),
  }
  const runtime = new OwnerRuntime({
    activeRuns,
    identity: { notes: async () => ({ text: '身份笔记', used: [] }) },
    affairs: {
      read: async () => ({ id: 'a', ownerId: 'b' }),
      list: async () => ({ items: [], errors: [] }),
    } as never,
    profiles: { list: async () => ({ items: [] }) } as never,
    bridge: () => bridge as never,
    window: () => null,
    sessionsFile: '/nonexistent/sessions.json',
  })
  const port = (
    runtime as unknown as { port(): import('../../shared/owner/research-work-port').OwnerWorkPort }
  ).port()
  return { runtime, port, bridge, runs, unsubscribe, emit: (e: AgentRuntimeEvent) => listener?.(e) }
}

describe('OwnerRuntime agent port', () => {
  it('starts a text-only Studio run and returns its reply only once the run completes', async () => {
    const { port, bridge, runs, emit } = setup()
    const sent = await port.agent.send('owner-a-main', '任务', 'Owner · 调研')
    expect(sent.status).toBe('accepted')
    const runId = (sent as { runId: string }).runId
    expect(bridge.startStudioRun).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'owner-a-main',
        origin: 'owner',
        context: expect.objectContaining({
          disableBuiltinTools: true,
          ownerNotes: { text: '身份笔记', used: [] },
          ownerSession: { ownerId: 'b', affairId: 'a' },
          allowedTools: [
            'mcp__cclink_studio__owner_memory_search',
            'mcp__cclink_studio__owner_memory_propose',
          ],
        }),
      }),
    )
    expect(port.agent.replies('owner-a-main', runId)).toBeNull()
    emit({
      conversationId: 'owner-a-main',
      runId,
      type: 'complete',
      data: { result: '{"ticket":"t"}' },
    })
    runs.set('owner-a-main' + runId, { status: 'succeeded' })
    expect(port.agent.replies('owner-a-main', runId)).toEqual(['{"ticket":"t"}'])
  })

  it('consumes 100 replies exactly once, ignores mismatched and late events', async () => {
    const { runtime, port, bridge, runs, emit } = setup()
    const id = 'owner-a-main'
    for (let i = 0; i < 100; i++) {
      const sent = await port.agent.send(id, '任务', 'Bot')
      if (sent.status !== 'accepted') throw Error('expected accepted')
      const { runId } = sent
      const event = {
        conversationId: id,
        runId,
        type: 'complete' as const,
        data: { result: String(i) },
      }
      emit({ ...event, conversationId: 'owner-b-main' })
      expect(port.agent.replies(id, runId)).toBeNull()
      emit(event)
      runs.set(id + runId, { status: 'succeeded' })
      expect(port.agent.replies(id, runId)).toEqual([String(i)])
      emit(event)
      expect(port.agent.replies(id, runId)).toEqual([])
    }
    expect(bridge.onRuntimeEvent).toHaveBeenCalledTimes(1)
    expect(runtime['watched'].size).toBe(0)
  })

  it('drops an early reply when startup throws and never resubscribes after disposal', async () => {
    const { runtime, port, bridge, unsubscribe, emit } = setup()
    const id = 'owner-a-main'
    bridge.startStudioRun.mockImplementationOnce(async ({ context: { runId } }) => {
      emit({ conversationId: id, runId, type: 'complete', data: { result: 'stale' } })
      throw Error('failed to start')
    })
    expect((await port.agent.send(id, '任务', 'Bot')).status).toBe('failed')
    const sent = await port.agent.send(id, '任务', 'Bot')
    if (sent.status !== 'accepted') throw Error('expected accepted')
    runtime.dispose()
    runtime.dispose()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(runtime['watched'].size).toBe(0)
    await expect(port.agent.getRunStatus(id, sent.runId)).rejects.toThrow()
    expect(bridge.onRuntimeEvent).toHaveBeenCalledTimes(1)
  })

  it.each(['cancelled', 'failed', 'interrupted', 'timeout', 'wrong-ticket', 'dispose'])(
    'releases the receipt when the question ends with %s, without resending',
    async (outcome) => {
      vi.useFakeTimers()
      const { runtime, port, bridge, runs, emit } = setup()
      let affair: Affair = {
        id: 'a',
        title: '芯片',
        goal: '核验',
        ownerId: 'b',
        sources: [],
        confirmed: true,
        updated: 1,
        issue: '',
        run: null,
        attempt: null,
        method: null,
        result: null,
        research: { phase: 'reading', plan: null, log: [], chat: [], docs: [], report: null },
      }
      const work = createOwnerWork({
        ...port,
        affair: () => affair,
        saveLocal: (a) => {
          affair = a
          return true
        },
        agent: { ...port.agent, prepare: async () => ({ id: 'owner-a-chat' }) },
      })
      const turn = work.converse('a', '进展如何？')
      await vi.advanceTimersByTimeAsync(1)
      const {
        conversationId,
        context: { runId },
      } = bridge.startStudioRun.mock.calls[0][0]
      if (outcome === 'dispose') {
        work.dispose()
        runtime.dispose()
      } else {
        if (outcome !== 'timeout') {
          runs.set(conversationId + runId, {
            status: outcome === 'wrong-ticket' ? 'succeeded' : outcome,
          })
          emit({ type: 'complete', conversationId, runId, data: { result: '{"ticket":"wrong"}' } })
        }
        await vi.advanceTimersByTimeAsync(181000)
      }
      await turn
      expect(bridge.startStudioRun).toHaveBeenCalledTimes(1)
      expect(runtime['watched'].size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
      const error = affair.research?.chat[0]?.answerError
      if (outcome !== 'dispose')
        expect(error).toContain(
          outcome === 'timeout' ? '超时' : outcome === 'wrong-ticket' ? '匹配' : outcome,
        )
      emit({ type: 'complete', conversationId, runId, data: { result: 'late' } })
      expect(runtime['watched'].size).toBe(0)
      runtime.dispose()
    },
  )

  it('bounds worker recovery by time and count without evicting live runs', async () => {
    vi.useFakeTimers()
    const { runtime, port, emit, runs } = setup()
    const id = 'owner-a-a'
    const send = async () => {
      const result = await port.agent.send(id, '执行', 'Bot')
      if (result.status !== 'accepted') throw Error('expected accepted')
      return result.runId
    }
    const live = await send()
    const pending: string[] = []
    for (let i = 0; i < 18; i++) {
      const runId = await send()
      pending.push(runId)
      port.agent.releaseReceipt!(id, runId, true)
    }
    expect(runtime['recovery'].size).toBe(16)
    expect(runtime['watched'].size).toBe(17)
    for (const runId of [pending[0], pending[17], live]) {
      runs.set(id + runId, { status: 'succeeded' })
      emit({ type: 'complete', conversationId: id, runId, data: { result: runId } })
    }
    expect(port.agent.replies(id, pending[0])).toEqual([])
    expect(port.agent.replies(id, pending[17], true)).toEqual([pending[17]])
    port.agent.releaseReceipt!(id, pending[17])
    expect(port.agent.replies(id, pending[17])).toEqual([])
    await vi.advanceTimersByTimeAsync(180001)
    expect(runtime['recovery'].size).toBe(0)
    expect(port.agent.replies(id, live)).toEqual([live])
    expect(runtime['watched'].size).toBe(0)
    port.agent.releaseReceipt!(id, await send(), true)
    runtime.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps memory tools out of a worker without writable resources', async () => {
    const { port, bridge } = setup()
    expect((await port.agent.send('owner-a-b', '调研', '执行')).status).toBe('accepted')
    expect(bridge.startStudioRun.mock.calls[0]?.[0].context).toMatchObject({ allowedTools: [] })
  })

  it('reports a busy conversation instead of sending, and an unknown old run as having no reply', async () => {
    const { port, bridge, runs } = setup()
    bridge.isBusy.mockReturnValueOnce(true)
    expect(await port.agent.send('owner-a-a', 'x', 'y')).toEqual({
      status: 'ignored',
      reason: 'busy',
    })
    runs.set('owner-a-a' + 'run-old', { status: 'succeeded' })
    expect(port.agent.replies('owner-a-a', 'run-old')).toEqual([])
  })
})

it('bounds the affair text channel at 1500 characters and accepts internal retry messages', () => {
  const id = crypto.randomUUID()
  const parse = ownerRuntimeIpc.converse.parseArgs
  expect(parse([id, '文'.repeat(1500), null])[1]).toHaveLength(1500)
  expect(() => parse([id, '文'.repeat(1501), null])).toThrow()
  expect(parse([id, '请继续整理约定', 'retry-ticket'])).toEqual([
    id,
    '请继续整理约定',
    'retry-ticket',
  ])
})

it('waits for exact abort completion and every matching runtime record, including a cancelling worker', async () => {
  const own = { conversationId: 'owner-target-main', runId: 'main-run' }
  const worker = { conversationId: 'owner-target-a', runId: 'worker-run' }
  const other = { conversationId: 'owner-another-main', runId: 'other-run' }
  let active = [own, worker, other]
  const { runtime, bridge } = setup(() => active)
  let release!: () => void
  bridge.abort.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      }),
  )
  let stopped = false
  const stopping = runtime.stopAffairRuns('target').then(() => {
    stopped = true
  })
  await Promise.resolve()
  expect(stopped).toBe(false)
  expect(bridge.abort.mock.calls).toEqual([
    [own.conversationId, own.runId, true],
    [worker.conversationId, worker.runId, true],
  ])
  release()
  await stopping
  active = [worker, other]
  let drained = false
  const draining = runtime.waitForPausedWork('target').then(() => {
    drained = true
  })
  await Promise.resolve()
  expect(drained).toBe(false)
  active = [other]
  await draining
})
