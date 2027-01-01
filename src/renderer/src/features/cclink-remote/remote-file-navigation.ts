import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { currentTabWorkspace, useTabStore } from '../../stores/tab-store'

import { resolveRemoteWorkspaceFilePath, sameRemoteWorkspace } from '@shared/remote-file-path'
export { resolveRemoteWorkspaceFilePath } from '@shared/remote-file-path'

export function openRemoteFile(
  workspaceRef: RemoteWorkspaceRef,
  candidate: string,
  line?: number | { viewOnly: true },
  icon = '📄',
): boolean {
  const filePath = resolveRemoteWorkspaceFilePath(workspaceRef, candidate)
  const current = currentTabWorkspace()
  if (!filePath || current.kind !== 'remote' || !sameRemoteWorkspace(current, workspaceRef))
    return false

  useTabStore.getState().openTab({
    type: 'remote-file',
    title: filePath.split(/[\\/]/u).filter(Boolean).at(-1) || '文件',
    icon,
    filePath,
    workspaceRef,
    remoteFile: {
      ...(typeof line === 'object' ? { viewOnly: true } : line ? { line } : {}),
      serverId: workspaceRef.endpointId,
      workspaceId: workspaceRef.workspaceId,
      workspacePath: workspaceRef.path,
      path: filePath,
    },
  })
  return true
}

export const REMOTE_TREE_REFRESH = 'remote-refresh-tree'
export function refreshRemoteTree(ref: RemoteWorkspaceRef) {
  window.dispatchEvent(new CustomEvent(REMOTE_TREE_REFRESH, { detail: ref }))
}
