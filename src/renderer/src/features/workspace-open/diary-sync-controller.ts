import { useEffect } from 'react'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { create } from 'zustand'
import type { GitTransferInput } from '@shared/git'
import { TASK_INSTRUCTION_DIRECTORY } from '@shared/scheduled-task/task-instruction-file'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { diarySyncView, syncTime, type DiarySyncState } from './diary-sync-state'
const empty: DiarySyncState = {}
const useSync = create<Record<string, DiarySyncState>>(() => ({}))
const patch = (path: string, next: Partial<DiarySyncState>) =>
  useSync.setState((all) => ({ [path]: { ...all[path], ...next } }))
const reads = new Map<string, number>()
const AUTOMATIC_ROUND_GAP_MS = 30_000

export function useDiaryState(path: string | null) {
  return useSync((s) => (path ? s[path] : undefined) ?? empty)
}
function dirtyTab(path: string | null, tabs: ReturnType<typeof useTabStore.getState>['tabs']) {
  return path ? tabs.find((tab) => tab.dirty && tab.filePath?.startsWith(path + '/')) : undefined
}
export function useDiaryDirtyTab(path: string | null) {
  return useTabStore((s) => dirtyTab(path, s.tabs))
}
export async function refreshDiarySyncStatus(path: string): Promise<void> {
  const id = (reads.get(path) ?? 0) + 1
  reads.set(path, id)
  try {
    const status = await window.cclinkStudio.git.getPersonalSpaceSyncStatus(path)
    if (reads.get(path) === id) patch(path, { status, readError: false })
  } catch {
    if (reads.get(path) === id) patch(path, { readError: true })
  }
}

type Options = Pick<
  GitTransferInput,
  | 'confirmOrigin'
  | 'diaryPreview'
  | 'stop'
  | 'url'
  | 'feedback'
  | 'token'
  | 'sshKeyPath'
  | 'trigger'
