import { describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ windows: [{ isDestroyed: () => false }], quit: vi.fn() }))
vi.mock('electron', () => ({
  app: { quit: electron.quit },
  BrowserWindow: { getAllWindows: () => electron.windows },
}))
import { createUpdateInstallLifecycle, inspectMainUpdateImpacts } from './update-install-lifecycle'
import { UpdateInstallFlushError } from './update-installer'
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

  it('reuses the existing Agent configuration guard and resumes scheduler on abort', () => {
    const runtime = createRuntimeState(false)
    const endConfigurationChange = vi.fn()
    const resume = vi.fn()
    runtime.agentBridge = { beginConfigurationChange: () => true, endConfigurationChange } as never
    runtime.scheduledTaskService = { pauseForUpdate: () => resume } as never
    createUpdateInstallLifecycle(runtime).acquire!()()
    expect(endConfigurationChange).toHaveBeenCalledOnce()
    expect(resume).toHaveBeenCalledOnce()
  })
})
