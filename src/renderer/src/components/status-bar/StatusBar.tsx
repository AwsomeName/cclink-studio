import { isFixedSpacePath } from '@shared/fixed-spaces'
import { UploadDialog } from '../../features/cloud-storage/UploadDialog'
import { cloudSize } from '@shared/cloud-storage'
import { openDrive } from '../../features/cloud-storage/navigation'
import { useDriveStatus } from '../../features/cloud-storage/cloud-storage-store'
import { useRemoteWorkspaceStatus } from '../../features/workspace-open/use-remote-workspace-status'
import { isAutomaticInstallPhase } from '@shared/update'
import { useImageDownloadNotifications } from '../../features/browser/image-download-notifications'
import { useProjectTools } from '../../features/project-sync/use-project-tools'
import { ProjectSyncButton } from '../../features/project-sync/ProjectSyncButton'
import { useGitStore } from '../../stores/git-store'
import {
  DiarySyncStatus,
  useDiarySyncSchedule,
} from '../../features/workspace-open/DiarySyncStatus'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { openDiarySync } from '../../features/workspace-open/open-diary-sync'
import { RunningWork } from './RunningWork'
import { KaggleBadge } from '../../features/hosts/KaggleBadge'
import { ModalBadge } from '../../features/hosts/ModalHostOverview'
import { ColabBadge } from '../../features/hosts/ColabHostOverview'
import { TransferStatus } from '../../features/hosts/TransferEntry'
import { HostStatusItem } from '../../features/hosts/HostStatusItem'
import { ProjectSyncStatus, useProjectSyncPath } from '../../features/project-sync/ProjectSyncCard'
import { useGitFetchSchedule } from '../../features/project-sync/git-remote-updates'
import {
  useProjectSync,
  useProjectSyncSchedule,
} from '../../features/project-sync/project-sync-view-state'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { VoiceBarTopbarEntry } from '../../features/voice-bar/VoiceBarTopbarEntry'
import { TtsStatusPlayer } from '../../features/local-tts/TtsStatusPlayer'
import { VoiceInputStatusItem } from '../../features/voice-input/VoiceInput'
import {
  useFsStore,
  useTabStore,
  useUpdateStore,
  useWorkspaceStore,
  useGitBackupStore,
} from '../../stores'
import {
  IconChevronDown,
  IconClipboard,
  IconFolder,
  IconProjects,
  IconCloudDownload,
  IconBranch,
} from '../common/Icons'
import { Toast, useToastStore } from '../common/Toast'
import { useRemoteProjectName } from '../../features/workspace-open/project-name'
import { workspaceRefKey } from '../../../../shared/workspace-ref'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import './update-status.css'
import { UpdatePanel } from '../update/UpdatePanel'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import { useCommandStore } from '../../stores/command-store'
import { GitStatusBarItem } from './GitStatusBarItem'
import { AiStatusBarItem } from './AiStatusBarItem'
import { RecordingStatusItem } from './RecordingStatusItem'
import { StatusBarMore, useStatusBarLayout } from './StatusBarMore'
import { StatusBarVersion } from './StatusBarVersion'
import { StatusBarClock } from './StatusBarClock'
import { getGitBranchLabel } from './git-status-view-model'
import { GitOperationDialog } from './GitOperationDialog'
import { useEscapeDismiss } from '../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../common/floating-surface-registry'
import { RemoteDesktopStatusItem } from '../../features/remote-desktop/desktop-controls'
import { QuotaStatusItem } from '../../features/runtime-quota/QuotaStatusItem'

