import {
  DiarySyncChoice,
  defaultDiarySyncChoice,
  diarySyncChoiceReady,
  resolveDiarySyncUrl,
  type DiarySyncChoiceValue,
} from './DiarySyncChoice'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { GitTransferSnapshot, PersonalSpaceSyncStatus } from '@shared/git'
import { GIT_SYNC_REASON_LABELS, type GitSyncTrigger } from '@shared/git/git-sync-events'
import { useTabStore } from '../../stores/tab-store'

interface State {
  busy?: boolean
  error?: string
  snapshot?: GitTransferSnapshot
  /** Read from the main process: files still waiting to go up, the last quit attempt. */
  status?: PersonalSpaceSyncStatus
  authentication?: boolean
  /** When the last automatic round ended, so a remount does not start another right away. */
  finishedAt?: number
}
const empty: State = {}
const useSync = create<Record<string, State>>(() => ({}))
const patch = (path: string, next: Partial<State>): void =>
  useSync.setState((all) => ({ [path]: { ...(all[path] ?? empty), ...next } }))
/** Automatic rounds closer together than this are the same visit (remounts, quick switches). */
const AUTOMATIC_ROUND_GAP_MS = 30_000

/** Asks the main process what My Space still has to upload (unsaved-to-Git edits and unpushed commits). */
export async function refreshDiarySyncStatus(path: string): Promise<void> {
  const status = await window.cclinkStudio.git.getPersonalSpaceSyncStatus(path).catch(() => null)
  if (status) patch(path, { status })
}

/** An unsaved tab inside My Space; tabs of other projects never hold this sync back. */
function hasDirtyTabIn(path: string): boolean {
  return useTabStore
    .getState()
    .tabs.some((tab) => tab.dirty && !!tab.filePath && tab.filePath.startsWith(path + '/'))
}

