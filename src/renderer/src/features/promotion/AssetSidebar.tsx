import { useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { Fragment, useState } from 'react'
import type { ProjectRef } from '@shared/workspace-ref'
import { assetNameSchema, libraryPath, type LibraryFile } from '@shared/promotion-assets'
import { fileExtension } from '@shared/file-types'
import {
  IconChevronDown,
  IconChevronRight,
  IconFile,
  IconFolder,
  IconPlus,
  IconRefresh,
} from '../../components/common/Icons'
import { useTabStore } from '../../stores/tab-store'
import { activatePromotion } from './promotion-navigation'
import { filters, useAssetLibraryStore } from './asset-library'
import './asset-library.css'

export function NewAssetFolder({
  workspaceRef,
  onClose,
}: {
  workspaceRef: ProjectRef
  onClose: () => void
}) {
  const store = useAssetLibraryStore(workspaceRef)
  const busy = useStore(store, (s) => s.busy)
  const run = store.getState().run
  const [name, setName] = useState('')
  const valid = assetNameSchema.safeParse(name.trim()).success
  return (
    <form
      className="pa-tools"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!valid || busy || workspaceRef.kind === 'remote') return
        if (useTabStore.getState().getActiveTab()?.promotionStage !== 'assets')
          activatePromotion(workspaceRef, 'assets')
        if (await run({ action: 'create', folder: name.trim() })) onClose()
      }}
    >
      <input
        autoFocus
        aria-label="目录名称"
        placeholder="目录名称"
        value={name}
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose()
        }}
      />
      <button type="submit" className="pa-primary" disabled={!valid || busy}>
        创建
      </button>
      <button type="button" onClick={onClose}>
        取消
      </button>
    </form>
  )
}
export function AssetSidebar({ workspaceRef }: { workspaceRef: ProjectRef }) {
  const store = useAssetLibraryStore(workspaceRef)
  const { library, busy, error, scanError, file, missing } = useStore(
    store,
    useShallow(({ library, busy, error, scanError, file, missing }) => ({
      library,
      busy,
      error,
      scanError,
      file,
      missing,
    })),
  )
  const drafts = useStore(
    store,
    useShallow((s) => new Set(s.drafts.keys())),
  )
  const { run, select, pick } = store.getState()
  const active = useTabStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId)?.promotionStage === 'assets',
  )
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const remote = workspaceRef.kind === 'remote'
  const search = query.trim().toLowerCase()
  const detached = missing.filter((item) => libraryPath(item).toLowerCase().includes(search))
  const groups = new Map<string, LibraryFile[]>()
  for (const item of library?.files ?? []) {
    if (![item.folder, item.name].join('/').toLowerCase().includes(search)) continue
    const group = groups.get(item.folder) ?? []
    group.push(item)
    groups.set(item.folder, group)
  }
  const row = (item: LibraryFile) => (
    <button
      type="button"
      className="pa-file"
      key={item.path}
      title={libraryPath(item)}
      aria-pressed={active && item.path === file?.path}
      onClick={() => select(item)}
    >
      <IconFile size={14} />
      <span>{item.name}</span>
      {drafts.has(item.path) && <small>未保存</small>}
      {item.outdated && <i className="pa-dot" title="需重录" />}
      <small>{fileExtension(item.name).slice(1).toUpperCase() || filters[item.kind]}</small>
    </button>
  )
  return (
    <section className="pa-side" aria-label="素材列表">
      <div className="pa-tools project-panel-header">
        <input
          type="search"
          placeholder="筛选素材文件…"
          aria-label="筛选素材文件"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          title="导入素材文件"
          aria-label="导入素材文件"
          disabled={busy || remote}
          onClick={() => void pick()}
        >
          <IconPlus size={15} />
        </button>
        <button
          title="新建目录"
          aria-label="新建目录"
          disabled={busy || remote}
          onClick={() => setCreating(!creating)}
        >
          <IconFolder size={15} />
        </button>
        <button
          title="刷新素材库"
          aria-label="刷新素材库"
          disabled={busy}
          onClick={() => void run({ action: 'scan' })}
        >
          <IconRefresh size={15} />
        </button>
      </div>
      {creating && (
        <NewAssetFolder workspaceRef={workspaceRef} onClose={() => setCreating(false)} />
      )}
      {remote && <small>远程项目 · 素材库只读</small>}
      {(error || scanError) && (
        <div className="pa-warning" role="alert">
          {[error, scanError].filter(Boolean).join('\n')}
        </div>
      )}
      {library?.folders.map(({ name }) => {
        const files = groups.get(name) ?? []
        if (search && !files.length && !name.toLowerCase().includes(search)) return null
        const expanded = !collapsed.has(name) || !!search
        return (
          <Fragment key={name}>
            <div className="pa-folder">
              <button
                aria-expanded={expanded}
                onClick={() => {
                  const next = new Set(collapsed)
                  if (!next.delete(name)) next.add(name)
                  setCollapsed(next)
                }}
              >
                {expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                <IconFolder size={14} />
                <span>{name}</span>
                <small>{files.length}</small>
              </button>
              <button
                title={'导入到 ' + name}
                aria-label={'导入到 ' + name}
                disabled={remote || busy}
                onClick={() => void pick(name)}
              >
                <IconPlus size={13} />
              </button>
            </div>
            {expanded && (
              <div className="pa-children">
                {files.map(row)}
                {library.nestedFolders?.includes(name) && (
                  <small>仅展示一层目录，更深目录未展开</small>
                )}
              </div>
            )}
          </Fragment>
        )
      })}
      {groups.get('')?.map(row)}
      {detached.map((item) => (
        <Fragment key={item.path}>
          <small>原文件已不存在或无法读取</small>
          {row(item)}
        </Fragment>
      ))}
      {search && !groups.size && !detached.length && <small>没有匹配的文件</small>}
    </section>
  )
}
