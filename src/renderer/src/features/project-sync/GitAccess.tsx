import { useGitStore } from '../../stores/git-store'
import {
  getGitBranchLabel,
  formatGitUpstream,
} from '../../components/status-bar/git-status-view-model'
import { useEffect, useState } from 'react'
import { workspaceRefSourceLabel } from '@shared/workspace-ref'
import { runProjectCommand, useTerminalReason } from '../workspace-open/project-tools'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'

const inspection =
  '请只读检查当前项目的 Git 状态，报告是否已建仓、当前分支、上游和变更数量。不要修改文件或配置，不要联网，不要输出凭证。'

/** Settings, toolbar, sidebar and status bar share the active repository. */
export function GitAccess({ close }: { close?: () => void }) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const status = useWorkspaceStore((s) => s.remoteStatus)
  const retry = useWorkspaceStore((s) => s.refreshRemoteStatus)
  const terminalReason = useTerminalReason()
  const [draft, showDraft] = useState(false)
  const snapshot = useGitStore((s) => (s.remoteRef === ref ? s.snapshot : null))
  const loading = useGitStore((s) => s.loading)
  const error = useGitStore((s) => (s.remoteRef === ref ? s.error : null))
  const failure = useGitStore((s) => (s.remoteRef === ref ? s.remoteFailure : null))
  const refresh = useGitStore((s) => s.refresh)
  useEffect(() => {
    if (!useWorkspaceStore.getState().remoteStatus?.capabilities.git?.read) void retry()
  }, [ref, retry])
  if (ref.kind !== 'remote') return <p role="status">请等待项目切换完成。</p>
  const online = status?.state === 'online' && status.compatibility !== 'upgrade-required'
  const inspect = (tab: 'changes' | 'history') => {
    const store = useGitStore.getState()
    if (store.remoteRef !== ref || useWorkspaceStore.getState().activeWorkspaceRef !== ref) return
    close?.()
    store.openOperationDialog(tab)
  }
  if (online && status.capabilities.git?.read && failure !== 'unsupported') {
    return (
      <>
        <div>
          <strong>{workspaceRefSourceLabel(ref)}</strong>
          <span>远程只读</span>
        </div>
        <p className="workspace-home-path">{ref.path}</p>
        {snapshot ? (
          <>
            <div>
              <strong>{getGitBranchLabel(snapshot)}</strong>{' '}
              <code>{snapshot.headOid?.slice(0, 7) ?? '尚无提交'}</code>
            </div>
            <p>
              {snapshot.changeCount} 个变更文件 · 已暂存 {snapshot.stagedCount} · 未暂存{' '}
              {snapshot.unstagedCount + snapshot.untrackedCount}
              {snapshot.conflictedCount ? ' · 冲突 ' + snapshot.conflictedCount : ''}
            </p>
            <p>上游　{formatGitUpstream(snapshot)}</p>
            {snapshot.upstream && <small>远程电脑缓存 · 未联网检查上游</small>}
            <div>
              <button onClick={() => inspect('changes')}>查看变更 ({snapshot.changeCount})</button>
              <button onClick={() => inspect('history')}>最近提交</button>
            </div>
          </>
        ) : (
          <p role="status">{error ?? '正在读取远程 Git…'}</p>
        )}
        <div>
          <button disabled={loading} onClick={() => void (failure ? retry() : refresh())}>
            {loading ? '正在读取…' : failure ? '重新检查' : '刷新远程'}
          </button>
          <small>仅重读工作区，不拉取或推送</small>
        </div>
      </>
    )
  }
  const reason =
    status === undefined
      ? '正在检查连接…'
      : status === null
        ? '无法读取设备能力，请重新检查。'
        : online
          ? '当前连接未提供 Git 接口，无法直接查看仓库、设置上游或同步。'
          : status.state === 'offline'
            ? '设备离线，请恢复连接后重新检查。'
            : status.compatibility === 'upgrade-required'
              ? '设备版本不兼容，请升级后重新检查。'
              : '设备尚未就绪，请重新检查。'
  const run = (command: Parameters<typeof runProjectCommand>[0]) => {
    if (useWorkspaceStore.getState().activeWorkspaceRef !== ref) return
    close?.()
    void runProjectCommand(command)
  }
  return (
    <>
      <strong>{workspaceRefSourceLabel(ref)}</strong>
      <p className="workspace-home-path">{ref.path}</p>
      <p role="status">{reason}</p>
      {online && (
        <small>
          已连接 · {status.capabilities.file.read ? '可读文件' : '文件不可读'} ·{' '}
          {terminalReason ? '无远程终端' : '可用远程终端'} ·{' '}
          {status.capabilities.agent.session ? '可用会话' : '会话不可用'}
        </small>
      )}
      {status !== undefined && <button onClick={() => void retry()}>重新检查</button>}
      {online && !terminalReason && (
        <button onClick={() => run('terminal.newTab')}>打开远程终端</button>
      )}
      {online && status.capabilities.agent.session && (
        <>
          <button onClick={() => showDraft(!draft)}>
            {draft ? '收起检查消息' : '准备检查消息'}
          </button>
          {draft && (
            <>
              <p>仅预览，复制后可在当前项目会话中审阅并发送。</p>
              <pre>{inspection}</pre>
              <button
                onClick={() =>
                  void navigator.clipboard.writeText(inspection).then(
                    () => useToastStore.getState().show('检查消息已复制，尚未发送', 'success'),
                    () => useToastStore.getState().show('复制失败，请手动选择文字', 'error'),
                  )
                }
              >
                复制消息
              </button>
              <button onClick={() => run('agent.showConversations')}>打开项目会话</button>
            </>
          )}
        </>
      )}
    </>
  )
}
