import { useEffect, useRef, useState } from 'react'
import type { HTMLAttributes } from 'react'
import {
  checkRemoteUpdates,
  useGitRemoteState,
} from '../../features/project-sync/git-remote-updates'
import { useProjectSyncPath } from '../../features/project-sync/ProjectSyncCard'
import { openProjectSyncSettings } from '../../features/project-sync/project-sync-view-state'
import { copyGitSyncDiagnostic } from '../../features/diagnostics/git-sync-diagnostic-report'
import { bigChangeWarning } from './GitCommitView'
import './git-status-sync.css'
import { useGitStore } from '../../stores/git-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { IconBranch, IconChevronRight, IconRefresh } from '../common/Icons'
import {
  formatGitChangeSummary,
  formatGitUpstream,
  getGitBranchLabel,
  needsInitialSpacePush,
} from './git-status-view-model'
import { useEscapeDismiss } from '../common/dismissable-layer'
import { listenForOutsideActivation } from '../common/outside-activation'
import { useFloatingSurfaceRegistration } from '../common/floating-surface-registry'

interface GitStatusBarItemProps {
  workspacePath: string | null
  contextProps: HTMLAttributes<HTMLButtonElement>
}

export function GitStatusBarItem({
  workspacePath,
  contextProps,
}: GitStatusBarItemProps): React.ReactElement | null {
  const syncPath = useProjectSyncPath()
  const snapshot = useGitStore((state) => state.snapshot)
  const customRoot = useWorkspaceStore((s) =>
    s.settingsSnapshot?.customSpace ? s.settingsSnapshot.workspacePath : undefined,
  )
  const loading = useGitStore((state) => state.loading)
  const error = useGitStore((state) => state.error)
  const refresh = useGitStore((state) => state.refresh)
  const openOperationDialog = useGitStore((state) => state.openOperationDialog)
  const operation = useGitStore((state) => state.operation)
  const operationError = useGitStore((state) => state.operationError)
  const remote = useGitRemoteState(workspacePath)
  const sync = useGitStore((state) => state.sync)
  const result = useGitStore((state) => state.syncResult)
  const phase = snapshot?.syncPhase
  const syncing = operation === 'sync' || Boolean(phase)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useFloatingSurfaceRegistration(open)
  useEscapeDismiss(open, () => {
    setOpen(false)
    triggerRef.current?.focus()
  })

  useEffect(() => {
    setOpen(false)
  }, [workspacePath])

  useEffect(() => {
    if (!workspacePath) return
    const handleFocus = (): void => {
      void refresh()
    }
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [refresh, workspacePath])

  useEffect(() => {
    if (!open) return
    return listenForOutsideActivation(rootRef, null, () => setOpen(false))
  }, [open])

  useEffect(() => {
    if (operation === 'sync') setOpen(true)
  }, [operation])

  useEffect(() => {
    if (!syncing) return
    // Only sample the local service while an explicit sync runs. Never schedule a transfer.
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async (): Promise<void> => {
      await refresh()
      if (!stopped) timer = setTimeout(() => void poll(), 400)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [syncing, refresh, workspacePath])

  if (
    !workspacePath ||
    !snapshot ||
    snapshot.workspacePath !== workspacePath ||
    snapshot.availability !== 'available'
  )
    return null

  const branchLabel = getGitBranchLabel(snapshot)
  const counts = [
    snapshot.ahead ? `↑${snapshot.ahead}` : '',
    snapshot.behind ? `↓${snapshot.behind}` : '',
  ]
    .filter(Boolean)
    .join(' ')
  const dirty = snapshot.changeCount > 0
  const firstPush = needsInitialSpacePush(snapshot, customRoot)
  const warning =
    open &&
    dirty &&
    bigChangeWarning(
      snapshot,
      snapshot.changes.map((change) => change.path),
      remote.prefs.commitWarning,
    )
  const lastResult = result?.snapshot.revision === snapshot.revision ? result : null
  const reason = snapshot.detached
    ? 'detached HEAD，请使用 Terminal'
    : snapshot.conflictedCount
      ? '存在冲突文件，请先在 Terminal 处理'
      : !snapshot.upstream
        ? '未设置上游'
        : snapshot.upstreamProtocol === 'ssh'
          ? 'SSH 上游请在 Terminal 同步'
          : snapshot.upstreamProtocol !== 'https'
            ? '一键同步需要 HTTPS 上游'
            : ''
  const busy = syncing || !!operation || remote.checking || remote.pulling
  const stage = phase
    ? { commit: '正在提交…', fetch: '正在检查远端…', pull: '正在拉取…', push: '正在推送…' }[phase]
    : '正在同步…'
  const action = syncing
    ? stage
    : firstPush
      ? dirty
        ? '提交并推送…'
        : '推送…'
      : dirty
        ? '提交并同步…'
        : lastResult?.errorCode === 'PUSH_FAILED'
          ? '重试一键同步'
          : '一键同步'
  const runSync = (): void => {
    setOpen(true)
    if (reason || busy) return
    if (dirty || firstPush) {
      setOpen(false)
      openOperationDialog('commit', !firstPush)
    } else void sync()
  }

  const lineStatsText =
    snapshot.additions > 0 || snapshot.deletions > 0
      ? `+${snapshot.additions} -${snapshot.deletions}${snapshot.lineStatsIncomplete ? '*' : ''}`
      : ''
  const triggerTitle = [branchLabel, `${snapshot.changeCount} 个变更`, lineStatsText]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="git-status-root" ref={rootRef}>
      <button
        {...contextProps}
        ref={triggerRef}
        type="button"
        className={`status-bar-item git-status-trigger ${open ? 'active' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-overflow="Git 状态"
        title={triggerTitle}
        onClick={() => {
          setOpen((value) => !value)
          if (!open) void refresh()
        }}
      >
        <IconBranch size={13} />
        <span className="status-bar-text">{branchLabel}</span>
        {dirty && (
          <span className="git-status-change-count" aria-label={`${snapshot.changeCount} 个变更`}>
            {snapshot.changeCount}
          </span>
        )}
      </button>

      {(counts || syncing) && (
        <button
          type="button"
          className="status-bar-item git-sync-split"
          disabled={busy}
          data-overflow={`Git · ${syncing ? stage : action} ${counts}`}
          aria-label={`${action} ${counts}`}
          title={reason || action}
          onClick={runSync}
        >
          <span className={syncing ? 'git-sync-spinning' : undefined}>{syncing ? '↻' : '⇄'}</span>{' '}
          {syncing ? stage : counts}
        </button>
      )}

      {open && (
        <div className="git-status-popover" role="dialog" aria-label="Git 状态">
          <div className="git-status-popover-header">
            <div className="git-status-popover-title">
              <strong>Git</strong>
              <small>手动 Git</small>
            </div>
            <button
              type="button"
              className="git-status-refresh"
              disabled={loading || busy}
              onClick={() => void refresh()}
              aria-label="刷新本机"
              title="仅重读本机 Git 状态"
            >
              <IconRefresh size={14} /> 刷新本机
            </button>
          </div>

          <button
            type="button"
            className="git-status-row git-status-row-button"
            onClick={() => {
              setOpen(false)
              openOperationDialog('changes')
            }}
          >
            <span>变更</span>
            <span className="git-status-change-summary">
              {dirty ? formatGitChangeSummary(snapshot) : '工作区干净'}
              {lineStatsText && (
                <span className="git-popover-lines" title="Git 可计算的已知增删行数">
                  <span className="additions">+{snapshot.additions}</span>
                  <span className="deletions">-{snapshot.deletions}</span>
                  {snapshot.lineStatsIncomplete && <span aria-label="行数统计不完整">*</span>}
                </span>
              )}{' '}
              <IconChevronRight size={12} />
            </span>
          </button>
          <GitStatusRow label="仓库" value={snapshot.repositoryName ?? '未知'} />
          <GitStatusRow label="分支" value={branchLabel} />
          <div className="git-status-row">
            <span>上游</span>
            <div className="git-sync-upstream">
              <span>{formatGitUpstream(snapshot)}</span>
              <button
                className="git-sync-link"
                disabled={busy || !!reason}
                onClick={() => void checkRemoteUpdates(workspacePath, 'manual', true)}
              >
                {remote.checking ? '检查中…' : '检查远端'}
              </button>
            </div>
          </div>
          <div className="git-sync-checked">
            {snapshot.checkedAt
              ? `上次检查：${new Date(snapshot.checkedAt).toLocaleString()}`
              : '本次打开后尚未检查远端'}
          </div>
          {syncing && (
            <ol className="git-sync-stages" aria-label="同步进度">
              {(['fetch', 'pull', 'push'] as const).map((step, i) => (
                <li key={step} aria-current={step === phase ? 'step' : undefined}>
                  {['检查远端', '拉取更新', '推送提交'][i]} {step === phase ? ' · 进行中' : ''}
                </li>
              ))}
            </ol>
          )}
          {warning && (
            <div className="git-sync-note git-sync-warning">
              本次改动删除 {warning.deletedLines} 行、{warning.deletedFiles} 个文件，提交前请核对。
            </div>
          )}
          {reason && <div className="git-sync-note">{reason}</div>}
          {(error || operationError || remote.error) && (
            <div className="git-status-error">{error || operationError || remote.error}</div>
          )}
          {!syncing && !reason && lastResult && (
            <div
              className={lastResult.success ? 'git-sync-note git-sync-success' : 'git-status-error'}
              role="status"
            >
              {lastResult.success ? `上次操作：${lastResult.message}` : lastResult.message}
              {lastResult.conflictPaths?.length ? (
                <ul>
                  {lastResult.conflictPaths.map((path) => (
                    <li key={path}>{path}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
          <div className="git-sync-actions">
            <button
              type="button"
              className="git-status-primary-action enabled"
              disabled={busy || !!reason}
              onClick={runSync}
            >
              {action}
              {!syncing && !dirty && counts ? `（${counts}）` : ''}
            </button>
            {dirty && !snapshot.conflictedCount && !snapshot.detached && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setOpen(false)
                  openOperationDialog('commit')
                }}
              >
                仅提交…
              </button>
            )}
          </div>
          <footer>
            {syncPath === workspacePath && (
              <button
                className="git-sync-link"
                onClick={() => {
                  setOpen(false)
                  openProjectSyncSettings(workspacePath)
                }}
              >
                同步设置与记录…
              </button>
            )}
            <button
              className="git-sync-link"
              onClick={() => void copyGitSyncDiagnostic(workspacePath)}
            >
              复制诊断
            </button>
          </footer>
        </div>
      )}
    </div>
  )
}

function GitStatusRow({
  label,
  value,
  valueClassName,
}: {
  label: string
  value: string
  valueClassName?: string
}): React.ReactElement {
  return (
    <div className="git-status-row">
      <span>{label}</span>
      <span className={valueClassName} title={value}>
        {value}
      </span>
    </div>
  )
}
