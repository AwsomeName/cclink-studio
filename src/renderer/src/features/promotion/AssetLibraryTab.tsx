import { useEffect, useMemo, useState } from 'react'
import { fileExtension } from '@shared/file-types'
import { normalizeDirectoryPath, resolvePosixPath } from '@shared/markdown-paths'
import {
  ASSET_LIBRARY,
  ASSET_TEXT_LIMIT,
  assetKind,
  FEATURE_DOCUMENT,
  libraryPath,
  type LibraryFile,
} from '@shared/promotion-assets'
import { useStore } from 'zustand'
import { useBoundProjectId, useBoundTabAgent } from '../agent-conversations/use-bound-tab-agent'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { workspaceRefLabel, workspaceRefKey, type ProjectRef } from '@shared/workspace-ref'
import { IconClipboard } from '../../components/common/Icons'
import {
  FilePreview,
  FilePreviewSurface,
  type FilePresentation,
} from '../../components/workbench/FilePreview'
import { copyTextToClipboard } from '../../utils/clipboard'
import { useToastStore } from '../../components/common/Toast'
import { SourceTextArea } from '../../components/workbench/source-text-surface'
import { remoteFileSource, loadRemoteImage } from '../cclink-remote/remote-file-source'
import { ReadonlyMarkdownDocument } from '../markdown/markdown-document-view'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import { assetProjection, filters, goToTopics, useAssetLibrary } from './asset-library'
import { NewAssetFolder } from './AssetSidebar'
import { assetSize, copyReference } from './AssetPreview'
import { promotionKey } from './promotion-store'
import { selectWritingAsset } from './writing-store'
import './asset-library.css'

type Library = ReturnType<typeof useAssetLibrary>
type ViewerProps = { workspace: ProjectRef; file: LibraryFile; state: Library; tabId: string }

function DocumentView({
  workspace,
  file,
  state,
  text,
  hash,
}: { text: string; hash?: string } & ViewerProps) {
  const [source, setSource] = useState(false)
  const { path, folder, name } = file
  const draft = state.drafts.get(path)
  const writing = state.writingPath === path
  const conflict = !!draft && hash !== draft.expectedHash
  const resources = useMemo(() => {
    const store = assetProjection.getStore(workspace)
    const lookup = (target: string) =>
      store.getState().library?.files?.find((f) => f.path === target)
    return {
      resolve: (href: string) => {
        try {
          const dir = normalizeDirectoryPath(path)
          const resolved = dir && resolvePosixPath(dir, decodeURIComponent(href))
          return resolved ? (lookup(resolved)?.path ?? null) : null
        } catch {
          return null
        }
      },
      image: async (target: string) => {
        const asset = lookup(target)
        if (asset && (asset.kind === 'image' || asset.kind === 'gif')) {
          if (workspace.kind === 'remote') return loadRemoteImage(workspace, true, target)
          const result = await window.cclinkStudio.fs.renderFile(target)
          if (result.kind === 'image')
            return 'data:' + result.mimeType + ';base64,' + result.content
        }
        throw Error('未找到库内图片')
      },
      open: (target: string) => {
        const asset = lookup(target)
        if (asset) store.getState().select(asset)
      },
    }
  }, [workspace, path])
  const save = () => {
    if (draft && !state.busy && !conflict)
      void state.run({
        action: 'save',
        folder,
        name,
        content: draft.content,
        expectedHash: draft.expectedHash,
      })
  }
  if (draft)
    return (
      <div className="pa-doc">
        <SourceTextArea
          aria-label={name}
          value={draft.content}
          disabled={writing}
          onChange={(e) => state.edit(path, { ...draft, content: e.target.value })}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              e.stopPropagation()
              save()
            }
          }}
        />
        {conflict && (
          <div role="alert" className="pa-warning">
            磁盘文档已变化，请复制草稿后取消编辑并核对。
          </div>
        )}
        <div className="pa-actions">
          <span>Markdown · 未保存</span>
          <button disabled={writing} onClick={() => state.edit(path)}>
            取消
          </button>
          <button className="pa-primary" disabled={state.busy || conflict} onClick={save}>
            保存文档
          </button>
        </div>
      </div>
    )
  if (file.kind !== 'markdown') return <SourceTextArea readOnly aria-label={name} value={text} />
  return (
    <div className="pa-doc">
      <div className="pa-actions">
        <button onClick={() => setSource(!source)}>{source ? '预览' : '源码'}</button>
        {hash && workspace.kind === 'local' && fileExtension(name) === '.md' && (
          <button
            disabled={writing}
            onClick={() => state.edit(path, { file, content: text, expectedHash: hash })}
          >
            编辑
          </button>
        )}
      </div>
      {source ? (
        <SourceTextArea readOnly aria-label={name} value={text} />
      ) : (
        <ReadonlyMarkdownDocument
          title={name}
          source={text}
          resources={resources}
          onSource={() => setSource(true)}
          renderToolbar={() => null}
        />
      )}
    </div>
  )
}