>
export async function syncDiarySpace(
  path: string,
  manual = false,
  options: Options = {},
): Promise<string | undefined> {
  const { trigger = manual ? 'manual' : 'foreground', ...transfer } = options
  const old = useSync.getState()[path] ?? empty
  const snapshot = old.status?.snapshot
  if (old.busy) return '同步正在进行，请稍后重试。'
  if (
    !manual &&
    (snapshot?.conflict ||
      snapshot?.pendingRemoteUrl ||
      old.authentication ||
      (old.finishedAt && Date.now() - old.finishedAt < AUTOMATIC_ROUND_GAP_MS))
  )
    return
  patch(path, { busy: true })
  let error: string | undefined
  let authentication = false
  try {
    if (!options.stop && dirtyTab(path, useTabStore.getState().tabs)) {
      authentication = !!old.authentication
      error = old.error
      await window.cclinkStudio.git
        .recordSyncSkip({
          workspacePath: path,
          action: 'diary-sync',
          trigger,
          reasonCode: 'DIRTY_TABS',
        })
        .catch(() => {})
      return '请先保存我的空间里的编辑。'
    }
    const result = await window.cclinkStudio.git.transfer({
      action: 'diary-sync',
      trigger,
      workspacePath: path,
      ...transfer,
      expectedHead: snapshot?.head || undefined,
      expectedTarget: snapshot?.target || undefined,
    })
    if (result.success && options.url && !options.stop && result.snapshot.conflict)
      return '同步遇到冲突，请在同步页选择要保留的内容。'
    if (!result.success) {
      authentication = ['AUTHENTICATION_FAILED', 'ACCOUNT_NOT_CONFIGURED'].includes(
        result.error.code,
      )
      throw Error(result.error.message)
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
    authentication ||= /认证|私钥/.test(error)
    return error
  } finally {
    await refreshDiarySyncStatus(path)
    const current = useSync.getState()[path]?.status?.snapshot
    const rejected = !!(
      error &&
      !options.confirmOrigin &&
      options.url &&
      !current?.pendingRemoteUrl &&
      current?.remoteUrl &&
      current.remoteUrl !== options.url
    )
    patch(path, {
      busy: false,
      error: rejected ? old.error : error,
      authentication: rejected ? old.authentication : authentication,
      revision: (old.revision ?? 0) + 1,
      finishedAt: manual ? old.finishedAt : Date.now(),
    })
  }
}
export function resumeDiarySyncAfterAccountChange(): void {
  for (const [path, s] of Object.entries(useSync.getState()))
    if (s.authentication && !s.busy && !s.status?.paused && s.status?.configured)
      void syncDiarySpace(path, true, { trigger: 'account-resume' })
}
export function useDiarySyncRevision(path: string | null) {
  const s = useDiaryState(path)
  return s.status?.lastSuccessAt
}
export function useDiarySyncIndicator(path: string | null) {
  const state = useDiaryState(path)
  const dirty = useDiaryDirtyTab(path)
  const view = diarySyncView(state, !!dirty)
  const label =
    view.kind === 'ok' && state.status?.lastSuccessAt
      ? '已同步 · ' + syncTime(state.status.lastSuccessAt)
      : view.title
  return {
    label,
    paused: view.tone === 'warn',
    hint: view.tone === 'warn' || view.kind === 'pending',
  }
}
export function useDiarySyncLabel(path: string | null) {
  return useDiarySyncIndicator(path).label
}
export function useDiarySyncSchedule(path: string | null): void {
  useEffect(() => {
    if (!path) return
    let timer: number | undefined,
      active = false,
      disposed = false,
      received = false
    const api = window.cclinkStudio.window
    function schedule() {
      const now = new Date(),
        next = new Date(now)
      next.setHours(now.getHours() + 1, 0, 0, 0)
      timer = window.setTimeout(async () => {
        if (disposed || !active) return
        if ((await api.isForeground()) && active && !disposed) {
          void syncDiarySpace(path!, false, { trigger: 'hourly' })
          schedule()
        }
      }, next.getTime() - now.getTime())
    }
    let entered = false
    function update(foreground: boolean) {
      if (disposed || active === foreground) return
      active = foreground
      window.clearTimeout(timer)
      if (active) {
        if (!useFixedSpacesStore.getState().firstUse)
          void syncDiarySpace(path!, false, { trigger: entered ? 'foreground' : 'workspace-enter' })
        entered = true
        schedule()
      }
    }
    void refreshDiarySyncStatus(path)
    let refreshTimer: number | undefined
    const root = path
    const unwatch = window.cclinkStudio.fs
      .watchDir(root, ({ filePath }) => {
        const relative = filePath.slice(root.length + 1)
        const cfg = useWorkspaceStore.getState().settingsSnapshot?.settings.diary
        if (
          relative !== '.git/config' &&
          (!cfg ||
            (![
              cfg.directory,
              cfg.planDirectory || '计划',
              TASK_INSTRUCTION_DIRECTORY,
              '.cclink-studio/shared',
            ].some((dir) => relative === dir || relative.startsWith(dir + '/')) &&
              relative !== '.cclink-studio/workspace-settings.json'))
        )
          return
        window.clearTimeout(refreshTimer)
        refreshTimer = window.setTimeout(() => {
          const s = useSync.getState()[root]
          if (disposed || s?.busy) return
          void refreshDiarySyncStatus(root)
        }, 250)
      })
      .catch(() => () => {})
    const unsubscribe = api.onForegroundChanged((value) => {
      received = true
      update(value)
    })
    void api
      .isForeground()
      .then((value) => {
        if (!received) update(value)
      })
      .catch(() => {})
    return () => {
      disposed = true
      window.clearTimeout(timer)
      window.clearTimeout(refreshTimer)
      void unwatch.then((stop) => stop())
      unsubscribe()
    }
  }, [path])
}

export async function verifyDiaryLocation(path: string, address: string) {
  const expected = (reads.get(path) ?? 0) + 1
  await refreshDiarySyncStatus(path)
  if (reads.get(path) !== expected) return false
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (active.kind !== 'local' || active.path !== path) return false
  const state = useSync.getState()[path]
  return (
    !!state &&
    !state.busy &&
    !state.readError &&
    !state.status?.unavailable &&
    !state.status?.originIssue &&
    !state.status?.snapshot?.pendingRemoteUrl &&
    state.status?.snapshot?.remoteUrl === address
  )
}
