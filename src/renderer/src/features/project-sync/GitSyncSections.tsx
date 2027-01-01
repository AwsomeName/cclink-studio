import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GithubRepositoryValue } from '../workspace-open/GithubRepositoryValue'
import { syncTime } from '../workspace-open/diary-sync-state'
import {
  GIT_COMMIT_WARNING_LABELS,
  GIT_FETCH_INTERVAL_LABELS,
  GIT_SYNC_MODE_LABELS,
  GIT_SYNC_OUTCOME_LABELS,
  GIT_SYNC_REASON_LABELS,
  GIT_SYNC_TRIGGER_LABELS,
  type GitFetchInterval,
  type GitRepositorySnapshot,
  type GitSyncEvent,
  type GitSyncPrefs,
} from '@shared/git'
import { workspaceSettingsPath } from '@shared/workspace-settings'
import { useGitStore } from '../../stores/git-store'
import { useTabStore } from '../../stores/tab-store'
import { copyGitSyncDiagnostic } from '../diagnostics/git-sync-diagnostic-report'
import { useProjectSync } from './project-sync-view-state'
import {
  checkRemoteUpdates,
  pullBlockedReason,
  pullReviewed,
  saveGitSyncPrefs,
  useGitRemoteState,
} from './git-remote-updates'

export function RemoteSyncHead({
  badge,
  tone = '',
}: {
  badge?: string
  tone?: '' | 'ok' | 'warn'
}) {
  return (
    <div className="workspace-settings-title-row">
      <h3>远程与同步</h3>
      {badge && <span className={`workspace-settings-badge ${tone}`}>{badge}</span>}
    </div>
  )
}

/** 项目配置文件在 Git 里的真实状态，四态之一。 */
export function describeWorkspaceSettingsInGit(git: GitRepositorySnapshot): {
  label: string
  canStage: boolean
} {
  const entry = git.changes.find((item) => item.path === workspaceSettingsPath)
  if (entry?.untracked) return { label: '未纳入 Git（只在这台电脑）', canStage: true }
  if (!git.workspaceSettingsTracked && !entry)
    return { label: '未纳入 Git（被忽略规则排除，或尚未保存）', canStage: true }
  if (entry?.stagedStatus && !entry.unstagedStatus)
    return { label: '已暂存，等待你提交', canStage: false }
  if (entry) return { label: '已纳入 Git，有未提交的修改', canStage: true }
  return { label: '已纳入 Git，没有未提交的修改', canStage: false }
}

function useActiveGitSnapshot(path: string) {
  const foreign = useGitStore(
    (s) => !!s.remoteRef || (!!s.workspacePath && s.workspacePath !== path),
  )
  const snapshot = useGitStore((s) =>
    s.workspacePath === path && !s.remoteRef && s.snapshot?.workspacePath === path
      ? s.snapshot
      : null,
  )
  const [own, setOwn] = useState<GitRepositorySnapshot | null>(null)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    setOwn(null)
    setFailure('')
    if (snapshot || foreign) return
    let alive = true
    void window.cclinkStudio.git
      .getSnapshot(path)
      .then((value) => {
        if (!alive) return
        if (value.workspacePath !== path) throw Error('Git 状态与当前项目不一致')
        setOwn(value)
      })
      .catch(() => {
        if (alive) setFailure('未能读取当前项目的 Git 状态')
      })
    return () => {
      alive = false
    }
  }, [path, snapshot, foreign])
  return { git: foreign ? null : (snapshot ?? (own?.workspacePath === path ? own : null)), failure }
}