function DetachedDraft({
  file,
  state,
  reason,
}: {
  file: LibraryFile
  state: Library
  reason: string
}) {
  const content = state.drafts.get(file.path)!.content
  return (
    <div className="pa-doc">
      <div role="alert" className="pa-warning">
        {reason}。草稿仅保留在本次运行中，请先复制。
      </div>
      <SourceTextArea readOnly aria-label={file.name} value={content} />
      <div className="pa-actions">
        <button
          onClick={() =>
            void copyTextToClipboard(content).then(
              () => useToastStore.getState().show('已复制草稿', 'success'),
              () => useToastStore.getState().show('复制失败，请手动复制草稿', 'error'),
            )
          }
        >
          复制草稿
        </button>
        <button disabled={state.writingPath === file.path} onClick={() => state.edit(file.path)}>
          放弃草稿
        </button>
      </div>
    </div>
  )
}

function Preview(props: ViewerProps) {
  const { file, tabId, workspace } = props
  const [doc, setDoc] = useState<{ text: string; hash?: string; partial?: boolean }>()
  const [result, setResult] = useState<FilePresentation>()
  const [error, setError] = useState('')
  const text = file.kind === 'text' || file.kind === 'markdown'
  const oversized = text && file.size > ASSET_TEXT_LIMIT
  const [overLimit, setOverLimit] = useState(oversized)
  const path = file.path
  const isRemote = workspace.kind === 'remote'
  const [remote, setRemote] = useState<ReturnType<typeof remoteFileSource>>()
  useEffect(() => {
    if (file.kind === 'other' || oversized) return
    let live = true
    let release: (() => void) | undefined
    async function load() {
      if (workspace.kind === 'remote') {
        const source = remoteFileSource(
          workspace,
          await window.cclinkStudio.remote.getStatus(workspace),
        )
        if (!live) return
        const data = await source.read(path)
        if (data.kind === 'preview') {
          if (!live) {
            data.release?.()
            return
          }
          setRemote(source)
          release = data.release
          setResult(data.result)
        } else if (live) {
          if (data.complete && data.rendered && !text) {
            setRemote(source)
            setResult(data.rendered)
          } else if (new Blob([data.text]).size > ASSET_TEXT_LIMIT) setOverLimit(true)
          else setDoc({ text: data.text, partial: !data.complete })
        }
      } else if (text) {
        const data = await window.cclinkStudio.fs.readTextDocument(path, ASSET_TEXT_LIMIT)
        if (live) setDoc({ text: data.content, hash: data.hash })
      }
    }
    void load().catch((e) => {
      if (live) setError(String(e))
    })
    return () => {
      live = false
      release?.()
    }
  }, [file.kind, path, workspace, text, oversized])
  const common = { filePath: path, tabId, workspaceKey: workspaceRefKey(workspace) }
  const limitMessage = '文本超过自动预览上限（' + assetSize(ASSET_TEXT_LIMIT) + '）'
  if (overLimit && props.state.drafts.has(path))
    return <DetachedDraft {...props} reason={limitMessage} />
  if (file.kind === 'other' || overLimit)
    return (
      <div className="pa-empty">
        <strong>{file.name}</strong>
        <p>
          {libraryPath(file)} · {assetSize(file.size)}
        </p>
        <p>{overLimit ? limitMessage : '此格式暂不支持预览'}</p>
        {!isRemote && (
          <button
            onClick={() =>
              void window.cclinkStudio.fs.openPath(path).catch((e) => setError(String(e)))
            }
          >
            用系统应用打开
          </button>
        )}
        {error && <div role="alert">{error}</div>}
      </div>
    )
  if (error && props.state.drafts.has(path)) return <DetachedDraft {...props} reason={error} />
  if (error)
    return (
      <div role="alert" className="pa-warning">
        {error}
      </div>
    )
  if (!isRemote && !text) return <FilePreview {...common} />
  if (doc)
    return (
      <>
        {doc.partial && <p>仅显示远程文件的部分内容</p>}
        <DocumentView {...props} {...doc} />
      </>
    )
  if (result && remote)
    return (
      <FilePreviewSurface
        {...common}
        result={result}
        openExternal={() => {}}
        remote={{
          openDocument: () => {},
          renderDrawing: (options) => remote.drawing(path, options),
        }}
      />
    )
  return <p>正在读取…</p>
}

function assetContext(file?: LibraryFile) {
  return {
    相对路径: file ? libraryPath(file) : ASSET_LIBRARY + '/',
    类型: file ? filters[file.kind] : '目录',
    大小: file ? assetSize(file.size) : '—',
  }
}
function readAssets() {
  const workspace = useWorkspaceStore.getState().activeWorkspaceRef
  if (workspace.kind === 'global') return
  const file = assetProjection.getStore(workspace).getState().file
  if (file || workspace.kind === 'local') return assetContext(file)
}
function AssetContextHeader() {
  const { projectRef } = useProjectNavigationScope()
  return projectRef ? <AssetContext workspace={projectRef} /> : null
}
function AssetContext({ workspace }: { workspace: ProjectRef }) {
  const { store } = assetProjection(workspace)
  const file = useStore(store, (s) => s.file)
  const info = assetContext(file)
  return (
    <div className="bound-video-title">
      素材库 · {info.相对路径}
      <span>
        {info.类型} · {info.大小}
      </span>
    </div>
  )
}

