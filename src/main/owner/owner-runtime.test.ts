import { describe, expect, it, vi } from 'vitest'
import { ownerRuntimeIpc } from '../../shared/ipc/owner-runtime'
import { OwnerRuntime } from './owner-runtime'
import type { AgentRuntimeEvent } from '../agent-core/runtime/agent-runtime'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }))

function setup(activeRuns = () => [] as { conversationId: string; runId: string }[]) {
  let listener: ((e: AgentRuntimeEvent) => void) | null = null
  const runs = new Map<string, { status: string }>()
  const bridge = {
    abort: vi.fn(async () => {}),
    isBusy: vi.fn(() => false),
    startStudioRun: vi.fn(async (input: { context: { runId: string }; conversationId: string }) => {
      runs.set(input.conversationId + input.context.runId, { status: 'running' })
      return { runId: input.context.runId, receipt: {} }
    }),
    onRuntimeEvent: vi.fn((l: (e: AgentRuntimeEvent) => void) => {
      listener = l
      return () => {}
    }),
    getRunStatus: vi.fn((id: string, runId: string) => runs.get(id + runId) ?? null),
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
  return { runtime, port, bridge, runs, emit: (e: AgentRuntimeEvent) => listener?.(e) }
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
