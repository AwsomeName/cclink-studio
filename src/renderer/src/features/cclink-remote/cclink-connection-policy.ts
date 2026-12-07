import type { RemoteWorkspaceRef, WorkspaceRef } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'

/**
 * 当前 CCLink 远程工作区，或项目条中仍有打开的 CCLink 远程项目，都是恢复 CCLink 实时连接的有效理由。
 * 仅有历史登录状态不是理由。
 */
export function shouldAutoConnectCclink(
  activeWorkspaceRef: WorkspaceRef,
  openRemoteWorkspaceRefs: RemoteWorkspaceRef[],
): boolean {
  // ADR 0045: CodexHost workspaces never justify a CCLink realtime connection.
  return (
    (activeWorkspaceRef.kind === 'remote' && activeWorkspaceRef.transport === 'cclink') ||
    openRemoteWorkspaceRefs.some((ref) => ref.transport === 'cclink')
  )
}

export async function restoreCclinkConnectionForOpenProjects(): Promise<boolean> {
  if (
    !shouldAutoConnectCclink(
      useWorkspaceStore.getState().activeWorkspaceRef,
      useOpenProjectsStore.getState().openRemoteWorkspaceRefs,
    )
  ) {
    return false
  }
  return useCclinkStore.getState().connectRealtime()
}
