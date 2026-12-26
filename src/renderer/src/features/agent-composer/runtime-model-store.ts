import { create } from 'zustand'
import type { AgentRuntimeModelCatalog, LocalModelRuntimeKey } from '@shared/agent-model'

interface RuntimeModelStoreState {
  catalogs: Partial<Record<LocalModelRuntimeKey, AgentRuntimeModelCatalog>>
  loading: Partial<Record<LocalModelRuntimeKey, boolean>>
  load(runtimeKey: LocalModelRuntimeKey, force?: boolean): Promise<AgentRuntimeModelCatalog | null>
  invalidate(runtimeKey?: LocalModelRuntimeKey): void
  syncCatalogVersion(runtimeKey: LocalModelRuntimeKey, version: string | undefined): void
}

const inflight = new Map<LocalModelRuntimeKey, Promise<AgentRuntimeModelCatalog | null>>()
const requestSeqs = new Map<LocalModelRuntimeKey, number>()
const catalogVersions = new Map<LocalModelRuntimeKey, string>()

export const useRuntimeModelStore = create<RuntimeModelStoreState>((set, get) => ({
  catalogs: {},
  loading: {},

  async load(runtimeKey, force = false) {
    const existing = get().catalogs[runtimeKey]
    if (!force && existing && existing.status === 'ready') return existing
    const pending = inflight.get(runtimeKey)
    if (pending && !force) return pending

    const api = window.cclinkStudio?.agent?.listModels
    if (typeof api !== 'function') return null

    const seq = (requestSeqs.get(runtimeKey) ?? 0) + 1
    requestSeqs.set(runtimeKey, seq)
    set((state) => ({ loading: { ...state.loading, [runtimeKey]: true } }))
    const task = api(runtimeKey, force ? { force: true } : undefined)
      .then((catalog) => {
        if (requestSeqs.get(runtimeKey) === seq) {
          set((state) => ({
            catalogs: { ...state.catalogs, [runtimeKey]: catalog },
            loading: { ...state.loading, [runtimeKey]: false },
          }))
        }
        return catalog
      })
      .catch((error: unknown) => {
        const failed: AgentRuntimeModelCatalog = {
          runtimeKey,
          status: 'failed',
          models: [],
          error: error instanceof Error ? error.message : String(error),
          fetchedAt: Date.now(),
        }
        if (requestSeqs.get(runtimeKey) === seq) {
          set((state) => ({
            catalogs: { ...state.catalogs, [runtimeKey]: failed },
            loading: { ...state.loading, [runtimeKey]: false },
          }))
        }
        return failed
      })
      .finally(() => {
        if (inflight.get(runtimeKey) === task) inflight.delete(runtimeKey)
      })
    inflight.set(runtimeKey, task)
    return task
  },

  invalidate(runtimeKey) {
    if (runtimeKey) {
      requestSeqs.set(runtimeKey, (requestSeqs.get(runtimeKey) ?? 0) + 1)
      inflight.delete(runtimeKey)
      set((state) => {
        const catalogs = { ...state.catalogs }
        const loading = { ...state.loading }
        delete catalogs[runtimeKey]
        delete loading[runtimeKey]
        return { catalogs, loading }
      })
      return
    }
    for (const key of requestSeqs.keys()) requestSeqs.set(key, (requestSeqs.get(key) ?? 0) + 1)
    inflight.clear()
    catalogVersions.clear()
    set({ catalogs: {}, loading: {} })
  },

  syncCatalogVersion(runtimeKey, version) {
    if (version === undefined) return
    const previous = catalogVersions.get(runtimeKey)
    catalogVersions.set(runtimeKey, version)
    if (previous !== undefined && previous !== version) {
      get().invalidate(runtimeKey)
    }
  },
}))
