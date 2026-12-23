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

interface RuntimeQuotaState {
  board: ComputeSlotBoard | null
  error: string | null
  localError: string | null
  nodeErrors: ReadonlyMap<string, string>
  /** Busy keys: `*` full refresh, `this-machine`, a node id, `add`, `import`. */
  busy: ReadonlySet<string>
  lastThisMachineRefreshAt: number
  lastFullRefreshAt: number
  candidate: LocalCodexHostCandidate | null
  /** Reads the snapshot (no probe) and starts following changes. */
  load(): Promise<void>
  run(key: string, action: () => Promise<ComputeSlotResult<ComputeSlotBoard>>): Promise<boolean>
  refreshAll(): Promise<boolean>
  refreshThisMachine(): Promise<boolean>
  /** Probes specific nodes through the board's shared refresh path. */
  refreshNodes(nodeIds: readonly string[]): Promise<void>
  /** Opening a view refreshes only when the last refresh of that kind is older than a minute. */
  refreshIfStale(scope: 'all' | 'this-machine' | { nodeId: string }): void
  cancel(nodeId?: string): void
  discoverLocal(): Promise<void>
  importLocal(origin: string): Promise<boolean>
}

let subscribed = false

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
    localError: null,
    nodeErrors: new Map(),
    busy: new Set(),
    lastThisMachineRefreshAt: 0,
    lastFullRefreshAt: 0,
    candidate: null,

    async load() {
      if (!subscribed) {
        subscribed = true
        api().onChanged(() => void reread())
      }
      const result = await api().getBoard()
      if (result.success) set({ board: result.value, error: null })
      else set({ error: result.error.message, localError: result.error.message })
    },

    async run(key, action) {
      if (get().busy.has(key)) return false
      setBusy(key, true)
      const finish = (error: string | null, board?: ComputeSlotBoard) => {
        set((state) => {
          const nodeErrors = new Map(state.nodeErrors)
          if (key === '*' && !error) nodeErrors.clear()
          else if (state.board?.nodes.some((node) => node.nodeId === key)) {
            if (error) nodeErrors.set(key, error)
            else nodeErrors.delete(key)
          }
          return {
            board: board ?? state.board,
            error,
            nodeErrors,
            localError: key === 'this-machine' || key === '*' ? error : state.localError,
          }
        })
        return error === null
      }
      try {
        const result = await action()
        return result.success ? finish(null, result.value) : finish(result.error.message)
      } catch {
        return finish('读取额度失败，请稍后重试。')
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
      if (typeof scope === 'object') {
        const node = state.board?.nodes.find((item) => item.nodeId === scope.nodeId)
        if (
          !node ||
          node.thisMachine ||
          node.status === 'probing' ||
          state.busy.has('*') ||
          state.busy.has(node.nodeId)
        )
          return
        if (node.probedAt === null || (node.online && now - node.probedAt > AUTO_REFRESH_AFTER_MS))
          void state.refreshNodes([node.nodeId])
      } else if (scope === 'all') {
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
  }
})
