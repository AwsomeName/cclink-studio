import { selectWritingAsset } from './writing-store'
import { promotionKey } from './promotion-store'
import { useEffect, useState } from 'react'
import type { ProjectRef } from '@shared/workspace-ref'
import {
  ASSET_LIBRARY,
  FEATURE_DOCUMENT,
  featureTemplate,
  type PromotionLibrary,
} from '@shared/promotion-assets'
import {
  IconArrowRight,
  IconChevronDown,
  IconChevronRight,
  IconFolder,
  IconPencil,
  IconPlus,
  IconRefresh,
} from '../../components/common/Icons'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import { filters, goToTopics, useAssetLibrary } from './asset-library'
import { AssetDrawer, AssetPreview, assetDetails, copyReference } from './AssetPreview'
import './asset-library.css'

type Detail = NonNullable<PromotionLibrary['selected']>
type Library = ReturnType<typeof useAssetLibrary>

function DocumentPreview({ content }: { content: string }) {
  // Only split the template sections. Preserve arbitrary user Markdown as plain text.
  const sections = content.match(
    /^(?:# [^\n]*\r?\n\s*)?## 核心卖点[ \t]*\r?\n([\s\S]*?)\r?\n## 宣发红线[ \t]*\r?\n([\s\S]*)/,
  )
  if (!sections) return <pre>{content || '说明文档为空'}</pre>
  return (
    <div className="pa-columns">
      {['核心卖点', '宣发红线'].map((title, index) => (
        <div key={title}>
          <strong>{title}</strong>
          <pre>
            {sections[index + 1]
              .trim()
              .replace(/^-\s*$/gm, '待补充')
              .replace(/^[-*] /gm, '• ')}
          </pre>
        </div>
      ))}
    </div>
  )
}

function FeatureDocument({ detail, state }: { detail: Detail; state: Library }) {
  const { folder, document, documentError } = detail
  const { busy, edit, drafts, filter, run } = state
  const draft = drafts.get(folder)
  const [expanded, setExpanded] = useState(true)
  const open = expanded || !!draft || filter === 'doc'
  const changed = draft && draft.expectedHash !== (document?.hash ?? null)
  return (
    <section className="pa-doc">
      <div className="pa-line">
        <button
          type="button"
          aria-expanded={open}
          disabled={!!draft || filter === 'doc'}
          onClick={() => setExpanded(!expanded)}
        >
          {open ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
          <strong>{FEATURE_DOCUMENT}</strong>
        </button>
        {!draft && !documentError && (
          <button
            type="button"
            className="pa-end"
            onClick={() =>
              edit(folder, {
                content: document?.content ?? featureTemplate(folder),
                expectedHash: document?.hash ?? null,
              })
            }
          >
            <IconPencil size={13} /> {document ? '编辑说明' : '创建说明'}
          </button>
        )}
      </div>
      {documentError && (
        <div className="pa-warning" role="alert">
          {documentError}
        </div>
      )}
      {draft ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (!changed && !documentError) void run({ action: 'save', folder, ...draft })
          }}
        >
          <textarea
            aria-label={FEATURE_DOCUMENT}
            autoFocus
            disabled={busy}
            value={draft.content}
            onChange={(event) => edit(folder, { ...draft, content: event.target.value })}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                event.stopPropagation()
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }
            }}
          />
          {changed && (
            <div className="pa-warning" role="alert">
              磁盘上的说明已变化，请先复制草稿，再取消编辑并核对最新内容。
            </div>
          )}
          <div className="pa-line">
            <span>Markdown · 未保存</span>
            <button type="button" className="pa-end" disabled={busy} onClick={() => edit(folder)}>
              取消
            </button>
            <button
              type="submit"
              className="pa-primary"
              disabled={busy || !!changed || !!documentError}
            >
              保存说明
            </button>
          </div>
        </form>
      ) : (
        open &&
        !documentError &&
        (document ? (
          <DocumentPreview content={document.content} />
        ) : (
          <p>此目录还没有功能说明.md。</p>
        ))
      )}
    </section>
  )
}

