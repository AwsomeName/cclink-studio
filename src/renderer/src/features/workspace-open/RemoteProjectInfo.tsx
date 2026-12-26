import { useEffect } from 'react'
import {
  workspaceRefLabel,
  workspaceRefSourceLabel,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import {
  formatGitUpstream,
  getGitBranchLabel,
} from '../../components/status-bar/git-status-view-model'
import { useGitStore } from '../../stores/git-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { runProjectCommand, useTerminalReason } from './project-tools'

type CapabilityTone = 'allow' | 'readonly' | 'off'

interface CapabilityItem {
  title: string
  badge: string
  tone: CapabilityTone
  description: string
}

function statusPill(
  status: ReturnType<typeof useWorkspaceStore.getState>['remoteStatus'],
): { label: string; tone: 'ok' | 'warn' | 'muted' } {
  if (status === undefined) return { label: '检查连接中…', tone: 'muted' }
  if (status === null) return { label: '状态未知', tone: 'warn' }
  if (status.compatibility === 'upgrade-required') return { label: '需升级远端', tone: 'warn' }
  if (status.state === 'online') return { label: '在线', tone: 'ok' }
  if (status.state === 'connecting') return { label: '连接中…', tone: 'muted' }
  return { label: '离线', tone: 'warn' }
}

/** 远程项目只读信息与能力边界视图（替代空壳项目设置表单）。 */
export function RemoteProjectInfo({ workspaceRef }: { workspaceRef: RemoteWorkspaceRef }) {
  const status = useWorkspaceStore((s) => s.remoteStatus)
  const retry = useWorkspaceStore((s) => s.refreshRemoteStatus)
  const terminalReason = useTerminalReason()
  const snapshot = useGitStore((s) => (s.remoteRef === workspaceRef ? s.snapshot : null))
  const loading = useGitStore((s) => s.loading)
  const error = useGitStore((s) => (s.remoteRef === workspaceRef ? s.error : null))
  const failure = useGitStore((s) => (s.remoteRef === workspaceRef ? s.remoteFailure : null))
  const refreshGit = useGitStore((s) => s.refresh)

  useEffect(() => {
    if (!useWorkspaceStore.getState().remoteStatus?.capabilities.git?.read) void retry()
  }, [workspaceRef, retry])

  const online = status?.state === 'online' && status.compatibility !== 'upgrade-required'
  const gitReadable = Boolean(online && status?.capabilities.git?.read && failure !== 'unsupported')
  const terminalAvailable = Boolean(online && !terminalReason && status?.capabilities.shell.pty)
  const badge = statusPill(status)

  const inspectGit = (tab: 'changes' | 'history') => {
    const store = useGitStore.getState()
    if (
      store.remoteRef !== workspaceRef ||
      useWorkspaceStore.getState().activeWorkspaceRef !== workspaceRef
    )
      return
    store.openOperationDialog(tab)
  }

  const runRemoteCommand = (command: Parameters<typeof runProjectCommand>[0]) => {
    if (useWorkspaceStore.getState().activeWorkspaceRef !== workspaceRef) return
    void runProjectCommand(command)
  }

  const capabilities: CapabilityItem[] = [
    {
      title: '文件访问',
      ...(online && status?.capabilities.file.write
        ? {
            badge: '有界读写',
            tone: 'allow' as const,
            description: '支持项目目录内的浏览、读取、创建、修改、重命名与删除。',
          }
        : online && status?.capabilities.file.read
          ? {
              badge: '远程只读',
              tone: 'readonly' as const,
              description:
                '支持浏览、搜索、预览与下载文件；如需修改代码，请在项目会话中由远端 Agent 执行。',
            }
          : {
              badge: '不可用',
              tone: 'off' as const,
              description: online ? '当前连接未开放文件读取接口。' : '恢复设备连接后可查看文件能力。',
            }),
    },
    {
      title: '远端 Agent 会话',
      ...(online && status?.capabilities.agent.session
        ? {
            badge: '完整可用',
            tone: 'allow' as const,
            description:
              workspaceRef.transport === 'codexhost'
                ? '支持新建会话、发消息与图片、审批与断线恢复；会话状态归属 CodexHost。'
                : '绑定远程工作区的流式会话与工具授权。',
          }
        : {
            badge: '不可用',
            tone: 'off' as const,
            description: online ? '当前远端连接未开放会话能力。' : '恢复设备连接后可继续远端会话。',
          }),
    },
    {
      title: 'Git 仓库',
      ...(gitReadable
        ? {
            badge: '只读查看',
            tone: 'readonly' as const,
            description: '可查看分支、变更文件与最近提交；不支持本机直接提交、拉取或配置自动同步。',
          }
        : {
            badge: '未提供接口',
            tone: 'off' as const,
            description: online
              ? terminalAvailable
                ? '当前连接未提供 Git 接口，可在远程终端中操作 Git。'
                : '当前连接未提供 Git 接口，可在远端会话中检查仓库状态。'
              : '恢复设备连接后可检查远端 Git 支持情况。',
          }),
    },
    {
      title: '终端与本地 Bot',
      ...(terminalAvailable
        ? {
            badge: '远程终端可用',
            tone: 'allow' as const,
            description: '支持交互式远程终端与断线重连续接；本地 Bot 与交办暂不支持远程工作区。',
          }
        : {
            badge: '不可用',
            tone: 'off' as const,
            description:
              workspaceRef.transport === 'codexhost'
                ? 'CodexHost 通道不提供远程终端；本地 Bot 与交办无法挂载到远程项目。'
                : '当前无可用远程终端；本地 Bot 与交办暂不支持远程工作区。',
          }),
    },
  ]

  const unavailableReason =
    status === undefined
      ? '正在检查连接…'
      : status === null
        ? '无法读取设备能力，请重新检查。'
        : online
          ? null
          : status.state === 'offline'
            ? '设备离线，请恢复连接后重新检查。'
            : status.compatibility === 'upgrade-required'
              ? '设备版本不兼容，请升级后重新检查。'
              : '设备尚未就绪，请重新检查。'

  return (
    <section className="workspace-settings-form" aria-label="当前项目信息">
      <header className="workspace-settings-header">
        <div>
          <div className="workspace-settings-title-row">
            <h2>项目信息 · {workspaceRefLabel(workspaceRef)}</h2>
            <span className="workspace-settings-badge remote">
              {workspaceRef.transport === 'codexhost' ? 'CodexHost 远程' : 'CCLink 托管远程'}
            </span>
            <span className={`workspace-settings-badge ${badge.tone}`}>{badge.label}</span>
          </div>
          <p className="workspace-settings-subtitle">{workspaceRef.path}</p>
        </div>
        <button type="button" onClick={() => void retry()}>
          刷新连接状态
        </button>
      </header>

      <section className="workspace-settings-group" aria-label="连接与来源">
        <div className="workspace-settings-card-head">
          <h3>连接与来源</h3>
          <span className="muted">远程项目配置由宿主机持有，本机仅查看</span>
        </div>
        <dl className="project-sync-kv">
          <dt>连接通道</dt>
          <dd>
            <strong>{workspaceRefSourceLabel(workspaceRef)}</strong>
          </dd>
          <dt>远端路径</dt>
          <dd className="workspace-settings-mono">{workspaceRef.path}</dd>
          {gitReadable ? (
            <>
              <dt>Git 状态</dt>
              <dd>
                {snapshot ? (
                  <>
                    <strong>{getGitBranchLabel(snapshot)}</strong>{' '}
                    <code>{snapshot.headOid?.slice(0, 7) ?? '尚无提交'}</code> ·{' '}
                    {snapshot.changeCount} 个变更文件（已暂存 {snapshot.stagedCount} · 未暂存{' '}
                    {snapshot.unstagedCount + snapshot.untrackedCount}
                    {snapshot.conflictedCount ? ` · 冲突 ${snapshot.conflictedCount}` : ''}）
                    {snapshot.upstream ? ` · 上游 ${formatGitUpstream(snapshot)}` : ''}
                  </>
                ) : (
                  <span role="status">{error ?? '正在读取远程 Git…'}</span>
                )}
              </dd>
            </>
          ) : (
            unavailableReason && (
              <>
                <dt>连接说明</dt>
                <dd role="status">{unavailableReason}</dd>
              </>
            )
          )}
        </dl>

        <div className="workspace-settings-card-foot">
          <div className="workspace-form-actions">
            {gitReadable && snapshot && (
              <>
                <button
                  type="button"
                  className="primary"
                  onClick={() => inspectGit('changes')}
                >
                  查看变更 ({snapshot.changeCount})
                </button>
                <button type="button" onClick={() => inspectGit('history')}>
                  最近提交
                </button>
              </>
            )}
            {gitReadable && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void (failure ? retry() : refreshGit())}
              >
                {loading ? '正在读取…' : failure ? '重新检查' : '刷新远端状态'}
              </button>
            )}
            {terminalAvailable && (
              <button
                type="button"
                className={gitReadable ? undefined : 'primary'}
                onClick={() => runRemoteCommand('terminal.newTab')}
              >
                打开远程终端
              </button>
            )}
          </div>
          {gitReadable && snapshot?.upstream && (
            <span className="muted">远程电脑缓存 · 仅重读工作区，不拉取或推送</span>
          )}
        </div>
      </section>

      <section className="workspace-settings-group" aria-label="当前能力边界">
        <div className="workspace-settings-card-head">
          <h3>当前能力边界</h3>
          <span className="muted">
            {workspaceRef.transport === 'codexhost'
              ? '由 CodexHost 协议与宿主机授权决定'
              : '由远端 Agent 实际声明能力决定'}
          </span>
        </div>
        <div className="remote-cap-grid">
          {capabilities.map((item) => (
            <div key={item.title} className="remote-cap-item">
              <div className="remote-cap-item-top">
                <strong>{item.title}</strong>
                <span className={`remote-cap-pill ${item.tone}`}>{item.badge}</span>
              </div>
              <small>{item.description}</small>
            </div>
          ))}
        </div>
      </section>
    </section>
  )
}
