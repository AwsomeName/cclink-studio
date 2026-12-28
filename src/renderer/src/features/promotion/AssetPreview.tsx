import { useWorkspaceStore } from '../../stores/workspace-store'
import { useEffect, useRef, useState } from 'react'
import type { PromotionAsset } from '@shared/promotion-assets'
import { IconClose, IconClipboard, IconTrash } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'

export async function copyReference(path: string) {
  try {
    await navigator.clipboard.writeText(path)
    useToastStore.getState().show('已复制相对路径', 'success')
  } catch {
    useToastStore.getState().show('复制失败，请手动复制路径', 'error')
  }
}

export function assetDetails(asset: PromotionAsset) {
  return (
    assetSize(asset.size) +
    (asset.lastModified ? ' · ' + new Date(asset.lastModified).toLocaleString() : '')
  )
}
export function assetSize(size: number) {
  if (size < 0) return '大小未知'
  return size >= 1024 * 1024
    ? (size / 1024 / 1024).toFixed(1) + ' MB'
    : Math.ceil(size / 1024) + ' KB'
}

// Load one video poster on demand. Never preload a whole folder of video data.
export function AssetPreview({
  asset,
  full = false,
  gallery = false,
  poster = false,
}: {
  asset: PromotionAsset
  full?: boolean
  gallery?: boolean
  poster?: boolean
}) {
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const host = useRef<HTMLDivElement>(null)
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  const [dimensions, setDimensions] = useState('')
  const video = asset.kind === 'video'
  const loadVideo = video && (full || poster)
  useEffect(() => {
    if (video && !loadVideo) {
      setSrc('')
      setDimensions('')
      setError('')
      return
    }
    let live = true
    let release: (() => void) | undefined
    setError('')
    setSrc('')
    const load = async () => {
      try {
        if (workspace.kind === 'remote') {
          const res = await window.cclinkStudio.remote.preview({ ref: workspace, path: asset.path })
          if (!res.success) throw Error(res.error.message)
          const value = res.value
          if (value.kind === 'stream') {
            const close = () =>
              void window.cclinkStudio.remote.closeMedia({ ref: workspace, id: value.id })
            if (!live) {
              close()
              return
            }
            release = close
            setSrc(value.url)
            return
          }
          if (!live) return
          const rendered = value.kind === 'text' && value.complete ? value.rendered : value
          if (rendered?.kind !== 'image') throw Error('当前连接不支持此素材预览')
          setSrc('data:' + rendered.mimeType + ';base64,' + rendered.content)
          return
        }
        const result = await window.cclinkStudio.fs.renderFile(asset.path)
        if (!live) return
        if (!video && result.kind === 'image') {
          setSrc(`data:${result.mimeType};base64,${result.content}`)
        } else if (
          video &&
          result.kind === 'media' &&
          result.playable &&
          result.content &&
          result.mimeType
        ) {
          setSrc(`data:${result.mimeType};base64,${result.content}`)
        } else {
          setError((result.kind === 'media' && result.reason) || '无法识别该素材')
        }
      } catch (e) {
        if (live) setError(String(e))
      }
    }
    let observer: IntersectionObserver | undefined
    if (full || !window.IntersectionObserver) void load()
    else {
      observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting || !live) return
        observer?.disconnect()
        void load()
      })
      if (host.current) observer.observe(host.current)
    }
    return () => {
      live = false
      release?.()
      observer?.disconnect()
    }
  }, [workspace, asset.path, asset.revision, full, video, loadVideo])
  return (
    <div className="pa-preview" ref={host}>
      {error ? (
        <span>{error}</span>
      ) : video && !loadVideo ? null : !src ? (
        <span>读取中…</span>
      ) : video ? (
        <video
          src={src}
          controls={full}
          muted={!full}
          preload="metadata"
          onLoadedMetadata={({ currentTarget: v }) => {
            const seconds = Math.floor(v.duration)
            const time = Number.isFinite(seconds)
              ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' · '
              : ''
            setDimensions(time + v.videoWidth + ' × ' + v.videoHeight)
            if (!full && v.duration > 0) v.currentTime = Math.min(0.5, v.duration / 2)
          }}
          onError={() => setError('当前编码无法播放')}
        />
      ) : (
        <img
          src={src}
          alt={asset.name}
          onLoad={({ currentTarget: img }) =>
            setDimensions(img.naturalWidth + ' × ' + img.naturalHeight)
          }
          draggable={false}
          onError={() => setError('图片无法显示')}
        />
      )}
      {video && !full && !error && (
        <span className="pa-play" aria-label="播放视频">
          ▶
        </span>
      )}
      {gallery && dimensions && !error && <span className="pa-dimensions">{dimensions}</span>}
    </div>
  )
}

export function AssetDrawer({
  asset,
  path,
  busy,
  metadataError,
  error,
  onClose,
  onWrite,
  onMark,
  onTrash,
}: {
  asset: PromotionAsset
  path: string
  busy: boolean
  metadataError?: string
  error?: string
  onClose: () => void
  onWrite: () => void
  onMark: () => void
  onTrash: () => void
}) {
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    close.current?.focus()
  }, [])
  return (
    <div
      className="pa-shade"
      onClick={onClose}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <aside
        className="pa-drawer"
        aria-label="素材预览"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="pa-line">
          <strong>{asset.name}</strong>
          <button
            type="button"
            className="pa-end"
            ref={close}
            aria-label="关闭预览"
            onClick={onClose}
          >
            <IconClose size={16} />
          </button>
        </div>
        <AssetPreview full asset={asset} />
        <div className="pa-line">
          {assetDetails(asset)}
          <span>{asset.name.split('.').pop()?.toUpperCase()}</span>
          {asset.outdated && <span className="pa-warning">已过期需重录</span>}
        </div>
        <code>{path}</code>
        <button type="button" className="pa-primary" onClick={() => void copyReference(path)}>
          <IconClipboard size={14} /> 复制相对引用路径
        </button>
        {(metadataError || error) && (
          <div className="pa-warning" role="alert">
            {metadataError || error}
          </div>
        )}
        <button type="button" disabled={busy || !!metadataError} onClick={onWrite}>
          去写稿
        </button>
        <button type="button" disabled={busy || !!metadataError} onClick={onMark}>
          {asset.outdated ? '取消过期标记' : '标记已过期需重录'}
        </button>
        <button type="button" className="pa-delete" disabled={busy} onClick={onTrash}>
          <IconTrash size={14} /> 删除素材
        </button>
      </aside>
    </div>
  )
}