export function StatusBar(): React.ReactElement {
  useImageDownloadNotifications()
  const bar = useStatusBarLayout()
  const activeTab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  const drive = useDriveStatus()
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const activeWorkspaceName = useRemoteProjectName(activeWorkspaceRef)
  const projectSettings = useWorkspaceStore((s) => s.settingsSnapshot)
  const { root: workspacePath, refresh, git, remoteLabel } = useProjectTools()
  const remoteStatus = useWorkspaceStore((s) => s.remoteStatus)
  const canReadRemote =
    remoteStatus?.state === 'online' &&
    remoteStatus.compatibility !== 'upgrade-required' &&
    remoteStatus.capabilities.git?.read === true
  const remoteRef =
    canReadRemote && activeWorkspaceRef.kind === 'remote' ? activeWorkspaceRef : null
  const remoteSnapshot = remoteRef ? git : null
  const remoteTitle = remoteSnapshot
    ? getGitBranchLabel(remoteSnapshot) + ' · ' + remoteSnapshot.changeCount + ' 个改动 · 远程只读'
    : 'Git · ' + remoteLabel
  // A confirmed sync may outlive its sidebar, settings or home popover.
  const result = useGitStore((s) =>
    workspacePath && s.workspacePath === workspacePath ? s.syncResult : null,
  )
  const previous = useRef(result)
  useEffect(() => {
    if (result !== previous.current && result?.success) void refresh()
    previous.current = result
  }, [result])
  const generation = useWorkspaceStore((s) => s.generation)
  useRemoteWorkspaceStatus()
  const switchingPath = useFsStore((s) => s.switchingPath)
  const updateSnapshot = useUpdateStore((state) => state.snapshot)
  const openUpdatePanel = useUpdateStore((state) => state.openPanel)
  const installAndRestart = useUpdateStore((state) => state.installAndRestart)
  const installBusy = useUpdateStore((state) => state.installBusy)
  const updating =
    updateSnapshot.readyCheck === 'checking' ||
    installBusy ||
    isAutomaticInstallPhase(updateSnapshot.phase)
  const updateLabel =
    installBusy && updateSnapshot.phase === 'readyToInstall'
      ? '检查工作台…'
      : getUpdateStatusLabel(updateSnapshot)
  const canInstall =
    updateSnapshot.phase === 'readyToInstall' && updateSnapshot.canInstallAutomatically
  const showToast = useToastStore((s) => s.show)
  const gitBusy = useGitBackupStore((s) => s.busy)
  const gitError = useGitBackupStore((s) => s.error)
  const showGitDialog = useGitBackupStore(
    (s) => !!workspacePath && s.workspacePath === workspacePath && s.dialogOpen,
  )
  const repositoryInput = useGitBackupStore((s) => s.repositoryInput)
  const loadGitWorkspace = useGitBackupStore((s) => s.loadWorkspace)
  const submitFirstGitBackup = useGitBackupStore((s) => s.submitFirstBackup)
  const setRepositoryInput = useGitBackupStore((s) => s.setRepositoryInput)
  const closeGitDialog = useGitBackupStore((s) => s.closeDialog)
  const showContextMenu = useContextMenuStore((s) => s.show)
  const executeCommand = useCommandStore((s) => s.executeCommand)

  const spaces = useFixedSpacesStore((s) => s.spaces)
  const personal = spaces?.personal
  const driveLabel = [
    '云盘',
    drive?.activeCount ? drive.activeCount + ' 项传输' : '',
    drive?.quotaPaused ? '配额暂停' : drive?.pausedCount ? drive.pausedCount + ' 项待处理' : '',
    drive?.reason ? '连接异常' : !drive?.connected ? '待核验' : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const diaryPath =
    activeWorkspaceRef.kind === 'local' &&
    personal?.diaryRootConfirmed &&
    activeWorkspaceRef.path === personal.workspacePath &&
    projectSettings?.settings.type === 'diary' &&
    projectSettings.workspacePath === personal.workspacePath
      ? personal.workspacePath
      : null
  useDiarySyncSchedule(diaryPath)
  const projectSyncPath = useProjectSyncPath()
  useProjectSyncSchedule(projectSyncPath)
  const projectSync = useProjectSync(projectSyncPath)
  // Like My Space, a project that is not a Git repository always shows its sync state
  // (“未设置同步” included); a folder that is already a Git repository keeps the Git item.
  const gitAvailability = useGitStore((s) =>
    s.snapshot && s.snapshot.workspacePath === workspacePath ? s.snapshot.availability : undefined,
  )
  const workspaceKey = workspaceRefKey(activeWorkspaceRef)
  // A folder that is already a Git repository: optional read-only checks of the upstream.
  useGitFetchSchedule(
    gitAvailability === 'available' && !projectSync.snapshot?.remoteUrl ? workspacePath : null,
  )

  useFloatingSurfaceRegistration(showGitDialog)
  useEscapeDismiss(showGitDialog, closeGitDialog)

  const showStatusMenu = (
    itemId: string,
    element: HTMLElement,
    position?: { x: number; y: number },
  ): void => {
    const target = { kind: 'status-item' as const, workspaceKey, itemId }
    showContextMenu(
      position
        ? { target, x: position.x, y: position.y, focusReturn: element }
        : buildKeyboardContextMenuInput(target, element),
    )
  }

  const statusContextProps = (itemId: string) => ({
    'data-status-item': itemId,
    tabIndex: 0,
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault()
      showStatusMenu(itemId, event.currentTarget, { x: event.clientX, y: event.clientY })
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
      event.preventDefault()
      showStatusMenu(itemId, event.currentTarget)
    },
  })

  const copyVersion = async (): Promise<void> => {
    const result = await executeCommand('status.copyValue', {
      source: 'toolbar',
      target: { kind: 'status-item', workspaceKey, itemId: 'edition' },
    })
    if (!result.ok) showToast(result.message ?? '复制版本信息失败', 'error')
  }

  useEffect(() => {
    // A return to the same directory is a new activation, even if React
    // coalesces several switches. Drop the old confirmations synchronously.
    useGitStore.getState().closeOperationDialog()
    closeGitDialog()
    void loadGitWorkspace(workspacePath)
  }, [loadGitWorkspace, workspacePath, generation, closeGitDialog])

  useLayoutEffect(() => {
    // Clear the previous binding before any remote view can paint the old snapshot.
    // A fresh capability check must retry Git even when React batches both status updates.
    void useGitStore.getState().loadWorkspace(workspacePath, remoteRef)
  }, [workspacePath, remoteRef, generation, remoteStatus])

  const handleFirstGitBackup = async (): Promise<void> => {
    const result = await submitFirstGitBackup()
    if (result && useWorkspaceStore.getState().generation === generation)
      showToast(result.message, result.success ? 'success' : 'error')
  }

  return (
    <>
      <div className="status-bar" ref={bar}>
        <div className="status-bar-left">
          <RunningWork
            contextProps={
              activeWorkspaceRef.kind === 'local' ? statusContextProps('workspace') : undefined
            }
          />
          <span className="status-bar-sep" aria-hidden="true" />
          {switchingPath && (
            <span
              className="status-bar-item status-bar-workspace-switch"
              title={switchingPath}
              {...statusContextProps('workspace-switch')}
            >
              <IconProjects size={12} />
              <span className="status-bar-text">
                正在切换到 {switchingPath.split('/').filter(Boolean).at(-1) ?? switchingPath}...
              </span>
            </span>
          )}

          <span
            className="status-bar-item status-bar-workspace"
            title={workspaceKey ?? '未归档'}
            {...statusContextProps('workspace')}
          >
            <IconFolder size={12} />
            <span className="status-bar-text">
              {activeWorkspaceRef.kind === 'local' &&
              activeWorkspaceRef.path === personal?.workspacePath
                ? '我的空间'
                : activeWorkspaceRef.kind === 'local' &&
                    projectSettings?.workspacePath === activeWorkspaceRef.path
                  ? projectSettings.settings.name
                  : activeWorkspaceName}
            </span>
          </span>

          <ColabBadge />
          <ModalBadge />
          <KaggleBadge />
          <HostStatusItem />
          {projectSettings?.settings.type === 'diary' && <AiStatusBarItem />}
          {activeWorkspaceRef.kind === 'remote' ? (
            <ProjectSyncButton
              className="status-bar-item status-remote-git"
              data-overflow={remoteTitle}
              placement="top-start"
              title={remoteTitle}
            >
              <IconBranch size={12} />
              {remoteSnapshot ? (
                <>
                  <span className="status-bar-text">{getGitBranchLabel(remoteSnapshot)}</span>
                  {remoteSnapshot.changeCount > 0 && (
                    <span className="git-status-change-count">{remoteSnapshot.changeCount}</span>
                  )}
                </>
              ) : (
                <span>
                  Git<span className="status-git-reason"> · {remoteLabel}</span>
                </span>
              )}
              <IconChevronDown size={11} />
            </ProjectSyncButton>
          ) : diaryPath ? (
            <DiarySyncStatus
              workspacePath={diaryPath}
              onOpenGit={() => openDiarySync(activeWorkspaceRef)}
            />
          ) : projectSyncPath &&
            (projectSync.snapshot?.remoteUrl ||
              projectSync.busy ||
              (projectSync.loaded && gitAvailability === 'not-repository')) ? (
            <ProjectSyncStatus path={projectSyncPath} />
          ) : (
            <GitStatusBarItem
              workspacePath={workspacePath}
              contextProps={statusContextProps('git')}
            />
          )}
          <VoiceInputStatusItem />

          {activeTab?.type === 'remote-desktop' && <RemoteDesktopStatusItem tab={activeTab} />}
          <QuotaStatusItem />
        </div>

        <div className="status-bar-center">
          <StatusBarClock />
          <Toast />
        </div>

        <div className="status-bar-right">
          <TransferStatus />
          <UploadDialog />
          {drive?.authorized && workspacePath && !isFixedSpacePath(spaces, workspacePath) && (
            <button
              className="status-bar-item"
              title={
                '打开 Google Drive 云盘 · ' +
                drive.alias +
                ' · ' +
                cloudSize(drive.usage) +
                ' / ' +
                cloudSize(drive.limit)
              }
              onClick={() => openDrive(workspacePath)}
            >
              ☁ {driveLabel}
            </button>
          )}
          <div id="status-local-quota" />
          <TtsStatusPlayer />
          <VoiceBarTopbarEntry status />
          <RecordingStatusItem
            workspacePath={
              activeWorkspaceRef.kind === 'local' && !switchingPath ? activeWorkspaceRef.path : null
            }
          />

          <button
            type="button"
            className="status-bar-item framework-diagnostics-status"
            data-overflow="复制框架日志"
            onClick={() =>
              void executeCommand('diagnostics.copyFrameworkLogs', { source: 'toolbar' })
            }
            title="复制工作台框架和本机 Codex 启动诊断，不含会话正文"
            aria-label="框架日志"
            {...statusContextProps('framework-diagnostics')}
          >
            <IconClipboard size={12} />
            <span className="status-bar-text">框架日志</span>
          </button>

          <button
            type="button"
            className={`status-bar-item update-badge phase-${updateSnapshot.phase}`}
            data-overflow={updateLabel}
            disabled={updating}
            onClick={canInstall ? () => void installAndRestart() : openUpdatePanel}
            {...statusContextProps('update')}
            title={
              updating
                ? updateLabel
                : canInstall
                  ? '后台准备更新，完成后自动重启 Studio'
                  : '检查和下载 CCLink Studio 更新'
            }
            aria-label={updateLabel}
          >
            <IconCloudDownload size={13} />
            <span className="status-bar-text" role="status">
              {updateLabel}
            </span>
          </button>

          {canInstall && !updating && (
            <button
              type="button"
              className="status-bar-item update-details"
              data-overflow="查看更新详情"
              title="查看更新详情"
              aria-label="查看更新详情"
              onClick={openUpdatePanel}
            >
              <IconChevronDown size={12} />
            </button>
          )}

          <StatusBarMore
            bar={bar}
            contextProps={statusContextProps}
            onCopyVersion={() => void copyVersion()}
          />
          <StatusBarVersion contextProps={statusContextProps('edition')} />
        </div>
      </div>

      {(workspacePath || remoteRef) && (
        <GitOperationDialog key={generation} remoteRef={remoteRef} />
      )}

      {showGitDialog && (
        <div className="git-backup-dialog-overlay" onMouseDown={closeGitDialog}>
          <form
            className="git-backup-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="git-backup-dialog-title"
            onMouseDown={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault()
              void handleFirstGitBackup()
            }}
          >
            <h2 id="git-backup-dialog-title">备份到 Git</h2>
            <p>填写完整远程仓库地址，或者只填写 GitHub 项目名。</p>
            <input
              autoFocus
              value={repositoryInput}
              maxLength={2048}
              placeholder="my-project 或 https://github.com/user/repo.git"
              onChange={(event) => setRepositoryInput(event.target.value)}
            />
            {gitError && <div className="git-backup-dialog-error">{gitError}</div>}
            <div className="git-backup-dialog-actions">
              <button type="button" onClick={closeGitDialog}>
                取消
              </button>
              <button type="submit" disabled={gitBusy || !repositoryInput.trim()}>
                {gitBusy ? '备份中…' : '备份当前全部变更'}
              </button>
            </div>
          </form>
        </div>
      )}
      <UpdatePanel />
    </>
  )
}

function getUpdateStatusLabel(
  snapshot: ReturnType<typeof useUpdateStore.getState>['snapshot'],
): string {
  switch (snapshot.phase) {
    case 'checking':
      return '检查更新中…'
    case 'available':
      return `可更新至 v${snapshot.availableRelease?.version ?? ''}`
    case 'downloading':
      return `下载更新 ${Math.round((snapshot.progress?.fraction ?? 0) * 100)}%`
    case 'verifying':
      return '校验更新中…'
    case 'readyToInstall':
      if (!snapshot.canInstallAutomatically) return '更新已下载'
      return snapshot.error && !snapshot.readyCheck && !snapshot.newerRelease
        ? '重试安装'
        : '安装并重启'
    case 'checkingInstaller':
      return '1/3 校验安装包 · 完成后重启'
    case 'copyingUpdate':
      return '2/3 复制新版 · 完成后重启'
    case 'verifyingUpdate':
      return '3/3 验证新版 · 完成后重启'
    case 'savingWorkspace':
      return '保存工作台…'
    case 'installing':
      return '正在重启…'
    case 'failed':
      return '更新失败'
    default:
      return '检查更新'
  }
}