function FolderView({
  detail,
  workspaceRef,
  state,
}: {
  detail: Detail
  workspaceRef: ProjectRef
  state: Library
}) {
  const { folder, assets, metadataError } = detail
  const { filter, select, busy, pick, run, error } = state
  const path = `${ASSET_LIBRARY}/${folder}/`
  const { preview, showPreview } = state
  const draft = state.drafts.get(folder)
  const conflict =
    draft && (detail.documentError || draft.expectedHash !== (detail.document?.hash ?? null))
  async function proceed() {
    if (draft) {
      const intent = captureWorkbenchIntent(workspaceRef)
      if (!(await run({ action: 'save', folder, ...draft })) || !intent.current()) return
    }
    goToTopics(workspaceRef, folder)
  }
  const [poster, setPoster] = useState<string>()
  const shown = assets.filter((asset) => filter === 'all' || asset.kind === filter)
  const asset = shown.find((item) => item.name === preview)
  useEffect(() => {
    if (!asset && preview) showPreview()
  }, [asset, preview, showPreview])
  const expired = assets.filter((item) => item.outdated).length
  return (
    <>
      <div className="pa-scroll">
        <header className="pa-line">
          <div>
            <h1>{folder.replace(/^\d+-/, '') || folder}</h1>
            <button
              className="pa-path"
              type="button"
              title="复制目录相对路径"
              onClick={() => void copyReference(path)}
            >
              <IconFolder size={13} /> {path}
            </button>
          </div>
          <button
            type="button"
            className="pa-primary pa-end"
            disabled={busy || workspaceRef.kind === 'remote'}
            title={workspaceRef.kind === 'remote' ? '暂不支持将本机素材上传到远程项目' : undefined}
            onClick={() => void pick(folder)}
          >
            <IconPlus size={14} /> 添加素材
          </button>
        </header>
        {error && (
          <div className="pa-warning" role="alert">
            {error}
          </div>
        )}
        {workspaceRef.kind === 'remote' && (
          <small>暂不支持上传本机素材，请在远程项目目录添加后刷新。</small>
        )}
        <FeatureDocument detail={detail} state={state} />
        {metadataError && (
          <div className="pa-warning" role="alert">
            {metadataError}
          </div>
        )}
        <div className="pa-line">
          <h2>{filter === 'doc' ? '说明文档' : '素材画廊'}</h2>
          <span>
            {filter === 'doc' ? (
              detail.document ? (
                '1 份说明'
              ) : (
                '暂无说明'
              )
            ) : (
              <>
                {filter === 'all' ? '' : shown.length + ' / '}
                {assets.length} 份素材{expired ? ` · ${expired} 项需重录` : ''}
              </>
            )}
          </span>
          {filter !== 'all' && (
            <button
              type="button"
              className="pa-primary"
              aria-label="清除筛选"
              onClick={() => select(folder)}
            >
              {filters[filter]} ×
            </button>
          )}
        </div>
        {filter !== 'doc' &&
          (shown.length ? (
            <div className="pa-grid">
              {shown.map((item) => (
                <button
                  type="button"
                  className="pa-card"
                  data-kind={item.kind}
                  onMouseEnter={() => item.kind === 'video' && setPoster(item.name)}
                  onFocus={() => item.kind === 'video' && setPoster(item.name)}
                  key={item.name + ':' + item.revision}
                  aria-label={'预览 ' + item.name}
                  onClick={() => showPreview(item.name)}
                >
                  <AssetPreview asset={item} gallery poster={poster === item.name} />
                  <span className="pa-type">
                    {item.name.split('.').pop()?.toUpperCase()} · {filters[item.kind]}
                  </span>
                  {item.outdated && <span className="pa-expired">已过期需重录</span>}
                  <span className="pa-label">
                    <strong title={item.name}>{item.name}</strong>
                    <small>{assetDetails(item)}</small>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="pa-empty">
              {assets.length
                ? '当前筛选没有匹配素材'
                : '点击「添加素材」导入效果图、GIF 或演示视频。'}
            </div>
          ))}
      </div>
      <footer className="pa-line">
        <span>
          {metadataError ? '素材状态待核对' : `${assets.length - expired} 份可用素材`}
          {conflict && ' · 请核对说明文档'}
        </span>
        <button
          type="button"
          className="pa-primary pa-end"
          disabled={busy || !!conflict}
          onClick={() => void proceed()}
        >
          {draft ? '保存说明并去选题' : '基于此功能去选题'} <IconArrowRight size={14} />
        </button>
      </footer>
      {asset && (
        <AssetDrawer
          key={asset.name + ':' + asset.revision}
          asset={asset}
          path={path + asset.name}
          busy={busy}
          error={error}
          metadataError={metadataError}
          onClose={() => showPreview()}
          onWrite={() => {
            if (captureWorkbenchIntent(workspaceRef).current()) {
              showPreview()
              selectWritingAsset(workspaceRef, folder, asset)
            }
          }}
          onMark={() =>
            void run({
              action: 'mark',
              folder,
              name: asset.name,
              revision: asset.revision,
              outdated: !asset.outdated,
            })
          }
          onTrash={() =>
            void run({ action: 'trash', folder, name: asset.name, revision: asset.revision })
          }
        />
      )}
    </>
  )
}

function LibraryView({ workspaceRef }: { workspaceRef: ProjectRef }) {
  const state = useAssetLibrary(workspaceRef)
  const selected = state.library?.selected
  return (
    <main className="pa-main" aria-label="产品资料与素材库" aria-busy={state.busy}>
      {selected ? (
        <FolderView
          key={selected.folder}
          detail={selected}
          state={state}
          workspaceRef={workspaceRef}
        />
      ) : (
        <div className="pa-empty">
          {state.error || (state.busy ? '正在读取目录…' : '请在宣发侧栏新建功能文件夹。')}
          <button
            type="button"
            disabled={state.busy}
            onClick={() => void state.run({ action: 'scan' })}
          >
            <IconRefresh size={14} /> 刷新素材库
          </button>
        </div>
      )}
    </main>
  )
}

export function AssetLibraryTab() {
  const { projectRef } = useProjectNavigationScope()
  return projectRef ? (
    <LibraryView key={promotionKey(projectRef)} workspaceRef={projectRef} />
  ) : null
}
