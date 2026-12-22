import type { UpdateInstallImpact, UpdateRun, UpdateSnapshot } from '@shared/update'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { createAgentConversationState } from '../features/agent-conversations/conversation-state'
import { setWorkspaceStateOwnerKey } from '../utils/workspace-state'
import { canStopTasks } from '../features/update/update-tasks'
import { useAgentStore } from './agent-store'
import { useUpdateStore } from './update-store'

const state = useUpdateStore.getState
const ready: UpdateSnapshot = {
  ...state().snapshot,
  phase: 'readyToInstall',
  operationId: 'download',
  canInstallAutomatically: true,
}
const chat: UpdateRun = {
  conversationId: 'agent-1-abc',
  runId: 'turn',
  workspaceKey: '/notes',
  startedAt: 123,
  status: 'running',
  source: 'chat',
  canStop: true,
}
const job: UpdateRun = {
  ...chat,
  conversationId: 'scheduled-task:job',
  runId: 'job',
  workspaceKey: '/space',
  source: 'scheduled',
}
const impact = (run: UpdateRun): UpdateInstallImpact => ({
  kind: 'agent',
  severity: 'blocked',
  label: '任务',
  detail: '',
  run,
})
const dirty: UpdateInstallImpact = {
  kind: 'editor',
  severity: 'blocked',
  label: '会议.md',
  detail: '未保存',
}
const clear = { ok: true, impacts: [], confirmationToken: 'fresh', snapshot: ready }
const blocked = (...impacts: UpdateInstallImpact[]) => ({
  ...clear,
  ok: false,
  confirmationToken: null,
  impacts,
})
const start = () => state().installAndRestart()
const stop = () => state().stopTasksAndInstall()

function setup(...impacts: UpdateInstallImpact[]) {
  const prepareInstall = vi.fn().mockResolvedValue(blocked(...impacts))
  const installAndRestart = vi
    .fn()
    .mockResolvedValue({ ok: true, snapshot: { ...ready, phase: 'installing' } })
  const abort = vi.fn().mockResolvedValue({ accepted: true })
  const getRunStatus = vi.fn(async (_id: string, id: string) => ({
    ...(id === 'job' ? job : chat),
    status: 'cancelled',
  }))
  const workspaceRef = { kind: 'local', path: '/space' }
  const run = {
    id: 'job',
    workspaceRef,
    workspaceId: 's',
    taskId: 'daily',
    conversationId: job.conversationId,
    status: 'running',
  }
  const task = {
    activation: { workspaceRef, workspaceId: 's' },
    definition: { id: 'daily', title: '科技简报' },
    latestRun: run,
  }
  const inspect = vi.fn().mockResolvedValue({ success: true, tasks: [task] })
  const cancelRun = vi
    .fn()
    .mockResolvedValue({ success: true, run: { ...run, status: 'cancelled' } })
  vi.stubGlobal('window', {
    cclinkStudio: {
      update: { prepareInstall, installAndRestart },
      agent: { abort, getRunStatus },
      scheduledTasks: { inspect, cancelRun },
    },
  })
  return { prepareInstall, installAndRestart, abort, getRunStatus, cancelRun }
}

