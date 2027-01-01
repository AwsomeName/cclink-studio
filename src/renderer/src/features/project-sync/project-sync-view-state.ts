import { createForegroundSyncScheduler } from '../../utils/foreground-sync-scheduler'
import { useEffect, useRef } from 'react'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { openDiarySync } from '../workspace-open/open-diary-sync'
import { currentLocalRoot } from '../workspace-open/project-tools'
import { create } from 'zustand'
import {
  PROJECT_SYNC_SECTION,
  type GitSyncTrigger,
  type GitTransferInput,
  type GitTransferSnapshot,
  type ProjectSyncPreview,
} from '@shared/git'
import { useTabStore } from '../../stores/tab-store'
import { useFsStore } from '../../stores/fs-store'
import {
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
  type WorkspaceTarget,
} from '../../stores/workspace-store'
import { showWorkspaceHome } from '../workspace-open/workspace-home-navigation'
import { loadGitSyncPrefs, useGitRemoteState } from './git-remote-updates'

/** Renderer view of project sync (ADR 0026). The main process owns the state; this mirrors it. */
export interface ProjectSyncState {
  loaded: boolean
  busy?: boolean
  error?: string
  errorCode?: string
  snapshot?: GitTransferSnapshot | null
  pending?: boolean
  preview?: ProjectSyncPreview
  /** The user chose 暂不同步 on this computer; the one-time choice is not asked again. */
  deferred?: boolean
}

/** Renderer-owned record of the one-time 同步 choice; the sync state itself stays in 'project-sync'. */
export const PROJECT_SYNC_CHOICE_SECTION = 'projectSyncChoice'
interface ProjectSyncChoiceRecord {
  choice: 'none'
  decidedAt: string
}

const empty: ProjectSyncState = { loaded: false }
const useStore = create<Record<string, ProjectSyncState>>(() => ({}))
const patch = (path: string, next: Partial<ProjectSyncState>) =>
  useStore.setState((all) => ({ [path]: { ...(all[path] ?? empty), ...next } }))

export function useProjectSync(path: string | null): ProjectSyncState {
  return useStore((all) => (path ? all[path] : undefined) ?? empty)
}

export function projectSyncBlocker(state: ProjectSyncState) {
  const s = state.snapshot
  if (s?.pendingRemoteUrl || state.preview?.originIssue) return 'location'
  if (s?.pendingDeletions?.length) return 'deletions'
  if (s?.conflict || s?.conflictFiles?.length) return 'conflict'
  return null
}

export function isProjectSyncPaused(state: ProjectSyncState): boolean {
  return Boolean(state.error || projectSyncBlocker(state))
}

export function projectSyncLabel(state: ProjectSyncState): string {
  if (state.busy) return '同步中…'
  if (!state.snapshot?.remoteUrl)
    return state.error
      ? '同步没有设置成功 · 查看原因'
      : state.deferred
        ? '未设置同步 · 手机和 iPad 上看不到'
        : '尚未选择同步'
  if (isProjectSyncPaused(state)) return '同步暂停 · 查看原因'
  if (state.pending && state.snapshot.checkedAt) return '有待同步的改动'
  return state.snapshot.checkedAt
    ? '已同步 · ' +
        new Date(state.snapshot.checkedAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })
    : '尚未完成首次同步'
}

export function showPrivateRepository(state: ProjectSyncState): boolean {
  return (
    !!state.snapshot?.remoteUrl &&
    !state.busy &&
    !['REPOSITORY_NOT_PRIVATE', 'INVALID_REPOSITORY'].includes(state.errorCode ?? '')
  )
}

/** Reads what this computer last recorded; never contacts GitHub. */
export async function loadProjectSync(path: string): Promise<boolean> {
  const before = useStore.getState()[path]?.snapshot
  const sections = await window.cclinkStudio.workspaceState
    .get(path)
    .then((v) => v.sections)
    .catch(() => undefined)
  if (useStore.getState()[path]?.snapshot !== before || (!sections && before)) return false
  const saved = sections?.[PROJECT_SYNC_SECTION] as GitTransferSnapshot | undefined | null
  const choice = sections?.[PROJECT_SYNC_CHOICE_SECTION] as ProjectSyncChoiceRecord | undefined
  patch(path, {
    loaded: true,
    snapshot: saved?.remoteUrl ? saved : null,
    ...(saved?.companyImportError
      ? {
          error: '公司资料导入失败，请检查资料版本后重试同步。',
          errorCode: saved.companyImportError,
          pending: false,
        }
      : before?.remoteUrl !== saved?.remoteUrl || before?.companyImportError
        ? { error: undefined, errorCode: undefined, pending: false }
        : {}),
    deferred: choice?.choice === 'none',
  })
  return !!sections
}

