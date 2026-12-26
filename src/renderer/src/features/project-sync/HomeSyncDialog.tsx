import { useEffect, useState } from 'react'
import { GitAccess } from './GitAccess'
import { useProjectTools } from './use-project-tools'
import { currentLocalRoot, runProjectCommand } from '../workspace-open/project-tools'
import { IconClose } from '../../components/common/Icons'
import {
  formatGitUpstream,
  getGitBranchLabel,
  needsInitialSpacePush,
} from '../../components/status-bar/git-status-view-model'
import { useGitStore } from '../../stores/git-store'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../stores/workspace-store'
import { useGitBackupStore } from '../../stores/git-backup-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { projectRequest } from '../personal-app/ProjectAppControls'
import {
  checkRemoteUpdates,
  pullBlockedReason,
  pullReviewed,
  useGitRemoteState,
} from './git-remote-updates'
import {
  isProjectSyncPaused,
  openProjectSyncSettings,
  projectSyncLabel,
  runProjectSync,
  useProjectSync,
  loadProjectSyncPreview,
} from './project-sync-view-state'
import { canCheckUpstream, homeGitStatus, matchesReview } from './home-git-status'

interface Props {
  root: string
  syncPath: string | null
  generation: number
  dirty: boolean
  busy: boolean
  close: () => void
  refresh: () => Promise<void>
}

export function HomeSyncDialog({
  close,
  dirty,
  busy,
  reread,
}: {
  close: () => void
  dirty?: boolean
  busy?: boolean
  reread?: () => void | Promise<void>
}) {
  const { target, root, syncPath, unsaved, pending, refresh } = useProjectTools(reread, dirty, busy)
  return (
    <section className="home-sync-panel" role="dialog" aria-label="Git 同步">
      <header>
        <strong>Git 同步</strong>
        <button aria-label="关闭同步面板" onClick={close}>
          <IconClose size={14} />
        </button>
      </header>
      {root ? (
        <RepositoryActions
          root={root}
          syncPath={syncPath}
          generation={target.generation}
          dirty={unsaved}
          busy={pending}
          close={close}
          refresh={refresh}
        />
      ) : (
        <GitAccess close={close} />
      )}
      {root && syncPath === root && (
        <footer>
          <button
            onClick={() => {
              close()
              if (isWorkspaceTargetCurrent(target)) openProjectSyncSettings(target.ref)
            }}
          >
            同步设置与记录
          </button>
        </footer>
      )}
    </section>
  )
}

