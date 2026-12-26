import { useRemoteGitAccess } from './use-remote-git-access'
import {
  getGitBranchLabel,
  formatGitUpstream,
} from '../../components/status-bar/git-status-view-model'
import { useState } from 'react'
import { workspaceRefSourceLabel } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'

const inspection =
  '请只读检查当前项目的 Git 状态，报告是否已建仓、当前分支、上游和变更数量。不要修改文件或配置，不要联网，不要输出凭证。'

/** Settings, toolbar, sidebar and status bar share the active repository. */
export function GitAccess({ close }: { close?: () => void }) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const {
    status,
    online,
    terminalAvailable,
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
  } = useRemoteGitAccess(ref, close)
  const [draft, showDraft] = useState(false)
  if (ref.kind !== 'remote') return <p role="status">请等待项目切换完成。</p>
  if (gitReadable) {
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
          <p role="status">{gitMessage}</p>
        )}
        <div>
          <button disabled={loading} onClick={refresh}>
            {loading ? '正在读取…' : failure ? '重新检查' : '刷新远程'}
          </button>
          <small>仅重读工作区，不拉取或推送</small>
        </div>
      </>
    )
  }
  return (
    <>
      <strong>{workspaceRefSourceLabel(ref)}</strong>
      <p className="workspace-home-path">{ref.path}</p>
      <p role="status">{reason}</p>
      {online && status && (
        <small>
          已连接 · {status.capabilities.file.read ? '可读文件' : '文件不可读'} ·{' '}
          {terminalAvailable ? '可用远程终端' : '无远程终端'} ·{' '}
          {status.capabilities.agent.session ? '可用会话' : '会话不可用'}
        </small>
      )}
      {status !== undefined && <button onClick={retry}>重新检查</button>}
      {terminalAvailable && <button onClick={() => run('terminal.newTab')}>打开远程终端</button>}
      {online && status?.capabilities.agent.session && (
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
