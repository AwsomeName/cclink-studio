import { CapabilityHomeSettings } from '../custom-capability/CapabilityHome'
import { DailyReportCard } from '../daily-report/DailyReport'
import { workspaceRefSourceLabel, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import {
  formatGitUpstream,
  getGitBranchLabel,
} from '../../components/status-bar/git-status-view-model'
import { useRemoteGitAccess } from '../project-sync/use-remote-git-access'
import { useRemoteProjectName } from './project-name'
import { GithubRepositoryValue } from './GithubRepositoryValue'
import { useAppPageStore } from '../../stores/app-page-store'
import type { WorkspaceRemoteStatus } from '../../stores/workspace-store'

type CapabilityTone = 'allow' | 'readonly' | 'off'

interface CapabilityItem {
  title: string
  badge: string
  tone: CapabilityTone
  description: string
}

function statusPill(status: WorkspaceRemoteStatus | null | undefined): {
  label: string
  tone: 'ok' | 'warn' | 'muted'
} {
  if (status === undefined) return { label: '检查连接中…', tone: 'muted' }
  if (status === null) return { label: '状态未知', tone: 'warn' }
  if (status.compatibility === 'upgrade-required') return { label: '需升级远端', tone: 'warn' }
  if (status.state === 'online') return { label: '在线', tone: 'ok' }
  if (status.state === 'connecting') return { label: '连接中…', tone: 'muted' }
  return { label: status.state === 'offline' ? '离线' : '状态未知', tone: 'warn' }
}

/** 远程项目只读信息与能力边界视图（替代空壳项目设置表单）。 */
export function RemoteProjectInfo({ workspaceRef }: { workspaceRef: RemoteWorkspaceRef }) {
  const {
    isCurrent,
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
  } = useRemoteGitAccess(workspaceRef)
  const name = useRemoteProjectName(workspaceRef)
  const badge = statusPill(status)
  const canManage =
    status === null ||
    (status &&
      status.state !== 'connecting' &&
      (status.state === 'offline' ||
        status.state === 'unknown' ||
        status.compatibility === 'upgrade-required'))
  const manageConnection = () => {
    if (!canManage || !isCurrent()) return
    useAppPageStore
      .getState()
      .openSettings(
        workspaceRef.transport === 'codexhost' ? 'codexhost:' + workspaceRef.endpointId : 'cclink',
      )
  }
  const file = online ? status?.capabilities.file : undefined
  const agent = online ? status?.capabilities.agent : undefined
  const fileActions = file
    ? [
        file.tree && '浏览',
        file.read && '读取',
        file.search && '搜索',
        file.preview && '预览',
        file.download && '下载',
        file.create && '创建',
        file.write && '修改',
        file.rename && '重命名',
        file.delete && '删除',
      ].filter(Boolean)
    : []
  const writable = file && (file.write || file.create || file.rename || file.delete)
  const capabilities: CapabilityItem[] = [
    {
      title: '文件访问',
      badge: writable
        ? file?.read
          ? '有界读写'
          : '部分写入'
        : fileActions.length
          ? '远程只读'
          : '不可用',
      tone: writable ? 'allow' : fileActions.length ? 'readonly' : 'off',
      description: fileActions.length
        ? `项目目录内支持${fileActions.join('、')}。`
        : online
          ? '当前连接未开放文件接口。'
          : '恢复设备连接后可查看文件能力。',
    },
    {
      title: '远端 Agent 会话',
      ...(agent?.session
        ? {
            badge: '会话可用',
            tone: 'allow' as const,
            description:
              workspaceRef.transport === 'codexhost'
                ? '支持远端会话与审批，会话状态归属 CodexHost。'
                : agent.stream
                  ? '绑定远程工作区的流式会话与工具授权。'
                  : '支持远程项目会话。',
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
            badge: online ? '未提供接口' : '不可用',
            tone: 'off' as const,
            description: online
              ? terminalAvailable
                ? '当前连接未提供 Git 接口，可在远程终端中操作 Git。'
                : agent?.session
                  ? '当前连接未提供 Git 接口，可在远端会话中检查仓库状态。'
                  : reason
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
              (online ? terminalReason || '当前无可用远程终端' : '当前无可用远程终端') +
              '。本地 Bot 与交办暂不支持远程工作区。',
          }),
    },
  ]

  return (
    <section className="workspace-settings-form" aria-label="当前项目设置">
      <header className="workspace-settings-header">
        <div>
          <div className="workspace-settings-title-row">
            <h2>项目设置 · {name}</h2>
            <span className="workspace-settings-badge remote">
              {workspaceRef.transport === 'codexhost' ? 'CodexHost 远程' : 'CCLink 托管远程'}
            </span>
            <span className={`workspace-settings-badge ${badge.tone}`}>{badge.label}</span>
          </div>
          <p className="workspace-settings-subtitle">{workspaceRef.path}</p>
        </div>
        <div className="workspace-form-actions">
          <button type="button" disabled={status === undefined} onClick={retry}>
            刷新连接状态
          </button>
          {canManage && (
            <button type="button" onClick={manageConnection}>
              {workspaceRef.transport === 'codexhost' ? '管理 CodexHost 连接' : '打开 CCLink 设置'}
            </button>
          )}
        </div>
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
          <dt>GitHub</dt>
          <dd>
            <GithubRepositoryValue
              repository={snapshot?.githubRepository}
              loading={gitReadable && loading}
            />
          </dd>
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
                  <span role="status">{gitMessage}</span>
                )}
              </dd>
            </>
          ) : (
            !online && (
              <>
                <dt>连接说明</dt>
                <dd role="status">{reason}</dd>
              </>
            )
          )}
        </dl>

        {(gitReadable || terminalAvailable) && (
          <div className="workspace-settings-card-foot">
            <div className="workspace-form-actions">
              {gitReadable && snapshot && (
                <>
                  <button type="button" className="primary" onClick={() => inspect('changes')}>
                    查看变更 ({snapshot.changeCount})
                  </button>
                  <button type="button" onClick={() => inspect('history')}>
                    最近提交
                  </button>
                </>
              )}
              {gitReadable && (
                <button type="button" disabled={loading} onClick={refresh}>
                  {loading ? '正在读取…' : failure ? '重新检查' : '刷新远端状态'}
                </button>
              )}
              {terminalAvailable && (
                <button
                  type="button"
                  className={gitReadable ? undefined : 'primary'}
                  onClick={() => run('terminal.newTab')}
                >
                  打开远程终端
                </button>
              )}
            </div>
            {gitReadable && snapshot?.upstream && (
              <span className="muted">远程电脑缓存 · 仅重读工作区，不拉取或推送</span>
            )}
          </div>
        )}
      </section>

      <CapabilityHomeSettings />
      <DailyReportCard key={workspaceRef.endpointId + workspaceRef.path} target={workspaceRef} />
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
