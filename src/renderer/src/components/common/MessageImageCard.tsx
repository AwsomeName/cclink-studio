import { useEffect, useState } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useBrowserDownloadStore } from '../../stores/browser-download-store'
import { useCommandStore } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { normalizeHttpUrl } from '../../features/browser/browser-link-navigation'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import {
  messageImageFile,
  messageImageRecord,
  type MessageImageTarget,
  type MessageImageAction,
} from '../../features/context-actions/domains/message-image-context-actions'
import { formatImageSize } from '../../features/markdown/markdown-image-budget'
import { useToastStore } from './Toast'

const outsideWorkspace =
  '图片不在当前工作空间内，Studio 不能读取；请让 Agent 把图片保存到工作空间里'

export function MessageImageCard({
  src,
  title,
  workspaceKey,
  onOpenFilePath,
}: {
  src: string
  title: string
  workspaceKey?: string | null
  onOpenFilePath?: (path: string) => void
}): React.ReactElement {
  const displayTitle = title || '未命名图片'
  const active = useWorkspaceStore((s) => workspaceRefKey(s.activeWorkspaceRef))
  const target: MessageImageTarget = {
    kind: 'message-image',
    workspaceKey: workspaceKey === undefined ? active : workspaceKey,
    src,
    title,
  }
  const record = useBrowserDownloadStore((s) => messageImageRecord(target, s.downloads))
  const saved = record && !record.fileMissing
  const url = normalizeHttpUrl(src)
  const file = saved || url ? undefined : messageImageFile(target)
  const localPath = file?.kind === 'local' ? file.path : undefined
  const local = useLocalImage(localPath)
  const openable = file?.kind === 'remote' ? !!onOpenFilePath : !!localPath && !local.error
  const [preview, setPreview] = useState<{ id: string; data: string }>()
  const showMenu = useContextMenuStore((s) => s.show)
  const execute = async (
    action: MessageImageAction,
    source: 'toolbar' | 'shortcut' = 'toolbar',
  ) => {
    const result = await useCommandStore
      .getState()
      .executeCommand('messageImage.' + action, { target, source })
    if (!result.ok) useToastStore.getState().show(result.message ?? '图片操作失败', 'error')
  }
  const previewImage = async () => {
    if (!saved) return
    if (preview?.id === record.id) {
      setPreview(undefined)
      return
    }
    try {
      const image = await window.cclinkStudio.browser.readImageForClipboard(record.id)
      setPreview({ id: record.id, data: 'data:' + image.mimeType + ';base64,' + image.base64 })
    } catch (error) {
      useToastStore
        .getState()
        .show(error instanceof Error ? error.message : '图片预览失败', 'error')
    }
  }
  const openImage = () => {
    if (!openable || !file || file.kind === 'outside') return
    if (onOpenFilePath) return onOpenFilePath(file.path)
    if (!localPath) return
    useTabStore.getState().openTab({
      type: 'file-preview',
      title: localPath.split('/').pop() || displayTitle,
      icon: '🖼️',
      filePath: localPath,
    })
  }
  function imageStatus() {
    if (record?.fileMissing) return '文件已移动或删除'
    if (saved) return '已保存'
    if (url) return '未保存 · 在线链接'
    if (file?.kind === 'remote') return openable ? '远程图片' : '当前会话无法打开远程图片'
    if (file?.kind === 'outside') return outsideWorkspace
    if (localPath) return local.error ?? '本地图片'
    return '未找到已登记的本地图片'
  }
  return (
    <span
      className="message-image-card"
      tabIndex={0}
      role="group"
      aria-label={'图片：' + displayTitle}
      data-openable={openable ? 'true' : undefined}
      title={openable ? '在标签页中打开' : undefined}
      onClick={(e) => {
        e.stopPropagation()
        if ((e.target as Element).closest('button') || window.getSelection()?.toString()) return
        e.currentTarget.focus()
        openImage()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.focus()
        showMenu({ target, x: e.clientX, y: e.clientY, focusReturn: e.currentTarget })
      }}
      onKeyDown={(e) => {
        if (isContextMenuKeyboardEvent(e.nativeEvent)) {
          e.preventDefault()
          e.stopPropagation()
          showMenu(buildKeyboardContextMenuInput(target, e.currentTarget))
          return
        }
        if (openable && e.key === 'Enter' && e.target === e.currentTarget) {
          e.preventDefault()
          openImage()
          return
        }
        if (
          (!e.metaKey && !e.ctrlKey) ||
          e.shiftKey ||
          e.code !== 'KeyC' ||
          window.getSelection()?.toString()
        )
          return
        e.preventDefault()
        e.stopPropagation()
        void execute(e.altKey ? (saved || !url ? 'copyPath' : 'copyUrl') : 'copy', 'shortcut')
      }}
      onCopy={(e) => {
        if (!window.getSelection()?.toString()) {
          e.preventDefault()
          e.stopPropagation()
          void execute('copy', 'shortcut')
        }
      }}
    >
      <span className="message-image-summary">
        <span className="message-image-thumb" aria-hidden="true">
          {record?.fileMissing ? '⚠' : '🖼'}
        </span>
        <span className="message-image-details">
          <strong>{displayTitle}</strong>
          <span
            className="message-image-status"
            data-state={
              record?.fileMissing || local.error || file?.kind === 'outside'
                ? 'missing'
                : saved || localPath
                  ? 'saved'
                  : 'online'
            }
          >
            {imageStatus()}
          </span>
          <span className="message-image-location" title={record?.savedPath ?? localPath}>
            {saved ? record.savedPath : url ? new URL(url).hostname : (localPath ?? src)}
            {saved && record.receivedBytes ? ' · ' + formatImageSize(record.receivedBytes) : ''}
          </span>
        </span>
      </span>
      {saved && preview?.id === record.id && <img src={preview.data} alt={displayTitle} />}
      {local.data && <img className="message-image-local" src={local.data} alt={displayTitle} />}
      <span className="message-image-buttons">
        {openable && (
          <button type="button" onClick={openImage}>
            在标签页打开
          </button>
        )}
        {!saved && url && (
          <button className="message-image-save" type="button" onClick={() => void execute('save')}>
            {record?.fileMissing ? '重新保存' : '保存图片'}
          </button>
        )}
        {url && (
          <button type="button" onClick={() => void execute('open')}>
            在浏览器打开
          </button>
        )}
        {!saved && url && (
          <button type="button" onClick={() => void execute('copyUrl')}>
            复制地址
          </button>
        )}
        {saved && (
          <>
            <button type="button" onClick={() => void execute('copy')}>
              复制图片
            </button>
            <button type="button" onClick={() => void execute('copyPath')}>
              复制路径
            </button>
            <button type="button" onClick={() => void execute('reveal')}>
              在 Finder 中显示
            </button>
            {!record.savedPath?.toLowerCase().endsWith('.svg') && (
              <button type="button" onClick={() => void previewImage()}>
                {preview?.id === record.id ? '收起预览' : '预览'}
              </button>
            )}
          </>
        )}
      </span>
    </span>
  )
}

/** Reads a workspace image for inline display through the main process's file boundary. */
function useLocalImage(path: string | undefined): { data?: string; error?: string } {
  const [state, setState] = useState<{ path?: string; data?: string; error?: string }>({})
  useEffect(() => {
    if (!path) return
    let cancelled = false
    window.cclinkStudio.fs
      .renderFile(path)
      .then((result) => {
        if (cancelled) return
        setState(
          result.kind === 'image'
            ? { path, data: 'data:' + result.mimeType + ';base64,' + result.content }
            : { path, error: '本地图片无法预览：不是可识别的图片格式' },
        )
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ path, error: localImageError(error) })
      })
    return () => {
      cancelled = true
    }
  }, [path])
  return state.path === path ? state : {}
}

/** Main-process read failures arrive as raw IPC text; say what the person can do about them. */
export function localImageError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/OUTSIDE_WORKSPACE|NOT_AUTHORIZED|EACCES|EPERM/.test(message)) return outsideWorkspace
  if (/ENOENT|not found|不存在/i.test(message)) return '图片文件不存在，可能已被移动或删除'
  const detail = message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
  return '本地图片读取失败：' + detail
}
