import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  parseRasterDataUrl,
  safeHttpsImageUrl,
} from '../../features/agent-conversations/message-image-url'
import type { Tab } from '../../types'
import { copyBase64ImageToClipboard } from '../../utils/image-clipboard'
import { ImagePreviewView } from './ImagePreviewView'

type MessageImage = NonNullable<Tab['messageImage']>

interface MessageImageTabViewProps {
  messageImage: MessageImage
  title?: string
  tabId: string
  workspaceKey: string | null
}

type MessageImageLoadState =
  | { status: 'loading' }
  | { status: 'ready'; src: string }
  | { status: 'error'; message: string }

export function MessageImageTabView({
  messageImage,
  title,
  tabId,
  workspaceKey,
}: MessageImageTabViewProps): React.ReactElement {
  const { conversationId, assetId, dataUrl, sourceUrl, name } = messageImage
  const immediate =
    parseRasterDataUrl(dataUrl)?.dataUrl ?? safeHttpsImageUrl(sourceUrl) ?? null
  const [reloadGeneration, setReloadGeneration] = useState(0)
  const [state, setState] = useState<MessageImageLoadState>(() =>
    immediate
      ? { status: 'ready', src: immediate }
      : assetId
        ? { status: 'loading' }
        : { status: 'error', message: '图片不可用' },
  )

  useEffect(() => {
    if (immediate) {
      setState({ status: 'ready', src: immediate })
      return
    }
    if (!assetId) {
      setState({ status: 'error', message: '图片不可用' })
      return
    }
    let disposed = false
    setState({ status: 'loading' })
    void window.cclinkStudio.agent.readMessageImage(conversationId, assetId).then(
      (result) => {
        if (disposed) return
        const parsed = result.success ? parseRasterDataUrl(result.dataUrl) : null
        if (parsed) setState({ status: 'ready', src: parsed.dataUrl })
        else
          setState({
            status: 'error',
            message: result.success ? '图片格式不受支持' : (result.error ?? '图片不可用'),
          })
      },
      (error: unknown) => {
        if (!disposed) {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : '图片加载失败',
          })
        }
      },
    )
    return () => {
      disposed = true
    }
  }, [conversationId, assetId, immediate, reloadGeneration])

  const readySrc = state.status === 'ready' ? state.src : undefined
  const parsedRaster = useMemo(() => parseRasterDataUrl(readySrc), [readySrc])
  const copyImage = useCallback(
    () =>
      parsedRaster
        ? copyBase64ImageToClipboard(parsedRaster.base64, parsedRaster.mimeType)
        : Promise.resolve(),
    [parsedRaster],
  )

  if (state.status === 'loading') {
    return (
      <div className="file-preview">
        <div className="file-preview-empty">加载图片中...</div>
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="file-preview">
        <div className="file-preview-message">
          <div className="file-preview-message-title">无法预览图片</div>
          <div className="file-preview-message-detail">{state.message}</div>
          {assetId && (
            <button
              type="button"
              title="重新加载"
              aria-label="重新加载"
              onClick={() => setReloadGeneration((value) => value + 1)}
            >
              重新加载
            </button>
          )}
        </div>
      </div>
    )
  }

  const displayName = title?.trim() || name
  return (
    <ImagePreviewView
      tabId={tabId}
      workspaceKey={workspaceKey}
      fileName={displayName}
      barTitle={displayName}
      src={state.src}
      referrerPolicy="no-referrer"
      copyImage={parsedRaster ? copyImage : undefined}
    />
  )
}
