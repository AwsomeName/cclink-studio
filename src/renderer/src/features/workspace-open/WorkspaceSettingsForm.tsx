import { DailyReportCard } from '../daily-report/DailyReport'
export { WorkspaceCreationForm } from './WorkspaceCreationForm'
import { ProjectAppControls } from '../personal-app/ProjectAppControls'
import { useProjectSyncPath } from '../project-sync/ProjectSyncCard'
import { ProjectSyncSettings } from '../project-sync/ProjectSyncSettings'
import { defaultDiaryDirectory, defaultDiaryTimezone } from '@shared/personal-diary-source'
import { refreshFixedSpaces, useFixedSpacesStore } from './fixed-spaces-store'
import { useRef, useState } from 'react'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import {
  workspaceTypeLabels,
  workspaceTypes,
  workspaceSettingsPath,
  type WorkspaceSettingsSnapshot,
  type WorkspaceType,
} from '@shared/workspace-settings'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../stores/workspace-store'
import { useGitStore } from '../../stores/git-store'
import { useToastStore } from '../../components/common/Toast'
import { useDiaryNavigation } from './personal-diary-navigation'
import { CapabilityHomeSettings } from '../custom-capability/CapabilityHome'
import { showDefaultWorkspaceHome, showWorkspaceHome } from './workspace-home-navigation'
import { cloneAndOpenWorkspace } from './local-workspace-open'
import { findDailyDraft } from './diary-builtin-tasks'
import { openTaskInstructionFile } from '../scheduled-tasks/open-task-instruction-file'
import './workspace-settings.css'
import { ReminderPanel } from '../reminders/ReminderPanel'
import { TechDailySettingsSection } from '../techdaily/TechDailySettingsSection'
import { CompanyGitSettings } from '../company-workspace/CompanyGit'
import { changeCompanyFolder } from './company-folder-switch'
import { RemoteSyncHead } from '../project-sync/GitSyncSections'
import { openDiarySync } from './open-diary-sync'
import { RemoteProjectInfo } from './RemoteProjectInfo'

const descriptions: Record<WorkspaceType, string> = {
  general: '项目首页、文件、会话与通用工具',
  diary: '今天、主页、日记、计划和定时整理',
  company: '公司首页、业务项目、推广、客户与售后、公司账目',
  electronics: '设计文件、生产资料与检查；保留现有查看和受限修改能力',
}

export function openWorkspaceSettings(): void {
  showWorkspaceHome(useWorkspaceStore.getState().activeWorkspaceRef, 'user', 'workspace')
}

function TypeSelector({
  value,
  onChange,
  disabled,
  busy,
}: {
  value: WorkspaceType
  onChange: (type: WorkspaceType) => void
  disabled?: boolean
  busy: boolean
}): React.ReactElement {
  return (
    <label>
      <span>项目类型 {disabled && <span className="diary-tag">固定</span>}</span>
      <select
        aria-label="项目类型"
        value={value}
        disabled={disabled || busy}
        onChange={(e) => onChange(e.target.value as WorkspaceType)}
      >
        {workspaceTypes.map((type) => (
          <option key={type} value={type}>
            {workspaceTypeLabels[type]}
          </option>
        ))}
      </select>
      <small>{disabled ? '我的公司使用当前项目类型。' : descriptions[value]}</small>
    </label>
  )
}

function SettingsStatus({ children }: { children: React.ReactNode }) {
  return (
    <div className="workspace-settings-form">
      <div className="workspace-settings-group workspace-settings-status" role="status">
        {children}
      </div>
    </div>
  )
}

