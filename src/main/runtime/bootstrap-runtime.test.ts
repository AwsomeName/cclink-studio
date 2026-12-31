import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRuntimeState } from './app-runtime'

const lifecycle = vi.hoisted(() => ({
  calls: [] as string[],
  failAt: null as string | null,
  step(name: string): void {
    this.calls.push(name)
    if (this.failAt === name) throw new Error(`${name} failed`)
  },
}))

vi.mock('./core-services', () => ({
  bootstrapStateServices: () => lifecycle.step('start:state'),
  shutdownStateServices: async (
    runtime: ReturnType<typeof createRuntimeState>,
    stopAgentStep: typeof import('./shutdown').runShutdownStep,
  ) => {
    lifecycle.step('stop:state')
    if (runtime.scheduledTaskService?.flush)
      await stopAgentStep('ScheduledTaskService', () => runtime.scheduledTaskService?.flush())
    runtime.scheduledTaskService = null
  },
  bootstrapMainProcessServices: () => lifecycle.step('start:main'),
  shutdownMainProcessServices: () => lifecycle.step('stop:main'),
}))

vi.mock('../company-workspace/company-workspace-runtime', () => ({
  createCompanyWorkspaceRuntime: () => ({
    name: 'company-workspace',
    start: () => lifecycle.step('start:company'),
    stop: () => lifecycle.step('stop:company'),
  }),
}))

vi.mock('./window-runtime', () => ({
  createWindowRuntime: () => lifecycle.step('start:window'),
  destroyWindowRuntime: () => lifecycle.step('stop:window'),
}))

vi.mock('./automation-runtime', () => ({
  bootstrapAutomationRuntime: () => lifecycle.step('start:automation'),
  shutdownAutomationRuntime: () => lifecycle.step('stop:automation'),
}))

vi.mock('../agent/agent-bridge', () => ({ AgentBridge: vi.fn() }))
vi.mock('./agent-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agent-runtime')>()
  return {
    ...actual,
    bootstrapAgentRuntime: vi.fn(() => lifecycle.step('start:agent')),
    shutdownAgentRuntime: (...args: Parameters<typeof actual.shutdownAgentRuntime>) => {
      lifecycle.step('stop:agent')
      return actual.shutdownAgentRuntime(...args)
    },
  }
})

import {
  ScheduledTaskService,
  ScheduledTaskStopWriteError,
} from '../scheduled-task/scheduled-task-service'
import { bootstrapAgentRuntime } from './agent-runtime'
import { bootstrapRuntime, rebuildRuntime } from './bootstrap-runtime'
import { shutdownRuntime } from './shutdown-runtime'

const windowOptions = {
  preloadPath: '/tmp/preload.js',
  rendererHtmlPath: '/tmp/index.html',
}

