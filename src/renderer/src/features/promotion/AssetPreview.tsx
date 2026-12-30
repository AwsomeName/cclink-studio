import { loadRemoteImage } from '../cclink-remote/remote-file-source'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useEffect, useRef, useState } from 'react'
import type { PromotionAsset } from '@shared/promotion-assets'
import './asset-library.css'
import { useToastStore } from '../../components/common/Toast'

export async function copyReference(path: string) {
  try {
    await navigator.clipboard.writeText(path)
    useToastStore.getState().show('已复制相对路径', 'success')
  } catch {
    useToastStore.getState().show('复制失败，请手动复制路径', 'error')
  }
}

export function assetSize(size: number) {
  if (size < 0) return '大小未知'
  return size >= 1024 * 1024
    ? (size / 1024 / 1024).toFixed(1) + ' MB'
    : Math.ceil(size / 1024) + ' KB'
}

// Writing sidebar thumbnails never preload video streams.
export function AssetPreview({ asset }: { asset: PromotionAsset }) {
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const host = useRef<HTMLDivElement>(null)
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  const video = asset.kind === 'video'
  useEffect(() => {
    if (video) return
    let live = true
    setError('')
    setSrc('')
    async function load() {
      try {
        if (workspace.kind === 'remote') {
          const url = await loadRemoteImage(workspace, true, asset.path)
          if (live) setSrc(url)
        } else {
          const result = await window.cclinkStudio.fs.renderFile(asset.path)
          if (!live) return
          if (result.kind !== 'image') throw Error('无法识别该素材')
          setSrc(`data:${result.mimeType};base64,${result.content}`)
        }
      } catch (e) {
        if (live) setError(String(e))
      }
    }
    let observer: IntersectionObserver | undefined
    if (!window.IntersectionObserver) void load()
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

      observer?.disconnect()
    }
  }, [workspace, asset.path, asset.revision, video])
  return (
    <div className="pa-preview" ref={host}>
      {error ? (
        <span>{error}</span>
      ) : video ? (
        <span className="pa-play" aria-label="播放视频">
          ▶
        </span>
      ) : !src ? (
        <span>读取中…</span>
      ) : (
        <img
          src={src}
          alt={asset.name}
          draggable={false}
          onError={() => setError('图片无法显示')}
        />
      )}
    </div>
  )
}
