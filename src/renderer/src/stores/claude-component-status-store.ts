import { create } from 'zustand'
import type { ClaudeRuntimeStatus } from '@shared/claude-runtime'
import type {
  ManagedClaudeRuntimeOperationResult,
  ManagedClaudeRuntimeStatus,
  ManagedClaudeSdkOperationResult,
  ManagedClaudeSdkStatus,
} from '@shared/ipc/runtime-components'

interface ClaudeComponentStatusState {
  claudeRuntime: ClaudeRuntimeStatus | null
  managedClaude: ManagedClaudeRuntimeStatus | null
  claudeSdk: ManagedClaudeSdkStatus | null
  runtimeFailed: boolean
  sdkBusy: boolean
  runtimeBusy: boolean
  lastError: string | null
  initialized: boolean
  refresh: () => Promise<void>
  installSdk: (repair?: boolean) => Promise<ManagedClaudeSdkOperationResult | null>
  installOrRepairManagedClaude: (
    repair?: boolean,
  ) => Promise<ManagedClaudeRuntimeOperationResult | null>
}

let pollTimer: ReturnType<typeof setInterval> | null = null

function startPolling(refresh: () => Promise<void>): () => void {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = setInterval(() => {
    void refresh()
  }, 400)
  return () => {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }
}

export const useClaudeComponentStatusStore = create<ClaudeComponentStatusState>((set, get) => ({
  claudeRuntime: null,
  managedClaude: null,
  claudeSdk: null,
  runtimeFailed: false,
  sdkBusy: false,
  runtimeBusy: false,
  lastError: null,
  initialized: false,

  refresh: async () => {
    const api = window.cclinkStudio
    if (!api?.runtimeComponents) return
    const [runtimeResult, managedResult, sdkResult] = await Promise.allSettled([
      api.settings?.getClaudeRuntimeStatus
        ? api.settings.getClaudeRuntimeStatus()
        : Promise.resolve({ success: false as const }),
      api.runtimeComponents.getManagedClaudeStatus
        ? api.runtimeComponents.getManagedClaudeStatus()
        : Promise.resolve(null),
      api.runtimeComponents.getManagedClaudeSdkStatus
        ? api.runtimeComponents.getManagedClaudeSdkStatus()
        : Promise.resolve(null),
    ])

    set((prev) => {
      const next: Partial<ClaudeComponentStatusState> = { initialized: true }
      if (runtimeResult.status === 'fulfilled' && runtimeResult.value.success) {
        next.claudeRuntime = runtimeResult.value.status ?? null
        next.runtimeFailed = !runtimeResult.value.status
      } else if (runtimeResult.status === 'rejected') {
        next.runtimeFailed = true
      }
      if (managedResult.status === 'fulfilled' && managedResult.value) {
        next.managedClaude = managedResult.value
      }
      if (sdkResult.status === 'fulfilled' && sdkResult.value) {
        next.claudeSdk = sdkResult.value
      }
      if (!prev.sdkBusy && !prev.runtimeBusy) {
        next.lastError =
          next.claudeSdk?.failure?.message ?? next.managedClaude?.failure?.message ?? prev.lastError
      }
      return next
    })
  },

  installSdk: async (repair = false) => {
    const api = window.cclinkStudio?.runtimeComponents
    if (!api?.installManagedClaudeSdk) return null
    if (get().sdkBusy || get().runtimeBusy) return null
    set({ sdkBusy: true, lastError: null })
    const stopPolling = startPolling(get().refresh)
    try {
      const result = repair
        ? await api.repairManagedClaudeSdk()
        : await api.installManagedClaudeSdk()
      set({
        claudeSdk: result.status,
        lastError: result.success ? null : (result.error ?? 'Claude 适配组件安装失败'),
      })
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      set({ lastError: message })
      return null
    } finally {
      stopPolling()
      set({ sdkBusy: false })
      await get().refresh()
    }
  },

  installOrRepairManagedClaude: async (repair = false) => {
    const api = window.cclinkStudio?.runtimeComponents
    if (!api?.installManagedClaude) return null
    if (get().sdkBusy || get().runtimeBusy) return null
    set({ runtimeBusy: true, lastError: null })
    const stopPolling = startPolling(get().refresh)
    try {
      const result = repair ? await api.repairManagedClaude() : await api.installManagedClaude()
      set({
        managedClaude: result.status,
        lastError: result.success ? null : (result.error ?? 'Claude Runtime 安装失败'),
      })
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      set({ lastError: message })
      return null
    } finally {
      stopPolling()
      set({ runtimeBusy: false })
      await get().refresh()
    }
  },
}))