export function WorkspaceSettingsForm(): React.ReactElement {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const snapshot = useWorkspaceStore((s) => s.settingsSnapshot)
  const generation = useWorkspaceStore((s) => s.generation)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  if (ref.kind === 'global') return <SettingsStatus>请先打开项目。</SettingsStatus>
  if (ref.kind === 'remote') return <RemoteProjectInfo workspaceRef={ref} />
  if (!spaces)
    return (
      <SettingsStatus>
        正在核对项目目录…{' '}
        <button
          type="button"
          onClick={() =>
            void refreshFixedSpaces().catch((e) =>
              useToastStore.getState().show(String(e), 'error'),
            )
          }
        >
          重试
        </button>
      </SettingsStatus>
    )
  if (
    [spaces.hosts, spaces.hub, spaces.settings, spaces.memory].some(
      (space) => space?.workspacePath === ref.path,
    )
  )
    return <SettingsStatus>此固定空间不使用普通项目设置。</SettingsStatus>
  if (snapshot?.workspacePath !== ref.path)
    return <SettingsStatus>正在读取项目设置…</SettingsStatus>
  return (
    <LocalSettings
      key={JSON.stringify([ref.path, generation])}
      workspace={ref}
      generation={generation}
      snapshot={snapshot}
      isPersonal={ref.path === spaces.personal?.workspacePath}
      isFixedCompany={ref.path === spaces.company?.workspacePath}
    />
  )
}

