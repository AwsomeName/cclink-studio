import { useEffect, useState } from 'react'
import { useActiveLocalRoot } from '../workspace-open/project-tools'
import { parseGitHubHttpsRepository } from '@shared/git'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import {
  deferProjectSync,
  isProjectSyncPaused,
  loadProjectSyncPreview,
  needsProjectSyncChoice,
  setupProjectSync,
  useProjectSyncDraft,
  type ProjectSyncSetupChoice,
  openProjectSyncSettings,
  projectSyncLabel,
  showPrivateRepository,
  runProjectSync,
  useProjectSync,
} from './project-sync-view-state'
import { DiarySyncChoice, diarySyncChoiceReady } from '../workspace-open/DiarySyncChoice'
import { AdoptBackupOffer, defaultRepositoryName } from './ProjectSyncSettings'
import './project-sync.css'

/** The local project that may use project sync: not My Space, not a diary, not remote. */
export function useProjectSyncPath(): string | null {
  const root = useActiveLocalRoot()
  const settings = useWorkspaceStore((s) => s.settingsSnapshot)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  if (!root || root === spaces?.personal?.workspacePath || root === spaces?.hub?.workspacePath)
    return null
  if (settings?.workspacePath !== root || settings.settings.type === 'diary') return null
  return root
}

function describeLast(received?: number, sent?: number): string {
  const parts = [
    received ? `收到 ${received} 个文件` : '',
    sent ? `上传 ${sent} 个文件` : '',
  ].filter(Boolean)
  return parts.length ? parts.join('，') : '没有改动'
}

/** 项目首页“同步”卡片（效果稿 project-sync-2026-11-24：home / synced / git）。 */
export function ProjectSyncCard({
  className = '',
}: {
  className?: string
}): React.ReactElement | null {
  const path = useProjectSyncPath()
  const state = useProjectSync(path)
  const type = useWorkspaceStore((s) => s.settingsSnapshot?.settings.type)
  useEffect(() => {
    if (path) void loadProjectSyncPreview(path).catch(() => {})
  }, [path])
  if (!path || !state.loaded) return null
  const snap = state.snapshot
  const gitManaged = !snap?.remoteUrl && state.preview?.gitManaged
  const backup = Boolean(gitManaged && state.preview?.backupRemoteUrl)
  const heading = (
    <div className="project-sync-card-head">
      <h2>同步</h2>
      <span
        className={
          'project-sync-tag ' +
          (!snap?.remoteUrl || state.busy
            ? ''
            : isProjectSyncPaused(state) || !snap.checkedAt
              ? 'warn'
              : 'ok')
        }
      >
        {backup
          ? '手动备份'
          : gitManaged
            ? '由 Git 管理'
            : !snap?.remoteUrl
              ? '未设置'
              : isProjectSyncPaused(state)
                ? '已暂停'
                : state.busy
                  ? '同步中'
                  : snap.checkedAt
                    ? '已同步'
                    : projectSyncLabel(state)}
      </span>
      {snap?.remoteUrl && (
        <button disabled={state.busy} onClick={() => void runProjectSync(path, true)}>
          {state.busy ? '同步中…' : '立即同步'}
        </button>
      )}
    </div>
  )
  if (backup)
    return (
      <section className={'project-sync-card ' + className} aria-label="同步">
        {heading}
        <AdoptBackupOffer path={path} />
      </section>
    )
  if (gitManaged)
    return (
      <section className={'project-sync-card ' + className} aria-label="同步">
        {heading}
        <p>
          这个文件夹本身是 Git 仓库。Studio 不会替你自动提交或推送，请用左下角 Git
          查看变更、提交并推送。
        </p>
      </section>
    )
  if (!snap?.remoteUrl)
    return (
      <section className={'project-sync-card ' + className} aria-label="同步">
        {heading}
        <p>
          {state.deferred
            ? '这个项目只在这台电脑上，手机和 iPad 上看不到。设置后另一台电脑、手机和 iPad 都能打开，也可当作备份。'
            : '把这个项目同步到你自己的 GitHub 私有仓库，另一台电脑、手机和 iPad 都能打开，两边自动保持一致，也可当作备份。'}
        </p>
        <dl className="project-sync-kv">
          <dt>会同步</dt>
          <dd>
            项目里的文档、图片、设计稿，项目设置和共享定时任务
            {type === 'company' ? '；公司记录（业务、客户与售后、决策）和公司账目' : ''}
          </dd>
          <dt>只在本机</dt>
          <dd>Agent 会话、网站登录、Token、超过单文件上限的文件</dd>
        </dl>
        <button className="primary" onClick={() => openProjectSyncSettings(path)}>
          设置同步
        </button>
      </section>
    )
  const repo = snap.repository ?? parseGitHubHttpsRepository(snap.remoteUrl)?.name
  const next = new Date()
  next.setHours(next.getHours() + 1, 0, 0, 0)
  return (
    <section className={'project-sync-card ' + className} aria-label="同步">
      {heading}
      {isProjectSyncPaused(state) && (
        <p className="project-sync-warn">
          {projectSyncLabel(state)}{' '}
          <button className="project-sync-link" onClick={() => openProjectSyncSettings(path)}>
            查看
          </button>
        </p>
      )}
      <dl className="project-sync-kv">
        <dt>位置</dt>
        <dd>
          github.com/{repo}
          {showPrivateRepository(state) && '（私有）'}
        </dd>
        <dt>上次</dt>
        <dd>
          {snap.checkedAt
            ? new Date(snap.checkedAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              }) +
              ' · ' +
              describeLast(snap.received, snap.sent)
            : '还没有完成过同步'}
        </dd>
        <dt>下次</dt>
        <dd>
          {next.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}，或下次进入项目时
        </dd>
        {!!snap.skipped?.length && (
          <>
            <dt>未同步</dt>
            <dd>
              {snap.skipped.length} 个文件 ·{' '}
              <button className="project-sync-link" onClick={() => openProjectSyncSettings(path)}>
                查看
              </button>
            </dd>
          </>
        )}
      </dl>
      <p className="project-sync-foot">
        只同步到私有仓库 · 会话与网站登录只在这台电脑 ·{' '}
        <button className="project-sync-link" onClick={() => openProjectSyncSettings(path)}>
          同步位置
        </button>
      </p>
    </section>
  )
}

