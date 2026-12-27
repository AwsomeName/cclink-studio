import { useTabStore } from '../../stores/tab-store'
import { refreshRemoteTree } from '../cclink-remote/remote-file-navigation'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../../components/common/Toast'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFsStore } from '../../stores/fs-store'
import { useUIStore } from '../../stores/ui-store'

// A tree projection alone never establishes a local workspace.
// Neither remote provider currently declares repository operations.
export function activeLocalRoot(ref: WorkspaceRef, treeRoot: string | null) {
  return ref.kind === 'local' && ref.path === treeRoot ? ref.path : null
}

export function useActiveLocalRoot() {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const root = useFsStore((s) => s.workspacePath)
  return activeLocalRoot(ref, root)
}

export function currentLocalRoot() {
  return activeLocalRoot(
    useWorkspaceStore.getState().activeWorkspaceRef,
    useFsStore.getState().workspacePath,
  )
}

export function showProjectFiles() {
  useUIStore.getState().showPanel('files')
  // RemoteFileTree reads its own root on mount.
  if (currentLocalRoot()) void useFsStore.getState().refreshWorkspace()
}

export async function refreshProjectTree(ref: WorkspaceRef) {
  if (ref.kind === 'remote') {
    refreshRemoteTree(ref)
    return
  }
  if (ref.kind !== 'local' || useFsStore.getState().workspacePath !== ref.path) return
  await useFsStore.getState().refreshWorkspace()
}

export async function runProjectCommand(id: 'terminal.newTab' | 'agent.showConversations') {
  const generation = useWorkspaceStore.getState().generation
  const result = await useCommandStore.getState().executeCommand(id, { source: 'toolbar' })
  if (!result.ok && useWorkspaceStore.getState().generation === generation)
    useToastStore.getState().show(result.message || '当前项目不支持此操作', 'error')
}

export function terminalReason({
  activeWorkspaceRef: ref,
  remoteStatus: status,
}: ReturnType<typeof useWorkspaceStore.getState>) {
  if (ref.kind !== 'remote') return undefined
  if (status === undefined) return '正在检查设备能力'
  if (!status) return '无法确认当前设备能力，刷新项目后重试'
  if (status.state !== 'online') return '远程设备未在线，刷新项目后重试'
  if (status.compatibility === 'upgrade-required') return '设备版本不兼容，请升级后重试'
  if (!status.capabilities.shell?.pty)
    return status.capabilities.shell?.unavailableReason || '当前连接未提供远程终端（PTY）'
  return undefined
}

export function useTerminalReason() {
  return useWorkspaceStore(terminalReason)
}

export async function ensureTerminalAvailable() {
  const { activeWorkspaceRef: ref, generation, refreshRemoteStatus } = useWorkspaceStore.getState()
  if (ref.kind !== 'remote') return ref
  const id = useTabStore.getState().activeTabId
  await refreshRemoteStatus()
  const current = useWorkspaceStore.getState()
  if (
    current.generation !== generation ||
    ref !== current.activeWorkspaceRef ||
    useTabStore.getState().activeTabId !== id
  )
    throw new Error('已切换项目或标签，请重试')
  const reason = terminalReason(current)
  if (reason) throw new Error(reason)
  return ref
}
