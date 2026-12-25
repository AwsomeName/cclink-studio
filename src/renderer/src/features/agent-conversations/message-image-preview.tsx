import { useEffect, useState } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import type { AgentMountedResource } from '../../types'

export function parseRasterDataUrl(
  value: string | undefined,
): { dataUrl: string; mimeType: string; base64: string } | null {
  const match = value?.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/)
  return match ? { dataUrl: match[0], mimeType: match[1], base64: match[2] } : null
}

export function safeHttpsImageUrl(value: string | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

function immediateImageSource(resource: AgentMountedResource): string | null {
  return (
    parseRasterDataUrl(resource.previewDataUrl)?.dataUrl ??
    safeHttpsImageUrl(resource.ref.sourceUrl)
  )
}

export function MessageImagePreview({
  resource,
  conversationId,
}: {
  resource: AgentMountedResource
  conversationId: string
}): React.ReactElement {
  const immediateSource = immediateImageSource(resource)
  const assetId = resource.ref.imageAssetId
  const key = `${conversationId}:${assetId ?? resource.id}`
  const [loaded, setLoaded] = useState<{ key: string; source: string | null } | null>(null)
  const [failedSource, setFailedSource] = useState<string | null>(null)

  const source = immediateSource ?? (loaded?.key === key ? loaded.source : null)

  // A failed read is retried when the message is projected again (a new resource object):
  // a transient cache may have been refilled under the same content-hashed asset id.
  useEffect(() => {
    if (source || !assetId) return
    let disposed = false
    void window.cclinkStudio.agent.readMessageImage(conversationId, assetId).then(
      (result) => {
        if (!disposed) {
          setLoaded({
            key,
            source: result.success ? (parseRasterDataUrl(result.dataUrl)?.dataUrl ?? null) : null,
          })
        }
      },
      () => {
        if (!disposed) setLoaded({ key, source: null })
      },
    )
    return () => {
      disposed = true
    }
  }, [assetId, conversationId, source, key, resource])

  if (source && failedSource !== source) {
    const openInTab = (): void => {
      const ui = useUIStore.getState()
      if (ui.agentPanelMode === 'center') {
        ui.setAgentPanelMode('right', 'user')
      }
      const raster = parseRasterDataUrl(source)
      const sourceUrl = safeHttpsImageUrl(resource.ref.sourceUrl)
      useTabStore.getState().openTab({
        type: 'file-preview',
        title: resource.label,
        icon: '🖼️',
        messageImage: {
          conversationId,
          imageKey: key,
          ...(assetId ? { assetId } : {}),
          ...(sourceUrl ? { sourceUrl } : {}),
          ...(raster ? { dataUrl: raster.dataUrl } : {}),
          name: resource.label,
        },
      })
    }
    return (
      <button
        className="message-image-open"
        type="button"
        aria-label={`预览消息图片 ${resource.label}`}
        onClick={openInTab}
      >
        <img
          className="message-image-preview"
          src={source}
          alt={resource.label}
          title={`点击在标签页查看大图 · ${resource.label}`}
          loading="lazy"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setFailedSource(source)}
        />
      </button>
    )
  }
  const loading = assetId && !immediateSource && loaded?.key !== key
  return (
    <span className="message-image-unavailable" role="status">
      {loading ? '正在加载图片' : '图片不可用'}：{resource.label}
    </span>
  )
}