/**
 * The project still waits for its one-time 同步 choice: not synced, not deferred, and not a
 * folder that is already a Git repository (those keep the Git item, ADR 0026).
 */
export function needsProjectSyncChoice(state: ProjectSyncState): boolean {
  return Boolean(
    state.loaded &&
    !state.busy &&
    !state.snapshot?.remoteUrl &&
    !state.deferred &&
    state.preview &&
    // A repository Studio's manual backup created is asked once about 改为自动同步.
    (!state.preview.gitManaged || state.preview.backupRemoteUrl),
  )
}

/** 暂不同步: remembered on this computer so the choice is not asked again. */
export async function deferProjectSync(path: string): Promise<void> {
  const value: ProjectSyncChoiceRecord = { choice: 'none', decidedAt: new Date().toISOString() }
  const result = await window.cclinkStudio.workspaceState.setSection(
    path,
    PROJECT_SYNC_CHOICE_SECTION,
    value,
  )
  if (!result.success) throw Error(result.error || '保存同步选择失败')
  patch(path, { deferred: true, error: undefined, errorCode: undefined })
}

/**
 * 改为自动同步（沿用原仓库）: a project that used Studio's manual Git backup keeps that private
 * repository and its history; from now on it syncs both ways like any other project.
 */
export async function adoptBackupSync(path: string): Promise<boolean> {
  const url = useStore.getState()[path]?.preview?.backupRemoteUrl
  if (!url) return false
  const done = await runProjectSync(path, true, { url, adoptBackup: true })
  await loadProjectSyncPreview(path).catch(() => {})
  return done
}

/** A sync choice the user picked before the first round (new project form, home choice). */
export interface ProjectSyncSetupChoice {
  mode: 'none' | 'create' | 'url'
  name: string
  url: string
}

/** The choice carried from the home banner into 项目设置 › 同步, so it is not picked twice. */
export const useProjectSyncDraft = create<{ path: string | null; choice?: ProjectSyncSetupChoice }>(
  () => ({ path: null }),
)

/**
 * Carries out a choice: 暂不同步 is recorded; otherwise the private repository is created (or the
 * address is checked) and the first round runs. Failures stay on the project's sync state so the
 * home choice and the status bar show why; the project itself is unaffected.
 */
export async function setupProjectSync(
  path: string,
  choice: ProjectSyncSetupChoice,
  exclusive = false,
): Promise<boolean> {
  if (choice.mode === 'none') {
    await deferProjectSync(path)
    return true
  }
  let url = choice.url.trim()
  if (choice.mode === 'create') {
    patch(path, { busy: true, error: undefined, errorCode: undefined })
    try {
      const created = await window.cclinkStudio.gitBackup.createPrivateRepository(
        choice.name.trim(),
        exclusive,
      )
      if (!created.success || !created.cloneUrl)
        throw Error(
          created.errorCode === 'REMOTE_CONFLICT'
            ? created.error || '同名仓库已存在，请换一个仓库名或选择已有私有仓库。'
            : `仓库没有建成：${(created.error || '连不上 GitHub').replace(/[。.]$/, '')}。可以稍后重试，或先选“暂不同步”，之后在项目设置里开启。`,
        )
      url = created.cloneUrl
    } catch (e) {
      patch(path, { busy: false, error: e instanceof Error ? e.message : String(e) })
      return false
    }
    patch(path, { busy: false })
  }
  return runProjectSync(path, true, { url, trigger: 'setup' })
}

const previewRequests = new Map<string, symbol>()
export async function loadProjectSyncPreview(path: string): Promise<ProjectSyncPreview> {
  const request = Symbol()
  previewRequests.set(path, request)
  try {
    const preview = await window.cclinkStudio.git.previewProjectSync(path)
    if (preview.workspacePath !== path) throw Error('同步预览与当前项目不一致')
    if (previewRequests.get(path) === request) patch(path, { preview })
    return preview
  } finally {
    if (previewRequests.get(path) === request) previewRequests.delete(path)
  }
}