/** Status bar item replacing the Git item for projects that use project sync. */
export function ProjectSyncStatus({ path }: { path: string }): React.ReactElement {
  const state = useProjectSync(path)
  return (
    <button
      className={
        'status-bar-item project-sync-status' + (isProjectSyncPaused(state) ? ' alert' : '')
      }
      onClick={() => openProjectSyncSettings(path)}
      data-overflow={'同步：' + projectSyncLabel(state)}
      aria-label={'同步：' + projectSyncLabel(state)}
    >
      {isProjectSyncPaused(state) ? '⚠' : '↻'} {projectSyncLabel(state)}
    </button>
  )
}

/**
 * 第一次打开项目时首页顶部的“这个项目要同步吗？”（效果稿 ② / ⑤）。不弹窗、不挡住其他区域；
 * 选“暂不同步”记在本机，选同步则带着选择进入项目设置 › 同步看会上传什么。
 */
export function ProjectSyncChoiceBanner({
  drawer,
}: { drawer?: { expanded: boolean; toggle(): void } } = {}): React.ReactElement | null {
  const path = useProjectSyncPath()
  const state = useProjectSync(path)
  const [choice, setChoice] = useState<ProjectSyncSetupChoice>(() => ({
    mode: 'none',
    name: path ? defaultRepositoryName(path) : '',
    url: '',
  }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Until the saved account is read the default option may still change; don't act on it yet.
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (path) void loadProjectSyncPreview(path).catch(() => {})
  }, [path])
  useEffect(() => {
    setChoice((c) => ({ ...c, name: path ? defaultRepositoryName(path) : '' }))
  }, [path])
  if (!path || !needsProjectSyncChoice(state)) return null
  const defer = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await deferProjectSync(path)
      if (drawer?.expanded) drawer.toggle()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const strip = drawer && (
    <div className="company-actions">
      <strong>公司空间尚未开启跨设备同步</strong>
      <button aria-expanded={drawer.expanded} onClick={drawer.toggle}>
        {drawer.expanded ? '收起' : '设置同步'}
      </button>
      <button disabled={busy} onClick={() => void defer()}>
        暂不同步
      </button>
    </div>
  )
  if (drawer && !drawer.expanded)
    return (
      <section className="project-sync-choice-banner">
        {strip}
        {(error || state.error) && <p role="alert">{error || state.error}</p>}
      </section>
    )
  if (state.preview?.gitManaged)
    return (
      <section className="project-sync-choice-banner" aria-label="这个项目要同步吗">
        {strip}
        <h2>这个项目用过手动 Git 备份，要改为自动同步吗？</h2>
        <AdoptBackupOffer path={path} onDecline={busy ? undefined : () => void defer()} />
        {error && <p role="alert">{error}</p>}
      </section>
    )
  const failed = Boolean(state.error)
  const next = (): void => {
    if (choice.mode === 'none') return void defer()
    if (failed) return void setupProjectSync(path, choice)
    useProjectSyncDraft.setState({ path, choice })
    openProjectSyncSettings(path)
  }
  return (
    <section className="project-sync-choice-banner" aria-label="这个项目要同步吗">
      {strip ?? <h2>这个项目要同步吗？</h2>}
      <DiarySyncChoice
        value={choice}
        onChange={setChoice}
        disabled={busy}
        noneLabel="暂不同步"
        noneHint="只在这台电脑；手机和 iPad 上看不到，之后可在项目设置里开启"
        onDefaultSettled={() => setSettled(true)}
      />
      {failed && <p role="alert">{state.error}</p>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button
          className="primary"
          disabled={busy || !settled || !diarySyncChoiceReady(choice)}
          onClick={next}
        >
          {choice.mode === 'none' ? '确定暂不同步' : failed ? '重试' : '下一步：看会上传什么'}
        </button>
        {failed && choice.mode !== 'none' && (
          <button disabled={busy} onClick={() => void defer()}>
            改为暂不同步
          </button>
        )}
        <span className="muted">选完就不再询问</span>
      </footer>
    </section>
  )
}
