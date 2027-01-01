import { createLocalBackendsRuntime } from '../local-backends/local-backends-runtime'
import { createVoiceBarRuntime } from '../voice-bar/voice-bar-runtime'
import { createCompanyWorkspaceRuntime } from '../company-workspace/company-workspace-runtime'
import { createModalRuntime } from '../modal-compute/runtime'
import { createKaggleRuntime } from '../kaggle-compute/runtime'
import { createCloudStorageRuntime } from '../cloud-storage/runtime'
import { createColabRuntime } from '../colab-compute/runtime'
import { createHostsRuntime } from '../hosts/hosts-runtime'
import { createLocalCaptureRuntime } from '../local-capture/local-capture-runtime'
import { createDesktopRuntime } from '../remote-desktop/desktop-runtime'
import { createLocalTtsRuntime } from '../local-tts/local-tts-runtime'
import { createVoiceInputRuntime } from '../voice-input/voice-input-runtime'
import type { CclinkStudioRuntimeState } from './app-runtime'
import { ScheduledTaskStopWriteError } from '../scheduled-task/scheduled-task-service'
import { runShutdownStep } from './shutdown'
import { ServiceRegistry } from './service-registry'
import { createWindowRuntime, destroyWindowRuntime } from './window-runtime'
import {
  bootstrapStateServices,
  bootstrapMainProcessServices,
  shutdownMainProcessServices,
  shutdownStateServices,
} from './core-services'
import { bootstrapAutomationRuntime, shutdownAutomationRuntime } from './automation-runtime'
import { bootstrapAgentRuntime, shutdownAgentRuntime } from './agent-runtime'

// Wake suspension alone can take 2s. Share the remaining second across all other Agent waits.
const AGENT_REBUILD_WAIT_MS = 3000
const AGENT_RELEASE_FAILED = '旧 Agent 未确认停止，请退出并重新打开 Studio'

export interface RuntimeWindowOptions {
  preloadPath: string
  auxiliaryPreloadPath?: string
  rendererUrl?: string
  rendererHtmlPath: string
}

export async function bootstrapRuntime(
  runtime: CclinkStudioRuntimeState,
  windowOptions: RuntimeWindowOptions,
): Promise<void> {
  runtime.serviceRegistry ??= createRuntimeServiceRegistry(runtime, windowOptions)
  await runtime.serviceRegistry.startAll()
}

export async function rebuildRuntime(runtime: CclinkStudioRuntimeState): Promise<void> {
  if (!runtime.serviceRegistry) throw new Error('运行时尚未初始化')
  await runtime.serviceRegistry.restartAll()
}

