import { describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ windows: [{ isDestroyed: () => false }], quit: vi.fn() }))
vi.mock('electron', () => ({
  app: { quit: electron.quit },
  BrowserWindow: { getAllWindows: () => electron.windows },
}))
import { createUpdateInstallLifecycle, inspectMainUpdateImpacts } from './update-install-lifecycle'
import { UpdateInstallFlushError } from './update-installer'
import { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { createRuntimeState } from '../runtime/app-runtime'

const PROCESSES = [
  { pid: 100, ppid: 1, pgid: 100, tpgid: 120, command: '/bin/zsh -l -i' },
  { pid: 120, ppid: 100, pgid: 120, tpgid: 120, command: 'pnpm dev' },
  { pid: 200, ppid: 1, pgid: 200, tpgid: 200, command: '/bin/zsh -l -i' },
]
const terminal = (sessionId: string, processId: number): object => ({
  sessionId,
  processId,
  status: 'running',
  runtime: {
    location: 'local',
    cwd: '/code/shop',
    workspaceRef: { kind: 'local', path: '/code/shop' },
  },
})

describe('update installation work protection', () => {
  it('only blocks live work across projects, including cancellation until confirmed', async () => {
    const runtime = createRuntimeState(false)
    const ledger = new AgentRuntimeStateStore()
    runtime.agentRuntimeStateStore = ledger
    const lifecycle = createUpdateInstallLifecycle(runtime)
    runtime.rendererWorkspaceStateFlush = {
      requestInstallReadiness: async () => ({ success: true, updateInstallImpacts: [] }),
    } as never
    await ledger.beginRun({ conversationId: 'chat', runId: 'old', workspaceKey: '/private/other' })
    await ledger.finishRun('chat', 'old', 'succeeded')
    await expect(lifecycle.inspect()).resolves.toEqual([])
    await ledger.beginRun({ conversationId: 'chat', runId: 'live', workspaceKey: '/private/shop' })
    await expect(lifecycle.inspect()).resolves.toEqual([
      expect.objectContaining({
        kind: 'agent',
        severity: 'blocked',
        label: 'Agent · shop',
        detail: expect.stringContaining('正在运行'),
      }),
    ])
    await ledger.markCancelling('chat', 'live')
    await expect(lifecycle.inspect()).resolves.toEqual([
      expect.objectContaining({ detail: expect.stringContaining('正在停止') }),
    ])
    await ledger.finishRun('chat', 'live', 'cancelled')
    await expect(lifecycle.inspect()).resolves.toEqual([])
  })

  it('matches an outstanding send only to its own live run and trusts only main for stop targets', async () => {
    const runtime = createRuntimeState(false)
    const ledger = new AgentRuntimeStateStore()
    runtime.agentRuntimeStateStore = ledger
    const conversationId = 'agent-1-alpha'
    const runId = 'live'
    await ledger.beginRun({ conversationId, runId, workspaceKey: '/shop' })
    const pending = {
      kind: 'agent',
      severity: 'blocked',
      label: '发送',
      detail: '',
      pendingSend: { conversationId, runId },
    }
    const impacts: unknown[] = [
      pending,
      { ...pending, pendingSend: { conversationId, runId: 'other' } },
    ]
    runtime.rendererWorkspaceStateFlush = {
      requestInstallReadiness: async () => ({ success: true, updateInstallImpacts: impacts }),
    } as never
    const canAbortRun = vi.fn(() => true)
    runtime.agentBridge = { canAbortRun } as never
    const lifecycle = createUpdateInstallLifecycle(runtime)
    expect(await lifecycle.inspect()).toMatchObject([
      impacts[1],
      { run: { conversationId, runId, workspaceKey: '/shop', source: 'chat', canStop: true } },
    ])
    await ledger.markCancelling(conversationId, runId)
    canAbortRun.mockReturnValue(false)
    expect((await lifecycle.inspect())[1].run?.canStop).toBe(false)
    canAbortRun.mockReturnValue(true)
    expect((await lifecycle.inspect())[1].run).toMatchObject({
      status: 'cancelling',
      canStop: true,
    })
    impacts.push({ ...pending, run: { canStop: true } })
    await expect(lifecycle.inspect()).rejects.toThrow('Invalid renderer impact')
  })

  it('reports a scheduled run once and keeps independent queued tasks protected', async () => {
    const runtime = createRuntimeState(false)
    const ledger = new AgentRuntimeStateStore()
    runtime.agentRuntimeStateStore = ledger
    await ledger.beginRun({
      conversationId: 'scheduled-task:job',
      runId: 'job',
      workspaceKey: '/private/我的空间',
    })
    runtime.agentBridge = { canAbortRun: () => true } as never
    const status = { runningRunId: 'job', queuedCount: 0 }
    runtime.scheduledTaskService = { getRuntimeStatus: () => status } as never
    await expect(inspectMainUpdateImpacts(runtime)).resolves.toEqual([
      expect.objectContaining({
        label: '定时任务 · 我的空间',
        run: expect.objectContaining({ source: 'scheduled', canStop: true }),
      }),
    ])
    status.queuedCount = 1
    expect((await inspectMainUpdateImpacts(runtime)).map((i) => i.kind)).toEqual([
      'agent',
      'long_task',
    ])
  })

  it('keeps backend cleanup and remote work independent from the local ledger', async () => {
    const runtime = createRuntimeState(false)
    runtime.agentBridge = { hasActiveWork: () => true } as never
    runtime.cclinkRemoteService = { hasActiveWork: () => true } as never
    expect((await inspectMainUpdateImpacts(runtime)).map((i) => i.label)).toEqual([
      'Agent 正在切换或收尾',
      '远程任务或上传尚未结束',
    ])
  })

  it('blocks live terminals, browser downloads and background tasks rather than cancelling them', async () => {
    const runtime = createRuntimeState(false)
    runtime.terminalSessionRegistry = { list: () => [terminal('busy', 100)] } as never
    runtime.browserDownloadStore = { listDownloads: () => [{ status: 'downloading' }] } as never
    runtime.mediaRenderService = { hasActiveWork: () => true } as never
    const impacts = await inspectMainUpdateImpacts(runtime, async () => PROCESSES)
    expect(impacts.map((impact) => impact.kind)).toEqual(['terminal', 'browser', 'long_task'])
  })

  it('lets idle shells through and names the terminal that is running something', async () => {
    const runtime = createRuntimeState(false)
    runtime.terminalSessionRegistry = {
      list: () => [terminal('quiet', 200), terminal('busy', 100)],
    } as never
    expect(await inspectMainUpdateImpacts(runtime, async () => PROCESSES)).toEqual([
      {
        kind: 'terminal',
        severity: 'blocked',
        label: '终端 · shop',
        detail: '/code/shop\n正在运行：pnpm dev',
        terminal: { sessionId: 'busy', canEnd: true },
      },
    ])
  })

  it('refuses unavailable renderer evidence and persistence failure', async () => {
    const runtime = createRuntimeState(false)
    const lifecycle = createUpdateInstallLifecycle(runtime)
    await expect(lifecycle.inspect()).rejects.toThrow('Renderer readiness')
    await expect(lifecycle.flush()).rejects.toEqual(
      new UpdateInstallFlushError('workspace_flush_failed'),
    )
    expect(electron.quit).not.toHaveBeenCalled()
  })

  it('preserves the oversized conversation classification from the trusted renderer', async () => {
    const runtime = createRuntimeState(false)
    runtime.rendererWorkspaceStateFlush = {
      requestFlush: async () => 'agent_conversations_too_large',
    } as never

    await expect(createUpdateInstallLifecycle(runtime).flush()).rejects.toEqual(
      new UpdateInstallFlushError('agent_conversations_too_large'),
    )
  })

  it('reports what failed, and does not call a timeout unsaved work', async () => {
    const runtime = createRuntimeState(false)
    const requestFlush = vi.fn(async () => 'failed')
    runtime.rendererWorkspaceStateFlush = { requestFlush, failureDetail: '没存上的是：A' } as never
    const lifecycle = createUpdateInstallLifecycle(runtime)
    await expect(lifecycle.flush()).rejects.toMatchObject({ detail: '没存上的是：A' })
    expect(requestFlush).toHaveBeenLastCalledWith(false, undefined)
    requestFlush.mockResolvedValue('timeout')
    await expect(lifecycle.flush({ patient: true })).rejects.toMatchObject({
      detail: expect.stringContaining('不代表有内容没保存'),
    })
    expect(requestFlush).toHaveBeenLastCalledWith(false, 30_000)
    requestFlush.mockResolvedValue('flushed')
    runtime.mediaAssetService = { flush: async () => Promise.reject(Error('只读磁盘')) } as never
    await expect(lifecycle.flush()).rejects.toMatchObject({
      detail: '没存上的是：媒体素材。原因：只读磁盘。',
    })
  })

  it('drains predictions before collecting installation impacts and fails closed on timeout', async () => {
    const runtime = createRuntimeState(false)
    const state = new AgentRuntimeStateStore()
    runtime.agentRuntimeStateStore = state
    await state.beginRun({ conversationId: 'internal', runId: 'pending', workspaceKey: null }, true)
    const drainPromptSuggestion = vi.fn(async () => {
      await state.finishRun('internal', 'pending', 'cancelled')
      return true
    })
    runtime.agentBridge = { drainPromptSuggestion, hasActiveWork: () => false } as never
    expect(await inspectMainUpdateImpacts(runtime)).toEqual([])
    drainPromptSuggestion.mockResolvedValueOnce(false)
    expect(await inspectMainUpdateImpacts(runtime)).toContainEqual(
      expect.objectContaining({ kind: 'agent', severity: 'blocked' }),
    )
  })

  it('reuses the existing Agent configuration guard and resumes scheduler on abort', async () => {
    const runtime = createRuntimeState(false)
    const endConfigurationChange = vi.fn()
    const resume = vi.fn()
    runtime.agentBridge = { beginConfigurationChange: () => true, endConfigurationChange } as never
    runtime.scheduledTaskService = { pauseForUpdate: () => resume } as never
    runtime.rendererWorkspaceStateFlush = {
      prepareUpdateQuit: async () => true,
      cancelUpdateQuit: vi.fn(),
    } as never
    const release = await createUpdateInstallLifecycle(runtime).acquire!()
    release()
    expect(endConfigurationChange).toHaveBeenCalledOnce()
    expect(resume).toHaveBeenCalledOnce()
  })
})

it('checks quit before handing off installation and rolls back a cancelled quit', async () => {
  const runtime = createRuntimeState(false)
  const prepareUpdateQuit = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  const cancelUpdateQuit = vi.fn()
  const commitUpdateQuit = vi.fn()
  runtime.rendererWorkspaceStateFlush = {
    prepareUpdateQuit,
    cancelUpdateQuit,
    commitUpdateQuit,
  } as never
  const resume = vi.fn()
  runtime.scheduledTaskService = { pauseForUpdate: () => resume } as never
  const lifecycle = createUpdateInstallLifecycle(runtime)
  await expect(lifecycle.acquire!()).rejects.toThrow()
  expect(resume).toHaveBeenCalledOnce()
  expect(electron.quit).not.toHaveBeenCalled()
  const release = await lifecycle.acquire!()
  release()
  expect(cancelUpdateQuit).toHaveBeenCalledOnce()
  await lifecycle.acquire!()
  lifecycle.quit()
  expect(commitUpdateQuit).toHaveBeenCalledOnce()
  expect(electron.quit).toHaveBeenCalledOnce()
})
