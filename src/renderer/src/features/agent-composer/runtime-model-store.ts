import { create } from 'zustand'
import type { AgentModelCatalog, LocalModelRuntimeKey } from '@shared/agent-model'
import type { CodexHostSessionHarness } from '@shared/codexhost-session'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'

export type RuntimeModelCatalogLoader = (force: boolean) => Promise<AgentModelCatalog | null>

export function localModelCatalogKey(runtimeKey: LocalModelRuntimeKey): string {
  return runtimeKey
}

export function codexHostModelCatalogKey(
  machineId: string,
  harness: CodexHostSessionHarness,
): string {
  return `codexhost:${machineId}:${harness}`
}

export function loadLocalRuntimeModels(
  runtimeKey: LocalModelRuntimeKey,
  force = false,
): Promise<AgentModelCatalog | null> {
  const api = window.cclinkStudio?.agent?.listModels
  if (typeof api !== 'function') return Promise.resolve(null)
  return api(runtimeKey, force ? { force: true } : undefined)
}

export async function loadCodexHostRuntimeModels(
  ref: RemoteWorkspaceRef,
  harness: CodexHostSessionHarness,
  force = false,
): Promise<AgentModelCatalog | null> {
  const api = window.cclinkStudio?.codexHostWorkspace?.listModels
  if (typeof api !== 'function') return null
  const result = await api({ ref, harness, ...(force ? { force: true } : {}) })
  if (result.success) return result.value
  return {
    runtimeKey: harness,
    status: 'failed',
    models: [],
    error: result.error.message,
    fetchedAt: Date.now(),
  }
}

interface RuntimeModelStoreState {
  catalogs: Partial<Record<string, AgentModelCatalog>>
  loading: Partial<Record<string, boolean>>
  load(
    catalogKey: string,
    loaderOrForce?: RuntimeModelCatalogLoader | boolean,
    force?: boolean,
  ): Promise<AgentModelCatalog | null>
  invalidate(catalogKey?: string): void
  syncCatalogVersion(catalogKey: string, version: string | undefined): void
}

const inflight = new Map<string, Promise<AgentModelCatalog | null>>()
const requestSeqs = new Map<string, number>()
const catalogVersions = new Map<string, string>()

export const useRuntimeModelStore = create<RuntimeModelStoreState>((set, get) => ({
  catalogs: {},
  loading: {},

  async load(catalogKey, loaderOrForce, maybeForce = false) {
    const loader: RuntimeModelCatalogLoader =
      typeof loaderOrForce === 'function'
        ? loaderOrForce
        : (force) => loadLocalRuntimeModels(catalogKey as LocalModelRuntimeKey, force)
    const force = typeof loaderOrForce === 'boolean' ? loaderOrForce : maybeForce

    const existing = get().catalogs[catalogKey]
    if (!force && existing && existing.status === 'ready') return existing
    const pending = inflight.get(catalogKey)
    if (pending && !force) return pending

    const seq = (requestSeqs.get(catalogKey) ?? 0) + 1
    requestSeqs.set(catalogKey, seq)
    set((state) => ({ loading: { ...state.loading, [catalogKey]: true } }))
    const task = Promise.resolve()
      .then(() => loader(force))
      .then((catalog) => {
        if (requestSeqs.get(catalogKey) === seq) {
          set((state) => ({
            catalogs: catalog ? { ...state.catalogs, [catalogKey]: catalog } : state.catalogs,
            loading: { ...state.loading, [catalogKey]: false },
          }))
        }
        return catalog
      })
      .catch((error: unknown) => {
        const failed: AgentModelCatalog = {
          runtimeKey: catalogKey,
          status: 'failed',
          models: [],
          error: error instanceof Error ? error.message : String(error),
          fetchedAt: Date.now(),
        }
        if (requestSeqs.get(catalogKey) === seq) {
          set((state) => ({
            catalogs: { ...state.catalogs, [catalogKey]: failed },
            loading: { ...state.loading, [catalogKey]: false },
          }))
        }
        return failed
      })
      .finally(() => {
        if (inflight.get(catalogKey) === task) inflight.delete(catalogKey)
      })
    inflight.set(catalogKey, task)
    return task
  },

  invalidate(catalogKey) {
    if (catalogKey) {
      requestSeqs.set(catalogKey, (requestSeqs.get(catalogKey) ?? 0) + 1)
      inflight.delete(catalogKey)
      set((state) => {
        const catalogs = { ...state.catalogs }
        const loading = { ...state.loading }
        delete catalogs[catalogKey]
        delete loading[catalogKey]
        return { catalogs, loading }
      })
      return
    }
    for (const key of requestSeqs.keys()) requestSeqs.set(key, (requestSeqs.get(key) ?? 0) + 1)
    inflight.clear()
    catalogVersions.clear()
    set({ catalogs: {}, loading: {} })
  },

  syncCatalogVersion(catalogKey, version) {
    if (version === undefined) return
    const previous = catalogVersions.get(catalogKey)
    catalogVersions.set(catalogKey, version)
    if (previous !== undefined && previous !== version) {
      get().invalidate(catalogKey)
    }
  },
}))