/** 已有 Git 仓库：只读事实 + 项目配置纳入 Git + 打开 Git 面板。Studio 不自动提交或推送。 */
export function GitManagedView({ path }: { path: string }): React.ReactElement {
  const { git, failure } = useActiveGitSnapshot(path)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const openGit = (tab: 'changes' | 'commit') => {
    const store = useGitStore.getState()
    if (store.workspacePath === path && !store.remoteRef) store.openOperationDialog(tab)
  }
  const settings = git?.availability === 'available' ? describeWorkspaceSettingsInGit(git) : null
  return (
    <>
      <RemoteSyncHead badge="手动 Git 仓库" />
      <p>
        这个文件夹本身是 Git 仓库。Studio 不会替你自动提交或推送；变更、提交和推送在 Git
        面板里由你确认。
      </p>
      {git?.availability === 'available' ? (
        <dl className="project-sync-kv">
          <dt>同步方式</dt>
          <dd>手动 Git（由你确认提交与推送）</dd>
          <dt>远程仓库</dt>
          <dd>
            <GithubRepositoryValue repository={git.githubRepository} loading={false} />
          </dd>
          <dt>分支</dt>
          <dd>{git.branch ?? (git.detached ? 'detached HEAD' : '无')}</dd>
          <dt>上游</dt>
          <dd>
            {git.upstream ?? '未设置'}
            {git.upstream && ` · 领先 ${git.ahead ?? 0} 个提交 · 落后 ${git.behind ?? 0} 个提交`}
          </dd>
          <dt>未提交</dt>
          <dd>
            {git.changeCount} 个文件（已暂存 {git.stagedCount} · 未暂存 {git.unstagedCount} · 新文件{' '}
            {git.untrackedCount}
            {git.conflictedCount ? ` · 冲突 ${git.conflictedCount}` : ''}）
            <br />
            <span className="muted">
              行数 +{git.additions} −{git.deletions}
              {git.lineStatsIncomplete ? '，不含新文件的行数' : ''}
            </span>
          </dd>
          <dt>项目配置</dt>
          <dd>{settings?.label}</dd>
        </dl>
      ) : (
        <p role="status">{git?.error || failure || '正在读取 Git 状态…'}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <footer>
        <button
          className="primary"
          disabled={git?.availability !== 'available'}
          onClick={() => openGit('changes')}
        >
          打开 Git 面板
        </button>
        {settings?.canStage && (
          <button
            disabled={busy}
            title={`把 ${workspaceSettingsPath} 加入暂存区（git add -f），不会提交或推送`}
            onClick={() => {
              setBusy(true)
              setError('')
              setNotice('')
              void window.cclinkStudio.git
                .shareWorkspaceSettings(path)
                .then(async (result) => {
                  if (!result.success) throw Error(result.message)
                  await useGitStore.getState().refresh()
                  setNotice('项目配置已加入暂存区。打开 Git 面板核对后提交、推送。')
                })
                .catch((e) => setError(e instanceof Error ? e.message : String(e)))
                .finally(() => setBusy(false))
            }}
          >
            把项目配置加入 Git 暂存
          </button>
        )}
      </footer>
      {git?.availability === 'available' && (
        <>
          <RemoteUpdates path={path} git={git} />
          <GitPreferences path={path} />
          <SharedItems git={git} />
        </>
      )}
    </>
  )
}

/** 检查远端更新（只读 fetch）→ 核对差异 → 确认后快进拉取。 */
function RemoteUpdates({
  path,
  git,
}: {
  path: string
  git: GitRepositorySnapshot
}): React.ReactElement {
  const remote = useGitRemoteState(path)
  const [reviewing, setReviewing] = useState(false)
  const check = remote.check
  // Only ahead of the upstream: nothing to pull; the diff would be this branch's own commits.
  const onlyAhead = Boolean(check && git.behind === 0 && (git.ahead ?? 0) > 0)
  const behind = check && check.head !== check.target && !onlyAhead
  const blocked = check ? pullBlockedReason(check) : null
  const files = check?.changes.split('\n').filter(Boolean) ?? []
  return (
    <div className="git-sync-block" aria-label="远端更新">
      <h4>远端更新</h4>
      {!git.upstream ? (
        <p className="muted">当前分支没有设置上游，无法检查远端更新。</p>
      ) : (
        <>
          <p className="muted">
            检查只下载远端信息（git
            fetch），不改动你的文件；拉取只在你核对差异后、本地没有未提交内容且可以直接快进时执行。
          </p>
          {check && (
            <p role="status">
              {behind
                ? `远端有 ${files.length} 个文件的更新（落后 ${git.behind ?? 0} 个提交）。`
                : onlyAhead
                  ? `远端没有新的提交；本地领先 ${git.ahead} 个提交，需要时在 Git 面板推送。`
                  : '已经是最新版本。'}
              {remote.checkedAt && (
                <span className="muted"> 检查于 {new Date(remote.checkedAt).toLocaleString()}</span>
              )}
            </p>
          )}
          {remote.error && <p role="alert">{remote.error}</p>}
          {remote.notice && <p role="status">{remote.notice}</p>}
          {reviewing && check && behind && (
            <div className="git-sync-review" aria-label="拉取前核对">
              <ul className="project-sync-list">
                {files.slice(0, 50).map((line) => (
                  <li key={line}>{line.replace('\t', '  ')}</li>
                ))}
                {files.length > 50 && <li>…另外 {files.length - 50} 个文件</li>}
              </ul>
              {check.diff && (
                <details>
                  <summary>查看差异</summary>
                  <pre className="git-sync-diff">{check.diff}</pre>
                </details>
              )}
              {blocked && <p role="alert">不能拉取：{blocked}</p>}
            </div>
          )}
          <footer>
            <button
              disabled={remote.checking || remote.pulling}
              onClick={() => {
                setReviewing(false)
                void checkRemoteUpdates(path)
              }}
            >
              {remote.checking ? '正在检查…' : '检查远端更新'}
            </button>
            {check && behind && !reviewing && (
              <button onClick={() => setReviewing(true)}>核对差异并拉取…</button>
            )}
            {reviewing && check && behind && (
              <button
                className="primary"
                disabled={Boolean(blocked) || remote.pulling}
                onClick={() => {
                  void pullReviewed(path).then((done) => done && setReviewing(false))
                }}
              >
                {remote.pulling ? '正在拉取…' : '确认快进拉取'}
              </button>
            )}
          </footer>
        </>
      )}
    </div>
  )
}

/** 本机偏好：即时保存，只在这台电脑。 */
function GitPreferences({ path }: { path: string }): React.ReactElement {
  const { prefs } = useGitRemoteState(path)
  const [error, setError] = useState('')
  const save = (next: Partial<GitSyncPrefs>) => {
    setError('')
    void saveGitSyncPrefs(path, next).catch((e) =>
      setError(e instanceof Error ? e.message : String(e)),
    )
  }
  return (
    <div className="git-sync-block" aria-label="本机同步偏好">
      <h4>本机偏好（即时保存，只在这台电脑）</h4>
      <label>
        自动检查远端更新
        <select
          aria-label="自动检查远端更新"
          value={prefs.fetchInterval}
          onChange={(e) => save({ fetchInterval: e.target.value as GitFetchInterval })}
        >
          {Object.entries(GIT_FETCH_INTERVAL_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <small>只读检查，从不自动拉取、提交或推送。</small>
      </label>
      <label>
        提交前大改动提醒
        <select
          aria-label="提交前大改动提醒"
          value={prefs.commitWarning}
          onChange={(e) => save({ commitWarning: e.target.value as GitSyncPrefs['commitWarning'] })}
        >
          {Object.entries(GIT_COMMIT_WARNING_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <small>超过时，提交按钮需要你先勾选「我已核对」。</small>
      </label>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

const SHAREABLE_ITEMS: Array<{ label: string; match: (p: string) => boolean }> = [
  { label: '项目设置（workspace-settings.json）', match: (p) => p === workspaceSettingsPath },
  {
    label: '共享定时任务（shared/scheduled-tasks/*.json）',
    match: (p) => p.startsWith('.cclink-studio/shared/scheduled-tasks/'),
  },
  {
    label: '项目日志（shared/journal/*.md）',
    match: (p) => p.startsWith('.cclink-studio/shared/journal/'),
  },
]

/** .cclink-studio 里哪些可以随 Git 共享，哪些永远只在本机。只读说明。 */
function SharedItems({ git }: { git: GitRepositorySnapshot }): React.ReactElement {
  return (
    <div className="git-sync-block" aria-label="随 Git 共享的项目资料">
      <h4>.cclink-studio 里可以随 Git 共享的内容</h4>
      <ul className="project-sync-list">
        {SHAREABLE_ITEMS.map((item) => {
          const pending = git.changes.filter((c) => item.match(c.path)).length
          return (
            <li key={item.label}>
              {item.label}
              {pending ? ` — ${pending} 个未提交` : ''}
            </li>
          )
        })}
      </ul>
      <p className="muted">
        永远只在这台电脑：项目身份 project.json、工作台状态 state/、数据库、Agent
        会话、网站登录与凭证。提交时 Studio 会拦下它们，这一条不能关闭。
      </p>
    </div>
  )
}

function describeEvent(event: GitSyncEvent): string {
  const parts = [
    GIT_SYNC_MODE_LABELS[event.mode],
    actionLabel(event.action),
    event.trigger ? GIT_SYNC_TRIGGER_LABELS[event.trigger] : '',
    GIT_SYNC_OUTCOME_LABELS[event.outcome],
  ].filter(Boolean)
  const reason = event.reasonCode
    ? (GIT_SYNC_REASON_LABELS[event.reasonCode] ?? event.reasonCode)
    : ''
  const counts = [
    event.received ? `收到 ${event.received}` : '',
    event.sent ? `上传 ${event.sent}` : '',
    event.skipped ? `跳过 ${event.skipped}` : '',
  ].filter(Boolean)
  return [parts.join(' · '), reason, counts.join('，')].filter(Boolean).join(' — ')
}

function actionLabel(action: string): string {
  return (
    {
      sync: '一键同步',
      'project-sync': '同步',
      'diary-sync': '同步',
      'share-settings': '暂存项目配置',
      commit: '提交',
      push: '推送',
      fetch: '检查远端',
      pull: '拉取',
      clone: '下载',
      stop: '停止同步',
      'update-copy': '更新副本',
      inspect: '检查',
    }[action] ?? action
  )
}

/** 最近同步记录（本机最近 10 条）+ 一跳查看 / 复制排查日志。默认折叠，失败或暂停时自动展开。 */
export function SyncHistory({
  path,
  defaultOpen = false,
}: {
  path: string
  defaultOpen?: boolean
}): React.ReactElement {
  const revision = useGitStore((s) =>
    s.workspacePath === path && !s.remoteRef && s.snapshot?.workspacePath === path
      ? s.snapshot.revision
      : null,
  )
  // A project-sync round (or its failure) ends by clearing busy; reload the records then.
  const syncState = useProjectSync(path)
  const round = `${syncState.busy}|${syncState.snapshot?.checkedAt ?? ''}|${syncState.error ?? ''}`
  return (
    <SyncRecords
      key={path}
      path={path}
      revision={String(revision) + round}
      defaultOpen={defaultOpen}
    />
  )
}

export function SyncRecords({
  path,
  revision,
  diary,
  defaultOpen = false,
}: {
  path: string
  revision: string
  diary?: { repository?: string }
  defaultOpen?: boolean
}) {
  const [events, setEvents] = useState<GitSyncEvent[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [all, setAll] = useState(false)
  const details = useRef<HTMLDetailsElement>(null)
  const load = () => setReload((n) => n + 1)
  useEffect(() => {
    let live = true
    void window.cclinkStudio.git
      .listSyncEvents(path)
      .then((items) => {
        if (live) {
          setEvents(items)
          setFailed(false)
        }
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [path, revision, reload])
  const recent = [...(events ?? [])].reverse()
  const latest = recent[0]
  const problem =
    latest && (latest.outcome === 'failed' || latest.outcome === 'paused') ? latest.id : undefined
  // Let the browser own toggles. Only new trouble overrides a manual collapse.
  useLayoutEffect(() => {
    if (details.current && defaultOpen) details.current.open = true
  }, [defaultOpen])
  useLayoutEffect(() => {
    if (details.current && (failed || problem)) details.current.open = true
  }, [failed, problem])
  if (diary) {
    const items = recent.filter((e) => e.mode === 'diary-sync')
    return (
      <section className="ds-history" aria-label="最近同步记录">
        <div className="ds-bar">
          <h3>最近同步</h3>
          {failed ? (
            <button className="ds-link" onClick={load}>
              重新读取
            </button>
          ) : (
            items.length > 3 && (
              <button className="ds-link" aria-expanded={all} onClick={() => setAll(!all)}>
                {all ? '收起' : '查看全部（' + items.length + '）'}
              </button>
            )
          )}
        </div>
        {failed ? (
          <p role="alert">未能读取同步记录</p>
        ) : events === null ? (
          <p>正在读取…</p>
        ) : !items.length ? (
          <p>暂无同步记录</p>
        ) : (
          items.slice(0, all ? 10 : 3).map((event) => {
            const result =
              event.outcome === 'succeeded' ? '成功' : GIT_SYNC_OUTCOME_LABELS[event.outcome]
            const trigger =
              event.action === 'recover'
                ? '中断恢复'
                : event.trigger === 'workspace-enter'
                  ? '进入空间'
                  : event.trigger
                    ? GIT_SYNC_TRIGGER_LABELS[event.trigger]
                    : '同步'
            const detail = event.reasonCode
              ? GIT_SYNC_REASON_LABELS[event.reasonCode] || event.message
              : event.received === 0 && event.sent === 0
                ? '没有变更'
                : [
                    event.sent ? '上传 ' + event.sent + ' 项' : '',
                    event.received ? '收到 ' + event.received + ' 项' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')
            return (
              <div className="ds-record" key={event.id} title={event.message}>
                <time dateTime={event.at}>{syncTime(event.at)}</time>
                <span>
                  {trigger}
                  {event.repository && event.repository !== diary.repository
                    ? ' · ' + event.repository
                    : ''}
                </span>
                <span>{detail}</span>
                <span data-ok={event.outcome === 'succeeded'}>{result}</span>
              </div>
            )
          })
        )}
      </section>
    )
  }
  const summaryHint = failed
    ? '未能读取同步记录'
    : events === null
      ? '正在读取…'
      : latest
        ? `上次：${new Date(latest.at).toLocaleString()} · ${describeEvent(latest)}`
        : '暂无同步记录'
  return (
    <details
      className="workspace-settings-disclosure project-sync-history"
      aria-label="最近同步记录"
      ref={details}
    >
      <summary>
        <span className="workspace-settings-disclosure-left">
          <strong className="workspace-settings-disclosure-title">最近同步记录与诊断</strong>
          <span className="muted">{summaryHint}</span>
        </span>
      </summary>
      <div className="workspace-settings-disclosure-body">
        <div className="workspace-settings-card-head">
          <span className="muted">本机最近 10 条同步事件</span>
          <button type="button" className="project-sync-link" onClick={load}>
            刷新
          </button>
        </div>
        {failed ? (
          <p role="alert">未能读取同步记录</p>
        ) : events === null ? (
          <p role="status">正在读取…</p>
        ) : recent.length === 0 ? (
          <p className="muted">暂无同步记录</p>
        ) : (
          <ul className="project-sync-list">
            {recent.map((event) => (
              <li key={event.id} data-outcome={event.outcome}>
                <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>{' '}
                {describeEvent(event)}
                {event.message && <div className="muted">{event.message}</div>}
              </li>
            ))}
          </ul>
        )}
        <footer>
          <button
            type="button"
            onClick={() =>
              useTabStore.getState().openTab({
                type: 'settings',
                title: '设置',
                icon: '⚙️',
                settingsSection: 'diagnostics',
              })
            }
          >
            查看排查日志
          </button>
          <button type="button" onClick={() => void copyGitSyncDiagnostic(path)}>
            复制同步诊断
          </button>
        </footer>
      </div>
    </details>
  )
}
