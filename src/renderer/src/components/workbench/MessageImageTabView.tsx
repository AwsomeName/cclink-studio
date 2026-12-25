import { useCallback, useEffect, useState } from 'react'
import {
  parseRasterDataUrl,
  safeHttpsImageUrl,
} from '../../features/agent-conversations/message-image-preview'
import type { Tab } from '../../types'
import { copyBase64ImageToClipboard } from '../../utils/image-clipboard'
import { ImagePreviewView } from './ImagePreviewView'

type MessageImage = NonNullable<Tab['messageImage']>

interface MessageImageTabViewProps {
  messageImage: MessageImage
  tabId: string
  workspaceKey: string | null
}

type MessageImageLoadState =
  | { status: 'loading' }
  | { status: 'ready'; src: string }
  | { status: 'error'; message: string }

function immediateSource(messageImage: MessageImage): string | null {
  return (
    parseRasterDataUrl(messageImage.dataUrl)?.dataUrl ??
    safeHttpsImageUrl(messageImage.sourceUrl) ??
    null
  )
}

export function MessageImageTabView({
  messageImage,
  tabId,
  workspaceKey,
}: MessageImageTabViewProps): React.ReactElement {
  const initial = immediateSource(messageImage)
  const [reloadGeneration, setReloadGeneration] = useState(0)
  const [state, setState] = useState<MessageImageLoadState>(() =>
    initial
      ? { status: 'ready', src: initial }
      : messageImage.assetId
        ? { status: 'loading' }
        : { status: 'error', message: '图片不可用' },
  )

  useEffect(() => {
    const immediate = immediateSource(messageImage)
    if (immediate) {
      setState({ status: 'ready', src: immediate })
      return
    }
    if (!messageImage.assetId) {
      setState({ status: 'error', message: '图片不可用' })
      return
    }
    let disposed = false
    setState({ status: 'loading' })
    void window.cclinkStudio.agent
      .readMessageImage(messageImage.conversationId, messageImage.assetId)
      .then(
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
  }, [messageImage, reloadGeneration])

  const parsedRaster = state.status === 'ready' ? parseRasterDataUrl(state.src) : null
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
          {messageImage.assetId && (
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

  return (
    <ImagePreviewView
      tabId={tabId}
      workspaceKey={workspaceKey}
      fileName={messageImage.name}
      barTitle={messageImage.name}
      src={state.src}
      referrerPolicy="no-referrer"
      copyImage={parsedRaster ? copyImage : undefined}
    />
  )
}
