export { WorkspaceCreationForm } from './WorkspaceCreationForm'
import { ProjectAppControls } from '../personal-app/ProjectAppControls'
import { useProjectSyncPath } from '../project-sync/ProjectSyncCard'
import { ProjectSyncSettings } from '../project-sync/ProjectSyncSettings'
import { defaultDiaryDirectory, defaultDiaryTimezone } from '@shared/personal-diary-source'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { useEffect, useState } from 'react'
import {
  workspaceTypeLabels,
  workspaceTypes,
  type WorkspaceSettings,
  type WorkspaceType,
} from '@shared/workspace-settings'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { useDiaryNavigation } from './personal-diary-navigation'
import { showWorkspaceHome } from './workspace-home-navigation'
import { cloneAndOpenWorkspace } from './local-workspace-open'
import { findDailyDraft } from './diary-builtin-tasks'
import { openTaskInstructionFile } from '../scheduled-tasks/open-task-instruction-file'
import './workspace-settings.css'
import { ReminderPanel } from '../reminders/ReminderPanel'
import { TechDailySettingsSection } from '../techdaily/TechDailySettingsSection'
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
}: {
  value: WorkspaceType
  onChange: (type: WorkspaceType) => void
  disabled?: boolean
}): React.ReactElement {
  return (
    <label>
      <span>
        项目类型 {disabled && <span className="diary-tag">固定</span>}
      </span>
      <select
        aria-label="项目类型"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as WorkspaceType)}
      >
        {workspaceTypes.map((type) => (
          <option key={type} value={type}>
            {workspaceTypeLabels[type]}
          </option>
        ))}
      </select>
      <small>
        {disabled ? '固定空间不可更改项目类型。' : descriptions[value]}
      </small>
    </label>
  )
}

