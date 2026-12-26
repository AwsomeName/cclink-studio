import { useRef, useState, type ReactNode } from 'react'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { IconBranch, IconRefresh, IconSync } from '../../components/common/Icons'
import { useProjectTools } from '../project-sync/use-project-tools'
import { ProjectSyncButton } from '../project-sync/ProjectSyncButton'
import { getGitBranchLabel } from '../../components/status-bar/git-status-view-model'
import { useWorkspaceStore, workspaceSettingsTitle } from '../../stores/workspace-store'
import { showWorkspaceHome } from './workspace-home-navigation'
import './workspace-home-toolbar.css'

type Props = {
  root: string
  dirty?: boolean
  busy?: boolean
  reread?: () => void | Promise<void>
  service?: ReactNode
  more?: ReactNode
  status?: ReactNode
}

export function WorkspaceHomeToolbar({ root, dirty, busy, reread, service, more, status }: Props) {
  const {
    target,
    root: gitRoot,
    git,
    refresh,
    pending,
    label,
  } = useProjectTools(reread, dirty, busy)
  const name = useWorkspaceStore((s) =>
    gitRoot && s.settingsSnapshot?.workspacePath === gitRoot
      ? s.settingsSnapshot.settings.name
      : null,
  )
  const [panel, setPanel] = useState(false)
  const [compact, setCompact] = useState(false)
  const moreButton = useRef<HTMLButtonElement>(null)
  const serviceSlot = useRef<HTMLDivElement>(null)
  const close = () => setPanel(false)
  const extra = (
    <>
      {more}
      <button onClick={() => showWorkspaceHome(target.ref, 'user', 'workspace')}>
        {workspaceSettingsTitle(target.ref)}
      </button>
    </>
  )
  return (
    <div className="home-tools" role="group" aria-label="项目首页工具栏">
      <div className="home-tools-meta">
        <strong>{name || root.split('/').at(-1)}</strong>
        {git?.availability === 'available' && (
          <span>
            <IconBranch size={13} />
            {getGitBranchLabel(git)} <code>{git.headOid?.slice(0, 7)}</code>
          </span>
        )}
        <span role="status" title={label}>
          {label}
        </span>
        {status}
      </div>
      <button
        disabled={pending}
        title={
          target.ref.kind === 'remote'
            ? '重新读取远程项目，不拉取或推送'
            : '重新读取本机项目，不访问远端'
        }
        onClick={() => void refresh()}
      >
        <IconRefresh size={14} />
        刷新项目
      </button>
      <ProjectSyncButton
        className="home-sync-button"
        placement="bottom-end"
        dirty={dirty}
        busy={busy}
        reread={reread}
      >
        <IconSync size={14} /> Git 同步
      </ProjectSyncButton>
      {service && (
        <div ref={serviceSlot} className="home-tools-service">
          {service}
        </div>
      )}
      <button
        className="home-tools-more"
        aria-label="更多项目操作"
        ref={moreButton}
        aria-expanded={panel}
        onClick={() => {
          setCompact(!serviceSlot.current?.offsetWidth)
          setPanel(!panel)
        }}
      >
        •••
      </button>
      <FloatingSurface
        open={!!panel}
        anchorRef={moreButton}
        placement="bottom-end"
        onRequestClose={close}
        onEscape={() => {
          moreButton.current?.focus()
          close()
        }}
        style={{ maxHeight: 'calc(100vh - 140px)' }}
        className="home-tools-popup"
      >
        <div className="home-tools-menu" onClick={close}>
          {compact && service}
          {extra}
        </div>
      </FloatingSurface>
    </div>
  )
}
