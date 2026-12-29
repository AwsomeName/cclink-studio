import { create } from 'zustand'
import type {
  CreateDataSourceInput,
  DataCollection,
  DataSourceConfig,
  DataSourceOperationError,
  SaveDataQueryInput,
  SavedDataQuery,
} from '@shared/ipc/data-source'

type FeedbackTarget = 'list' | 'create' | { sourceId: string; testConfig?: string }
const clearOperation = { error: null, feedbackTarget: 'list', testSuccess: null } as const

// 配置及其字段映射都可能因声明文件重排而改变键序，数组次序仍有意义。
function configKey(source?: DataSourceConfig) {
  return source && JSON.stringify(source, Object.keys({ ...source, ...source.fieldMapping }).sort())
}

interface DataSourceState {
  sources: DataSourceConfig[]
  collectionsBySourceId: Record<string, DataCollection[]>
  savedQueriesBySourceId: Record<string, SavedDataQuery[]>
  selectedSourceId: string | null
  loading: boolean
  error: DataSourceOperationError | null
  listError: DataSourceOperationError | null
  queryErrors: ReadonlyMap<string | undefined, DataSourceOperationError>
  feedbackTarget: FeedbackTarget
  testSuccess: string | null

  loadSources: () => Promise<void>
  createSource: (input: CreateDataSourceInput) => Promise<DataSourceConfig | null>
  selectSource: (sourceId: string) => Promise<void>
  loadSavedQueries: (sourceId?: string) => Promise<void>
  saveQuery: (input: SaveDataQueryInput) => Promise<SavedDataQuery | null>
  testConnection: (sourceId: string) => Promise<boolean>
  clearError: (scope?: 'operation' | 'visible') => void
}

function unwrap<T>(result: import('@shared/ipc/data-source').DataSourceOperationResult<T>): T {
  if (!result.success) throw Object.assign(Error(result.error.message), { operation: result.error })
  return result.data
}

