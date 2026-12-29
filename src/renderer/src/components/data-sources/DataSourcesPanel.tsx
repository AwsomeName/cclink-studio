import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { useDataSourceStore, useTabStore } from '../../stores'
import type { CreateDataSourceInput } from '@shared/ipc/data-source'
import { useToastStore } from '../common/Toast'
import { IconDatabase, IconRefresh } from '../common/Icons'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'

import { revealInline, useInlineAction } from '../settings/web-search-access'
import { openDeclarativeSettingsFileInWorkbench } from '../settings/settings-workspace-navigation'
import type { CredentialMetadata } from '@shared/ipc/credentials'
import './data-sources-settings.css'

function credentialLabel(
  authRef: string | undefined,
  metadata: CredentialMetadata[] | null | undefined,
) {
  if (!authRef) return '免密 / 未设密钥'
  if (metadata === undefined) return '正在核对凭证…'
  if (metadata === null) return '凭证信息读取失败'
  const entry = metadata.find((item) => item.id === authRef)
  if (!entry?.configured) return '凭证缺失。重新添加会产生新 ID，删除旧条目会清掉它的已存查询。'
  if (
    entry.kind === 'generic' &&
    entry.fieldNames.length === 1 &&
    entry.fieldNames.includes('authType')
  )
    return '免密 / 未设密钥'
  return (
    '已配置 ' +
    {
      'api-key': 'API Key',
      token: '令牌',
      basic: '用户名与密码',
      bearer: 'Bearer 令牌',
      generic: '通用凭证',
    }[entry.kind]
  )
}
export function DataSourcesPanel({
  configuration = false,
}: { configuration?: boolean } = {}): React.ReactElement {
  const sources = useDataSourceStore((s) => s.sources)
  const collectionsBySourceId = useDataSourceStore((s) => s.collectionsBySourceId)
  const savedQueriesBySourceId = useDataSourceStore((s) => s.savedQueriesBySourceId)
  const selectedSourceId = useDataSourceStore((s) => s.selectedSourceId)
  const loading = useDataSourceStore((s) => s.loading)
  const error = useDataSourceStore((s) => s.error)
  const listError = useDataSourceStore((s) => s.listError)
  const queryErrors = useDataSourceStore((s) => s.queryErrors)
  const queryError = selectedSourceId ? queryErrors.get(selectedSourceId) : undefined
  const allQueriesError = queryErrors.get(undefined)
  const loadSources = useDataSourceStore((s) => s.loadSources)
  const createSource = useDataSourceStore((s) => s.createSource)
  const selectSource = useDataSourceStore((s) => s.selectSource)
  const testConnection = useDataSourceStore((s) => s.testConnection)
  const clearError = useDataSourceStore((s) => s.clearError)
  const openTab = useTabStore((s) => s.openTab)
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const showContextMenu = useContextMenuStore((s) => s.show)
  const workspaceKey = workspaceRefKey(activeWorkspaceRef)
  const [name, setName] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [defaultCollection, setDefaultCollection] = useState('')
  const target = useDataSourceStore((s) => s.feedbackTarget)
  const success = useDataSourceStore((s) => s.testSuccess)
  const { run, busy, feedback, show } = useInlineAction()
  useEffect(() => {
    if (loading || error || success) show(null)
  }, [loading, error, success, show, busy])
  const [metadata, setMetadata] = useState<CredentialMetadata[] | null>()
  const [metadataFailed, setMetadataFailed] = useState(false)
  const read = useCallback(async (current: () => boolean) => {
    try {
      const result = await window.cclinkStudio.credentials.listMetadata()
      if (!result.success || !result.metadata) throw Error(result.error ?? '凭证信息读取失败')
      if (current()) {
        setMetadata(result.metadata)
        setMetadataFailed(false)
      }
    } catch (e) {
      if (current()) {
        setMetadata((prev) => prev ?? null)
        setMetadataFailed(true)
      }
      throw e
    }
  }, [])
  const refresh = useCallback(
    () =>
      run(
        'list',
        async (current) => {
          await loadSources()
          if (current() && configuration) await read(current)
        },
        true,
      ),
    [configuration, run, loadSources, read],
  )
  useEffect(() => {
    void refresh()
  }, [refresh])
  const selectedCollections = useMemo(
    () => (selectedSourceId ? (collectionsBySourceId[selectedSourceId] ?? []) : []),
    [collectionsBySourceId, selectedSourceId],
  )
  const selectedSavedQueries = useMemo(
    () => (selectedSourceId ? (savedQueriesBySourceId[selectedSourceId] ?? []) : []),
    [savedQueriesBySourceId, selectedSourceId],
  )

  const canSubmit = name.trim() && endpoint.trim() && !loading && !busy

  const handleCreate = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!canSubmit) return
    const input: CreateDataSourceInput = {
      type: 'elasticsearch',
      scope: 'workspace',
      name: name.trim(),
      endpoint: endpoint.trim(),
      defaultCollection: defaultCollection.trim() || undefined,
      secret: apiKey.trim() ? { authType: 'apiKey', apiKey: apiKey.trim() } : { authType: 'none' },
    }
    await run('create', async (current) => {
      const created = await createSource(input)
      if (created && current()) {
        setName('')
        setEndpoint('')
        setApiKey('')
        setDefaultCollection('')
        await read(current)
        if (!useDataSourceStore.getState().error) return '已添加连接'
      }
    })
  }
  const test = async (sourceId: string) => {
    try {
      await testConnection(sourceId)
    } catch (e) {
      const { feedbackTarget, error } = useDataSourceStore.getState()
      // 同一来源的失败已在卡片内展示；切换目标后仍需告知原操作的结果。
      if (!error || typeof feedbackTarget !== 'object' || feedbackTarget.sourceId !== sourceId)
        useToastStore.getState().show(e instanceof Error ? e.message : String(e), 'error')
    }
  }
  const reveal = useCallback((el: HTMLElement | null) => revealInline(el), [target, error, success])
  const result =
    error || success ? (
      <div role={error ? 'alert' : 'status'} className="st-feedback" ref={reveal}>
        {error ? error.code + ' · ' + error.message : success}
      </div>
    ) : null
  const listTarget =
    target === 'list' ||
    (typeof target === 'object' && !sources.some((s) => s.id === target.sourceId))
  const sidebarErrors = [error, listError, allQueriesError, queryError]
  const openQueryTab = (sourceId: string, collection?: string): void => {
    openTab({
      type: 'data-source-query',
      title: collection ? `查询 ${collection}` : '数据源查询',
      icon: '🗄️',
      dataSourceQuery: { sourceId, collection },
    })
  }

  const openSavedQuery = (queryId: string, sourceId: string, collection: string): void => {
    openTab({
      type: 'data-source-query',
      title: `查询 ${collection}`,
      icon: '🗄️',
      dataSourceQuery: { sourceId, collection, savedQueryId: queryId },
    })
  }

  return (
    <div
      className={configuration ? 'data-source-panel st-surface ds-settings' : 'data-source-panel'}
    >
      {!configuration && sidebarErrors.some(Boolean) && (
        <button className="data-source-error" onClick={() => clearError()} title="点击清除错误">
          {sidebarErrors.map(
            (issue, i) =>
              issue && (
                <Fragment key={i}>
                  <span>{issue.code}</span>
                  <small>{issue.message}</small>
                </Fragment>
              ),
          )}
        </button>
      )}

      {!configuration && (
        <button
          onClick={() =>
            openTab({
              type: 'settings',
              title: '数据源连接',
              icon: '⚙',
              settingsSection: 'data-connections',
            })
          }
        >
          管理数据源连接 →
        </button>
      )}
      {configuration && (
        <div className="st-actions">
          <strong>只读连接</strong>
          <button disabled={busy || loading} title="刷新列表" onClick={() => void refresh()}>
            刷新
          </button>
          {error && (
            <button type="button" onClick={() => clearError('operation')}>
              清除操作错误
            </button>
          )}
          <button
            disabled={busy || loading}
            onClick={() =>
              void run('list', async () => {
                if (!(await openDeclarativeSettingsFileInWorkbench('data-and-cloud.json')))
                  throw Error('未能打开声明文件')
              })
            }
          >
            编辑声明文件 ↗
          </button>
        </div>
      )}
      <section className={configuration ? 'st-card' : 'sidebar-section'}>
        <div className="sidebar-section-header">
          {configuration ? '凭证仅在本机保存。在「工具 → 数据源」中打开查询。' : '可查询的数据源'}
        </div>
        {configuration && ((listTarget && result) || feedback('list'))}
        {configuration &&
          [listError, allQueriesError].map(
            (issue, i) =>
              issue && (
                <div key={i} className="st-feedback" role="alert">
                  {issue.code} · {issue.message}
                </div>
              ),
          )}
        {sources.length === 0 && !loading && !busy ? (
          <div className="data-source-empty">还没有数据源</div>
        ) : (
          sources.map((source) => (
            <Fragment key={source.id}>
              <button
                disabled={configuration && (busy || loading)}
                data-context-target="data-source"
                className={`project-panel-row ${selectedSourceId === source.id ? 'active' : ''}`}
                onClick={() => void selectSource(source.id)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  showContextMenu({
                    target: {
                      kind: 'data-source',
                      workspaceKey,
                      sourceId: source.id,
                      sourceName: source.name,
                    },
                    x: event.clientX,
                    y: event.clientY,
                    focusReturn: event.currentTarget,
                  })
                }}
                onKeyDown={(event) => {
                  if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
                  event.preventDefault()
                  event.stopPropagation()
                  showContextMenu(
                    buildKeyboardContextMenuInput(
                      {
                        kind: 'data-source',
                        workspaceKey,
                        sourceId: source.id,
                        sourceName: source.name,
                      },
                      event.currentTarget,
                    ),
                  )
                }}
                title={source.endpoint}
              >
                <IconDatabase size={14} />
                <span className="project-panel-row-main">
                  <span className="project-panel-row-title">{source.name}</span>
                  <span className="project-panel-row-meta">
                    {source.defaultCollection ?? source.endpoint}
                  </span>
                  {configuration && (
                    <small>
                      {source.defaultCollection ? source.endpoint + ' · ' : ''}
                      {credentialLabel(source.authRef, metadata)}
                      {metadataFailed && metadata && source.authRef ? '（上次读取，待刷新）' : ''}
                    </small>
                  )}
                </span>
              </button>
              {configuration && (
                <div className="st-actions">
                  <button disabled={busy || loading} onClick={() => void test(source.id)}>
                    测试连接
                  </button>
                  {typeof target === 'object' && target.sourceId === source.id && result}
                  {selectedSourceId === source.id && queryError && (
                    <div className="st-feedback" role="alert">
                      {queryError.code} · {queryError.message}
                    </div>
                  )}
                </div>
              )}
            </Fragment>
          ))
        )}
      </section>

      {!configuration && selectedSourceId && (
        <section className="sidebar-section">
          <div className="sidebar-section-header data-source-section-header">
            <span>Index</span>
            <button
              type="button"
              onClick={() => void selectSource(selectedSourceId)}
              title="刷新 index"
              disabled={loading}
            >
              <IconRefresh size={13} />
            </button>
          </div>
          {selectedCollections.length === 0 ? (
            <div className="data-source-empty">{loading ? '加载中...' : '暂无 index'}</div>
          ) : (
            selectedCollections.map((collection) => (
              <button
                key={collection.name}
                data-context-target="data-collection"
                className="project-panel-row project-panel-row-compact"
                onClick={() => openQueryTab(selectedSourceId, collection.name)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  showContextMenu({
                    target: {
                      kind: 'data-collection',
                      workspaceKey,
                      sourceId: selectedSourceId,
                      collection: collection.name,
                    },
                    x: event.clientX,
                    y: event.clientY,
                    focusReturn: event.currentTarget,
                  })
                }}
                onKeyDown={(event) => {
                  if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
                  event.preventDefault()
                  event.stopPropagation()
                  showContextMenu(
                    buildKeyboardContextMenuInput(
                      {
                        kind: 'data-collection',
                        workspaceKey,
                        sourceId: selectedSourceId,
                        collection: collection.name,
                      },
                      event.currentTarget,
                    ),
                  )
                }}
                title="打开查询 Tab"
              >
                <span className="project-panel-row-main">
                  <span className="project-panel-row-title">{collection.name}</span>
                  <span className="project-panel-row-meta">
                    {collection.health ?? 'unknown'} · {collection.docsCount ?? 0} docs
                  </span>
                </span>
              </button>
            ))
          )}
        </section>
      )}

      {!configuration && selectedSourceId && (
        <section className="sidebar-section">
          <div className="sidebar-section-header">Saved Queries</div>
          {selectedSavedQueries.length === 0 ? (
            <div className="data-source-empty">暂无保存的查询</div>
          ) : (
            selectedSavedQueries.map((query) => (
              <button
                key={query.id}
                data-context-target="saved-query"
                className="project-panel-row project-panel-row-compact"
                onClick={() => openSavedQuery(query.id, query.sourceId, query.collection)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  showContextMenu({
                    target: {
                      kind: 'saved-query',
                      workspaceKey,
                      sourceId: query.sourceId,
                      queryId: query.id,
                      queryName: query.name,
                      collection: query.collection,
                    },
                    x: event.clientX,
                    y: event.clientY,
                    focusReturn: event.currentTarget,
                  })
                }}
                onKeyDown={(event) => {
                  if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
                  event.preventDefault()
                  event.stopPropagation()
                  showContextMenu(
                    buildKeyboardContextMenuInput(
                      {
                        kind: 'saved-query',
                        workspaceKey,
                        sourceId: query.sourceId,
                        queryId: query.id,
                        queryName: query.name,
                        collection: query.collection,
                      },
                      event.currentTarget,
                    ),
                  )
                }}
                title="打开 Saved Query"
              >
                <span className="project-panel-row-main">
                  <span className="project-panel-row-title">{query.name}</span>
                  <span className="project-panel-row-meta">{query.collection}</span>
                </span>
              </button>
            ))
          )}
        </section>
      )}

      {configuration && (
        <section className="st-card">
          <h3>添加 Elasticsearch</h3>
          <form className="data-source-form" onSubmit={(event) => void handleCreate(event)}>
            <label>
              名称
              <input
                disabled={busy || loading}
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="名称"
              />
            </label>
            <label>
              服务地址
              <input
                disabled={busy || loading}
                required
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
                placeholder="https://es.example.com"
              />
            </label>
            <label>
              默认索引
              <input
                disabled={busy || loading}
                value={defaultCollection}
                onChange={(event) => setDefaultCollection(event.target.value)}
                placeholder="默认 index，例如 articles-*"
              />
            </label>
            <label>
              API Key
              <input
                disabled={busy || loading}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="API Key，可留空"
                type="password"
              />
            </label>
            <button type="submit" className="st-primary" disabled={!canSubmit}>
              添加
            </button>
          </form>
          {(target === 'create' && result) || feedback('create')}
        </section>
      )}
    </div>
  )
}