function LibraryView({ workspace, tabId }: { workspace: ProjectRef; tabId: string }) {
  const state = useAssetLibrary(workspace)
  const { file, busy, run, pick } = state
  const [creating, setCreating] = useState(false)
  const remote = workspace.kind === 'remote'
  const name = useWorkspaceStore((s) =>
    s.settingsSnapshot?.workspacePath === workspace.path
      ? s.settingsSnapshot.settings.name
      : undefined,
  )
  const identity = useBoundProjectId(workspace, remote ? undefined : 'assets')
  useBoundTabAgent({
    ref: workspace,
    tabId,
    ...(remote ? {} : identity),
    title: '素材库 · ' + ((!remote && name) || workspaceRefLabel(workspace)),
    assets: readAssets,
    contextHeader: AssetContextHeader,
  })
  const disabled = remote || busy
  const missing = !!file && state.missing.includes(file)
  const kind = !missing && file?.folder && assetKind(file.name)
  const target = file && { folder: file.folder, name: file.name, revision: file.revision }
  return (
    <main
      className="pa-main"
      aria-label="素材查看器"
      aria-busy={busy || state.scanning}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
        }
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        e.stopPropagation()
        // Drag paths only locate the picker. Its native result is the sole authorization.
        if (!disabled)
          void pick('', window.cclinkStudio.fs.pathForFile(e.dataTransfer.files[0]) || undefined)
      }}
    >
      {remote && (
        <div className="pa-notice">远程项目只读，可查看素材与复制路径。写操作已禁用。</div>
      )}
      {(state.error || state.scanError) && (
        <div role="alert" className="pa-warning">
          {[state.error, state.scanError].filter(Boolean).join('\n')}
        </div>
      )}
      {file && target ? (
        <>
          <header>
            <div className="pa-info">
              <strong>{file.name}</strong>{' '}
              {file.outdated && <span className="pa-warning">已过期需重录</span>}
              <div>
                <button
                  className="pa-path"
                  title="复制相对路径"
                  aria-label="复制相对路径"
                  onClick={() => void copyReference(libraryPath(file))}
                >
                  {libraryPath(file)} <IconClipboard size={13} />
                </button>
                <small>
                  {filters[file.kind]} · {assetSize(file.size)}
                </small>
              </div>
            </div>
            <div className="pa-actions">
              {kind && (
                <button
                  disabled={busy || !!file.metadataError}
                  onClick={() => selectWritingAsset(workspace, file.folder, { ...file, kind })}
                >
                  去写稿
                </button>
              )}
              {!missing && file.folder && (kind || file.name === FEATURE_DOCUMENT) && (
                <button
                  disabled={busy || state.drafts.has(file.path)}
                  onClick={() => goToTopics(workspace, file.folder)}
                >
                  去选题
                </button>
              )}
              <button
                disabled={disabled || missing || !!file.metadataError}
                onClick={() => void run({ action: 'mark', ...target, outdated: !file.outdated })}
              >
                {file.outdated ? '取消过期标记' : '标需重录'}
              </button>
              <button
                className="pa-delete"
                disabled={disabled || missing}
                onClick={() => void run({ action: 'trash', ...target })}
              >
                删除
              </button>
            </div>
          </header>
          <div className="pa-stage">
            {missing ? (
              <DetachedDraft file={file} state={state} reason="原文件已不存在或无法读取" />
            ) : (
              <Preview
                key={JSON.stringify([
                  file.path,
                  file.revision,
                  file.size,
                  file.lastModified,
                  state.refreshId,
                ])}
                {...{ workspace, file, state, tabId }}
              />
            )}
          </div>
        </>
      ) : (
        <div className="pa-empty">
          <strong>{state.scanning ? '正在读取素材库…' : '素材库已就位'}</strong>
          <p>
            {remote
              ? '远程目录中暂无素材'
              : '拖入文件后在系统选择器中确认，或直接选择导入。也可以让右侧 Agent 帮你整理素材。'}
          </p>
          <div className="pa-actions">
            <button disabled={disabled} className="pa-primary" onClick={() => void pick()}>
              导入素材文件
            </button>
            <button disabled={disabled} onClick={() => setCreating(true)}>
              新建目录
            </button>
          </div>
          {creating && (
            <NewAssetFolder workspaceRef={workspace} onClose={() => setCreating(false)} />
          )}
        </div>
      )}
    </main>
  )
}
export function AssetLibraryTab({ tabId }: { tabId: string }) {
  const { projectRef } = useProjectNavigationScope()
  return projectRef ? (
    <LibraryView workspace={projectRef} tabId={tabId} key={promotionKey(projectRef)} />
  ) : null
}
