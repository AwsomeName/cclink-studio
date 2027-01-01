import { CopyRepository, SyncRepositoryReview } from './SyncRepository'
import { isWorkspaceBriefPath } from '@shared/workspace-brief'
import { useEffect, useRef, useState } from 'react'
import {
  PROJECT_SYNC_SCHEDULE_LABELS,
  parseGitHubHttpsRepository,
  type ProjectSyncFileResolution,
  type ProjectSyncPreview,
} from '@shared/git'
import { useTabStore } from '../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
  type WorkspaceTarget,
} from '../../stores/workspace-store'
import {
  DiarySyncChoice,
  diarySyncChoiceReady,
  type DiarySyncChoiceValue,
} from '../workspace-open/DiarySyncChoice'
import {
  adoptBackupSync,
  verifyProjectLocation,
  loadProjectSyncPreview,
  projectSyncLabel,
  showPrivateRepository,
  runProjectSync,
  setupProjectSync,
  stopProjectSync,
  useProjectSync,
  useProjectSyncDraft,
  useProjectSyncFocus,
  projectSyncBlocker,
} from './project-sync-view-state'
import { GithubRepositoryValue } from '../workspace-open/GithubRepositoryValue'
import { copyGitSyncDiagnostic } from '../diagnostics/git-sync-diagnostic-report'
import { GitManagedView, RemoteSyncHead, SyncHistory } from './GitSyncSections'
import { ChangeRepository, ProjectSyncOptionsPanel } from './ProjectSyncOptions'
import { useGitRemoteState } from './git-remote-updates'
import '../workspace-open/fixed-spaces.css'
import './project-sync.css'
import { GitAccess } from './GitAccess'

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + ' GB'
  if (bytes >= 1024 ** 2) return Math.round(bytes / 1024 ** 2) + ' MB'
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB'
  return bytes + ' B'
}

/** GitHub allows letters, digits, “.”, “_” and “-”; Chinese folder names fall back. */
export function defaultRepositoryName(path: string): string {
  const base = path.split('/').filter(Boolean).at(-1) ?? ''
  const name = base
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 100)
  return name || 'studio-project'
}

const skipReason: Record<string, string> = {
  large: '超过 50 MB',
  sensitive: '可能含密钥',
  'nested-repository': '另一个 Git 仓库',
}

function ScopePreview({ preview }: { preview: ProjectSyncPreview }): React.ReactElement {
  const groups = preview.groups.slice(0, 7)
  const rest = preview.groups.slice(7).reduce((n, g) => n + g.files, 0)
  return (
    <div className="project-sync-scope">
      <section>
        <header>
          <b>项目文件</b>
          <small>
            {preview.files}
            {preview.truncated ? '+' : ''} 个 · {formatBytes(preview.bytes)}
          </small>
        </header>
        <ul>
          {groups.map((g) => (
            <li key={g.name}>
              <span>
                {g.name === ''
                  ? '其他文件'
                  : g.name === '.cclink-studio'
                    ? '项目设置、共享定时任务'
                    : g.name + '/'}
              </span>
              <small>
                {g.files} · {formatBytes(g.bytes)}
              </small>
            </li>
          ))}
          {rest > 0 && (
            <li>
              <span>其余文件夹</span>
              <small>{rest}</small>
            </li>
          )}
          {!preview.files && <li className="muted">还没有可上传的文件</li>}
        </ul>
      </section>
      {(preview.companyIssue || preview.company) && (
        <section className="project-sync-company">
          <header>
            <b>公司记录与账目</b>
            <small>逐条同步</small>
          </header>
          {preview.companyIssue ? (
            <p role="alert">公司数据异常，暂时无法统计：{preview.companyIssue}</p>
          ) : (
            preview.company && (
              <ul>
                {preview.company.map((c) => (
                  <li key={c.label}>
                    <span>{c.label}</span>
                    <small>{c.count}</small>
                  </li>
                ))}
                {!preview.company.length && <li className="muted">启用公司视图后随项目同步</li>}
              </ul>
            )
          )}
        </section>
      )}
      <section>
        <header>
          <b>不会上传</b>
          <small>已排除</small>
        </header>
        <ul>
          {preview.skipped.slice(0, 8).map((s) => (
            <li key={s.path}>
              <span title={s.path}>{s.path}</span>
              <small>
                {s.size ? formatBytes(s.size) + ' · ' : ''}
                {s.reason === 'large' && preview.maxFileBytes
                  ? `超过 ${Math.round(preview.maxFileBytes / 1024 / 1024)} MB`
                  : skipReason[s.reason]}
              </small>
            </li>
          ))}
          {(preview.excluded ?? []).slice(0, 8).map((p) => (
            <li key={'x:' + p}>
              <span title={p}>{p}</span>
              <small>你设置的额外不上传</small>
            </li>
          ))}
          {preview.generated.slice(0, 4).map((p) => (
            <li key={p}>
              <span title={p}>{p}</span>
              <small>可重新生成</small>
            </li>
          ))}
          {preview.skipped.length + preview.generated.length + (preview.excluded?.length ?? 0) ===
            0 && <li className="muted">没有</li>}
          {preview.skipped.length > 8 && (
            <li className="muted">还有 {preview.skipped.length - 8} 个</li>
          )}
        </ul>
      </section>
      <section>
        <header>
          <b>只在这台电脑</b>
          <small>不随同步</small>
        </header>
        <ul>
          <li>
            <span>Agent 会话、窗口布局</span>
            <small>本机</small>
          </li>
          <li>
            <span>发布任务记录、下载</span>
            <small>本机</small>
          </li>
          <li>
            <span>网站账号登录、GitHub Token</span>
            <small>从不上传</small>
          </li>
          <li>
            <span>公司数据库文件</span>
            <small>由记录读入</small>
          </li>
        </ul>
      </section>
    </div>
  )
}