export const useDataSourceStore = create<DataSourceState>((set, get) => {
  // 同一类读取只采纳最新回执。查询读写不持有面板的 loading。
  const owners = new Map<string, { target: FeedbackTarget; excluded: Set<string> }>()
  const loadingKeys = ['list', 'create', 'select', 'test']
  const saves = new Map<
    string,
    { signature: string; promise: Promise<SavedDataQuery | null>; queue: { sourceId: string } }
  >()
  let sourcesVersion = 0
  let queryVersion = 0
  const queryVersions = new Map<string, number>()
  function setQueryError(sourceId: string | undefined, error?: DataSourceOperationError) {
    const errors = new Map(get().queryErrors)
    if (error) errors.set(sourceId, error)
    else if (!errors.delete(sourceId)) return
    set({ queryErrors: errors })
  }
  async function request<T>(
    key: string,
    target: FeedbackTarget,
    fallback: T,
    work: (current: (sourceId?: string) => boolean) => Promise<T>,
  ): Promise<T> {
    const loading = loadingKeys.includes(key)
    const owner = { target, excluded: new Set<string>() }
    const owns = () => owners.get(key) === owner
    const current = (sourceId = typeof target === 'object' ? target.sourceId : undefined) =>
      owns() && (sourceId === undefined || !owner.excluded.has(sourceId))
    owners.set(key, owner)
    if (loading)
      set(
        key === 'list'
          ? { loading: true }
          : { ...clearOperation, loading: true, feedbackTarget: target },
      )
    try {
      return await work(current)
    } catch (e) {
      if (current()) {
        const error: DataSourceOperationError =
          e instanceof Error && 'operation' in e
            ? (e.operation as DataSourceOperationError)
            : {
                code: 'DATA_SOURCE_INTERNAL_ERROR',
                message: e instanceof Error ? e.message : String(e),
              }
        if (key === 'list') set({ listError: error })
        else if (key.startsWith('queries:'))
          setQueryError(typeof target === 'object' ? target.sourceId : undefined, error)
        else if (key === 'test' && typeof target === 'object') {
          if (get().feedbackTarget === target) set({ error, testSuccess: null })
          const source = get().sources.find((s) => s.id === target.sourceId)
          throw Error((source?.name ?? target.sourceId) + ' 连接测试失败：' + error.message)
        } else set({ error, feedbackTarget: target, testSuccess: null })
      }
      if (key.startsWith('save:')) throw e
      return fallback
    } finally {
      if (owns()) {
        owners.delete(key)
        if (loading) set({ loading: loadingKeys.some((k) => owners.has(k)) })
      }
    }
  }
  function commitQueries(id: string, version: number, items: SavedDataQuery[]) {
    if ((queryVersions.get(id) ?? 0) > version) return
    queryVersions.set(id, version)
    set((s) => ({ savedQueriesBySourceId: { ...s.savedQueriesBySourceId, [id]: items } }))
  }
  return {
    sources: [],
    collectionsBySourceId: {},
    savedQueriesBySourceId: {},
    selectedSourceId: null,
    loading: false,
    ...clearOperation,
    listError: null,
    queryErrors: new Map(),
    loadSources: () =>
      request<void>('list', 'list', undefined, async (current) => {
        const version = ++sourcesVersion
        const sources = unwrap(await window.cclinkStudio.dataSource.listSources())
        if (!current() || version !== sourcesVersion) return
        const state = get()
        const byId = new Map(sources.map((s) => [s.id, s]))
        const removed = state.sources.filter((s) => !byId.has(s.id)).map((s) => s.id)
        const invalid = (target: FeedbackTarget) =>
          typeof target === 'object' &&
          (!byId.has(target.sourceId) ||
            (target.testConfig !== undefined &&
              target.testConfig !== configKey(byId.get(target.sourceId))))
        // 正在测试的连接和当前展示的目标可能不同。失效的请求仍须自己释放锁。
        for (const owner of owners.values()) {
          const { target } = owner
          if (typeof target === 'object' && invalid(target)) owner.excluded.add(target.sourceId)
        }
        const patch: Partial<DataSourceState> = {
          ...(invalid(state.feedbackTarget) ? clearOperation : {}),
          listError: null,
          sources,
          selectedSourceId:
            state.selectedSourceId && byId.has(state.selectedSourceId)
              ? state.selectedSourceId
              : (sources[0]?.id ?? null),
        }
        if (removed.length) {
          const errors = new Map(state.queryErrors)
          patch.queryErrors = errors
          patch.collectionsBySourceId = { ...state.collectionsBySourceId }
          patch.savedQueriesBySourceId = { ...state.savedQueriesBySourceId }
          for (const id of removed) {
            owners.get('queries:')?.excluded.add(id)
            errors.delete(id)
            queryVersions.delete(id)
            delete patch.collectionsBySourceId[id]
            delete patch.savedQueriesBySourceId[id]
          }
          for (const [key, job] of saves) if (!byId.has(job.queue.sourceId)) saves.delete(key)
        }
        set(patch)
      }),
    createSource: (input) =>
      request<DataSourceConfig | null>('create', 'create', null, async (current) => {
        const selected = get().selectedSourceId
        const created = unwrap(await window.cclinkStudio.dataSource.createSource(input))
        if (!current()) return null
        sourcesVersion++
        set({ sources: [...get().sources.filter((s) => s.id !== created.id), created] })
        if (get().selectedSourceId === selected) await get().selectSource(created.id)
        return created
      }),
    selectSource: (sourceId) =>
      request<void>('select', { sourceId }, undefined, async (current) => {
        set({ selectedSourceId: sourceId })
        // Local saved queries remain available even when the remote index fails.
        const queries = get().loadSavedQueries(sourceId)
        try {
          const items = unwrap(await window.cclinkStudio.dataSource.listCollections(sourceId))
          if (current())
            set((s) => ({
              collectionsBySourceId: { ...s.collectionsBySourceId, [sourceId]: items },
            }))
        } finally {
          await queries
        }
      }),
    loadSavedQueries: (sourceId) =>
      request<void>(
        'queries:' + (sourceId ?? ''),
        sourceId ? { sourceId } : 'list',
        undefined,
        async (current) => {
          const version = ++queryVersion
          const items = unwrap(await window.cclinkStudio.dataSource.listSavedQueries(sourceId))
          if (!current()) return
          setQueryError(sourceId)
          if (sourceId) {
            commitQueries(sourceId, version, items)
            return
          }
          const ids = new Set([
            ...Object.keys(get().savedQueriesBySourceId),
            ...items.map((q) => q.sourceId),
          ])
          for (const id of ids)
            if (current(id))
              commitQueries(
                id,
                version,
                items.filter((q) => q.sourceId === id),
              )
        },
      ),
    saveQuery: (input) => {
      const signature = JSON.stringify(input)
      const key = input.id ? JSON.stringify([input.sourceId, input.id]) : signature
      const previous = saves.get(key)
      if (previous?.signature === signature) return previous.promise
      const queue = previous?.queue ?? { sourceId: input.sourceId }
      const write = async () => {
        if (previous && saves.get(key)?.queue !== queue) throw Error('数据源已移除，查询未保存')
        return request<SavedDataQuery | null>(
          'save:' + key,
          { sourceId: input.sourceId },
          null,
          async (current) => {
            if (!get().loading) set({ error: null })
            const saved = unwrap(await window.cclinkStudio.dataSource.saveQuery(input))
            if (!current()) return saved
            const items = get().savedQueriesBySourceId[saved.sourceId] ?? []
            commitQueries(
              saved.sourceId,
              ++queryVersion,
              [...items.filter((q) => q.id !== saved.id), saved].sort((a, b) =>
                a.name.localeCompare(b.name),
              ),
            )
            return saved
          },
        )
      }
      const promise = (previous ? previous.promise.then(write, write) : write()).finally(() => {
        if (saves.get(key)?.promise === promise) saves.delete(key)
      })
      saves.set(key, { signature, promise, queue })
      return promise
    },
    testConnection: async (sourceId) => {
      const source = get().sources.find((s) => s.id === sourceId)
      if (get().loading || !source) return false
      const start = performance.now()
      const target = { sourceId, testConfig: configKey(source) }
      return request('test', target, false, async (current) => {
        const result = unwrap(await window.cclinkStudio.dataSource.testConnection(sourceId))
        if (!result.ok || result.sourceId !== sourceId)
          throw Error(result.message ?? '连接测试未通过')
        if (!current()) return false
        if (get().feedbackTarget === target)
          set({ testSuccess: '连接正常 · 耗时 ' + Math.round(performance.now() - start) + ' ms' })
        return true
      })
    },
    clearError: (scope = 'visible') => {
      if (scope === 'operation') {
        if (get().error) set(clearOperation)
        return
      }
      const { selectedSourceId, queryErrors } = get()
      const remaining = new Map(queryErrors)
      remaining.delete(undefined)
      if (selectedSourceId) remaining.delete(selectedSourceId)
      set({ ...(get().error ? clearOperation : {}), listError: null, queryErrors: remaining })
    },
  }
})
