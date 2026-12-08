import { useEffect } from 'react'
import { create } from 'zustand'
import {
  DEFAULT_GIT_SYNC_PREFS,
  GIT_FETCH_INTERVAL_MS,
  type GitSyncPrefs,
  type GitSyncTrigger,
  type GitTransferSnapshot,
} from '@shared/git'
import { useGitStore } from '../../stores/git-store'

/**
 * 已有 Git 仓库的「检查远端更新」与「快进拉取」（切片 2）。状态只是界面投影：仓库事实由
 * GitWorkspaceService 读取，偏好由主进程校验并存本机。检查只做 fetch，从不改动工作区；
 * 拉取只在你核对差异后、工作区干净且能快进时执行。
 */
interface RemoteState {
  prefs: GitSyncPrefs
  prefsLoaded: boolean
  checking: boolean
  pulling: boolean
  /** Result of the last check: what the upstream has that this branch does not. */
  check?: GitTransferSnapshot
  checkedAt?: string
  error?: string
  notice?: string
}

const empty: RemoteState = {
  prefs: DEFAULT_GIT_SYNC_PREFS,
  prefsLoaded: false,
  checking: false,
  pulling: false,
}
const useStore = create<Record<string, RemoteState>>(() => ({}))
const patch = (path: string, value: Partial<RemoteState>) =>
  useStore.setState((s) => ({ [path]: { ...(s[path] ?? empty), ...value } }))

export function useGitRemoteState(path: string | null): RemoteState {
  return useStore((s) => (path ? s[path] : undefined)) ?? empty
}

export async function loadGitSyncPrefs(path: string): Promise<GitSyncPrefs> {
  const prefs = await window.cclinkStudio.git.getSyncPrefs(path).catch(() => DEFAULT_GIT_SYNC_PREFS)
  patch(path, { prefs, prefsLoaded: true })
  return prefs
}

export async function saveGitSyncPrefs(path: string, next: Partial<GitSyncPrefs>): Promise<void> {
  // Never write defaults over saved choices that have not been read yet.
  if (!useStore.getState()[path]?.prefsLoaded) await loadGitSyncPrefs(path)
  const before = (useStore.getState()[path] ?? empty).prefs
  const prefs = { ...before, ...next }
  patch(path, { prefs })
  try {
    patch(path, { prefs: await window.cclinkStudio.git.setSyncPrefs(path, prefs) })
  } catch (error) {
    // Show what is really saved, not the choice that failed.
    patch(path, { prefs: before })
    throw error
  }
}

/** Read-only: fetch the upstream and list what it would bring. Never touches the worktree. */
export async function checkRemoteUpdates(
  path: string,
  trigger: GitSyncTrigger = 'manual',
  httpsUpstreamOnly?: true,
): Promise<boolean> {
  const state = useStore.getState()[path] ?? empty
  if (state.checking || state.pulling) return false
  patch(path, { checking: true, error: undefined, notice: undefined })
  try {
    const result = await window.cclinkStudio.git.transfer({
      action: 'fetch',
      httpsUpstreamOnly,
      workspacePath: path,
      trigger,
    })
    if (!result.success) throw Error(result.error.message)
    patch(path, { checking: false, check: result.snapshot, checkedAt: result.snapshot.checkedAt })
    await refreshGit(path)
    return true
  } catch (e) {
    // Automatic checks stay quiet; the failure is in 最近同步记录.
    patch(path, {
      checking: false,
      error: trigger === 'manual' ? (e instanceof Error ? e.message : String(e)) : state.error,
    })
    return false
  }
}

/** Fast-forward exactly the reviewed head → target; refused when local work or history differs. */
export async function pullReviewed(path: string): Promise<boolean> {
  const state = useStore.getState()[path] ?? empty
  const check = state.check
  if (!check || state.pulling) return false
  patch(path, { pulling: true, error: undefined, notice: undefined })
  try {
    const result = await window.cclinkStudio.git.transfer({
      action: 'pull',
      workspacePath: path,
      trigger: 'manual',
      expectedHead: check.head,
      expectedTarget: check.target,
    })
    if (!result.success) throw Error(result.error.message)
    patch(path, {
      pulling: false,
      check: undefined,
      notice: `已快进到远端版本 ${result.snapshot.head.slice(0, 7)}，工作区原有内容未改动。`,
    })
    await refreshGit(path)
    return true
  } catch (e) {
    patch(path, { pulling: false, error: e instanceof Error ? e.message : String(e) })
    await refreshGit(path)
    return false
  }
}

async function refreshGit(path: string): Promise<void> {
  const store = useGitStore.getState()
  if (store.workspacePath === path) await store.refresh()
}

/** Why a reviewed pull cannot run now, or null when it can. */
export function pullBlockedReason(check: GitTransferSnapshot): string | null {
  if (check.head === check.target) return '已经是最新版本'
  if (check.diverged) return '本地有未推送的提交或与远端分叉；请在 Terminal 中处理分支后再拉取'
  if (check.localChanges.trim())
    return '有未提交或未跟踪的本地内容；先提交或处理后再拉取，Studio 不会覆盖它们'
  if (check.diffTruncated) return '差异超过预览范围；请在 Terminal 中完整审阅后处理'
  return null
}

/**
 * 自动只读检查远端更新：按本机偏好（默认关闭）。只在 Git 仓库、窗口可见时运行；失败安静，
 * 记录在最近同步记录里。
 */
export function useGitFetchSchedule(path: string | null): void {
  const interval = useGitRemoteState(path).prefs.fetchInterval
  useEffect(() => {
    if (path) void loadGitSyncPrefs(path)
  }, [path])
  useEffect(() => {
    if (!path || interval === 'off') return
    const visible = () => document.visibilityState === 'visible'
    void checkRemoteUpdates(path, 'workspace-enter')
    const every = GIT_FETCH_INTERVAL_MS[interval]
    if (!every) return
    const timer = window.setInterval(() => {
      if (visible()) void checkRemoteUpdates(path, interval === 'hourly' ? 'hourly' : 'scheduled')
    }, every)
    return () => window.clearInterval(timer)
  }, [path, interval])
}
