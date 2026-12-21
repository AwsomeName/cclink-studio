import { fileFormat } from '@shared/file-types'
import type { LocalFileInfo } from '@shared/local-open'
import type { Tab } from '../../types'
import { fileTabDraft } from '../../components/sidebar/FileTree'
import { belongsToWorkspace } from '../../stores/tab-store'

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

export function findLocalTab(tabs: Tab[], key: string | null, path: string, type: Tab['type']) {
  const matches = tabs.filter(
    (tab) =>
      !tab.remoteFile &&
      tab.type !== 'remote-file' &&
      tab.filePath?.normalize('NFC') === path.normalize('NFC') &&
      belongsToWorkspace(tab, key),
  )
  return matches.find((tab) => tab.type === type) ?? matches[0]
}
