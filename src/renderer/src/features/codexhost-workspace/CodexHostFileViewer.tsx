import { useEffect, useState, useRef, lazy, Suspense } from 'react'
import type { Tab } from '../../types'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { CodexHostPreview } from '@shared/codexhost-workspace'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { RemoteMarkdownPreview } from '../cclink-remote/RemoteFileViewer'

const AltiumPreview = lazy(async () => ({
  default: (await import('../../components/workbench/AltiumPreview')).AltiumPreview,
}))
const GerberGeometryView = lazy(async () => ({
  default: (await import('../../components/workbench/GerberLayerPreview')).GerberGeometryView,
}))
const ModelViewer = lazy(async () => ({
  default: (await import('../../components/workbench/ModelViewer')).ModelViewer,
}))
const PdfPreview = lazy(async () => ({
  default: (await import('../../components/workbench/PdfPreview')).PdfPreview,
}))

export function splitHitLine(text: string, line: number) {
  let start = 0
  for (let i = 1; i < line; i++) {
    const next = text.indexOf('\n', start)
    if (next < 0) return null
    start = next + 1
  }
  const end = text.indexOf('\n', start)
  return [
    text.slice(0, start),
    text.slice(start, end < 0 ? undefined : end),
    end < 0 ? '' : text.slice(end),
  ] as const
}
export function CodexHostFileViewer({
  tab,
  workspaceRef,
}: {
  tab: Tab
  workspaceRef: RemoteWorkspaceRef
}) {
  const file = tab.remoteFile!
  const [preview, setPreview] = useState<CodexHostPreview | null>(null)
  const [revision, refresh] = useState(0)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [markdown, setMarkdown] = useState(!file.line && isMarkdownDocumentPath(file.path))
  const mark = useRef<HTMLElement>(null)
  useEffect(() => {
    let active = true
    let mediaId: string | undefined
    const closeMedia = (id: string) =>
      void window.cclinkStudio.codexHostWorkspace.closeMedia(id).catch(() => {})
    setError('')
    setPreview(null)
    void window.cclinkStudio.codexHostWorkspace
      .preview({ ref: workspaceRef, path: file.path })
      .then((response) => {
        if (response.success && response.value.kind === 'media') {
          mediaId = response.value.id
          if (!active) closeMedia(mediaId)
        }
        if (!active) return
        if (response.success) setPreview(response.value)
        else setError(response.error.message)
      })
      .catch(() => {
        if (active) setError('读取文件失败')
      })
    return () => {
      active = false
      if (mediaId) closeMedia(mediaId)
    }
  }, [workspaceRef, file.path, revision])
  useEffect(() => {
    if (file.line) setMarkdown(false)
  }, [file])
  useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' })
  }, [preview, file, markdown])
  async function download() {
    setSaving(true)
    setError('')
    try {
      const response = await window.cclinkStudio.codexHostWorkspace.download({
        ref: workspaceRef,
        path: file.path,
      })
      if (!response.success) setError(response.error.message)
    } catch {
      setError('下载失败')
    } finally {
      setSaving(false)
    }
  }
  const parts = preview?.kind === 'text' && file.line ? splitHitLine(preview.text, file.line) : null
  return (
    <div className="remote-file-viewer">
      <div className="remote-file-header">
        <div className="remote-file-heading">
          <strong>{tab.title} · 只读</strong>
          <span>{file.path}</span>
          {preview?.kind === 'altium' && <small>远程图纸只读；如需修改，请先下载到本机。</small>}
        </div>
        <div className="remote-file-actions">
          {preview?.kind === 'text' && isMarkdownDocumentPath(file.path) && (
            <button onClick={() => setMarkdown(!markdown)}>{markdown ? '源码' : '预览'}</button>
          )}
          <button onClick={() => refresh((n) => n + 1)}>重新读取</button>
          <button
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent('codexhost-refresh-tree', {
                  detail: workspaceRefKey(workspaceRef),
                }),
              )
            }
          >
            刷新文件树
          </button>
          <button disabled={saving} onClick={() => void download()}>
            {saving ? '下载中…' : '下载到本机'}
          </button>
        </div>
      </div>
      {error && <div role="alert">{error}</div>}
      {!preview && !error && '正在读取远程文件…'}
      {preview?.kind === 'media' && (
        <div className="file-preview-media-stage">
          {preview.mediaKind === 'video' ? (
            <video
              controls
              preload="metadata"
              src={preview.url}
              onError={() => setError('媒体无法播放，请重新读取或下载到本机')}
            />
          ) : (
            <audio
              controls
              preload="metadata"
              src={preview.url}
              onError={() => setError('媒体无法播放，请重新读取或下载到本机')}
            />
          )}
        </div>
      )}
      {preview?.kind === 'text' && preview.prefix && (
        <p>
          只显示前 {preview.prefix.shown.toLocaleString()} 字节，共{' '}
          {preview.prefix.total.toLocaleString()} 字节
        </p>
      )}
      {preview?.kind === 'altium' && (
        <Suspense fallback="正在加载图纸…">
          <AltiumPreview
            result={preview.drawing}
            onOpenExternal={() => void download()}
            remoteRender={async (options) => {
              const response = await window.cclinkStudio.codexHostWorkspace.preview({
                ref: workspaceRef,
                path: file.path,
                options,
              })
              if (!response.success || response.value.kind !== 'altium')
                throw new Error('远程图纸无法读取，请刷新')
              return response.value.drawing
            }}
          />
        </Suspense>
      )}
      {preview?.kind === 'gerber' && (
        <Suspense fallback="正在加载图层…">
          <GerberGeometryView geometry={preview.geometry} />
        </Suspense>
      )}
      {preview?.kind === 'pdf' && (
        <Suspense fallback="正在加载 PDF…">
          <PdfPreview
            content={preview.content}
            fileName={tab.title}
            externalLabel="下载到本机"
            onOpenExternal={() => void download()}
          />
        </Suspense>
      )}
      {preview?.kind === 'model' && (
        <Suspense fallback="正在加载 3D 模型…">
          <ModelViewer
            filePath={file.path}
            title={tab.title}
            loadContent={async () => preview.content}
            contentExtension={preview.extension}
          />
        </Suspense>
      )}
      {preview?.kind === 'image' && (
        <img
          alt={tab.title}
          src={preview.url}
          style={{ maxWidth: '100%', maxHeight: '85%', objectFit: 'contain' }}
        />
      )}
      {preview?.kind === 'placeholder' && (
        <div className="remote-file-state">
          {tab.title} · {preview.bytes.toLocaleString()} 字节 · {preview.reason}
        </div>
      )}
      {preview?.kind === 'text' &&
        (markdown ? (
          <RemoteMarkdownPreview source={preview.text} title={tab.title} />
        ) : (
          <pre className="remote-file-content" style={{ overflow: 'auto' }}>
            {parts ? (
              <>
                {parts[0]}
                <mark ref={mark}>{parts[1]}</mark>
                {parts[2]}
              </>
            ) : (
              preview.text
            )}
          </pre>
        ))}
    </div>
  )
}
