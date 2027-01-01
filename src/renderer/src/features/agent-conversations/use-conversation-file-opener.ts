import { useCallback } from 'react'
import { sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'
import { resolveRemoteWorkspaceFilePath as resolveWorkspacePath } from '@shared/remote-file-path'
import { useToastStore } from '../../components/common/Toast'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { revealTabFromConversation } from '../../utils/activate-or-focus-tab'
import { openRemoteFile } from '../cclink-remote/remote-file-navigation'
import { locateProductPath } from '../app-development/product-locate'
import { openLocalFile } from '../local-browse/open-local-path'

/** Resolve against the message owner, never a path inferred from the currently focused Tab. */
export function useConversationFileOpener(ref?: WorkspaceRef | null) {
  const open = useCallback(
    async (candidate: string) => {
      const { activeWorkspaceRef, remoteStatus, committing } = useWorkspaceStore.getState()
      const notify = useToastStore.getState().show
      if (
        !ref ||
        ref.kind === 'global' ||
        committing ||
        !sameWorkspaceIdentity(activeWorkspaceRef, ref)
      ) {
        notify('请切回会话所属工作空间再打开文档', 'info')
        return
      }
      if (ref.kind === 'remote') {
        if (
          remoteStatus === null ||
          (remoteStatus &&
            (remoteStatus.state !== 'online' || !remoteStatus.capabilities.file?.read))
        )
          return notify('远程设备离线或不支持读取文件', 'error')
        if (!openRemoteFile(ref, candidate))
          return notify('文件路径不在当前远程工作空间内', 'error')
        revealTabFromConversation()
      } else {
        const path = resolveWorkspacePath(ref, candidate)
        if (!path) return notify('文件路径不在当前工作空间内', 'error')
        // In App 开发 a product file named by the Agent leads back to its object.
        if (locateProductPath(path)) return
        await openLocalFile(path, { workspaceOnly: 'include-linked-directories' })
      }
    },
    [ref],
  )
  return ref && ref.kind !== 'global' ? open : undefined
}