export async function verifyProjectLocation(path: string, address: string) {
  if (!(await loadProjectSync(path))) return false
  const preview = await loadProjectSyncPreview(path)
  const s = useStore.getState()[path]
  return (
    currentLocalRoot() === path &&
    !s?.busy &&
    !s?.snapshot?.pendingRemoteUrl &&
    s?.preview === preview &&
    !preview.gitManaged &&
    !preview.originIssue &&
    s?.snapshot?.remoteUrl === address
  )
}

type RoundOptions = Pick<
  GitTransferInput,
  | 'confirmOrigin'
  | 'url'
  | 'feedback'
  | 'resolutions'
  | 'deletions'
  | 'adoptBackup'
  | 'trigger'
  | 'changeRepository'
>

/** One round. Automatic rounds stay quiet while a decision is waiting for the user. */
/**
 * 更换私有仓库地址. A refused new address is the change's own error: the project keeps syncing
 * with its current repository, so the panel and status bar must not say 同步暂停.
 */
export async function changeProjectRepository(path: string, url: string): Promise<string | null> {
  const original = useStore.getState()[path]
  const before = original?.snapshot?.remoteUrl
  if (await runProjectSync(path, true, { url, changeRepository: true })) return null
  const state = useStore.getState()[path]
  const message = state?.error ?? '更换失败'
  if (state?.snapshot?.remoteUrl === before && !state?.snapshot?.pendingRemoteUrl && before !== url)
    patch(path, { error: original?.error, errorCode: original?.errorCode })
  return message
}

export async function runProjectSync(
  path: string,
  manual = false,
  options: RoundOptions = {},
): Promise<boolean> {
  const old = useStore.getState()[path] ?? empty
  if (old.busy) return false
  const s = old.snapshot
  if (s?.pendingRemoteUrl && (!manual || options.url !== s.pendingRemoteUrl)) return false
  if (!manual && (s?.conflict || s?.conflictFiles?.length || s?.pendingDeletions?.length))
    return false
  if (!options.url && !s?.remoteUrl) return false
  patch(path, { busy: true, error: undefined, errorCode: undefined })
  try {
    if (useTabStore.getState().tabs.some((t) => t.dirty)) {
      void window.cclinkStudio.git
        .recordSyncSkip({
          workspacePath: path,
          action: 'project-sync',
          trigger: options.trigger ?? (manual ? 'manual' : 'foreground'),
          reasonCode: 'DIRTY_TABS',
        })
        .catch(() => {})
      throw Error('有正在编辑的内容，请保存后继续同步。')
    }
    const result = await window.cclinkStudio.git.transfer({
      action: 'project-sync',
      workspacePath: path,
      trigger: manual ? 'manual' : undefined,
      ...options,
      expectedHead: s?.head || undefined,
      expectedTarget: s?.target || undefined,
    })
    if (!result.success) {
      const error = Object.assign(Error(result.error.message), { code: result.error.code })
      throw error
    }
    patch(path, {
      busy: false,
      snapshot: result.snapshot,
      pending: false,
      preview: old.preview ? { ...old.preview, originIssue: undefined } : undefined,
    })
    if (result.snapshot.received && currentLocalRoot() === path)
      void useFsStore.getState().refreshWorkspace()
    return true
  } catch (e) {
    await loadProjectSync(path)
    if (useStore.getState()[path]?.snapshot?.remoteUrl)
      await loadProjectSyncPreview(path).catch(() => {})
    patch(path, {
      busy: false,
      error: e instanceof Error ? e.message : String(e),
      errorCode: (e as { code?: string }).code,
    })
    return false
  }
}

export function stopProjectSync(target: WorkspaceTarget, remoteUrl: string): Promise<void> | null {
  if (target.ref.kind !== 'local' || !isWorkspaceTargetCurrent(target)) return null
  const path = target.ref.path
  const state = useStore.getState()[path]
  if (!state || state.busy || state.snapshot?.remoteUrl !== remoteUrl || projectSyncBlocker(state))
    return null

  return executeStop(path, remoteUrl)
}

async function executeStop(path: string, remoteUrl: string): Promise<void> {
  patch(path, { busy: true })
  try {
    const result = await window.cclinkStudio.git.transfer({
      action: 'project-sync',
      workspacePath: path,
      stop: true,
    })
    if (!result.success) throw Error(result.error.message)
    // Finish the original path after navigation, but never clear a replacement repository.
    const current = useStore.getState()[path]?.snapshot?.remoteUrl
    if (current && current !== remoteUrl) return
    patch(path, { snapshot: null, error: undefined, errorCode: undefined, pending: false })
    await deferProjectSync(path).catch(() => {})
  } finally {
    patch(path, { busy: false })
  }
}

