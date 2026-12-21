import { useEffect, useState } from 'react'
import { workspaceRefSourceLabel } from '@shared/workspace-ref'
import { runProjectCommand, useTerminalReason } from '../workspace-open/project-tools'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'

const inspection =
  '请只读检查当前项目的 Git 状态，报告是否已建仓、当前分支、上游和变更数量。不要修改文件或配置，不要联网，不要输出凭证。'

/** No repository API. Only offer actions the current provider actually advertises. */
export function GitAccess({ close }: { close?: () => void }) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const status = useWorkspaceStore((s) => s.remoteStatus)
  const retry = useWorkspaceStore((s) => s.refreshRemoteStatus)
  const terminalReason = useTerminalReason()
  const [draft, showDraft] = useState(false)
  useEffect(() => {
    void retry()
  }, [ref, retry])
  if (ref.kind !== 'remote') return <p role="status">请等待项目切换完成。</p>
  const online = status?.state === 'online' && status.compatibility !== 'upgrade-required'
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
