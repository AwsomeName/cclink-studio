import type { ProjectRef } from '@shared/workspace-ref'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openFileTreeNode } from '../../components/sidebar/FileTree'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { openRemoteFile } from '../cclink-remote/remote-file-navigation'
import { revealInFileTree } from './diary-files'
export async function openTarget(workspace: ProjectRef, target: string, fileOnly = false) {
  if (!fileOnly && /^https?:\/\//i.test(target)) {
    await openDefaultBrowserTab(workspace, { initialUrl: target })
    return
  }
  if (workspace.kind === 'remote') {
    if (!openRemoteFile(workspace, target, fileOnly ? { viewOnly: true } : undefined)) throw Error()
    return
  }
  const generation = useWorkspaceStore.getState().generation
  const { status } = await window.cclinkStudio.workspaceState.homeFile(workspace.path, {
    action: 'locate',
    relative: target,
  })
  const current = useWorkspaceStore.getState()
  if (
    current.generation !== generation ||
    workspaceRefKey(current.activeWorkspaceRef) !== workspaceRefKey(workspace)
  )
    return
  const path = workspace.path + '/' + target
  if (!fileOnly && status === 'directory') {
    useUIStore.getState().showPanel('files')
    await revealInFileTree(path)
    return
  }
  if (status !== 'file') throw Error()
  const name = target.split('/').at(-1)!
  await openFileTreeNode(
    { type: 'file', name, path, extension: /\.[^.]+$/.exec(name)?.[0].toLowerCase() },
    workspace.path,
    fileOnly,
  )
}
