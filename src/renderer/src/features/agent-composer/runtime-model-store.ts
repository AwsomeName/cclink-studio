import { create } from 'zustand'
import { useSettingsStore } from '../../stores/settings-store'
import type { AgentModelCatalog, LocalModelRuntimeKey } from '@shared/agent-model'
import type { CodexHostSessionHarness } from '@shared/codexhost-session'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'

export type RuntimeModelCatalogLoader = (force: boolean) => Promise<AgentModelCatalog | null>

export function localModelCatalogKey(runtimeKey: LocalModelRuntimeKey): string {
  return runtimeKey
}

export function codexHostModelCatalogKey(
  ref: RemoteWorkspaceRef,
  harness: CodexHostSessionHarness,
): string {
  return `codexhost:${JSON.stringify([ref.endpointId, ref.path, harness])}`
}

export function invalidateCodexHostModels(machineId: string): void {
  const prefix = 'codexhost:[' + JSON.stringify(machineId) + ','
  const { catalogs, loading, invalidate } = useRuntimeModelStore.getState()
  for (const key of new Set([...Object.keys(catalogs), ...Object.keys(loading)])) {
    if (key.startsWith(prefix)) invalidate(key)
  }
}

// Settings writes replace the whole defaults map. Read it only after the previous write lands.
let defaultWrite = Promise.resolve(false)
export function saveLocalModelDefault(
  key: LocalModelRuntimeKey,
  modelId: string | null,
): Promise<boolean> {
  defaultWrite = defaultWrite
    .then(async () => {
      const { settings, updateSettings } = useSettingsStore.getState()
      const next = { ...settings.defaultRuntimeModels }
      if (modelId) next[key] = modelId
      else delete next[key]
      return updateSettings({ defaultRuntimeModels: next })
    })
    .catch(() => false)
  return defaultWrite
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

const inflight = new Map<string, { force: boolean; task: Promise<AgentModelCatalog | null> }>()
const catalogVersions = new Map<string, string | undefined>()

export const useRuntimeModelStore = create<RuntimeModelStoreState>((set, get) => ({
  catalogs: {},
  loading: {},

  async load(catalogKey, loaderOrForce, maybeForce = false) {
    const loader: RuntimeModelCatalogLoader =
      typeof loaderOrForce === 'function'
        ? loaderOrForce
        : (force) => loadLocalRuntimeModels(catalogKey as LocalModelRuntimeKey, force)
    const force = typeof loaderOrForce === 'boolean' ? loaderOrForce : maybeForce

    const pending = inflight.get(catalogKey)
    if (pending && (!force || pending.force)) return pending.task
    const existing = get().catalogs[catalogKey]
    if (!force && existing?.status === 'ready') return existing

    const task = Promise.resolve()
      .then(() => loader(force))
      .catch(
        (error: unknown): AgentModelCatalog => ({
          runtimeKey: catalogKey,
          status: 'failed',
          models: [],
          error: error instanceof Error ? error.message : String(error),
          fetchedAt: Date.now(),
        }),
      )
      .then((catalog) => {
        if (inflight.get(catalogKey)?.task !== task) return null
        inflight.delete(catalogKey)
        // An absent IPC method is terminal for this attempt. Retry on reopen or refresh.
        const result: AgentModelCatalog = catalog ?? {
          runtimeKey: catalogKey,
          status: 'unavailable',
          models: [],
          error: '模型目录暂不可用，请刷新重试',
          fetchedAt: Date.now(),
        }
        set((state) => ({
          catalogs: { ...state.catalogs, [catalogKey]: result },
          loading: { ...state.loading, [catalogKey]: false },
        }))
        return catalog
      })
    inflight.set(catalogKey, { force, task })
    set((state) => ({ loading: { ...state.loading, [catalogKey]: true } }))
    return task
  },

  invalidate(catalogKey) {
    if (catalogKey) {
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
    inflight.clear()
    catalogVersions.clear()
    set({ catalogs: {}, loading: {} })
  },

  syncCatalogVersion(catalogKey, version) {
    const previous = catalogVersions.get(catalogKey)
    if (catalogVersions.has(catalogKey) && previous !== version) get().invalidate(catalogKey)
    if (version !== undefined || previous !== undefined) catalogVersions.set(catalogKey, version)
  },
}))