export function WorkspaceSettingsForm(): React.ReactElement {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const snapshot = useWorkspaceStore((s) => s.settingsSnapshot)
  const personalPath = useFixedSpacesStore((state) => state.spaces?.personal?.workspacePath)
  const companyPath = useFixedSpacesStore((state) => state.spaces?.company?.workspacePath)
  const syncPath = useProjectSyncPath()
  const [draft, setDraft] = useState<WorkspaceSettings | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [useDiary, setUseDiary] = useState(false)
  const [directory, setDirectory] = useState(defaultDiaryDirectory)
  const [planDirectory, setPlanDirectory] = useState('计划')
  const [timezone, setTimezone] = useState(defaultDiaryTimezone)
  useEffect(() => {
    setDraft(snapshot?.settings ?? null)
    setUseDiary(!!snapshot?.settings.diary)
    setDirectory(snapshot?.settings.diary?.directory ?? defaultDiaryDirectory)
    setPlanDirectory(snapshot?.settings.diary?.planDirectory ?? '计划')
    setTimezone(snapshot?.settings.diary?.timezone ?? defaultDiaryTimezone)
    setError('')
    setNotice('')
  }, [snapshot])
  const syncSection = ref.kind === 'local' && syncPath === ref.path && (
    <section className="workspace-settings-group" aria-label="Git 同步设置">
      <ProjectSyncSettings path={syncPath} />
    </section>
  )
  if (ref.kind === 'global') return <p>请先打开项目。</p>
  if (ref.kind === 'remote') return <RemoteProjectInfo workspaceRef={ref} />
  const isPersonal = ref.path === personalPath
  const isFixedCompany = ref.path === companyPath
  if (!draft || !snapshot) return <p role="status">正在读取项目设置…</p>
  const save = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setNotice('')
    const target = useWorkspaceStore.getState().generation
    const nextType = isFixedCompany ? snapshot.settings.type : draft.type
    const typeChanged = nextType !== snapshot.settings.type
    try {
      const settings = { ...draft, type: nextType }
      if (useDiary)
        settings.diary = {
          directory,
          planDirectory,
          timezone,
          taskIds: draft.diary?.taskIds ?? [],
        }
      else delete settings.diary
      await window.cclinkStudio.workspaceState.saveSettings({
        workspacePath: ref.path,
        revision: snapshot.revision,
        settings,
      })
      if (useWorkspaceStore.getState().generation !== target) return
      await useWorkspaceStore.getState().refreshSettings()
      if (useWorkspaceStore.getState().generation !== target) return
      if (typeChanged && nextType === 'diary') useDiaryNavigation.getState().setPage('今天')
      useToastStore
        .getState()
        .show(
          typeChanged
            ? `项目设置已保存，首页与侧栏已切换为${workspaceTypeLabels[nextType]}类型；原文件与任务保持原位。`
            : '项目设置已保存；原文件与任务保持原位。',
          'success',
        )
    } catch (e) {
      setError(String(e))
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
              {isPersonal
                ? '固定空间 · 我的空间'
                : isFixedCompany
                  ? '固定空间 · 我的公司'
                  : '本地项目'}
            </span>
          </div>
          <p className="workspace-settings-subtitle">{ref.path}</p>
        </div>
        <button
          type="button"
          onClick={() =>
            void window.cclinkStudio.fs
              .revealPath({ workspacePath: ref.path, targetPath: ref.path })
              .catch((e) => setError(String(e)))
          }
        >
          在访达中显示
        </button>
      </header>
      <section className="workspace-settings-group" aria-label="项目基本信息">
        <div className="workspace-settings-card-head">
          <h3>项目基本信息</h3>
          <span className="muted">点“保存项目设置”后原地生效，不影响下方 Git 同步设置</span>
        </div>
        {isPersonal ? (
          // My Space: fixed name, type and folder (mockup 23); history is only copied in.
          <dl className="diary-facts">
            <dt>名称</dt>
            <dd>
              我的空间 <span className="diary-tag">固定</span>
            </dd>
            <dt>日记目录</dt>
            <dd>{directory}</dd>
          </dl>
        ) : (
          <div className="workspace-settings-fields">
            <label>
              显示名称
              <input
                aria-label="项目显示名称"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <TypeSelector
              value={isFixedCompany ? snapshot.settings.type : draft.type}
              disabled={isFixedCompany}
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
        {draft.type === 'diary' && (
          <>
            {!isPersonal && (
              <label>
                <input
                  type="checkbox"
                  checked={useDiary}
                  onChange={(e) => setUseDiary(e.target.checked)}
                />
                项目内日记目录（随项目配置保存）
              </label>
            )}
            {useDiary && !isPersonal && (
              <label>
                相对目录
                <input
                  aria-label="项目内日记目录"
                  value={directory}
                  onChange={(e) => setDirectory(e.target.value)}
                />
                <small>只记录位置，不创建或移动目录。</small>
              </label>
            )}
            {useDiary && !isPersonal && (
              <label>
                计划目录
                <input value={planDirectory} onChange={(e) => setPlanDirectory(e.target.value)} />
              </label>
            )}
            {useDiary && (
              <label>
                日记时区
                <input
                  aria-label="项目日记时区"
                  value={timezone}
                  onChange={(event) => setTimezone(event.target.value)}
                />
              </label>
            )}
          </>
        )}
        {(isPersonal || draft.type === 'diary') && (
          <div className="workspace-diary-extras">
            {isPersonal && (
              <button
                type="button"
                onClick={() => {
                  useDiaryNavigation.getState().setPage('导入历史')
                  showWorkspaceHome(ref)
                }}
              >
                从历史导入…
              </button>
            )}
            {draft.type === 'diary' && (
              <button
                type="button"
                onClick={() => {
                  void window.cclinkStudio.scheduledTasks
                    .list(ref.path)
                    .then((listed) => {
                      const daily = findDailyDraft(listed.tasks)
                      if (!listed.success) throw Error(listed.error?.message || '任务读取失败')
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
        )}
        {snapshot.error && <p role="alert">{snapshot.error}</p>}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <div className="workspace-settings-card-foot">
          <div className="workspace-form-actions">
            <button
              type="button"
              className="primary"
              disabled={busy || !['saved', 'missing'].includes(snapshot.status)}
              onClick={() => void save()}
            >
              保存项目设置
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void useWorkspaceStore.getState().refreshSettings()}
            >
              重新加载
            </button>
          </div>
          <div className="workspace-settings-foot-meta">
            <span>配置：.cclink-studio/workspace-settings.json</span>
            <button
              type="button"
              className="project-sync-link"
              onClick={() => {
                void window.cclinkStudio.fs
                  .revealPath({
                    workspacePath: ref.path,
                    targetPath: ref.path + '/.cclink-studio/workspace-settings.json',
                  })
                  .catch((e) => setError(String(e)))
              }}
            >
              在文件夹中显示
            </button>
          </div>
        </div>
      </section>
      {syncSection}
      <ProjectAppControls />
      <ReminderPanel key={ref.path} project={ref.path} collapsible />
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
      useDiaryNavigation.getState().setPage('今天')
      showWorkspaceHome(ref)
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
      <label>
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
      <p>
        在所选位置创建独立新副本，不合并已有目录。GitHub HTTPS
        地址优先使用本次令牌，留空时使用已配置的 GitHub
        账号。下载后仅识别项目应用，不会自动运行或启用同步。
      </p>
      <details>
        <summary>本次认证（可选）</summary>
        <p>GitHub 临时令牌仅在内存保留最多 10 分钟，供本次下载和这个项目首次安装签名运行包使用。</p>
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
        <label>
          SSH 私钥路径
          <input value={sshKeyPath} onChange={(e) => setSshKeyPath(e.target.value)} />
        </label>
      </details>
      {error && <p role="alert">{error}</p>}
      <button
        disabled={busy || !url.trim() || !folder.trim() || !parent}
        onClick={() => void acquire()}
      >
        {busy ? '正在下载…' : '下载并打开'}
      </button>
    </section>
  )
}
