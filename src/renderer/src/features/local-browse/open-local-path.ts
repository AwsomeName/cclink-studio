import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { belongsToWorkspace } from '../../stores/tab-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { isWorkspaceFile } from '@shared/tab-workspace'
import { fileTabDraft } from '../../components/sidebar/FileTree'
import { folderTitle, useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'

/**
 * ADR 0082: open local files and folders from anywhere on the disk. Files go through the same
 * Tab drafts as the file tree; only a file outside the active project is marked `localExternal`.
 */

function activeLocalRoot(): string | null {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  return ref.kind === 'local' ? ref.path : null
}

function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) || path
}

function extensionOf(name: string): string | undefined {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : undefined
}

export async function openLocalFile(requested: string): Promise<void> {
  const target = captureActiveWorkspaceTarget()
  let path: string
  try {
    path = await window.cclinkStudio.fs.resolveLocalFile(requested)
  } catch (error) {
    useToastStore.getState().show(error instanceof Error ? error.message : String(error), 'error')
    return
  }
  if (!isWorkspaceTargetCurrent(target)) return
  const name = fileName(path)
  const root = activeLocalRoot()
  const inside = Boolean(root && isWorkspaceFile(path, root))
  const draft = fileTabDraft(
    { name, path, type: 'file', extension: extensionOf(name) },
    inside ? root : null,
  )
  const key = workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
  const existing = useTabStore
    .getState()
    .tabs.find(
      (tab) =>
        belongsToWorkspace(tab, key) &&
        tab.type === draft.type &&
        tab.filePath?.normalize('NFC') === path.normalize('NFC'),
    )
  if (existing) return activateOrFocusTab(existing.id)
  useTabStore.getState().openTab({
    ...draft,
    ...(inside && root ? { workspaceRef: { kind: 'local', path: root } } : { localExternal: true }),
  })
}

export function openFolderBrowser(path: string): void {
  useTabStore.getState().openTab({
    type: 'folder-browser',
    title: folderTitle(path),
    icon: '📁',
    folderBrowser: { path },
  })
}

/** 「＋」→ 打开文件…：系统选择器选一个或多个本机文件。 */
export async function pickAndOpenLocalFiles(): Promise<void> {
  const result = await window.cclinkStudio.dialog.showOpenDialog({
    title: '打开文件',
    multiSelections: true,
  })
  if (result.canceled) return
  const target = captureActiveWorkspaceTarget()
  for (const path of result.filePaths) {
    if (!isWorkspaceTargetCurrent(target)) break
    await openLocalFile(path)
  }
}

/** 「＋」→ 打开文件夹…：系统选择器只定起点，之后整盘可浏览。 */
export async function pickAndBrowseLocalFolder(): Promise<void> {
  const result = await window.cclinkStudio.dialog.showOpenDialog({
    title: '打开文件夹',
    selectDirectory: true,
  })
  const path = result.canceled ? undefined : result.filePaths[0]
  if (path) openFolderBrowser(path)
}
