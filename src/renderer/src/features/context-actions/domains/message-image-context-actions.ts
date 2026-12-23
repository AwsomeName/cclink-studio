import type { BrowserDownloadRecord } from '@shared/ipc/browser'
import { fileFormat } from '@shared/file-types'
import { decodeFileLinkPath } from '@shared/remote-file-path'
import { isWorkspaceFile } from '@shared/tab-workspace'
import {
  useBrowserDownloadStore,
  type BrowserDownloadsById,
} from '../../../stores/browser-download-store'
import type { Command } from '../../../stores/command-store'
import {
  copyBase64ImageToClipboard,
  copyLocalImageToClipboard,
} from '../../../utils/image-clipboard'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { useToastStore } from '../../../components/common/Toast'
import { normalizeHttpUrl, openHttpUrlInNewBrowserTab } from '../../browser/browser-link-navigation'
import { copySavedDownloadPath } from '../../browser/image-download-notifications'
import type { ContextTarget } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'

export type MessageImageTarget = Extract<ContextTarget, { kind: 'message-image' }>
const labels = {
  save: '保存图片',
  saveAs: '图片另存为…',
  open: '在浏览器打开',
  copy: '复制图片',
  copyPath: '复制路径',
  copyUrl: '复制图片地址',
  reveal: '在 Finder 中显示',
} as const
export type MessageImageAction = keyof typeof labels

function localSourcePath(src: string, workspaceKey: string | null): string | undefined {
  if (/^[a-z][a-z\d+.-]*:/i.test(src) || !workspaceKey?.startsWith('/') || !src) return
  try {
    return decodeURI(new URL(src, 'file://' + workspaceKey.replace(/\/$/, '') + '/').pathname)
  } catch {
    return
  }
}

// Only explicit workbench browsing may use machine-wide file access. A remote
// image stays a link until the conversation opener checks the owning workspace.
export function messageImageFile(target: MessageImageTarget) {
  const src = target.src.trim()
  if (!src || /^[\\/]{2}/.test(src) || /[\0\r\n]/.test(src)) return
  if (target.workspaceKey?.includes('://')) {
    const path = decodeFileLinkPath(src)
    if (!path || /^[\\/]{2}/.test(path) || fileFormat(path) !== 'image') return
    if (/^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return
    return { kind: 'remote', path } as const
  }
  let path: string | undefined
  try {
    if (/^file:/i.test(src)) path = decodeURI(new URL(src).pathname)
    else if (src.startsWith('/')) path = decodeURI(new URL(src, 'file:///').pathname)
    else path = localSourcePath(src, target.workspaceKey)
  } catch {
    return
  }
  if (!path || fileFormat(path) !== 'image') return
  if (target.workspaceKey && !isWorkspaceFile(path, target.workspaceKey))
    return { kind: 'outside' } as const
  return { kind: 'local', path } as const
}

export function messageImageLocalPath(target: MessageImageTarget): string | undefined {
  const file = messageImageFile(target)
  return file?.kind === 'local' ? file.path : undefined
}

export function messageImageRecord(
  target: MessageImageTarget,
  downloads: BrowserDownloadsById,
): BrowserDownloadRecord | undefined {
  const url = normalizeHttpUrl(target.src)
  const local = url ? undefined : localSourcePath(target.src, target.workspaceKey)
  let found: BrowserDownloadRecord | undefined
  for (const record of Object.values(downloads)) {
    if (
      !record ||
      record.workspaceKey !== target.workspaceKey ||
      record.status !== 'completed' ||
      record.retention !== 'kept' ||
      !record.savedPath ||
      (record.sourceUrl !== url && record.savedPath !== local)
    )
      continue
    if (
      !found ||
      (found.fileMissing && !record.fileMissing) ||
      (Boolean(found.fileMissing) === Boolean(record.fileMissing) &&
        record.createdAt >= found.createdAt)
    )
      found = record
  }
  return found
}

function availability(action: MessageImageAction, target: MessageImageTarget) {
  const url = normalizeHttpUrl(target.src)
  if (action === 'save' || action === 'saveAs' || action === 'open' || action === 'copyUrl')
    return url ? true : { enabled: false, reason: '缺少在线图片地址' }
  const saved = messageImageRecord(target, useBrowserDownloadStore.getState().downloads)
  if (saved && !saved.fileMissing) return true
  if (action === 'copy' && (url || messageImageLocalPath(target))) return true
  return { enabled: false, reason: '请先保存图片' }
}

async function run(action: MessageImageAction, target: MessageImageTarget): Promise<void> {
  const api = window.cclinkStudio.browser
  const url = normalizeHttpUrl(target.src)
  const saved = messageImageRecord(target, useBrowserDownloadStore.getState().downloads)
  const show = useToastStore.getState().show
  if (action === 'save' || action === 'saveAs') {
    if (!url) throw new Error('缺少在线图片地址')
    const result = await api.saveImage({
      sourceUrl: url,
      suggestedTitle:
        target.title
          .replace(/[\0\r\n]/g, ' ')
          .trim()
          .slice(0, 512) || undefined,
      destination: action === 'save' ? 'downloads' : 'save-as',
      workspaceKey: target.workspaceKey,
    })
    if (!result.success && result.errorCode === 'invalid_source')
      throw new Error(result.errorMessage)
    return
  }
  if (action === 'open' && url) {
    await openHttpUrlInNewBrowserTab({ url, title: target.title })
    return
  }
  if (url && action === 'copyUrl') {
    await copyTextToClipboard(url)
    show('已复制图片地址', 'info')
    return
  }
  if (action === 'copy' && (!saved || saved.fileMissing)) {
    const path = messageImageLocalPath(target)
    if (path) await copyLocalImageToClipboard(path)
    else if (
      !url ||
      !(await api.copyOpenImage({ sourceUrl: url, workspaceKey: target.workspaceKey }))
    )
      throw new Error('消息中只有图片链接，请先打开或保存图片')
    show('已复制图片', 'success')
    return
  }
  if (!saved || saved.fileMissing) throw new Error('请先保存图片')
  if (action === 'reveal') return api.revealDownload(saved.id)
  if (action === 'copyPath') return copySavedDownloadPath(saved.id)
  if (action === 'copy') {
    const image = await api.readImageForClipboard(saved.id)
    await copyBase64ImageToClipboard(image.base64, image.mimeType)
    show('已复制图片（按 ⌥⌘C 复制路径）', 'success')
  }
}

const actions = Object.keys(labels) as MessageImageAction[]
export const messageImageCommands: Command[] = actions.map((action) => ({
  id: 'messageImage.' + action,
  label: labels[action],
  contextOnly: true,
  category: '图片',
  visible: (context) => context?.target?.kind === 'message-image',
  enabled: (context) =>
    context?.target?.kind === 'message-image' && availability(action, context.target),
  action: async (context) => {
    if (context?.target?.kind !== 'message-image') throw new Error('图片目标已变化')
    await run(action, context.target)
  },
}))
export const messageImageContributions: MenuContribution[] = actions.map((action, order) => ({
  id: 'message-image.' + action,
  commandId: 'messageImage.' + action,
  targetKinds: ['message-image'],
  group: '30-image',
  order,
}))