function usePreview(path: string | null): { preview?: ProjectSyncPreview; error: string } {
  const { preview, snapshot } = useProjectSync(path)
  // A successful round can repair the database or import records. Refresh the visible scope.
  const checkedAt = snapshot?.checkedAt
  const [error, setError] = useState('')
  useEffect(() => {
    setError('')
    if (!path) return
    let active = true
    loadProjectSyncPreview(path).catch((e) => {
      if (active) setError(e instanceof Error ? e.message : String(e))
    })
    return () => {
      active = false
    }
  }, [path, checkedAt])
  return { preview: preview?.workspacePath === path ? preview : undefined, error }
}

/**
 * 改为自动同步（沿用原仓库）, shown wherever a manual-backup project would otherwise read
 * “由 Git 管理”: the home choice, the home card and 项目设置 › 同步.
 */
export function AdoptBackupOffer({
  path,
  onDecline,
}: {
  path: string
  onDecline?: () => void
}): React.ReactElement | null {
  const state = useProjectSync(path)
  const url = state.preview?.backupRemoteUrl
  if (!url) return null
  const parsed = parseGitHubHttpsRepository(url)
  const repo = parsed ? `${parsed.owner}/${parsed.name}` : url
  return (
    <>
      <p>
        原来用“手动 Git 备份”上传到 github.com/{repo}
        ，只上传、不接收。改为自动同步后沿用这个仓库和已有历史：进入项目时、留在前台每个整点自动收发，另一台电脑、手机和
        iPad 都能打开。仓库必须是私有的。
      </p>
      {state.error && <p role="alert">{state.error}</p>}
      <footer>
        <button
          className="primary"
          disabled={state.busy}
          onClick={() => void adoptBackupSync(path)}
        >
          {state.busy ? '正在同步…' : '改为自动同步（沿用原仓库）'}
        </button>
        {onDecline && (
          <button disabled={state.busy} onClick={onDecline}>
            暂不，继续手动备份
          </button>
        )}
      </footer>
    </>
  )
}