export async function syncDiarySpace(
  path: string,
  manual = false,
  options: {
    url?: string
    feedback?: string
    token?: string
    sshKeyPath?: string
    trigger?: GitSyncTrigger
  } = {},
): Promise<void> {
  const { trigger: requested, ...transfer } = options
  const trigger: GitSyncTrigger = requested ?? (manual ? 'manual' : 'foreground')
  const old = useSync.getState()[path] ?? empty
  if (old.busy || (!manual && (old.snapshot?.conflict || old.authentication))) return
  if (!manual && old.finishedAt && Date.now() - old.finishedAt < AUTOMATIC_ROUND_GAP_MS) return
  patch(path, { busy: true, error: undefined })
  try {
    if (hasDirtyTabIn(path)) {
      void window.cclinkStudio.git
        .recordSyncSkip({
          workspacePath: path,
          action: 'diary-sync',
          trigger,
          reasonCode: 'DIRTY_TABS',
        })
        .catch(() => {})
      throw Error('我的空间里有未保存的内容，请保存后继续同步。')
    }
    const result = await window.cclinkStudio.git.transfer({
      action: 'diary-sync',
      trigger,
      workspacePath: path,
      ...transfer,
      expectedHead: old.snapshot?.head || undefined,
      expectedTarget: old.snapshot?.target || undefined,
    })
    if (!result.success) throw Error(result.error.message)
    useSync.setState((all) => ({
      [path]: {
        snapshot: result.snapshot,
        status: all[path]?.status,
        finishedAt: manual ? all[path]?.finishedAt : Date.now(),
      },
    }))
    await refreshDiarySyncStatus(path)
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    const saved = await window.cclinkStudio.workspaceState
      .get(path)
      .then((v) => v.sections['personal-diary-sync'] as GitTransferSnapshot | undefined)
      .catch(() => undefined)
    useSync.setState((all) => ({
      [path]: {
        ...old,
        status: all[path]?.status,
        snapshot: saved?.remoteUrl ? saved : old.snapshot,
        busy: false,
        error,
        authentication: /认证|私钥/.test(error),
        finishedAt: manual ? old.finishedAt : Date.now(),
      },
    }))
    await refreshDiarySyncStatus(path)
  }
}
/** A newly saved GitHub account lifts authentication pauses; conflicts still wait for the user. */
export function resumeDiarySyncAfterAccountChange(): void {
  for (const [path, state] of Object.entries(useSync.getState()))
    if (state.authentication && !state.busy && !state.snapshot?.conflict)
      void syncDiarySpace(path, true, { trigger: 'account-resume' })
}
const clock = (at: string) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
/** The last quit could not upload, and nothing has been confirmed since. */
function exitLeftPending(s: State): boolean {
  const exit = s.status?.lastExit
  const success = s.status?.lastSuccessAt ?? s.snapshot?.checkedAt
  return (
    !!exit &&
    exit.outcome !== 'succeeded' &&
    !!s.status?.pendingFiles &&
    (!success || exit.at > success)
  )
}
function label(s: State) {
  const pending = s.status?.pendingFiles ?? 0
  if (s.busy) return '同步中…'
  if (s.snapshot?.conflict || s.authentication) return '同步暂停 · 查看原因'
  // A failed round with files still here is “not sent yet”, not a pause that needs the user.
  if (s.error) return pending ? `待上传 ${pending} 项 · 未能同步` : '同步暂停 · 查看原因'
  if (pending) return `待上传 ${pending} 项` + (exitLeftPending(s) ? ' · 上次退出未能上传' : '')
  const checked = s.status?.lastSuccessAt ?? s.snapshot?.checkedAt
  return checked ? '已同步 · ' + clock(checked) : '未设置同步'
}
/** Why the last quit left files here, in the user's words. */
function exitReason(s: State): string | null {
  if (!exitLeftPending(s)) return null
  const exit = s.status!.lastExit!
  const why = exit.reasonCode ? (GIT_SYNC_REASON_LABELS[exit.reasonCode] ?? '网络或仓库不可用') : ''
  return `上次退出 Studio（${clock(exit.at)}）时没能上传${why ? '：' + why : ''}。内容都在这台电脑上，点「同步」或下次进入空间会再上传。`
}
/** The status line shown on the diary home's 同步 row (mockups 05/07). */
export function useDiarySyncLabel(path: string | null): string {
  const state = useSync((s) => (path ? s[path] : undefined) ?? empty)
  return state.snapshot?.remoteUrl || state.status?.configured || state.busy || state.error
    ? label(state)
    : '未设置同步'
}
export function useDiarySyncRevision(path: string | null): string | undefined {
  return useSync((s) => (path ? s[path]?.snapshot?.checkedAt : undefined))
}
export function DiarySyncStatus({
  workspacePath,
  onOpenGit,
}: {
  workspacePath: string
  onOpenGit: () => void
}): React.ReactElement {
  const state = useSync((s) => s[workspacePath] ?? empty)
  // Same size and colour as the other status items; a paused sync only adds a yellow ⚠.
  const paused = !state.busy && Boolean(state.error || state.snapshot?.conflict)
  return (
    <button
      type="button"
      className={paused ? 'diary-sync status-bar-item paused' : 'diary-sync status-bar-item'}
      onClick={onOpenGit}
      aria-label={'同步：' + label(state)}
    >
      <span className="diary-sync-icon" aria-hidden="true">
        {paused ? '⚠' : '↻'}
      </span>
      {label(state)}
    </button>
  )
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
          !cfg ||
          (![cfg.directory, cfg.planDirectory || '计划', '.cclink-studio/shared'].some((dir) =>
            relative.startsWith(dir + '/'),
          ) &&
            relative !== '.cclink-studio/workspace-settings.json')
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
export function DiarySyncPage({ path }: { path: string }): React.ReactElement {
  const state = useSync((s) => s[path] ?? empty),
    [choice, setChoice] = useState<DiarySyncChoiceValue>({
      ...defaultDiarySyncChoice,
      mode: 'url',
    }),
    [creating, setCreating] = useState(false),
    [createError, setCreateError] = useState(''),
    [created, setCreated] = useState(''),
    [feedback, setFeedback] = useState(''),
    [credential, setCredential] = useState(''),
    [editing, setEditing] = useState(false)
  const snap = state.snapshot,
    conflict = !editing && snap?.conflict,
    first = editing || !snap?.remoteUrl
  return (
    <section className="diary-source-form diary-sync-panel" aria-label="我的空间同步">
      <h3>
        {first
          ? '设置同步地址'
          : conflict
            ? '两份内容需要你决定'
            : state.error
              ? '同步暂停'
              : '同步位置'}
      </h3>
      {first ? (
        <>
          <DiarySyncChoice
            value={choice}
            onChange={setChoice}
            allowNone={false}
            disabled={state.busy || creating}
          />
          <p>进入空间时自动接收和上传；留在前台，每小时整点再同步。</p>
        </>
      ) : (
        !conflict && (
          <div>
            <small>{snap?.remoteUrl}</small>{' '}
            <button
              onClick={() => {
                setChoice({ ...choice, mode: 'url', url: snap?.remoteUrl || '' })
                setCreated('')
                setEditing(true)
              }}
              disabled={state.busy}
            >
              更换地址
            </button>
          </div>
        )
      )}
      {createError && <p role="alert">{createError}</p>}
      {created && !first && !state.error && !state.busy && (
        <p className="diary-sync-ok">已在 GitHub 新建私有仓库 {created} 并完成第一次同步。</p>
      )}
      {state.error && <p role="alert">{state.error}</p>}
      {!state.busy && exitReason(state) && <p className="diary-sync-note">{exitReason(state)}</p>}
      {state.status?.recoveredAt &&
        Date.now() - Date.parse(state.status.recoveredAt) < 86_400_000 && (
          <p className="diary-sync-note">
            上次同步曾被中断，已在 {clock(state.status.recoveredAt)}{' '}
            清理残留并重新核对，内容没有丢失。
          </p>
        )}
      {conflict && (
        <>
          <p>两边改了同一处，两份原文都已保留。</p>
          <pre>{conflict}</pre>
          <label>
            告诉 AI 怎么处理
            <textarea
              placeholder="例如：用下午两点的安排。"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          </label>
        </>
      )}
      {state.authentication && (
        <p>在 Studio 设置里保存正确的 GitHub 账号和 Token 后，会自动继续同步。</p>
      )}
      {state.authentication && (
        <label>
          本次认证（HTTPS Token 或 SSH 私钥路径）
          <input
            type="password"
            value={credential}
            onChange={(e) => setCredential(e.target.value)}
            autoComplete="off"
          />
        </label>
      )}
      <button
        className="primary"
        disabled={
          state.busy ||
          creating ||
          (first && !diarySyncChoiceReady(choice)) ||
          (!!conflict && !feedback.trim())
        }
        onClick={async () => {
          let url = ''
          if (first) {
            setCreateError('')
            setCreating(true)
            try {
              url = (await resolveDiarySyncUrl(choice)) ?? ''
            } catch (e) {
              setCreateError(e instanceof Error ? e.message : String(e))
              return
            } finally {
              setCreating(false)
            }
            setCreated(choice.mode === 'create' ? choice.name.trim() : '')
          }
          void syncDiarySpace(path, true, {
            ...(first ? { url } : {}),
            feedback: (!first && feedback) || undefined,
            ...(credential
              ? credential.startsWith('/')
                ? { sshKeyPath: credential }
                : { token: credential }
              : {}),
          })
          setEditing(false)
          setCredential('')
        }}
      >
        {creating
          ? '正在新建仓库…'
          : state.busy
            ? '正在同步…'
            : first
              ? '保存并同步'
              : state.error || conflict
                ? '继续同步'
                : '同步'}
      </button>
      {snap?.remoteUrl && !state.error && !conflict && <small>{label(state)}</small>}
    </section>
  )
}
