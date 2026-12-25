import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../common/Toast'
import { IconClipboard, IconFolder, IconLink } from '../common/Icons'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { registerImagePreviewContextSurface } from '../../features/context-actions/image-preview-context-surface'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import { FilePreviewBar } from './FilePreviewBar'

export interface ImagePreviewViewProps {
  tabId: string
  workspaceKey: string | null
  filePath?: string
  fileName: string
  barTitle?: string
  src: string
  referrerPolicy?: React.HTMLAttributeReferrerPolicy
  copyImage?: () => Promise<void>
  copyPath?: () => Promise<void>
  reveal?: () => Promise<void>
  extraRightActions?: ReactNode
}

export function ImagePreviewView({
  tabId,
  workspaceKey,
  filePath,
  fileName,
  barTitle,
  src,
  referrerPolicy,
  copyImage,
  copyPath,
  reveal,
  extraRightActions,
}: ImagePreviewViewProps): React.ReactElement {
  const [zoom, setZoom] = useState(0)
  const [invalid, setInvalid] = useState(false)
  const executeCommand = useCommandStore((store) => store.executeCommand)
  const showToast = useToastStore((store) => store.show)
  const showContextMenu = useContextMenuStore((store) => store.show)

  useEffect(() => {
    setInvalid(false)
  }, [src])

  useEffect(() => {
    if (!copyImage) return
    return registerImagePreviewContextSurface(tabId, {
      copyImage,
      copyPath,
      reveal,
    })
  }, [tabId, copyImage, copyPath, reveal])

  const imageTarget = useCallback(
    () => ({
      kind: 'image-preview' as const,
      workspaceKey,
      tabId,
      filePath: filePath ?? fileName,
    }),
    [filePath, fileName, tabId, workspaceKey],
  )

  const imageAction = useCallback(
    async (
      action: 'copyImage' | 'copyPath' | 'reveal',
      source: 'toolbar' | 'shortcut' = 'toolbar',
    ): Promise<void> => {
      const result = await executeCommand('imagePreview.' + action, {
        source,
        target: imageTarget(),
      })
      if (!result.ok) showToast(result.message ?? '图片操作失败', 'error')
    },
    [executeCommand, imageTarget, showToast],
  )

  return (
    <div className="file-preview image">
      <FilePreviewBar
        title={barTitle ?? filePath ?? fileName}
        fileName={fileName}
        right={
          <>
            <button
              className="page-bar-button"
              title="缩小"
              onClick={() => setZoom(Math.max(25, (zoom || 100) - 25))}
            >
              −
            </button>
            <button className="page-bar-button" title="适应窗口" onClick={() => setZoom(0)}>
              {zoom ? zoom + '%' : '适应窗口'}
            </button>
            <button
              className="page-bar-button"
              title="放大"
              onClick={() => setZoom(Math.min(500, (zoom || 100) + 25))}
            >
              ＋
            </button>
            {copyImage && (
              <button
                type="button"
                className="page-bar-button collapsible"
                title="复制图片"
                aria-label="复制图片"
                onClick={() => void imageAction('copyImage')}
              >
                <IconClipboard size={13} />
                <span className="page-bar-label">复制图片</span>
              </button>
            )}
            {copyPath && (
              <button
                type="button"
                className="page-bar-button collapsible collapsible-early"
                title="复制路径"
                aria-label="复制路径"
                onClick={() => void imageAction('copyPath')}
              >
                <IconLink size={13} />
                <span className="page-bar-label">复制路径</span>
              </button>
            )}
            {reveal && (
              <button
                type="button"
                className="page-bar-button collapsible collapsible-early"
                title="在 Finder 中显示"
                aria-label="在 Finder 中显示"
                onClick={() => void imageAction('reveal')}
              >
                <IconFolder size={13} />
                <span className="page-bar-label">在 Finder 中显示</span>
              </button>
            )}
            {extraRightActions}
          </>
        }
      />
      <div
        className="file-preview-image-stage"
        tabIndex={0}
        aria-label={`图片预览：${fileName}`}
        onPointerDown={(event) => event.currentTarget.focus({ preventScroll: true })}
        onCopy={(event) => {
          if (!copyImage) return
          event.preventDefault()
          void imageAction('copyImage', 'shortcut')
        }}
        onContextMenu={(event) => {
          if (!copyImage) return
          event.preventDefault()
          event.currentTarget.focus({ preventScroll: true })
          showContextMenu({
            target: imageTarget(),
            x: event.clientX,
            y: event.clientY,
            focusReturn: event.currentTarget,
          })
        }}
        onKeyDown={(event) => {
          if (
            copyPath &&
            (event.metaKey || event.ctrlKey) &&
            event.altKey &&
            !event.shiftKey &&
            event.code === 'KeyC'
          ) {
            event.preventDefault()
            void imageAction('copyPath', 'shortcut')
            return
          }
          if (!copyImage || !isContextMenuKeyboardEvent(event.nativeEvent)) return
          event.preventDefault()
          showContextMenu(buildKeyboardContextMenuInput(imageTarget(), event.currentTarget))
        }}
      >
        {invalid ? (
          <span role="alert">图片损坏或当前解码器不支持此格式</span>
        ) : (
          <img
            onError={() => setInvalid(true)}
            referrerPolicy={referrerPolicy}
            style={
              zoom
                ? {
                    maxWidth: 'none',
                    maxHeight: 'none',
                    zoom: zoom / 100,
                    margin: 'auto',
                    flexShrink: 0,
                  }
                : undefined
            }
            src={src}
            alt={fileName}
          />
        )}
      </div>
    </div>
  )
}