function RepositoryActions({ root, syncPath, generation, dirty, busy, close, refresh }: Props) {
  const git = useGitStore((s) => (s.workspacePath === root ? s.snapshot : null))
  const loading = useGitStore((s) => s.loading)
  const error = useGitStore((s) => (s.workspacePath === root ? s.error : null))
  const remote = useGitRemoteState(root)
  const project = useProjectSync(syncPath)
  const auto = project.snapshot?.remoteUrl
  const diary = useWorkspaceStore((s) => s.settingsSnapshot?.settings.type === 'diary')
  const account = useGitBackupStore((s) => s.accountStatus)
  const [repo, setRepo] = useState('')
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState('')
  const current = () =>
    isWorkspaceTargetCurrent({ ref: { kind: 'local', path: root }, generation }) &&
    currentLocalRoot() === root &&
    useGitStore.getState().workspacePath === root
  const active = useGitStore((s) => s.workspacePath === root)
  const ready = active && (project.loaded || diary)
  const waiting = busy || running || remote.checking || loading || !ready || !current()
  const canCheck = !auto && canCheckUpstream(git)

  useEffect(() => {
    if (!ready || !current()) return
    let cancelled = false
    const check = async () => {
      await useGitStore.getState().refresh()
      const latest = useGitStore.getState()
      if (
        !cancelled &&
        current() &&
        !auto &&
        !latest.operation &&
        !latest.error &&
        canCheckUpstream(latest.snapshot)
      )
        await checkRemoteUpdates(root, 'manual', true)
    }
    void check()
    return () => {
      cancelled = true
    }
  }, [root, generation, ready, auto])
  const dialog = (tab: 'commit' | 'changes', sync = false) => {
    if (
      dirty ||
      waiting ||
      !current() ||
      git?.revision !== useGitStore.getState().snapshot?.revision
    )
      return
    close()
    useGitStore.getState().openOperationDialog(tab, sync)
  }
  const run = async (action: 'init' | 'bind' | 'auto' | 'pull') => {
    if (waiting || !current() || dirty) return
    setRunning(true)
    setFailure('')
    try {
      if (action === 'auto') {
        if (!(await runProjectSync(root, true))) return
      } else if (action === 'pull') {
        if (!(await pullReviewed(root))) return
      } else if (action === 'init') {
        const result = await projectRequest(root, 'projectInit')
        if (!result.git) throw Error(result.error || '初始化失败')
        if (syncPath && current()) await loadProjectSyncPreview(syncPath).catch(() => {})
      } else {
        const result = await window.cclinkStudio.personalApp.workspace({
          action: 'projectRemote',
          instance: crypto.randomUUID(),
          workspacePath: root,
          source: { kind: 'remote', account: account!.username, repo: repo.trim() },
          existing: true,
        })
        if (!result.origin) throw Error(result.error || '关联失败')
      }
      if (current()) await refresh()
      if (action === 'auto' || action === 'pull') close()
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e))
    } finally {
      setRunning(false)
    }
  }
  const checked =
    git && matchesReview(git, remote.check) && !remote.error ? remote.check : undefined
  const initial = !!git && needsInitialSpacePush(git, root)
  const behind = !!git?.behind
  const blocked = checked && behind ? pullBlockedReason(checked) : null
  const problem =
    failure || error || (auto ? project.error : canCheck && !initial ? remote.error : null)
  function actions() {
    if (!ready) return <p>正在读取项目设置…</p>
    if (dirty) return <p>有未保存的内容。请先保存草稿，再同步项目。</p>
    if (auto && (project.snapshot?.pendingRemoteUrl || project.preview?.originIssue))
      return (
        <>
          <strong>同步已暂停</strong>
          <p>请先在同步设置中核对仓库地址。</p>
          <button
            disabled={waiting}
            onClick={() => {
              if (current()) {
                close()
                openProjectSyncSettings(root)
              }
            }}
          >
            核对同步位置
          </button>
        </>
      )
    if (auto) {
      const hasConflict = Boolean(
        project.snapshot?.conflict || project.snapshot?.conflictFiles?.length,
      )
      const hasDeletions = Boolean(project.snapshot?.pendingDeletions?.length)
      return (
        <>
          <strong>{projectSyncLabel(project)}</strong>
          <p>使用已有项目同步设置，立即同步会接收并上传改动。</p>
          {isProjectSyncPaused(project) && !project.error ? (
            <>
              <p>请先在同步设置中处理冲突或删除确认。</p>
              <button
                className="primary"
                disabled={waiting}
                onClick={() => {
                  if (current()) {
                    close()
                    openProjectSyncSettings(root)
                  }
                }}
              >
                {hasConflict ? '去处理冲突' : hasDeletions ? '去确认删除' : '查看同步问题'}
              </button>
            </>
          ) : (
            <button className="primary" disabled={waiting} onClick={() => void run('auto')}>
              立即同步
            </button>
          )}
        </>
      )
    }
    if (!git || error) return !error && <p>正在读取本地仓库…</p>
    if (git.availability === 'not-repository')
      return (
        <>
          <strong>此项目还没有 Git 仓库</strong>
          <p>仅在本机初始化，不会提交或上传文件。</p>
          <button className="primary" disabled={waiting} onClick={() => void run('init')}>
            初始化本地 Git
          </button>
        </>
      )
    if (git.availability !== 'available') return <p>{git.error || '请检查 Git 安装和项目目录。'}</p>
    if (git.conflictedCount || git.detached)
      return (
        <p>{git.conflictedCount ? '存在冲突，请先处理冲突文件。' : '请先在终端切回本地分支。'}</p>
      )
    if (!git.upstream)
      return (
        <>
          {git.unborn && git.branch === 'main' ? (
            <>
              <strong>关联已有的 GitHub 空私有仓库</strong>
              <p>仅关联地址，首次提交和推送需要另行确认。</p>
              {account?.tokenConfigured && account.username ? (
                <>
                  <label>
                    {account.username} /{' '}
                    <input
                      aria-label="远端仓库名"
                      placeholder="仓库名"
                      value={repo}
                      maxLength={100}
                      onChange={(e) => setRepo(e.target.value)}
                    />
                  </label>
                  <button
                    className="primary"
                    disabled={waiting || !/^[\w.-]+$/.test(repo.trim())}
                    onClick={() => void run('bind')}
                  >
                    关联远端仓库
                  </button>
                </>
              ) : (
                <button
                  onClick={() => {
                    close()
                    useAppPageStore.getState().openSettings('connections')
                  }}
                >
                  配置 GitHub 账号
                </button>
              )}
            </>
          ) : (
            <>
              <p>当前分支未设置上游，请在终端关联远端分支后重新检查。</p>
              <button
                onClick={() => {
                  if (
                    currentLocalRoot() !== root ||
                    useWorkspaceStore.getState().generation !== generation
                  )
                    return
                  close()
                  void runProjectCommand('terminal.newTab')
                }}
              >
                打开项目终端
              </button>
            </>
          )}
          {!!git.changeCount && (
            <button disabled={waiting} onClick={() => dialog('commit')}>
              仅本地提交…
            </button>
          )}
        </>
      )
    if (git.upstreamProtocol !== 'https')
      return <p>一键同步需要 HTTPS 上游。当前仓库请在终端同步。</p>
    if (!initial && !checked)
      return !problem && <p>{waiting ? '正在检查远端…' : '请重新检查远端。'}</p>
    return (
      <>
        {behind && checked && (
          <>
            <strong>远端有 {git.behind} 个更新</strong>
            <pre>{checked.changes || '文件内容未变化'}</pre>
            {checked.diff && (
              <details>
                <summary>查看差异</summary>
                <pre>{checked.diff}</pre>
              </details>
            )}
            <p>{blocked || '仅快进拉取，不会上传文件。应用版本变更后需要重新预览确认。'}</p>
          </>
        )}
        {!!git.changeCount ? (
          <button disabled={waiting} className="primary" onClick={() => dialog('commit', !initial)}>
            {initial ? '提交并推送…' : '提交并同步…'}
          </button>
        ) : behind ? (
          <button
            disabled={waiting || !!blocked}
            className="primary"
            onClick={() => void run('pull')}
          >
            拉取 {git.behind} 个更新
          </button>
        ) : git.ahead || (initial && git.headOid) ? (
          <button disabled={waiting} className="primary" onClick={() => dialog('commit')}>
            核对并推送{git.ahead ? ' ' + git.ahead + ' 个提交' : ''}…
          </button>
        ) : (
          <p>{git.unborn ? '请先添加要提交的文件。' : '本地与远端一致。'}</p>
        )}
      </>
    )
  }
  return (
    <>
      {git?.availability === 'available' && (
        <>
          <div>
            <span>
              {getGitBranchLabel(git)}　{git.headOid?.slice(0, 7)}
            </span>
            <span>{auto ? '项目同步' : problem ? '检查未完成' : homeGitStatus(git)}</span>
          </div>
          <div>
            <span>{auto ? project.snapshot?.repository || auto : formatGitUpstream(git)}</span>
            {canCheck && (
              <button
                disabled={waiting}
                onClick={() => void checkRemoteUpdates(root, 'manual', true)}
              >
                {remote.checking ? '检查中…' : '检查远端'}
              </button>
            )}
          </div>
          {checked && !auto && (
            <small>上次检查　{new Date(checked.checkedAt).toLocaleString()}</small>
          )}
          {!!git.changeCount && !auto && !dirty && (
            <button disabled={waiting} onClick={() => dialog('changes')}>
              查看 {git.changeCount} 个本地变更
            </button>
          )}
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
      {actions()}
    </>
  )
}
