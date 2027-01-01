import { useState } from 'react'
import { WorkspaceDataLocation } from '../workspace-open/WorkspaceDataLocation'
import {
  ProjectSyncCard,
  ProjectSyncChoiceBanner,
  useProjectSyncPath,
} from '../project-sync/ProjectSyncCard'
import {
  needsProjectSyncChoice,
  projectSyncLabel,
  useProjectSync,
} from '../project-sync/project-sync-view-state'
import { openWorkspaceSettings } from '../workspace-open/WorkspaceSettingsForm'
import { gitSummary, useCompanyGit } from './CompanyGit'

export function CompanyOverviewHeader({
  path,
  name,
  busy,
  revision,
  refresh,
  close,
  add,
}: {
  path: string
  name: string
  busy: boolean
  revision?: number
  refresh(): void
  close(): void
  add(): void
}) {
  const root = useProjectSyncPath()
  const state = useProjectSync(root)
  const choice = needsProjectSyncChoice(state)
  const [expanded, setExpanded] = useState(false)
  const toggle = () => setExpanded(!expanded)
  const git = useCompanyGit(path, revision)
  const status = git?.status
  const risk =
    status &&
    !status.projectSyncEnabled &&
    (status.tracked || status.conflicts?.length || Object.values(status.ignored).some((v) => !v))
  const label = !state.loaded
    ? '正在读取同步…'
    : state.preview?.gitManaged && !state.snapshot?.remoteUrl
      ? state.preview.backupRemoteUrl
        ? '手动备份'
        : '由 Git 管理'
      : state.deferred && !state.snapshot?.remoteUrl && !state.error
        ? '仅本机'
        : projectSyncLabel(state)
  return (
    <>
      <header className="company-heading company-overview-heading">
        <div>
          <div className="company-actions">
            <h1>{name}</h1>
            <span className="company-tag">公司经营</span>
            {root && (
              <button className="company-sync-label" aria-expanded={expanded} onClick={toggle}>
                ● {label}
              </button>
            )}
          </div>
          <WorkspaceDataLocation path={path} />
        </div>
        <div className="company-actions">
          <button className="primary" onClick={add}>
            ＋ 添加产品入口
          </button>
          <button onClick={openWorkspaceSettings}>项目设置</button>
          <button onClick={refresh} disabled={busy}>
            ↻ 刷新
          </button>
          <details>
            <summary aria-label="更多公司操作">···</summary>
            <div>
              <button disabled={busy} onClick={close}>
                关闭公司视图
              </button>
              <p>保留业务、账目、客户记录、文件与会话。</p>
            </div>
          </details>
        </div>
      </header>
      {root && <ProjectSyncChoiceBanner drawer={{ expanded, toggle }} />}
      {root && !choice && expanded && <ProjectSyncCard className="company-card" />}
      {(git?.error || risk) && (
        <div className="company-git-risk" role="alert">
          {git?.error || gitSummary(status)}{' '}
          <button
            onClick={() => {
              openWorkspaceSettings()
              requestAnimationFrame(() =>
                document
                  .querySelector('.workspace-settings-group[aria-label="远程与同步"]')
                  ?.scrollIntoView(),
              )
            }}
          >
            检查远程与同步
          </button>
        </div>
      )}
    </>
  )
}