function LocalDirectoryCard({
  workspace: ref,
  isPersonal,
  isFixedCompany,
  savePending,
  current,
  reveal,
  error,
}: {
  workspace: LocalWorkspaceRef
  isPersonal: boolean
  isFixedCompany: boolean
  savePending?: () => Promise<boolean>
  current: () => boolean
  reveal: (targetPath: string) => Promise<void>
  error: string
}) {
  return (
    <section className="workspace-settings-group" aria-label="本地目录">
      <h3>本地目录</h3>
      <div className="workspace-settings-path">
        <span className="workspace-settings-mono">{ref.path}</span>
        <div className="workspace-form-actions">
          <button type="button" onClick={() => void reveal(ref.path)}>
            在访达中显示
          </button>
          {isFixedCompany && (
            <button
              type="button"
              className="primary"
              onClick={() => {
                if (current()) void changeCompanyFolder('pick', undefined, savePending)
              }}
            >
              更换文件夹…
            </button>
          )}
          {isFixedCompany && (
            <button
              type="button"
              onClick={() => {
                if (current()) void changeCompanyFolder('download', undefined, savePending)
              }}
            >
              从 GitHub 下载…
            </button>
          )}
          {isPersonal && (
            <button
              type="button"
              onClick={() => {
                if (!current()) return
                useDiaryNavigation.getState().setPage('导入历史')
                showWorkspaceHome(ref)
              }}
            >
              从历史导入…
            </button>
          )}
        </div>
      </div>
      <p className="muted">
        {isFixedCompany
          ? '换文件夹后，会使用新文件夹自己的公司资料和 GitHub 仓库。原文件夹保留不动。'
          : isPersonal
            ? '我的空间使用固定目录，不能更换。历史资料可以复制导入。'
            : '项目就是这个文件夹。需要迁移时，在访达中移动后从顶部「+」重新打开。'}
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

function LocalSettings({
  workspace: ref,
  generation,
  snapshot,
  isPersonal,
  isFixedCompany,
}: {
  workspace: LocalWorkspaceRef
  generation: number
  snapshot: WorkspaceSettingsSnapshot
  isPersonal: boolean
  isFixedCompany: boolean
}) {
  const syncPath = useProjectSyncPath()
  const [directoryError, setDirectoryError] = useState('')
  const [edit, setEdit] = useState<WorkspaceSettingsSnapshot | null>(null)
  const [disabledDiary, setDisabledDiary] =
    useState<WorkspaceSettingsSnapshot['settings']['diary']>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const draft = (edit ?? snapshot).settings
  const changedExternally = edit && edit.revision !== snapshot.revision
  const setDraft = (settings: typeof draft) => setEdit({ ...(edit ?? snapshot), settings })
  const diary = draft.diary ??
    disabledDiary ?? {
      directory: defaultDiaryDirectory,
      planDirectory: '计划',
      timezone: defaultDiaryTimezone,
      taskIds: [],
    }
  const current = () => isWorkspaceTargetCurrent({ ref, generation })
  const revealRequest = useRef(0)
  const reveal = async (targetPath: string) => {
    if (!current()) return
    const request = ++revealRequest.current
    setError('')
    setDirectoryError('')
    try {
      await window.cclinkStudio.fs.revealPath({ workspacePath: ref.path, targetPath })
    } catch (e) {
      if (!current() || request !== revealRequest.current) return
      const report = targetPath === ref.path ? setDirectoryError : setError
      report('无法在访达中显示：' + String(e))
    }
  }
  const diarySync = isPersonal || snapshot.settings.type === 'diary'
  const clearDraft = () => {
    setEdit(null)
    setDisabledDiary(undefined)
  }
  const reload = async () => {
    if (!current() || busy) return
    setBusy(true)
    setError('')
    try {
      await useWorkspaceStore.getState().refreshSettings()
      const latest = useWorkspaceStore.getState().settingsSnapshot
      if (
        current() &&
        latest?.workspacePath === ref.path &&
        (latest.status === 'saved' || latest.status === 'missing')
      ) {
        clearDraft()
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const save = async (): Promise<boolean> => {
    if (!current() || changedExternally || busy) return false
    setBusy(true)
    setError('')
    const nextType = isFixedCompany || isPersonal ? snapshot.settings.type : draft.type
    const typeChanged = nextType !== snapshot.settings.type
    try {
      const settings = { ...draft, type: nextType }
      // A type change must not retime, delete or create a hidden diary source.
      if (nextType !== 'diary') settings.diary = snapshot.settings.diary
      if (!settings.diary) delete settings.diary
      if (isPersonal) settings.name = snapshot.settings.name
      const saved = await window.cclinkStudio.workspaceState.saveSettings({
        workspacePath: ref.path,
        revision: snapshot.revision,
        settings,
      })
      if (!current()) return false
      if (saved.workspacePath !== ref.path || saved.status !== 'saved')
        throw Error(saved.error || '未能核实项目设置写入结果，请重新加载。')
      await useWorkspaceStore.getState().refreshSettings()
      if (!current()) return false
      const latest = useWorkspaceStore.getState().settingsSnapshot
      if (
        latest?.workspacePath !== ref.path ||
        latest.status !== 'saved' ||
        latest.revision !== saved.revision
      )
        throw Error('项目设置已写入，但重新读取的版本不一致，请重新加载。')
      clearDraft()
      const git = useGitStore.getState()
      if (git.workspacePath === ref.path && !git.remoteRef && !git.operation) void git.refresh()
      if (typeChanged && nextType === 'diary') useDiaryNavigation.getState().showHome(ref.path)
      useToastStore
        .getState()
        .show(
          typeChanged
            ? `项目设置已保存，首页与侧栏已切换为${workspaceTypeLabels[nextType]}类型；原文件与任务保持原位。`
            : '项目设置已保存；原文件与任务保持原位。',
          'success',
        )
      return true
    } catch (e) {
      setError(String(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="workspace-settings-form" aria-label="当前项目设置">
      <header className="workspace-settings-header">
        <div>
          <div className="workspace-settings-title-row">
            <h2>项目设置 · {isPersonal ? '我的空间' : snapshot.settings.name}</h2>
            <span className="workspace-settings-badge">
              {isPersonal ? '固定空间 · 我的空间' : isFixedCompany ? '我的公司' : '本地项目'}
            </span>
          </div>
        </div>
      </header>
      <section className="workspace-settings-group" aria-label="项目基本信息">
        <div className="workspace-settings-card-head">
          <h3>项目基本信息</h3>
          <span className="muted">仅控制名称与类型，不影响本地目录和远程同步</span>
        </div>
        {isPersonal ? (
          // My Space: fixed name, type and folder (mockup 23); history is only copied in.
          <dl className="diary-facts">
            <dt>名称</dt>
            <dd>
              我的空间 <span className="diary-tag">固定</span>
            </dd>
            <dt>日记目录</dt>
            <dd>{diary.directory}</dd>
          </dl>
        ) : (
          <div className="workspace-settings-fields">
            <label>
              显示名称
              <input
                aria-label="项目显示名称"
                disabled={busy}
                maxLength={80}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <TypeSelector
              value={isFixedCompany ? snapshot.settings.type : draft.type}
              disabled={isFixedCompany}
              busy={busy}
              onChange={(type) => setDraft({ ...draft, type })}
            />
          </div>
        )}
        {!isFixedCompany && draft.type !== snapshot.settings.type && (
          <p role="status">
            保存后首页与侧栏变为{workspaceTypeLabels[draft.type]}
            类型。原文件、会话和任务继续保留，不自动运行任务。
          </p>
        )}
        {(isPersonal || draft.type === 'diary') && (
          <div className="workspace-settings-fields">
            {!isPersonal && (
              <label className="workspace-settings-wide">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={!!draft.diary}
                  onChange={(e) => {
                    setDisabledDiary(e.target.checked ? undefined : diary)
                    setDraft({ ...draft, diary: e.target.checked ? diary : undefined })
                  }}
                />
                项目内日记目录（随项目配置保存）
              </label>
            )}
            {draft.diary && !isPersonal && (
              <label>
                相对目录
                <input
                  aria-label="项目内日记目录"
                  disabled={busy}
                  value={diary.directory}
                  onChange={(e) =>
                    setDraft({ ...draft, diary: { ...diary, directory: e.target.value } })
                  }
                />
                <small>只记录位置，不创建或移动目录。</small>
              </label>
            )}
            {draft.diary && !isPersonal && (
              <label>
                计划目录
                <input
                  disabled={busy}
                  value={diary.planDirectory ?? '计划'}
                  onChange={(e) =>
                    setDraft({ ...draft, diary: { ...diary, planDirectory: e.target.value } })
                  }
                />
              </label>
            )}
            {draft.type === 'diary' && draft.diary && (
              <label>
                日记时区
                <input
                  aria-label="项目日记时区"
                  disabled={busy}
                  value={diary.timezone}
                  onChange={(event) =>
                    setDraft({ ...draft, diary: { ...diary, timezone: event.target.value } })
                  }
                />
              </label>
            )}
            <div className="workspace-diary-extras workspace-form-actions">
              {draft.type === 'diary' && (
                <button
                  type="button"
                  onClick={() => {
                    void window.cclinkStudio.scheduledTasks
                      .list(ref.path)
                      .then((listed) => {
                        if (!current()) return
                        if (!listed.success) throw Error(listed.error?.message || '任务读取失败')
                        const daily = findDailyDraft(listed.tasks)
                        if (!daily?.definition.instructionFile)
                          throw Error('还没有「每日起草」任务，请先在定时整理里创建')
                        openTaskInstructionFile(daily.definition)
                      })
                      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
                  }}
                >
                  编辑日记模板
                </button>
              )}
            </div>
          </div>
        )}
        {snapshot.error && <p role="alert">{snapshot.error}</p>}
        {error && <p role="alert">{error}</p>}
        {changedExternally && (
          <p role="alert">项目设置已在其他位置更新，草稿已保留。请复制需要的内容后重新加载。</p>
        )}
        <div className="workspace-settings-card-foot">
          <div className="workspace-form-actions">
            <button
              type="button"
              className={isFixedCompany ? '' : 'primary'}
              disabled={
                busy || !!changedExternally || !['saved', 'missing'].includes(snapshot.status)
              }
              onClick={() => void save()}
            >
              保存项目设置
            </button>
            <button type="button" disabled={busy} onClick={() => void reload()}>
              重新加载
            </button>
            {edit !== null && (
              <>
                <span role="status" className="workspace-settings-badge warn">
                  有未保存修改
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (current() && !busy) clearDraft()
                  }}
                >
                  放弃修改
                </button>
              </>
            )}
          </div>
          <div className="workspace-settings-foot-meta">
            <span>配置：{workspaceSettingsPath}</span>
            <button
              type="button"
              className="project-sync-link"
              disabled={snapshot.status === 'missing'}
              title={snapshot.status === 'missing' ? '请先保存项目设置' : undefined}
              onClick={() =>
                void reveal(ref.path.replace(/[\\/]+$/, '') + '/' + workspaceSettingsPath)
              }
            >
              在文件夹中显示
            </button>
          </div>
        </div>
      </section>
      <CapabilityHomeSettings />
      <LocalDirectoryCard
        workspace={ref}
        isPersonal={isPersonal}
        isFixedCompany={isFixedCompany}
        savePending={edit ? save : undefined}
        current={current}
        reveal={reveal}
        error={directoryError}
      />
      {(diarySync || syncPath === ref.path) && (
        <section className="workspace-settings-group" aria-label="远程与同步">
          {isFixedCompany && <CompanyGitSettings key={ref.path} path={ref.path} />}
          {diarySync ? (
            <>
              <RemoteSyncHead />
              <p>这个空间使用自己的同步，仓库地址、状态和记录在同步页查看。</p>
              <div className="workspace-form-actions">
                <button
                  type="button"
                  onClick={() => {
                    if (current()) openDiarySync(ref)
                  }}
                >
                  打开同步页
                </button>
              </div>
            </>
          ) : (
            <ProjectSyncSettings path={syncPath} />
          )}
        </section>
      )}
      <ProjectAppControls />
      <ReminderPanel key={ref.path} project={ref.path} collapsible />
      {!isPersonal && !isFixedCompany && (
        <DailyReportCard key={'daily-report:' + ref.path} target={ref} />
      )}
      {isPersonal && <TechDailySettingsSection workspaceRef={ref} />}
    </section>
  )
}

export function WorkspaceGitAcquire({
  onOpened,
  onBusy,
}: {
  onOpened: () => void
  onBusy?: (busy: boolean) => void
}): React.ReactElement {
  const [url, setUrl] = useState('')
  const [parent, setParent] = useState('')
  const [folder, setFolder] = useState('')
  const [username, setUsername] = useState('')
  const [token, setToken] = useState('')
  const [sshKeyPath, setSshKeyPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const acquire = async (): Promise<void> => {
    setBusy(true)
    onBusy?.(true)
    setError('')
    try {
      const { ref } = await cloneAndOpenWorkspace({
        action: 'clone',
        url,
        destinationParent: parent,
        destinationName: folder.trim(),
        username,
        token: token || undefined,
        sshKeyPath: sshKeyPath || undefined,
      })
      showDefaultWorkspaceHome(ref)
      onOpened()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
      onBusy?.(false)
      setToken('')
    }
  }
  return (
    <section className="workspace-settings-form" aria-label="从 Git 获取项目">
      <div className="workspace-settings-group">
        <div className="workspace-settings-fields">
          <label className="workspace-settings-wide">
            仓库地址
            <input
              aria-label="获取项目仓库地址"
              value={url}
              onChange={(e) => {
                const value = e.target.value.trim()
                setUrl(value)
                setFolder(
                  value
                    .split(/[/:]/)
                    .at(-1)
                    ?.replace(/\.git$/, '') ?? '',
                )
              }}
            />
          </label>
          <label>
            本地文件夹名
            <input maxLength={120} value={folder} onChange={(e) => setFolder(e.target.value)} />
          </label>
          <div className="workspace-git-destination">
            <label>
              保存位置
              <input aria-label="Git 保存位置" readOnly value={parent} />
            </label>
            <button
              disabled={busy}
              onClick={() => {
                void window.cclinkStudio.dialog
                  .showOpenDialog({ selectDirectory: true, title: '选择 Git 副本的父目录' })
                  .then((r) => {
                    if (!r.canceled) setParent(r.filePaths[0] ?? '')
                  })
                  .catch((e) => setError(String(e)))
              }}
            >
              选择 Git 保存位置
            </button>
          </div>
        </div>
        <p className="muted">
          在所选位置创建独立新副本，不合并已有目录。GitHub HTTPS
          地址优先使用本次令牌，留空时使用已配置的 GitHub
          账号。下载后仅识别项目应用，不会自动运行或启用同步。
        </p>
      </div>
      <details className="workspace-settings-disclosure">
        <summary>
          <span className="workspace-settings-disclosure-left workspace-settings-disclosure-title">
            本次认证（可选）
          </span>
        </summary>
        <div className="workspace-settings-disclosure-body">
          <p>
            GitHub 临时令牌仅在内存保留最多 10 分钟，供本次下载和这个项目首次安装签名运行包使用。
          </p>
          <div className="workspace-settings-fields">
            <label>
              HTTPS 用户名
              <input value={username} onChange={(e) => setUsername(e.target.value)} />
            </label>
            <label>
              HTTPS Token
              <input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
            <label className="workspace-settings-wide">
              SSH 私钥路径
              <input value={sshKeyPath} onChange={(e) => setSshKeyPath(e.target.value)} />
            </label>
          </div>
        </div>
      </details>
      {error && <p role="alert">{error}</p>}
      <button
        className="primary"
        disabled={busy || !url.trim() || !folder.trim() || !parent}
        onClick={() => void acquire()}
      >
        {busy ? '正在下载…' : '下载并打开'}
      </button>
    </section>
  )
}
