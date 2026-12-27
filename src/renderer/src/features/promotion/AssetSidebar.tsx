import { Fragment, useState } from 'react'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import {
  ASSET_LIBRARY,
  FEATURE_DOCUMENT,
  assetNameSchema,
  type AssetKind,
} from '@shared/promotion-assets'
import { IconFolder, IconPlus, IconRefresh } from '../../components/common/Icons'
import { filters, useAssetLibrary } from './asset-library'
import './asset-library.css'

function stats(counts: Record<AssetKind, number>) {
  return `效果图 ${counts.image} · 动图 ${counts.gif} · 视频 ${counts.video}`
}

export function AssetSidebar({ workspaceRef }: { workspaceRef: LocalWorkspaceRef }) {
  const { library, busy, error, filter, drafts, run, select, showPreview, preview } =
    useAssetLibrary(workspaceRef)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const selected = library?.selected
  const folders = library?.folders ?? []
  const counts = folders.find((item) => item.name === selected?.folder)?.counts
  const totals = { ...counts, all: selected?.assets.length, doc: selected?.document ? 1 : 0 }
  const valid = assetNameSchema.safeParse(name.trim()).success
  return (
    <section className="pa-side" aria-label="素材与产品资料库">
      <div className="pa-line">
        <IconFolder size={15} />
        <strong title={workspaceRef.path + '/' + ASSET_LIBRARY + '/'}>{ASSET_LIBRARY}/</strong>
        <button
          type="button"
          className="pa-end"
          aria-label="刷新素材库"
          title="刷新素材库"
          disabled={busy}
          onClick={() => void run({ action: 'scan', folder: selected?.folder })}
        >
          <IconRefresh size={14} />
        </button>
      </div>
      {creating ? (
        <form
          onSubmit={async (event) => {
            event.preventDefault()
            if (valid && (await run({ action: 'create', folder: name.trim() }))) {
              setName('')
              setCreating(false)
            }
          }}
        >
          <input
            autoFocus
            aria-label="功能文件夹名称"
            value={name}
            placeholder="如 01-远程协作"
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setCreating(false)
            }}
          />
          {name && !valid && <small role="alert">请输入有效的单层文件夹名称</small>}
          <div className="pa-line">
            <button type="submit" className="pa-primary" disabled={!valid || busy}>
              创建
            </button>
            <button type="button" disabled={busy} onClick={() => setCreating(false)}>
              取消
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="pa-new" disabled={busy} onClick={() => setCreating(true)}>
          <IconPlus size={14} /> 新建功能文件夹
        </button>
      )}
      {error && (
        <div className="pa-warning" role="alert">
          {error}
        </div>
      )}
      <div className="pa-caption">
        核心功能 <span>{folders.length}</span>
      </div>
      {folders.map(({ name, counts, outdatedCount }) => (
        <Fragment key={name}>
          <button
            type="button"
            className="pa-folder"
            title={name}
            disabled={busy}
            aria-pressed={selected?.folder === name}
            onClick={() => select(name)}
          >
            <IconFolder size={15} />
            <span>
              <strong>{name}/</strong>
              <small>{stats(counts)}</small>
              {outdatedCount && (
                <small className="pa-outdated-count">{outdatedCount} 项需重录</small>
              )}
              {drafts.has(name) && <small>说明未保存</small>}
            </span>
            {!!outdatedCount && <i className="pa-dot" aria-label="有过期素材" />}
          </button>
          {selected?.folder === name && (
            <div className="pa-contents" aria-label={name + ' 文件清单'}>
              <button
                type="button"
                disabled={busy}
                aria-pressed={filter === 'doc'}
                onClick={() => select(name, 'doc')}
              >
                <span>{FEATURE_DOCUMENT}</span>
                <small>{selected.document ? 'MD' : '待补充'}</small>
              </button>
              {selected.assets.map((item) => (
                <button
                  type="button"
                  key={item.name}
                  title={item.name}
                  disabled={busy}
                  aria-pressed={preview === item.name}
                  onClick={() => {
                    select(name)
                    showPreview(item.name)
                  }}
                >
                  {item.outdated && <i className="pa-dot" aria-label="需重录" />}
                  <span>{item.name}</span>
                  <small>{item.name.split('.').pop()?.toUpperCase()}</small>
                </button>
              ))}
            </div>
          )}
        </Fragment>
      ))}
      {!folders.length && !error && (
        <p>{busy ? '正在读取目录…' : '新建功能文件夹后，Studio 会自动创建功能说明.md。'}</p>
      )}
      {selected && (
        <>
          <div className="pa-caption">按类型筛选</div>
          <div className="pa-filters">
            {(Object.keys(filters) as Array<keyof typeof filters>).map((kind) => (
              <button
                type="button"
                key={kind}
                aria-pressed={filter === kind}
                disabled={busy}
                onClick={() => select(selected.folder, kind)}
              >
                {filters[kind]} <span>{totals[kind]}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