export function createRuntimeServiceRegistry(
  runtime: CclinkStudioRuntimeState,
  windowOptions: RuntimeWindowOptions,
): ServiceRegistry {
  const registry = new ServiceRegistry()
  let agentReleaseFailed = false
  let pendingReleases = 0
  let remainingMs: number | undefined
  let awaitingRecovery = false
  let cancelRecovery: (() => void) | undefined

  async function recoverAgent() {
    if (!awaitingRecovery || pendingReleases || agentReleaseFailed) return
    if (registry.getState() === 'stopping' || registry.getState() === 'idle') return
    awaitingRecovery = false
    // Bootstrap writes directly to the live runtime across awaits. Revoke only an
    // unfinished recovery on shutdown so it cannot attach to a subsequent window.
    const { proxy, revoke } = Proxy.revocable(runtime, {})
    cancelRecovery = revoke
    pendingReleases++
    try {
      await bootstrapAgentRuntime(proxy)
    } catch (error) {
      if (cancelRecovery !== revoke) return
      runtime.capabilities.failed('agent-backend', error)
      console.warn('[CCLink Studio] Agent 恢复失败:', error)
    } finally {
      pendingReleases--
      if (cancelRecovery === revoke) cancelRecovery = undefined
      else void recoverAgent()
    }
  }

  // Start every cleanup in order, even after the budget runs out. A timeout only
  // releases the window; the actual completion still gates future Agent starts.
  const stopAgentStep: typeof runShutdownStep = async (label, cleanup, failures) => {
    if (remainingMs === undefined) return runShutdownStep(label, cleanup, failures)
    const started = performance.now()
    const errors: Error[] = []
    const task = runShutdownStep(label, cleanup, failures ? errors : undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    if (remainingMs > 0) {
      try {
        const result = await Promise.race([
          task,
          new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), remainingMs)
          }),
        ])
        if (result !== undefined) {
          remainingMs = Math.max(0, remainingMs - (performance.now() - started))
          if (!result) failures?.push(...errors)
          return result
        }
        console.warn('[CCLink Studio] Agent 重建清理超时，继续打开工作台', {
          label,
          budgetMs: AGENT_REBUILD_WAIT_MS,
        })
        remainingMs = 0
      } finally {
        clearTimeout(timer)
      }
    }
    pendingReleases++
    void task.then((ok) => {
      pendingReleases--
      if (!ok && failures) {
        if (!(errors[0].cause instanceof ScheduledTaskStopWriteError)) {
          agentReleaseFailed = true
          if (awaitingRecovery) runtime.capabilities.failed('agent-backend', AGENT_RELEASE_FAILED)
        }
        console.warn(`[CCLink Studio] ${label} 后台清理失败:`, errors[0])
      }
      void recoverAgent()
    })
    return false
  }
  registry.register({
    name: 'state-services',
    start: () => {
      remainingMs = undefined
      return bootstrapStateServices(runtime)
    },
    stop: () => shutdownStateServices(runtime, stopAgentStep),
  })
  registry.register({
    name: 'window-runtime',
    start: () => createWindowRuntime(runtime, windowOptions),
    stop: () => destroyWindowRuntime(runtime),
  })
  registry.register(createModalRuntime(runtime))
  registry.register(createKaggleRuntime(runtime))
  registry.register(createColabRuntime(runtime))
  registry.register(createHostsRuntime(runtime))
  registry.register({
    name: 'main-process-services',
    start: () => bootstrapMainProcessServices(runtime),
    stop: () => shutdownMainProcessServices(runtime, stopAgentStep),
  })
  registry.register(createCloudStorageRuntime(runtime))
  registry.register(createCompanyWorkspaceRuntime(runtime))
  registry.register(createLocalTtsRuntime(runtime))
  registry.register(createVoiceInputRuntime(runtime))
  registry.register(createVoiceBarRuntime(runtime, windowOptions))
  registry.register(createDesktopRuntime(runtime))
  registry.register(createLocalCaptureRuntime(runtime))
  registry.register({
    name: 'automation-runtime',
    start: () => bootstrapAutomationRuntime(runtime),
    stop: () => shutdownAutomationRuntime(runtime, stopAgentStep),
  })
  registry.register({
    name: 'agent-runtime',
    start: async () => {
      if (!agentReleaseFailed && !pendingReleases) return bootstrapAgentRuntime(runtime)
      const reason = agentReleaseFailed
        ? AGENT_RELEASE_FAILED
        : '旧 Agent 未确认停止，清理完成后将自动恢复'
      runtime.capabilities.failed('agent-backend', reason)
      await runtime.scheduledTaskService?.markRuntimeUnavailable(reason)
      awaitingRecovery = !agentReleaseFailed
      void recoverAgent()
    },
    stop: async (reason) => {
      try {
        awaitingRecovery = false
        cancelRecovery?.()
        cancelRecovery = undefined
        if (reason === 'restart') remainingMs = AGENT_REBUILD_WAIT_MS
        await shutdownAgentRuntime(runtime, reason !== 'shutdown', stopAgentStep)
      } catch (error) {
        // The next ledger load reconciles unfinished runs once writes are available again.
        const ledgerOnly =
          error instanceof AggregateError &&
          error.errors.length === 1 &&
          error.errors[0]?.cause instanceof ScheduledTaskStopWriteError
        if (!ledgerOnly) agentReleaseFailed = true
        throw error
      }
    },
  })
  registry.register(createLocalBackendsRuntime(runtime))
  return registry
}
