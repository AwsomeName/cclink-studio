import { create } from 'zustand'
import type {
  ComputeSlotBoard,
  ComputeSlotResult,
  LocalCodexHostCandidate,
} from '@shared/compute-slots'

/**
 * Renderer mirror of the main process quota board ({@link ComputeSlotService} owns the facts).
 * The status bar, its popover, the Agent runtime menu and the settings board all read this one
 * mirror; it follows `computeSlots.onChanged` and never probes by itself.
 */
export const AUTO_REFRESH_AFTER_MS = 60_000
const DISMISSED_KEY = 'cclink.runtimeQuota.dismissedLocalCodexHost'

interface RuntimeQuotaState {
  board: ComputeSlotBoard | null
  error: string | null
  /** Busy keys: `*` full refresh, `this-machine`, a node id, `add`, `import`. */
  busy: ReadonlySet<string>
  lastThisMachineRefreshAt: number
  lastFullRefreshAt: number
  candidate: LocalCodexHostCandidate | null
  dismissedOrigins: readonly string[]
  /** Reads the snapshot (no probe) and starts following changes. */
  load(): Promise<void>
  run(key: string, action: () => Promise<ComputeSlotResult<ComputeSlotBoard>>): Promise<boolean>
  refreshAll(): Promise<boolean>
  refreshThisMachine(): Promise<boolean>
  /** Probes the given remote CodexHost nodes one by one; never part of an automatic refresh. */
  refreshNodes(nodeIds: readonly string[]): Promise<void>
  /** Opening a view refreshes only when the last refresh of that kind is older than a minute. */
  refreshIfStale(scope: 'all' | 'this-machine'): void
  cancel(nodeId?: string): void
  discoverLocal(): Promise<void>
  importLocal(origin: string): Promise<boolean>
  dismissLocal(origin: string): void
}

let subscribed = false

function readDismissed(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? '[]')
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string').slice(0, 8) : []
  } catch {
    return []
  }
}

function api() {
  return window.cclinkStudio.computeSlots
}

export const useRuntimeQuotaStore = create<RuntimeQuotaState>((set, get) => {
  const setBusy = (key: string, on: boolean): void =>
    set((state) => {
      const next = new Set(state.busy)
      if (on) next.add(key)
      else next.delete(key)
      return { busy: next }
    })

  const reread = async (): Promise<void> => {
    const result = await api().getBoard()
    if (result.success) set({ board: result.value })
  }

  return {
    board: null,
    error: null,
    busy: new Set(),
    lastThisMachineRefreshAt: 0,
    lastFullRefreshAt: 0,
    candidate: null,
    dismissedOrigins: readDismissed(),

    async load() {
      if (!subscribed) {
        subscribed = true
        api().onChanged(() => void reread())
      }
      const result = await api().getBoard()
      if (result.success) set({ board: result.value, error: null })
      else set({ error: result.error.message })
    },

    async run(key, action) {
      setBusy(key, true)
      try {
        const result = await action()
        if (result.success) {
          set({ board: result.value, error: null })
          return true
        }
        set({ error: result.error.message })
        return false
      } finally {
        setBusy(key, false)
      }
    },

    refreshAll() {
      const now = Date.now()
      set({ lastFullRefreshAt: now, lastThisMachineRefreshAt: now })
      return get().run('*', () => api().refresh({}))
    },

    refreshThisMachine() {
      set({ lastThisMachineRefreshAt: Date.now() })
      return get().run('this-machine', () => api().refresh({ scope: 'this-machine' }))
    },

    async refreshNodes(nodeIds) {
      await Promise.all(nodeIds.map((nodeId) => get().run(nodeId, () => api().refresh({ nodeId }))))
    },

    refreshIfStale(scope) {
      const state = get()
      const now = Date.now()
      if (scope === 'all') {
        if (now - state.lastFullRefreshAt > AUTO_REFRESH_AFTER_MS && !state.busy.has('*')) {
          void state.refreshAll()
        }
      } else if (
        now - state.lastThisMachineRefreshAt > AUTO_REFRESH_AFTER_MS &&
        !state.busy.has('this-machine') &&
        !state.busy.has('*')
      ) {
        void state.refreshThisMachine()
      }
    },

    cancel(nodeId) {
      void api().cancel(nodeId ? { nodeId } : {})
    },

    async discoverLocal() {
      const result = await api().discoverLocalCodexHost()
      set({ candidate: result.success ? result.value : null })
    },

    async importLocal(origin) {
      const ok = await get().run('import', () => api().importLocalCodexHost({ origin }))
      if (ok) await get().discoverLocal()
      return ok
    },

    dismissLocal(origin) {
      const next = [...new Set([origin, ...get().dismissedOrigins])].slice(0, 8)
      set({ dismissedOrigins: next })
      try {
        window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(next))
      } catch {
        // Remembering the dismissal is a convenience only.
      }
    },
  }
})

/** Whether to show the “detected local CodexHost” bar. */
export function shouldOfferLocalImport(
  candidate: LocalCodexHostCandidate | null,
  dismissedOrigins: readonly string[],
): candidate is LocalCodexHostCandidate {
  return !!candidate && !candidate.existingNodeId && !dismissedOrigins.includes(candidate.origin)
}