/** A newly saved GitHub account lifts account-related pauses. */
export function resumeProjectSyncAfterAccountChange(): void {
  for (const [path, state] of Object.entries(useStore.getState()))
    if (
      state.error &&
      !state.busy &&
      ['AUTHENTICATION_FAILED', 'ACCOUNT_NOT_CONFIGURED'].includes(state.errorCode ?? '')
    )
      void runProjectSync(path, true, { trigger: 'account-resume' })
}

/**
 * Default timing (same as My Space): sync when the project becomes active or the window returns to
 * the foreground, then on every hour while in front. 项目设置 › Git 同步 can make it every 15
 * minutes, only on entering the project, or manual only. Only the active project syncs.
 */
export function useProjectSyncSchedule(path: string | null): void {
  const { prefs, prefsLoaded } = useGitRemoteState(path)
  const plan = prefs.syncSchedule
  // Changing 什么时候同步 restarts the timers but is not entering the project again.
  const enteredPath = useRef<string | null>(null)
  useEffect(() => {
    if (path) void loadGitSyncPrefs(path)
    else enteredPath.current = null
  }, [path])
  useEffect(() => {
    if (!path || !prefsLoaded) return
    let refreshTimer: number | undefined
    let disposed = false
    let unsubscribe: (() => void) | undefined
    const round = (trigger: GitSyncTrigger) => {
      if (plan === 'manual') return
      if (useStore.getState()[path]?.snapshot?.remoteUrl)
        void runProjectSync(path, false, { trigger })
    }
    void loadProjectSync(path).then(() => {
      if (disposed) return
      const { isForeground, onForegroundChanged } = window.cclinkStudio.window
      unsubscribe = createForegroundSyncScheduler(
        { isForeground, onForegroundChanged },
        {
          cadence: plan === 'enter-hourly' ? 'hourly' : plan === 'enter-15m' ? '15m' : null,
          onActive: (firstAfterStart) => {
            if (enteredPath.current !== path) round('workspace-enter')
            else if (!firstAfterStart && plan === 'enter-hourly') round('foreground')
            enteredPath.current = path
          },
          onTick: () => round(plan === 'enter-hourly' ? 'hourly' : 'scheduled'),
        },
      )
    })
    // Local edits only flip the “有待同步的改动” hint; nothing goes online until the next round.
    const unwatch = window.cclinkStudio.fs
      .watchDir(path, ({ filePath }) => {
        const relative = filePath.slice(path.length + 1)
        if (relative.startsWith('.git/') || relative.startsWith('.cclink-studio/state')) return
        window.clearTimeout(refreshTimer)
        refreshTimer = window.setTimeout(async () => {
          const state = useStore.getState()[path]
          if (disposed || !state?.snapshot?.remoteUrl || state.busy) return
          const git = await window.cclinkStudio.git.getSnapshot(path).catch(() => null)
          if (!git || git.availability !== 'available') return
          const pending = git.changeCount > 0
          if (!!state.pending !== pending) patch(path, { pending })
        }, 400)
      })
      .catch(() => () => {})
    return () => {
      disposed = true
      window.clearTimeout(refreshTimer)
      void unwatch.then((stop) => stop())
      unsubscribe?.()
    }
  }, [path, plan, prefsLoaded])
}

/**
 * 同步在项目设置页里（与我的空间一致）。首页卡片和状态栏打开设置页并滚动到“同步”区；
 * request 每次递增，让已经打开的设置页也会滚动过去。
 */
export const useProjectSyncFocus = create<{ request: number; generation?: number }>(() => ({
  request: 0,
}))
export function openProjectSyncSettings(path: string | WorkspaceRef): void {
  const { activeWorkspaceRef: ref, generation } = useWorkspaceStore.getState()
  if (
    ref.kind === 'global' ||
    (typeof path === 'string'
      ? ref.kind !== 'local' || ref.path !== path
      : workspaceRefKey(ref) !== workspaceRefKey(path))
  )
    return
  const snapshot = useWorkspaceStore.getState().settingsSnapshot
  if (
    ref.kind === 'local' &&
    snapshot?.workspacePath === ref.path &&
    snapshot.settings.type === 'diary'
  )
    return openDiarySync(ref)
  if (!showWorkspaceHome(ref, 'user', 'workspace') || ref.kind !== 'local') return
  useProjectSyncFocus.setState((s) => ({ request: s.request + 1, generation }))
}
