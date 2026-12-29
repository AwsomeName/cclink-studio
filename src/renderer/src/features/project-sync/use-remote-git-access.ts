import type { WorkspaceRef } from '@shared/workspace-ref'
import { useGitStore } from '../../stores/git-store'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../stores/workspace-store'
import { runProjectCommand, useTerminalReason } from '../workspace-open/project-tools'

// StatusBar owns connection probes and binds the Git store to each new status.
// Opening a second view must never invalidate an in-flight probe or an offline decision.
export function useRemoteGitAccess(ref: WorkspaceRef, close?: () => void) {
  const generation = useWorkspaceStore((s) => s.generation)
  const status = useWorkspaceStore((s) =>
    s.activeWorkspaceRef === ref ? s.remoteStatus : undefined,
  )
  const terminalReason = useTerminalReason()
  const loading = useGitStore((s) => s.remoteRef !== ref || s.loading)
  const raw = useGitStore((s) => (s.remoteRef === ref ? s.snapshot : null))
  const failure = useGitStore((s) => (s.remoteRef === ref ? s.remoteFailure : null))
  const error = useGitStore((s) => (s.remoteRef === ref ? s.error : null))
  const online = status?.state === 'online' && status.compatibility !== 'upgrade-required'
  const gitReadable = Boolean(online && status.capabilities.git?.read && failure !== 'unsupported')
  const terminalAvailable = Boolean(online && status.capabilities.shell.pty && !terminalReason)
  const snapshot =
    gitReadable && !loading && !error && !failure && raw?.availability === 'available' ? raw : null
  const gitMessage = loading
    ? '正在读取远程 Git…'
    : error || raw?.error || '远程 Git 状态不可用，请刷新重试。'
  const reason =
    status === undefined
      ? '正在检查连接…'
      : status === null
        ? '无法读取设备能力，请重新检查。'
        : status.compatibility === 'upgrade-required'
          ? '设备版本不兼容，请升级后重新检查。'
          : status.state === 'offline'
            ? '设备离线，请恢复连接后重新检查。'
            : !online
              ? '设备尚未就绪，请重新检查。'
              : '当前连接未提供 Git 接口，无法直接查看仓库、设置上游或同步。'

  const current = () => {
    const state = useWorkspaceStore.getState()
    return (
      ref.kind === 'remote' &&
      state.activeWorkspaceRef === ref &&
      state.remoteStatus === status &&
      isWorkspaceTargetCurrent({ ref, generation })
    )
  }
  function retry() {
    if (status !== undefined && current()) void useWorkspaceStore.getState().refreshRemoteStatus()
  }
  function refresh() {
    const store = useGitStore.getState()
    if (!current() || !gitReadable || loading || store.remoteRef !== ref || store.loading) return
    if (failure) retry()
    else void store.refresh()
  }
  function inspect(tab: 'changes' | 'history') {
    const store = useGitStore.getState()
    if (
      !current() ||
      !snapshot ||
      store.remoteRef !== ref ||
      store.snapshot !== snapshot ||
      store.loading ||
      store.error ||
      store.remoteFailure
    )
      return
    close?.()
    store.openOperationDialog(tab)
  }
  function run(command: Parameters<typeof runProjectCommand>[0]) {
    if (
      !current() ||
      !online ||
      !(command === 'terminal.newTab' ? terminalAvailable : status.capabilities.agent.session)
    )
      return
    close?.()
    void runProjectCommand(command)
  }
  return {
    isCurrent: current,
    status,
    online,
    terminalAvailable,
    terminalReason,
    gitReadable,
    snapshot,
    loading,
    failure,
    gitMessage,
    reason,
    retry,
    refresh,
    inspect,
    run,
  }
}