function SetupView({
  path,
  preview,
  previewError,
}: {
  path: string
  preview?: ProjectSyncPreview
  previewError: string
}): React.ReactElement {
  const name = useWorkspaceStore((s) => s.settingsSnapshot?.settings.name) ?? ''
  const state = useProjectSync(path)
  // The home choice (“下一步：看会上传什么”) carries its pick here so it is not chosen twice.
  const [choice, setChoice] = useState<DiarySyncChoiceValue>(() => {
    const draft = useProjectSyncDraft.getState()
    return draft.path === path && draft.choice
      ? draft.choice
      : { mode: 'none', name: defaultRepositoryName(path), url: '' }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const urlInvalid =
    choice.mode === 'url' && choice.url.trim() !== '' && !parseGitHubHttpsRepository(choice.url)
  const ready =
    choice.mode === 'none'
      ? !state.deferred
      : diarySyncChoiceReady(choice) && !urlInvalid && !!preview
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      // The panel turns into the live status once the address is recorded; failures stay on the
      // project's sync state and show below.
      await setupProjectSync(path, choice)
      useProjectSyncDraft.setState({ path: null, choice: undefined })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  if (preview?.gitManaged && preview.backupRemoteUrl)
    return (
      <>
        <RemoteSyncHead badge="手动 Git 备份" />
        <h4>这个项目用过手动 Git 备份</h4>
        <AdoptBackupOffer path={path} />
      </>
    )
  if (preview?.gitManaged) return <GitManagedView key={path} path={path} />
  // Wait for the folder check so a Git repository never flashes the setup form.
  if (!preview && !previewError)
    return (
      <>
        <RemoteSyncHead />
        <p role="status">正在检查这个文件夹…</p>
      </>
    )
  return (
    <>
      <RemoteSyncHead badge="未开启 · 仅本机" />
      <h4>设置同步</h4>
      <p className="project-sync-sub">
        {name} · {path}
      </p>
      <h4>同步到哪里</h4>
      <DiarySyncChoice
        value={choice}
        onChange={setChoice}
        disabled={busy}
        noneLabel="暂不同步"
        noneHint="只在这台电脑；手机和 iPad 上看不到"
      />
      {urlInvalid && (
        <p role="alert">只接受 GitHub 私有仓库地址，例如 https://github.com/你的账号/仓库.git</p>
      )}
      {choice.mode === 'url' && !urlInvalid && (
        <p className="project-sync-hint">
          保存时用已保存的 GitHub 账号检查：公开仓库、无权访问的仓库无法保存。仓库只用于这个项目。
        </p>
      )}
      <details className="project-sync-advanced">
        <summary>同步时机、额外不上传、上限与冲突处理</summary>
        <ProjectSyncOptionsPanel path={path} />
      </details>
      <h4>第一次会上传什么</h4>
      {preview ? (
        <ScopePreview preview={preview} />
      ) : previewError ? (
        <p role="alert">{previewError}</p>
      ) : (
        <p>正在列出文件…</p>
      )}
      {choice.mode !== 'none' && (
        <>
          <h4>谁能看到</h4>
          <p>
            项目文件（公司项目还包括客户和账目记录）会存在这个 GitHub
            私有仓库里，能打开仓库的人都能读到，不需要另设密码。不要把仓库设为公开或添加不需要的协作者；仓库变成公开时同步会自动暂停。
          </p>
        </>
      )}
      <p className="project-sync-note">
        保存后按“同步时机”自动双向同步（默认进入项目时、留在前台每个整点），也可随时点“立即同步”。两边改了同一处时会暂停等你决定，不会覆盖任何一份。
      </p>
      {error && <p role="alert">{error}</p>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.deferred && choice.mode === 'none' && (
        <p className="project-sync-hint">
          已选暂不同步：这个项目只在这台电脑上，手机和 iPad 上看不到。
        </p>
      )}
      <footer>
        <button
          className="primary"
          disabled={!ready || busy || state.busy}
          onClick={() => void save()}
        >
          {busy || state.busy ? '正在同步…' : choice.mode === 'none' ? '暂不同步' : '保存并同步'}
        </button>
      </footer>
    </>
  )
}

function ConflictView({ path }: { path: string }): React.ReactElement {
  const state = useProjectSync(path)
  const snap = state.snapshot!
  const files = snap.conflictFiles ?? []
  const texts = files.filter((f) => f.kind === 'text')
  const binaries = files.filter((f) => f.kind !== 'text')
  const [feedback, setFeedback] = useState('')
  const [choices, setChoices] = useState<Record<string, ProjectSyncFileResolution>>({})
  const ready =
    (!texts.length || feedback.trim()) && binaries.every((f) => choices[f.path]) && !state.busy
  return (
    <>
      <RemoteSyncHead badge="同步暂停 · 待处理" tone="warn" />
      <h4>两份内容需要你决定</h4>
      <p>这台电脑和另一台电脑改了同一处。两份都已保留，你决定前不会覆盖任何一份。</p>
      {texts.length > 0 && (
        <>
          <h4>文字：{texts.map((t) => t.path).join('、')}</h4>
          <pre className="project-sync-pre">{snap.conflict}</pre>
          <label className="project-sync-field">
            告诉 AI 怎么处理
            <textarea
              placeholder="例如：价格用 659 元，其余用 MacBook Air 的写法。"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          </label>
        </>
      )}
      {binaries.map((f) => (
        <fieldset key={f.path} className="project-sync-choice">
          <legend>{f.kind === 'record' ? f.label : f.path}</legend>
          {f.kind === 'record' && (
            <table className="project-sync-fields">
              <thead>
                <tr>
                  <th>字段</th>
                  <th>这台电脑</th>
                  <th>另一台电脑</th>
                </tr>
              </thead>
              <tbody>
                {f.fields?.map((field) => (
                  <tr key={field.name}>
                    <td>{field.name}</td>
                    <td>{field.local}</td>
                    <td>{field.remote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {(
            [
              ['local', f.hasLocal ? '用这台电脑的' : '照这台电脑删除'],
              ['remote', f.hasRemote ? '用另一台电脑的' : '照另一台电脑删除'],
              ...(f.kind === 'file' && !isWorkspaceBriefPath(f.path) && f.hasLocal && f.hasRemote
                ? [['both', '两份都留（另一份加后缀）']]
                : []),
            ] as Array<[ProjectSyncFileResolution, string]>
          ).map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name={'resolve-' + f.path}
                checked={choices[f.path] === value}
                onChange={() => setChoices({ ...choices, [f.path]: value })}
              />
              {label}
            </label>
          ))}
        </fieldset>
      ))}
      {state.error && <p role="alert">{state.error}</p>}
      <footer>
        <button
          className="primary"
          disabled={!ready}
          onClick={() =>
            void runProjectSync(path, true, {
              feedback: feedback.trim() || undefined,
              resolutions: binaries.length ? choices : undefined,
            })
          }
        >
          {state.busy ? '正在同步…' : '继续同步'}
        </button>
        <span className="muted">稍后处理也可以，状态会一直显示“同步暂停”。</span>
      </footer>
    </>
  )
}

function DeletionsView({ path }: { path: string }): React.ReactElement {
  const state = useProjectSync(path)
  const deleted = state.snapshot!.pendingDeletions!
  return (
    <>
      <RemoteSyncHead badge="同步暂停 · 待处理" tone="warn" />
      <h4>另一台电脑删除了 {deleted.length} 个文件</h4>
      <p>一次删除很多文件时先停下来问你。这台电脑上的文件还在。</p>
      <ul className="project-sync-list">
        {deleted.slice(0, 12).map((p) => (
          <li key={p}>{p}</li>
        ))}
        {deleted.length > 12 && <li className="muted">还有 {deleted.length - 12} 个</li>}
      </ul>
      {state.error && <p role="alert">{state.error}</p>}
      <footer>
        <button
          className="primary"
          disabled={state.busy}
          onClick={() => void runProjectSync(path, true, { deletions: 'apply' })}
        >
          照做，删除这些文件
        </button>
        <button
          disabled={state.busy}
          onClick={() => void runProjectSync(path, true, { deletions: 'restore' })}
        >
          不删除，重新上传它们
        </button>
      </footer>
      <p className="muted">删除后仍可从同步历史找回。</p>
    </>
  )
}

function openGitHubSettings(): void {
  useTabStore.getState().openTab({
    type: 'settings',
    title: '设置',
    icon: '⚙️',
    settingsSection: 'connections:github',
  })
}

function StatusView({
  path,
  preview,
  previewError,
}: {
  path: string
  preview?: ProjectSyncPreview
  previewError: string
}): React.ReactElement {
  const state = useProjectSync(path)
  const snap = state.snapshot!
  const { prefs } = useGitRemoteState(path)
  const [stopTarget, setStopTarget] = useState<(WorkspaceTarget & { remoteUrl: string }) | null>(
    null,
  )
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState('')
  // A replacement repository invalidates the prompt, not this project's unsaved rules.
  if (stopTarget && stopTarget.remoteUrl !== snap.remoteUrl) setStopTarget(null)
  const confirmStop = async () => {
    if (!stopTarget || state.busy || stopping) return
    if (!isWorkspaceTargetCurrent(stopTarget)) {
      setStopTarget(null)
      return
    }
    const operation = stopProjectSync(stopTarget, stopTarget.remoteUrl)
    if (!operation) return
    setStopping(true)
    setStopError('')
    try {
      await operation
    } catch (e) {
      if (isWorkspaceTargetCurrent(stopTarget))
        setStopError(e instanceof Error ? e.message : String(e))
    } finally {
      setStopping(false)
    }
  }
  const [error, setError] = useState('')
  const publicRepo = state.errorCode === 'REPOSITORY_NOT_PRIVATE'
  const account = ['AUTHENTICATION_FAILED', 'ACCOUNT_NOT_CONFIGURED'].includes(
    state.errorCode ?? '',
  )
  const pending = snap.pendingRemoteUrl
  if (pending)
    return (
      <>
        <RemoteSyncHead badge="同步暂停 · 待处理" tone="warn" />
        <h4>更换结果待核对</h4>
        <p>同步中断，新仓库可能已收到部分内容。确认前已暂停自动同步。</p>
        <p>上次同步位置　{snap.remoteUrl}</p>
        <p>待核对仓库　{pending}</p>
        {state.error && <p role="alert">{state.error}</p>}
        <button
          className="primary"
          disabled={state.busy}
          onClick={() => void runProjectSync(path, true, { url: pending })}
        >
          核对并继续同步
        </button>
      </>
    )
  if (preview?.originIssue)
    return (
      <>
        <RemoteSyncHead badge="同步暂停 · 待处理" tone="warn" />
        <h4>同步已暂停</h4>
        <p>{preview.originIssue.message}</p>
        <SyncRepositoryReview
          key={JSON.stringify([snap.remoteUrl, preview.originIssue])}
          issue={preview.originIssue}
          previous={snap.remoteUrl}
          blocked={!!(snap.conflict || snap.conflictFiles?.length || snap.pendingDeletions?.length)}
          busy={!!state.busy}
          onRefresh={() => void loadProjectSyncPreview(path).catch((e) => setError(String(e)))}
          onConfirm={async (input) => {
            await runProjectSync(path, true, input)
          }}
        />
        {(error || state.error) && <p role="alert">{error || state.error}</p>}
      </>
    )
  const parsed = parseGitHubHttpsRepository(snap.remoteUrl)
  const firstRoundPending = !snap.checkedAt
  const companyError = state.errorCode === 'COMPANY_DATA_ERROR'
  const errorTitle = companyError
    ? '公司数据异常'
    : account
      ? 'GitHub 账号授权'
      : publicRepo
        ? '仓库不是私有的，同步已暂停'
        : ['NETWORK_ERROR', 'REMOTE_CONFLICT', 'GIT_COMMAND_FAILED'].includes(state.errorCode ?? '')
          ? 'Git 同步异常'
          : '同步暂停'
  return (
    <>
      <RemoteSyncHead
        badge={stopping ? '正在停止同步…' : projectSyncLabel(state)}
        tone={
          state.error || (firstRoundPending && !state.busy)
            ? 'warn'
            : state.busy || state.pending
              ? ''
              : 'ok'
        }
      />
      {state.error && <h4>{errorTitle}</h4>}
      {publicRepo && (
        <>
          <p className="project-sync-warn">
            这台电脑上的项目、公司记录和账目都没有变化，可以照常使用。Studio
            不会再上传，也不会从中接收。之前已上传的内容在仓库改回私有前仍可被看到。
          </p>
          <ol className="project-sync-list">
            <li>
              在 GitHub 打开仓库 Settings → General → Danger Zone，把 Visibility 改回 Private。
            </li>
            <li>回到这里点“已改回私有，重新检查”。</li>
          </ol>
        </>
      )}
      {state.error && <p role="alert">{state.error}</p>}
      {companyError && (
        <p>
          这不是仓库或 Git 的问题，不需要更换仓库地址。可以先重试；仍失败时复制诊断。{' '}
          <button
            type="button"
            className="project-sync-link"
            onClick={() => void copyGitSyncDiagnostic(path)}
          >
            复制同步诊断
          </button>
        </p>
      )}
      {account && (
        <p>
          在设置中保存正确的 GitHub 账号和 Token 后会自动继续。{' '}
          <button className="project-sync-link" onClick={openGitHubSettings}>
            去设置
          </button>
        </p>
      )}
      <dl className="project-sync-kv">
        <dt>仓库</dt>
        <dd>
          <GithubRepositoryValue
            repository={parsed ? `${parsed.owner}/${parsed.name}` : undefined}
            loading={false}
          />{' '}
          {parsed && showPrivateRepository(state) && (
            <span className="workspace-settings-badge">私有</span>
          )}{' '}
          <CopyRepository
            key={snap.remoteUrl}
            address={parsed ? snap.remoteUrl : ''}
            verify={async () => {
              const target = captureActiveWorkspaceTarget()
              return (
                target.ref.kind === 'local' &&
                target.ref.path === path &&
                (await verifyProjectLocation(path, snap.remoteUrl)) &&
                isWorkspaceTargetCurrent(target)
              )
            }}
          />
        </dd>
        <dt>上次</dt>
        <dd>
          {!firstRoundPending
            ? new Date(snap.checkedAt).toLocaleString() +
              ` · 收到 ${snap.received ?? 0} 个文件，上传 ${snap.sent ?? 0} 个`
            : '仓库已保存，尚未完成首次同步'}
        </dd>
        <dt>自动</dt>
        <dd>{PROJECT_SYNC_SCHEDULE_LABELS[prefs.syncSchedule]}</dd>
        <dt>账号</dt>
        <dd>
          设置中已保存的 GitHub 账号{' '}
          <button type="button" className="project-sync-link" onClick={openGitHubSettings}>
            检查账号
          </button>
        </dd>
      </dl>
      <footer className="project-sync-actions">
        <button
          className="primary"
          disabled={state.busy || !!stopTarget}
          onClick={() => void runProjectSync(path, true)}
        >
          {state.busy && !stopping
            ? '正在同步…'
            : publicRepo
              ? '已改回私有，重新检查'
              : state.error
                ? '重试同步'
                : '立即同步'}
        </button>
        <button
          disabled={state.busy || !!stopTarget}
          onClick={() => {
            const target = captureActiveWorkspaceTarget()
            if (
              target.ref.kind !== 'local' ||
              target.ref.path !== path ||
              !isWorkspaceTargetCurrent(target)
            )
              return
            setStopError('')
            setStopTarget({ ...target, remoteUrl: snap.remoteUrl })
          }}
        >
          停止同步
        </button>
      </footer>
      {stopTarget && (
        <div className="project-sync-confirm">
          <p>停止同步这个项目？文件和同步历史保留在这台电脑和 GitHub 上。</p>
          {stopError && <p role="alert">{stopError}</p>}
          <div className="workspace-form-actions">
            <button disabled={state.busy || stopping} onClick={() => void confirmStop()}>
              {stopping ? '正在停止同步…' : '确认停止'}
            </button>
            <button disabled={stopping} onClick={() => setStopTarget(null)}>
              取消
            </button>
          </div>
        </div>
      )}
      {previewError ? (
        <p role="alert">{previewError}</p>
      ) : preview ? (
        <details className="workspace-settings-disclosure">
          <summary>
            <span className="workspace-settings-disclosure-left">
              <strong className="workspace-settings-disclosure-title">同步范围</strong>
            </span>
            {Number.isFinite(preview.files) && (
              <span className="muted">
                {preview.files}
                {preview.truncated ? '+' : ''} 个
                {Number.isFinite(preview.bytes) && ' · ' + formatBytes(preview.bytes)}
              </span>
            )}
          </summary>
          <ScopePreview preview={preview} />
        </details>
      ) : (
        <p>正在列出文件…</p>
      )}
      <ProjectSyncOptionsPanel path={path} collapsible />
      <ChangeRepository path={path} confirmingStop={!!stopTarget} />
    </>
  )
}

/**
 * 项目设置页里的“同步”区，与我的空间的同步页同一形态：未设置时直接给出设置表单，
 * 设置后显示同步位置、暂停原因或待你决定的内容。没有弹窗，状态栏和首页卡片都跳到这里。
 */
export function ProjectSyncSettings({ path }: { path: string | null }): React.ReactElement {
  const state = useProjectSync(path)
  const { preview, error: previewError } = usePreview(state.loaded ? path : null)
  const blocker = projectSyncBlocker({ ...state, preview })
  const view = !state.snapshot?.remoteUrl ? 'setup' : (blocker ?? 'status')
  const generation = useWorkspaceStore((s) => s.generation)
  const focus = useProjectSyncFocus((s) => (s.generation === generation ? s.request : 0))
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (focus) ref.current?.scrollIntoView({ block: 'start' })
  }, [focus])
  return (
    <section ref={ref} id="project-sync" className="project-sync-panel" aria-label="项目同步">
      {!path ? (
        <>
          <RemoteSyncHead />
          <GitAccess key={generation} />
        </>
      ) : !state.loaded ? (
        <>
          <RemoteSyncHead />
          <p role="status">正在读取同步状态…</p>
        </>
      ) : view === 'setup' ? (
        <SetupView path={path} preview={preview} previewError={previewError} />
      ) : view === 'deletions' ? (
        <DeletionsView path={path} />
      ) : view === 'conflict' ? (
        <ConflictView path={path} />
      ) : (
        <StatusView
          key={JSON.stringify([path, generation, view])}
          path={path}
          preview={preview}
          previewError={previewError}
        />
      )}
      {path && state.loaded && (
        <SyncHistory path={path} defaultOpen={Boolean(state.error || blocker)} />
      )}
    </section>
  )
}
