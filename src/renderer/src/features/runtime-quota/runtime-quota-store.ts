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
  /** Takes a board returned outside {@link run} (connection dialog), then reconciles it. */
  acceptBoard(board: ComputeSlotBoard, nodeId?: string): void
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

  // The board carries no revision, so ordering is tracked here: `revision` counts applied boards.
  // A response that overlapped another write may be older than it, and is replaced by a re-read.
  let revision = 0
  let dirty = false
  let reconciling: Promise<string | null> | null = null
  /** When each node error happened; only a later successful probe may clear it. */
  const errorAt = new Map<string, { at: number }>()
  /** Failure counts, so a late success does not swallow a failure that happened meanwhile. */
  let failures = 0
  let localFailures = 0
  /** Node whose failed action currently owns the shared `error`. */
  let errorNode: string | null = null
  /** Which errors came from a failed `load`, so only those are cleared by a later read. */
  let readError = { error: false, localError: false }

  const commit = (board: ComputeSlotBoard, savedNodeId?: string): void => {
    revision++
    set((state) => {
      const nodeErrors = new Map(state.nodeErrors)
      let error = state.error
      for (const nodeId of nodeErrors.keys()) {
        const node = board.nodes.find((item) => item.nodeId === nodeId)
        const recovered =
          !node ||
          (node.online &&
            (nodeId === savedNodeId ||
              (node.probedAt ?? 0) > (errorAt.get(nodeId)?.at ?? Infinity)))
        if (!recovered) continue
        nodeErrors.delete(nodeId)
        errorAt.delete(nodeId)
        if (errorNode === nodeId) {
          error = null
          errorNode = null
        }
      }
      return { board, nodeErrors, error }
    })
  }

  /** Coalesced read-only `getBoard`; never probes. Resolves to the failure message, if any. */
  const reconcile = (): Promise<string | null> => {
    dirty = true
    reconciling ??= (async () => {
      let failure: string | null = null
      try {
        while (dirty) {
          dirty = false
          const seen = revision
          try {
            const result = await api().getBoard()
            // Notified again while reading: this answer is outdated, take the next one.
            if (dirty || seen !== revision) {
              dirty = true
              continue
            }
            if (!result.success) {
              failure = result.error.message
              continue
            }
            failure = null
            commit(result.value)
            set((state) => ({
              error: readError.error ? null : state.error,
              localError: readError.localError ? null : state.localError,
            }))
            readError = { error: false, localError: false }
          } catch {
            failure = '读取额度失败，请稍后重试。'
          }
        }
      } finally {
        reconciling = null
      }
      return failure
    })()
    return reconciling
  }

  /**
   * Fallback when the re-read after a successful probe failed: finishes only the probed nodes
   * that still show `probing`. Returns false if one of them could not be recovered.
   */
  const settleProbing = (key: string, result: ComputeSlotBoard): boolean => {
    const { board, busy } = get()
    if (!board) return true
    let settled = false
    let stuck = false
    const nodes = board.nodes.map((node) => {
      const target =
        key === '*' ||
        (key === 'this-machine' ? node.thisMachine || node.nodeId === 'local' : node.nodeId === key)
      // A node with its own running action is finished by that action.
      if (!target || node.status !== 'probing' || (node.nodeId !== key && busy.has(node.nodeId)))
        return node
      const done = result.nodes.find((item) => item.nodeId === node.nodeId)
      if (!done || done.status === 'probing' || (done.probedAt ?? 0) < (node.probedAt ?? 0)) {
        stuck = true
        return node
      }
      settled = true
      return done
    })
    if (settled) commit({ ...board, nodes })
    return !stuck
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
        api().onChanged(() => void reconcile())
      }
      const failure = await reconcile()
      if (failure === null) set({ error: null })
      else {
        readError = { error: true, localError: true }
        set({ error: failure, localError: failure })
      }
    },

    acceptBoard(board, nodeId) {
      commit(board, nodeId)
      set({ error: null })
      void reconcile()
    },

    async run(key, action) {
      if (get().busy.has(key)) return false
      setBusy(key, true)
      const seen = revision
      const local = key === 'this-machine' || key === '*'
      const errorsBefore = new Map(errorAt)
      const failuresBefore = failures
      const localFailuresBefore = localFailures
      const finish = (error: string | null) => {
        const keepError = !error && failures !== failuresBefore
        const keepLocal = !local || (!error && localFailures !== localFailuresBefore)
        if (error) failures++
        if (error && local) localFailures++
        if (!keepError) {
          readError.error = false
          errorNode = null
        }
        if (!keepLocal) readError.localError = false
        set((state) => {
          const nodeErrors = new Map(state.nodeErrors)
          if (key === '*' && !error) {
            for (const nodeId of nodeErrors.keys()) {
              if (errorAt.get(nodeId) !== errorsBefore.get(nodeId)) continue
              nodeErrors.delete(nodeId)
              errorAt.delete(nodeId)
            }
          } else if (state.board?.nodes.some((node) => node.nodeId === key)) {
            if (error) {
              nodeErrors.set(key, error)
              errorAt.set(key, { at: Date.now() })
              errorNode = key
            } else {
              nodeErrors.delete(key)
              errorAt.delete(key)
            }
          }
          return {
            error: keepError ? state.error : error,
            nodeErrors,
            localError: keepLocal ? state.localError : error,
          }
        })
        return error === null
      }
      try {
        const result = await action()
        if (!result.success) return finish(result.error.message)
        if (seen === revision) commit(result.value)
        else if ((await reconcile()) !== null && !settleProbing(key, result.value))
          return finish('检查结果未能核实，请重新刷新。')
        return finish(null)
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
        // `probedAt` also moves with route verification, so only `observedAt` tells the quota's age.
        if (
          node.probedAt === null ||
          (node.online &&
            (node.observedAt === null || now - node.observedAt > AUTO_REFRESH_AFTER_MS))
        )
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
      try {
        const result = await api().discoverLocalCodexHost()
        set({ candidate: result.success ? result.value : null })
      } catch {
        set({ candidate: null })
      }
    },

    async importLocal(origin) {
      const ok = await get().run('import', () => api().importLocalCodexHost({ origin }))
      if (ok) await get().discoverLocal()
      return ok
    },
  }
})
