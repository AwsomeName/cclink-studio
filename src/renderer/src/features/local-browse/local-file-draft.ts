import { isWorkTaskPath } from '@shared/work-task/work-task-file'
import { isLongtermPath } from '@shared/work-task/longterm-task-file'
import { workTaskTitleFromPath } from '../work-task/work-task-actions'
import { getFileIcon } from '../../components/sidebar/file-tree-icons'
import { getTabTypeForFile } from '../../utils/model-files'
import { fileExtension, fileFormat } from '@shared/file-types'
import { buildHtmlBrowserTabDraft, buildHtmlTextTabDraft } from '../../utils/html-files'
import { localFallback, type LocalFileInfo } from '@shared/local-open'
import type { Tab } from '../../types'
import type { FileTreeNode } from '../../stores/fs-store'
import { belongsToWorkspace } from '../../stores/tab-store'

export function fileTabDraft(node: FileTreeNode, workspacePath: string | null): Omit<Tab, 'id'> {
  const extension = node.extension || fileExtension(node.name)
  const format = fileFormat(extension)
  if (workspacePath && format === 'gerber') {
    return {
      type: 'hardware-gerber',
      title: node.name,
      icon: getFileIcon(node),
      filePath: node.path,
      hardwareGerber: { workspacePath, packagePath: node.path, entry: node.name },
    }
  }
  if (format === 'html') return buildHtmlBrowserTabDraft(node.path, node.name)
  if (workspacePath && (isWorkTaskPath(node.name) || isLongtermPath(node.name))) {
    return {
      type: 'work-task',
      title: workTaskTitleFromPath(node.path),
      icon: '◎',
      filePath: node.path,
    }
  }
  return {
    type: getTabTypeForFile(extension),
    title: node.name,
    icon: getFileIcon(node),
    filePath: node.path,
  }
}

export function localFileDraft(
  info: LocalFileInfo,
  root: string | null,
  originalType?: Tab['type'],
) {
  const { path } = info
  const name = path.split(/[\\/]/).at(-1) || path
  const draft =
    originalType === 'editor' && fileFormat(path) === 'html'
      ? buildHtmlTextTabDraft(path, name)
      : fileTabDraft({ name, path, type: 'file' }, root)
  const reason = localFallback(info, !root)
  return reason
    ? {
        ...draft,
        type: 'file-preview' as const,
        localPreviewReason: reason,
      }
    : draft
}

export function findLocalTab(
  tabs: Tab[],
  key: string | null,
  path: string,
  type?: Tab['type'],
  options?: { retryTabId?: string; requiredType?: Tab['type'] },
) {
  const matches = tabs.filter(
    (tab) =>
      !tab.remoteFile &&
      tab.type !== 'remote-file' &&
      tab.filePath?.normalize('NFC') === path.normalize('NFC') &&
      belongsToWorkspace(tab, key),
  )
  if (options?.retryTabId) return matches.find((tab) => tab.id === options.retryTabId)
  if (options?.requiredType)
    return matches.find((tab) => (tab.localOriginalType ?? tab.type) === options.requiredType)
  const preferred = type ?? (fileFormat(path) === 'html' ? 'browser' : undefined)
  return matches.find((tab) => (tab.localOriginalType ?? tab.type) === preferred) ?? matches[0]
}