describe('runtime lifecycle registry', () => {
  beforeEach(() => {
    vi.mocked(bootstrapAgentRuntime).mockReset()
    lifecycle.calls.length = 0
    lifecycle.failAt = null
  })

  it('uses the same declarations for startup, rebuild, and shutdown', async () => {
    const runtime = createRuntimeState(true)

    await bootstrapRuntime(runtime, windowOptions)
    await rebuildRuntime(runtime)
    await shutdownRuntime(runtime)

    expect(lifecycle.calls).toEqual([
      'start:state',
      'start:window',
      'start:main',
      'start:company',
      'start:automation',
      'start:agent',
      'stop:agent',
      'stop:automation',
      'stop:company',
      'stop:main',
      'stop:window',
      'stop:state',
      'start:state',
      'start:window',
      'start:main',
      'start:company',
      'start:automation',
      'start:agent',
      'stop:agent',
      'stop:automation',
      'stop:company',
      'stop:main',
      'stop:window',
      'stop:state',
    ])
    expect(runtime.serviceRegistry?.getState()).toBe('idle')
  })

  it('awaits each old owner through two rebuilds but permits detach on exit', async () => {
    const runtime = createRuntimeState(true)
    const owners = new Set<number>()
    const listeners = new Set<number>()
    const executors = new Set<number>()
    const starts: number[][] = []
    const waits: boolean[] = []
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let release!: () => void
    const start = async () => {
      starts.push([...owners, ...listeners, ...executors])
      const id = starts.length
      owners.add(id)
      listeners.add(id)
      executors.add(id)
      runtime.scheduledTaskService = {
        stopRuntime() {
          executors.delete(id)
          if (id === 1) throw new ScheduledTaskStopWriteError([Error('disk full')], 'ledger')
        },
      } as never
      runtime.agentBridge = {
        async destroy({ waitForActiveRuns }: { waitForActiveRuns: boolean }) {
          waits.push(waitForActiveRuns)
          if (waitForActiveRuns)
            await new Promise<void>((resolve) => {
              release = resolve
            })
          owners.delete(id)
          listeners.delete(id)
        },
      } as never
    }
    vi.mocked(bootstrapAgentRuntime).mockImplementation(start)
    try {
      await bootstrapRuntime(runtime, windowOptions)
      for (const id of [1, 2]) {
        const rebuilding = rebuildRuntime(runtime)
        await vi.waitFor(() => expect(waits).toHaveLength(id))
        expect(waits.at(-1)).toBe(true)
        expect(starts).toHaveLength(id)
        expect(executors.size).toBe(0)
        release()
        await rebuilding
        expect([...owners]).toEqual([id + 1])
        expect([...listeners]).toEqual([id + 1])
        expect([...executors]).toEqual([id + 1])
      }
      await shutdownRuntime(runtime)
      expect(starts).toEqual([[], [], []])
      expect(waits).toEqual([true, true, false])
      expect(owners.size + listeners.size + executors.size).toBe(0)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('agent-runtime'),
        expect.any(AggregateError),
      )
    } finally {
      warn.mockRestore()
    }
  })

  it.each(['wake', 'bot', 'scheduler', 'bridge', 'claude'])(
    'bounds the whole rebuild when %s never returns and keeps the old owner isolated',
    async (blocked) => {
      vi.useFakeTimers()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const runtime = createRuntimeState(true)
        await bootstrapRuntime(runtime, windowOptions)
        const calls: string[] = []
        const step = (label: string) => async () => {
          calls.push(label)
          if (label === blocked) await new Promise<void>(() => {})
          if (label === 'wake') await new Promise<void>((resolve) => setTimeout(resolve, 1900))
        }
        runtime.sessionOpenCoordinator = { wake: { suspend: step('wake') } } as never
        runtime.botSupervisor = { stop: step('bot') } as never
        runtime.scheduledTaskService = {
          stopRuntime: step('scheduler'),
          markRuntimeUnavailable: vi.fn(),
        } as never
        runtime.agentBridge = { destroy: step('bridge') } as never
        runtime.claudeRuntimeManager = { dispose: step('claude') } as never
        const done = vi.fn()
        void rebuildRuntime(runtime).then(done)
        await vi.advanceTimersByTimeAsync(2999)
        expect(done).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(done).toHaveBeenCalledOnce()
        expect(calls).toEqual(['wake', 'bot', 'scheduler', 'bridge', 'claude'])
        expect(runtime.agentBridge).toBeNull()
        expect(runtime.capabilities.get('agent-backend').state).toBe('failed')
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('超时'), expect.anything())
        // The next generation has its own services. Its successful shutdown must not
        // clear the first generation's outstanding release.
        runtime.sessionOpenCoordinator = null
        runtime.botSupervisor = null
        runtime.scheduledTaskService = null
        runtime.claudeRuntimeManager = null
        await rebuildRuntime(runtime)
        expect(lifecycle.calls.filter((name) => name === 'start:window')).toHaveLength(3)
        expect(lifecycle.calls.filter((name) => name === 'start:agent')).toHaveLength(1)
        await shutdownRuntime(runtime)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        vi.useRealTimers()
        warn.mockRestore()
      }
    },
  )

  it('recovers the current window exactly once after all late steps settle', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const runtime = createRuntimeState(true)
      await bootstrapRuntime(runtime, windowOptions)
      let wake!: () => void
      let release!: () => void
      runtime.sessionOpenCoordinator = {
        wake: {
          suspend: () =>
            new Promise<void>((resolve) => {
              wake = resolve
            }),
        },
      } as never
      const destroy = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            release = resolve
          }),
      )
      runtime.agentBridge = { destroy } as never
      const done = vi.fn()
      void rebuildRuntime(runtime).then(done)
      await vi.advanceTimersByTimeAsync(3000)
      expect(done).toHaveBeenCalledOnce()
      expect(destroy).toHaveBeenCalledOnce()
      const currentStop = vi.fn()
      runtime.sessionOpenCoordinator = null
      runtime.botSupervisor = { stop: currentStop } as never
      release()
      await vi.advanceTimersByTimeAsync(0)
      await rebuildRuntime(runtime)
      expect(lifecycle.calls.filter((name) => name === 'start:agent')).toHaveLength(1)
      wake()
      await vi.advanceTimersByTimeAsync(0)
      expect(currentStop).toHaveBeenCalledOnce()
      expect(lifecycle.calls.filter((name) => name === 'start:agent')).toHaveLength(2)
      expect(destroy).toHaveBeenCalledOnce()
      await shutdownRuntime(runtime)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it('does not publish a superseded recovery into the next window', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const runtime = createRuntimeState(true)
      await bootstrapRuntime(runtime, windowOptions)
      let release!: () => void
      let finishBootstrap!: () => void
      runtime.agentBridge = {
        destroy: () =>
          new Promise<void>((resolve) => {
            release = resolve
          }),
      } as never
      const current = { destroy: vi.fn() }
      const recovering = vi.fn(async (target: typeof runtime) => {
        await new Promise<void>((resolve) => {
          finishBootstrap = resolve
        })
        target.agentBridge = { destroy: vi.fn() } as never
      })
      vi.mocked(bootstrapAgentRuntime)
        .mockImplementationOnce(recovering)
        .mockImplementationOnce(async (target) => {
          target.agentBridge = current as never
        })
      const first = rebuildRuntime(runtime)
      await vi.advanceTimersByTimeAsync(3000)
      await first
      release()
      await vi.advanceTimersByTimeAsync(0)
      expect(recovering).toHaveBeenCalledOnce()
      await rebuildRuntime(runtime)
      finishBootstrap()
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.agentBridge).toBe(current)
      await shutdownRuntime(runtime)
      expect(current.destroy).toHaveBeenCalledWith({ waitForActiveRuns: false })
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it('never recovers a late release into a closed runtime', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const runtime = createRuntimeState(true)
      await bootstrapRuntime(runtime, windowOptions)
      let release!: () => void
      runtime.agentBridge = {
        destroy: () =>
          new Promise<void>((resolve) => {
            release = resolve
          }),
      } as never
      const rebuilding = rebuildRuntime(runtime)
      await vi.advanceTimersByTimeAsync(3000)
      await rebuilding
      await shutdownRuntime(runtime)
      release()
      await vi.advanceTimersByTimeAsync(0)
      expect(lifecycle.calls.filter((name) => name === 'start:agent')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it('does not rejoin a stuck mutation queue in the state-services flush', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const runtime = createRuntimeState(true)
      await bootstrapRuntime(runtime, windowOptions)
      const service = new ScheduledTaskService({} as never, {
        homePath: '/unused',
        userDataPath: '/unused',
      })
      await service.markRuntimeUnavailable('fixture')
      service['mutationQueue'] = new Promise<void>(() => {})
      const flush = vi.spyOn(service, 'flush')
      runtime.scheduledTaskService = service
      const destroy = vi.fn()
      runtime.agentBridge = { destroy } as never
      const done = vi.fn()
      void rebuildRuntime(runtime).then(done)
      await vi.advanceTimersByTimeAsync(3000)
      expect(service.getRuntimeStatus().state).toBe('stopping')
      expect(flush).toHaveBeenCalledOnce()
      expect(destroy).toHaveBeenCalledWith({ waitForActiveRuns: true })
      expect(done).toHaveBeenCalledOnce()
      expect(runtime.capabilities.get('agent-backend').state).toBe('failed')
      await shutdownRuntime(runtime)
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it('reports a late failure and never treats it as a successful release', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const runtime = createRuntimeState(true)
      await bootstrapRuntime(runtime, windowOptions)
      let reject!: (error: Error) => void
      runtime.agentBridge = {
        destroy: () =>
          new Promise<void>((_, fail) => {
            reject = fail
          }),
      } as never
      const done = vi.fn()
      void rebuildRuntime(runtime).then(done)
      await vi.advanceTimersByTimeAsync(3000)
      expect(done).toHaveBeenCalledOnce()
      const error = Error('release failed')
      reject(error)
      await vi.advanceTimersByTimeAsync(0)
      await rebuildRuntime(runtime)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('AgentBridge'),
        expect.objectContaining({ cause: error }),
      )
      expect(lifecycle.calls.filter((name) => name === 'start:agent')).toHaveLength(1)
      await shutdownRuntime(runtime)
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it('keeps the workbench but never attaches another Agent after unconfirmed teardown', async () => {
    const runtime = createRuntimeState(true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await bootstrapRuntime(runtime, windowOptions)
      runtime.agentBridge = { destroy: vi.fn().mockRejectedValue(Error('busy')) } as never
      await rebuildRuntime(runtime)
      await rebuildRuntime(runtime)
      expect(lifecycle.calls.filter((name) => name === 'start:agent')).toHaveLength(1)
      expect(lifecycle.calls.filter((name) => name === 'start:window')).toHaveLength(3)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('agent-runtime'),
        expect.any(AggregateError),
      )
      expect(runtime.capabilities.get('agent-backend').state).toBe('failed')
    } finally {
      await shutdownRuntime(runtime)
      warn.mockRestore()
    }
  })

  it('rolls back a partially started runtime through the same declarations', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const runtime = createRuntimeState(true)
    lifecycle.failAt = 'start:automation'

    await expect(bootstrapRuntime(runtime, windowOptions)).rejects.toThrow(
      'start:automation failed',
    )

    expect(lifecycle.calls).toEqual([
      'start:state',
      'start:window',
      'start:main',
      'start:company',
      'start:automation',
      'stop:automation',
      'stop:company',
      'stop:main',
      'stop:window',
      'stop:state',
    ])
    expect(runtime.serviceRegistry?.getState()).toBe('idle')
    error.mockRestore()
  })
})
it('isolates backend startup failure and stops hosting before the agent', async () => {
  const runtime = createRuntimeState(true)
  runtime.localBackends = {
    start() {
      lifecycle.step('start:backends')
      throw Error('fixture')
    },
    stop() {
      lifecycle.step('stop:backends')
    },
  } as never
  lifecycle.calls.length = 0
  lifecycle.failAt = null
  await bootstrapRuntime(runtime, windowOptions)
  expect(lifecycle.calls.at(-1)).toBe('start:backends')
  await shutdownRuntime(runtime)
  expect(lifecycle.calls.slice(-7, -5)).toEqual(['stop:backends', 'stop:agent'])
})
