import React from 'react'
import { remoteWorkspaceSubtitle, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { TerminalAccess } from '../../stores/terminal-store'
import './CodexHostTerminalInfo.css'

const ACCESS_VIEW: Record<TerminalAccess, { label: string; title: string }> = {
  writable: { label: '可输入', title: '当前窗口可以操作这个终端' },
  readonly: { label: '只读', title: '终端由其他窗口控制，这里只能查看输出' },
  reconnecting: { label: '重连中', title: '连接中断，已停止输入；断线期间的按键不会补发' },
  exited: { label: '已退出', title: '远端进程已退出，输出已保留' },
  error: { label: '异常结束', title: '远端终端启动失败或异常结束，输出已保留' },
}

interface CodexHostTerminalInfoProps {
  workspaceRef: RemoteWorkspaceRef
  path: string
  access: TerminalAccess | undefined
  /** 重新核对原终端失败的原因。远端进程可能仍在运行。 */
  verifyError?: string
}

export function CodexHostTerminalInfo({
  workspaceRef,
  path,
  access,
  verifyError,
}: CodexHostTerminalInfoProps): React.ReactElement {
  const view = verifyError
    ? { label: '待核对', title: `未能核对远端终端：${verifyError}` }
    : access
      ? ACCESS_VIEW[access]
      : { label: '连接中', title: '正在等待 CodexHost 确认输入权' }
  const host = remoteWorkspaceSubtitle(workspaceRef)

  return (
    <span className="codexhost-terminal-info">
      <span className="codexhost-terminal-host" title={host}>
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M2 3h12v8H2zM6 14h4M8 11v3"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span>{host}</span>
      </span>
      <span className="codexhost-terminal-path" title={path}>
        {path}
      </span>
      <span
        className="codexhost-terminal-access"
        data-access={verifyError ? 'unverified' : (access ?? 'connecting')}
        role="status"
        title={view.title}
      >
        {view.label}
      </span>
    </span>
  )
}

export function CodexHostTerminalPermission(): React.ReactElement {
  return (
    <span
      className="codexhost-terminal-permission"
      title="命令以远端登录用户的权限执行，不限于项目目录"
    >
      按远端用户权限运行
    </span>
  )
}