describe('restart with reviewed tasks', () => {
  beforeEach(() => {
    setWorkspaceStateOwnerKey('local:one')
    const c = createAgentConversationState(chat.conversationId, {
      workspaceRef: { kind: 'local', path: '/notes' },
      input: '保留草稿',
    })
    useAgentStore.setState({
      conversations: {
        [c.id]: { ...c, title: '整理纪要', runStatus: 'running', activeRunId: chat.runId },
      },
    })
    useUpdateStore.setState({ ...useUpdateStore.getInitialState(), snapshot: ready }, true)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    setWorkspaceStateOwnerKey(null)
    useAgentStore.setState(useAgentStore.getInitialState(), true)
  })
  it('lists both projects and defers without any stop', async () => {
    const api = setup(impact(chat), impact(job))
    await start()
    expect(state().installPreparation?.tasks?.map((t) => t.title)).toEqual(['整理纪要', '科技简报'])
    expect(canStopTasks(state().installPreparation)).toBe(true)
    state().closePanel()
    await stop()
    expect(api.abort).not.toHaveBeenCalled()
    expect(api.cancelRun).not.toHaveBeenCalled()
  })
  it('waits for each exact terminal record, serializes the click, rechecks and uses the new token', async () => {
    const api = setup(impact(chat), impact(job))
    await start()
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    api.getRunStatus.mockImplementation(async (_id, id) => {
      if (id === chat.runId) await pending
      return { ...(id === chat.runId ? chat : job), status: 'cancelled' }
    })
    api.prepareInstall
      .mockResolvedValueOnce(blocked(impact(chat), impact(job)))
      .mockResolvedValueOnce(clear)
    const result = stop()
    await stop()
    await vi.waitFor(() => expect(api.cancelRun).toHaveBeenCalledOnce())
    expect(api.installAndRestart).not.toHaveBeenCalled()
    finish()
    await result
    expect(api.abort.mock.calls).toEqual([[chat.conversationId, chat.runId]])
    expect(api.cancelRun.mock.calls).toEqual([[{ workspacePath: '/space', runId: 'job' }]])
    expect(api.prepareInstall).toHaveBeenCalledTimes(3)
    expect(api.installAndRestart.mock.calls).toEqual([[{ confirmationToken: 'fresh' }]])
    expect(useAgentStore.getState().conversations[chat.conversationId].input).toBe('保留草稿')
  })
  it.each([
    [dirty],
    [impact({ ...chat, canStop: false })],
    [impact({ ...chat, workspaceKey: '/other' })],
    [impact({ ...chat, startedAt: 999 })],
    [impact({ ...chat, runId: 'replacement' })],
    [impact(job)],
  ])('rejects changes before dispatching any stop %j', async (change) => {
    const api = setup(impact(chat))
    await start()
    api.prepareInstall.mockResolvedValueOnce(blocked(impact(chat), change))
    await stop()
    expect(api.abort).not.toHaveBeenCalled()
    expect(api.cancelRun).not.toHaveBeenCalled()
    expect(api.installAndRestart).not.toHaveBeenCalled()
  })
  it('does not treat a missing ledger record as proof that the task finished', async () => {
    const api = setup(impact(chat))
    await start()
    api.prepareInstall.mockResolvedValueOnce(clear)
    api.getRunStatus.mockResolvedValueOnce(null as never)
    await stop()
    expect(api.abort).not.toHaveBeenCalled()
    expect(api.installAndRestart).not.toHaveBeenCalled()
    expect(state().manualInstallerError).toContain('重新检查')
  })
  it('blocks an unverified scheduled task and an unsupported runtime', async () => {
    const api = setup(
      impact({ ...job, workspaceKey: '/other' }),
      impact({ ...chat, canStop: false }),
    )
    await start()
    expect(state().installPreparation?.tasks?.every((t) => !!t.reason)).toBe(true)
    await stop()
    expect(api.cancelRun).not.toHaveBeenCalled()
    expect(api.abort).not.toHaveBeenCalled()
  })
  it('checks account revision across A to B to A and the original update', async () => {
    const api = setup(impact(chat))
    await start()
    setWorkspaceStateOwnerKey('local:two')
    setWorkspaceStateOwnerKey('local:one')
    await stop()
    expect(api.abort).not.toHaveBeenCalled()
    state().setSnapshot({ ...ready, operationId: 'replacement' })
    await stop()
    expect(api.abort).not.toHaveBeenCalled()
  })
  it('skips a naturally finished task, never stops a newcomer at final inspection', async () => {
    const api = setup(impact(chat), impact(job))
    await start()
    api.getRunStatus.mockResolvedValueOnce({ ...chat, status: 'succeeded' })
    api.prepareInstall
      .mockResolvedValueOnce(blocked(impact(job)))
      .mockResolvedValueOnce(blocked(impact({ ...chat, runId: 'next' })))
    await stop()
    expect(api.abort).not.toHaveBeenCalled()
    expect(api.cancelRun).toHaveBeenCalledOnce()
    expect(api.installAndRestart).not.toHaveBeenCalled()
    expect(state().installPreparation?.tasks?.[0].run.runId).toBe('next')
  })
  it('retains individual results when scheduled cancellation is refused', async () => {
    const api = setup(impact(chat), impact(job))
    api.cancelRun.mockResolvedValue({ success: false })
    await start()
    await stop()
    expect(state().installPreparation?.tasks?.map((t) => t.state)).toEqual(['已停止', '未确认停止'])
    await stop()
    expect(api.abort).toHaveBeenCalledOnce()
    expect(api.installAndRestart).not.toHaveBeenCalled()
  })
  it('requires a new click to retry failed cancellation and never duplicates a pending stop', async () => {
    const cancelling = { ...chat, status: 'cancelling' as const }
    const api = setup(impact({ ...cancelling, canStop: false }))
    await start()
    await stop()
    expect(api.abort).not.toHaveBeenCalled()
    const retry = blocked(impact(cancelling))
    api.prepareInstall.mockResolvedValue(retry)
    await start()
    expect(api.abort).not.toHaveBeenCalled()
    expect(canStopTasks(state().installPreparation)).toBe(true)
    api.prepareInstall.mockResolvedValueOnce(retry).mockResolvedValueOnce(clear)
    await stop()
    expect(api.abort.mock.calls).toEqual([[chat.conversationId, chat.runId]])
    expect(api.installAndRestart).toHaveBeenCalledOnce()
  })

  it('unlocks on timeout and ignores late success', async () => {
    vi.useFakeTimers()
    const api = setup(impact(chat))
    let resolve!: () => void
    api.abort.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = () => done({ accepted: true })
        }),
    )
    await start()
    const waiting = stop()
    await vi.advanceTimersByTimeAsync(13000)
    await waiting
    expect(state().installBusy).toBe(false)
    expect(state().installPreparation?.tasks?.[0].state).toBe('未确认停止')
    resolve()
    await vi.advanceTimersByTimeAsync(20000)
    expect(api.installAndRestart).not.toHaveBeenCalled()
  })
})
