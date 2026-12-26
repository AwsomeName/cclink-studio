import { useCustomNavigation } from '../personal-app/custom-navigation'
import { useSyncExternalStore } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { useGitStore } from '../../stores/git-store'
import { useFsStore } from '../../stores/fs-store'
import { useTabStore } from '../../stores/tab-store'
import { useEditorStore } from '../../stores/editor-store'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../stores/workspace-store'
import { briefDrafts, subscribeBriefDraft } from '../workspace-open/workspace-brief-draft'
import { useGitRemoteState } from './git-remote-updates'
import { useProjectSyncPath } from './ProjectSyncCard'
import { homeGitStatus } from './home-git-status'
import { projectSyncLabel, useProjectSync } from './project-sync-view-state'
import {
  useActiveLocalRoot,
  currentLocalRoot,
  refreshProjectTree,
} from '../workspace-open/project-tools'

export function useProjectTools(reread?: () => void | Promise<void>, dirty = false, busy = false) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const generation = useWorkspaceStore((s) => s.generation)
  const refreshing = useWorkspaceStore((s) => s.refreshing)
  const drafting = useWorkspaceStore((s) => s.homeDrafting)
  const target = { ref, generation }
  const root = useActiveLocalRoot()
  const custom = useCustomNavigation((s) =>
    s.current?.root === root && s.current.generation === generation ? s.current : undefined,
  )
  const git = useGitStore((s) =>
    (ref.kind === 'remote' ? s.remoteRef === ref : !!root && s.workspacePath === root)
      ? s.snapshot
      : null,
  )
  const remoteFailure = useGitStore((s) => (s.remoteRef === ref ? s.remoteFailure : null))
  const status = useWorkspaceStore((s) => s.remoteStatus)
  const remoteLabel =
    status?.state === 'offline'
      ? '设备离线'
      : status?.capabilities.git?.read
        ? remoteFailure === 'not-repository'
          ? '未建仓'
          : remoteFailure === 'outside'
            ? '非仓库根目录'
            : remoteFailure === 'unsupported'
              ? '暂不支持'
              : remoteFailure
                ? '读取失败'
                : git
                  ? git.changeCount + ' 个改动 · 远程只读'
                  : '读取中…'
        : status === undefined
          ? '检查中…'
          : status === null
            ? '连接失败'
            : '暂不支持'
  const operation = useGitStore((s) => (root && s.workspacePath === root ? s.operation : null))
  const error = useGitStore((s) => (root && s.workspacePath === root ? s.error : null))
  const syncPath = useProjectSyncPath()
  const project = useProjectSync(syncPath)
  const remote = useGitRemoteState(root)
  const key = workspaceRefKey(ref)
  const briefDirty = useSyncExternalStore(
    subscribeBriefDraft,
    () => !!key && !!briefDrafts.get(key)?.dirty,
  )
  const tabsDirty = useTabStore((s) =>
    s.tabs.some((t) => t.dirty && (!t.workspaceRef || workspaceRefKey(t.workspaceRef) === key)),
  )
  const filesDirty = useEditorStore(
    (s) =>
      !!root &&
      Object.entries(s.files).some(([path, file]) => file.dirty && path.startsWith(root + '/')),
  )
  const unsaved =
    dirty || !!custom?.state.dirty || drafting || briefDirty || tabsDirty || filesDirty
  const pending =
    busy ||
    !!custom?.busy ||
    refreshing ||
    !!operation ||
    !!git?.syncPhase ||
    !!project.busy ||
    remote.pulling
  async function refresh() {
    const current = () => isWorkspaceTargetCurrent(target)
    if (!current() || ref.kind === 'global' || useWorkspaceStore.getState().refreshing) return
    const toast = useToastStore.getState().show
    useWorkspaceStore.setState({ refreshing: true })
    try {
      if (ref.kind === 'remote') {
        await Promise.all([
          refreshProjectTree(ref),
          useWorkspaceStore.getState().refreshRemoteStatus(),
        ])
      } else {
        const fs = useFsStore.getState()
        if (!root || currentLocalRoot() !== root || fs.switchingPath)
          throw Error('项目正在切换，请稍后再试')
        const store = useGitStore.getState()
        const tab = useTabStore.getState().getActiveTab()
        await Promise.all([
          refreshProjectTree(ref),
          store.workspacePath === root ? store.refresh() : store.loadWorkspace(root),
          tab?.settingsSection === 'workspace'
            ? undefined
            : useWorkspaceStore.getState().refreshSettings(),
          reread ? reread() : custom?.serviceAction('refresh'),
        ])
      }
      if (!current()) return
      useWorkspaceStore.setState((s) => ({ homeRevision: s.homeRevision + 1 }))
      if (ref.kind === 'remote') {
        toast('已请求刷新远程项目，未拉取或推送', 'info')
        return
      }
      const failure =
        useGitStore.getState().error || useWorkspaceStore.getState().settingsSnapshot?.error
      if (failure) throw Error(failure)
      toast(unsaved ? '已刷新本地项目，保留未保存的内容' : '已刷新本地项目', 'success')
    } catch (e) {
      if (current()) toast(String(e), 'error')
    } finally {
      if (current()) useWorkspaceStore.setState({ refreshing: false })
    }
  }
  const label = refreshing
    ? '正在刷新…'
    : !root
      ? ref.kind === 'remote'
        ? remoteLabel
        : '正在切换项目…'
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
  return { target, root, syncPath, git, unsaved, pending, refresh, label, remoteLabel }
}
