import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { IconBranch, IconRefresh, IconSync } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { getGitBranchLabel } from '../../components/status-bar/git-status-view-model'
import { useGitStore } from '../../stores/git-store'
import { useFsStore } from '../../stores/fs-store'
import { useTabStore } from '../../stores/tab-store'
import { useEditorStore } from '../../stores/editor-store'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../stores/workspace-store'
import { useGitRemoteState } from '../project-sync/git-remote-updates'
import { homeGitStatus } from '../project-sync/home-git-status'
import { HomeSyncDialog } from '../project-sync/HomeSyncDialog'
import { projectSyncLabel, useProjectSync } from '../project-sync/project-sync-view-state'
import { showWorkspaceHome } from './workspace-home-navigation'
import './workspace-home-toolbar.css'

type Props = {
  root: string
  dirty?: boolean
  busy?: boolean
  reread: () => void | Promise<void>
  service?: ReactNode
  more?: ReactNode
  status?: ReactNode
}

export function WorkspaceHomeToolbar({ root, dirty, busy, reread, service, more, status }: Props) {
  const generation = useWorkspaceStore((s) => s.generation)
  const target = { ref: { kind: 'local' as const, path: root }, generation }
  const name = useWorkspaceStore((s) =>
    s.settingsSnapshot?.workspacePath === root ? s.settingsSnapshot.settings.name : null,
  )
  const git = useGitStore((s) => (s.workspacePath === root ? s.snapshot : null))
  const operation = useGitStore((s) => (s.workspacePath === root ? s.operation : null))
  const result = useGitStore((s) => (s.workspacePath === root ? s.syncResult : null))
  const error = useGitStore((s) => (s.workspacePath === root ? s.error : null))
  const project = useProjectSync(root)
  const remote = useGitRemoteState(root)
  const tabsDirty = useTabStore((s) =>
    s.tabs.some(
      (tab) =>
        tab.dirty &&
        (!tab.workspaceRef ||
          (tab.workspaceRef.kind === 'local' && tab.workspaceRef.path === root)),
    ),
  )
  const filesDirty = useEditorStore((s) =>
    Object.entries(s.files).some(([path, file]) => file.dirty && path.startsWith(root + '/')),
  )
  const unsaved = !!dirty || tabsDirty || filesDirty
  const [panel, setPanel] = useState<'git' | 'more'>()
  const [refreshing, setRefreshing] = useState(false)
  const [compact, setCompact] = useState(false)
  const syncButton = useRef<HTMLButtonElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const serviceSlot = useRef<HTMLDivElement>(null)
  const close = () => setPanel(undefined)
  const pending =
    !!busy || refreshing || !!operation || !!git?.syncPhase || project.busy || remote.pulling
  async function refresh() {
    if (!isWorkspaceTargetCurrent(target)) return
    setRefreshing(true)
    const fs = useFsStore.getState()
    const store = useGitStore.getState()
    const toast = useToastStore.getState().show
    try {
      if (fs.workspacePath !== root || fs.switchingPath) throw Error('项目正在切换，请稍后再试')
      await Promise.all([
        fs.refreshWorkspace(),
        store.workspacePath === root ? store.refresh() : store.loadWorkspace(root),
        useWorkspaceStore.getState().refreshSettings(),
        reread(),
      ])
      if (!isWorkspaceTargetCurrent(target)) return
      const failure =
        useGitStore.getState().error || useWorkspaceStore.getState().settingsSnapshot?.error
      if (failure) throw Error(failure)
      toast(unsaved ? '已刷新本地项目，保留未保存的内容' : '已刷新本地项目', 'success')
    } catch (e) {
      if (isWorkspaceTargetCurrent(target)) toast(String(e), 'error')
    } finally {
      setRefreshing(false)
    }
  }
  // A confirmed commit-and-sync finishes in the shared Git dialog, after this popover closes.
  const previous = useRef(result)
  useEffect(() => {
    if (result !== previous.current && result?.success) void refresh()
    previous.current = result
  }, [result])
  const label = refreshing
    ? '正在刷新…'
    : operation || remote.pulling
      ? '同步中…'
      : remote.checking
        ? '检查中…'
        : project.snapshot?.remoteUrl
          ? projectSyncLabel(project)
          : error
            ? 'Git 读取失败'
            : remote.error
              ? '检查失败'
              : homeGitStatus(git)
  const extra = (
    <>
      {more}
      <button onClick={() => showWorkspaceHome(target.ref, 'user', 'workspace')}>项目设置</button>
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
        title="重新读取本机项目，不访问远端"
        onClick={() => void refresh()}
      >
        <IconRefresh size={14} />
        刷新项目
      </button>
      <button
        className="home-sync-button"
        ref={syncButton}
        aria-haspopup="dialog"
        aria-expanded={panel === 'git'}
        onClick={() => setPanel(panel === 'git' ? undefined : 'git')}
      >
        <IconSync size={14} />
        Git 同步
      </button>
      {service && (
        <div ref={serviceSlot} className="home-tools-service">
          {service}
        </div>
      )}
      <button
        className="home-tools-more"
        aria-label="更多项目操作"
        ref={moreButton}
        aria-expanded={panel === 'more'}
        onClick={() => {
          setCompact(!serviceSlot.current?.offsetWidth)
          setPanel(panel === 'more' ? undefined : 'more')
        }}
      >
        •••
      </button>
      <FloatingSurface
        open={!!panel}
        anchorRef={panel === 'git' ? syncButton : moreButton}
        placement="bottom-end"
        onRequestClose={close}
        onEscape={() => {
          ;(panel === 'git' ? syncButton : moreButton).current?.focus()
          close()
        }}
        style={{ maxHeight: 'calc(100vh - 140px)' }}
        className="home-tools-popup"
      >
        {panel === 'git' ? (
          <HomeSyncDialog
            root={root}
            generation={generation}
            dirty={unsaved}
            busy={!!pending}
            close={close}
            refresh={refresh}
          />
        ) : (
          <div className="home-tools-menu" onClick={close}>
            {compact && service}
            {extra}
          </div>
        )}
      </FloatingSurface>
    </div>
  )
}
