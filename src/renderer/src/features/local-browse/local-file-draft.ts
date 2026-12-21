import { isWorkTaskPath } from '@shared/work-task/work-task-file'
import { isLongtermPath } from '@shared/work-task/longterm-task-file'
import { workTaskTitleFromPath } from '../work-task/work-task-actions'
import { getFileIcon } from '../../components/sidebar/file-tree-icons'
import { getTabTypeForFile } from '../../utils/model-files'
import { fileExtension, fileFormat } from '@shared/file-types'
import { buildHtmlBrowserTabDraft } from '../../utils/html-files'
import type { LocalFileInfo } from '@shared/local-open'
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

export function localFileDraft(info: LocalFileInfo, root: string | null) {
  const { path, size } = info
  const name = path.split(/[\\/]/).at(-1) || path
  const draft = fileTabDraft({ name, path, type: 'file' }, root)
  const reason =
    !root && fileFormat(path) === 'gerber' ? '将所在文件夹作为项目打开以浏览多图层。' : info.reason
  return reason
    ? {
        ...draft,
        type: 'file-preview' as const,
        localPreviewReason: reason + ' · ' + size.toLocaleString() + ' 字节',
      }
    : draft
}

export function findLocalTab(tabs: Tab[], key: string | null, path: string, type?: Tab['type']) {
  const matches = tabs.filter(
    (tab) =>
      !tab.remoteFile &&
      tab.type !== 'remote-file' &&
      tab.filePath?.normalize('NFC') === path.normalize('NFC') &&
      belongsToWorkspace(tab, key),
  )
  const preferred = type ?? (fileFormat(path) === 'html' ? 'browser' : undefined)
  return matches.find((tab) => tab.type === preferred) ?? matches[0]
}
