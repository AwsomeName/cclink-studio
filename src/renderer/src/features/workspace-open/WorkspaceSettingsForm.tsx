import { useUIStore } from '../../stores/ui-store'
import { parseGitHubHttpsRepository } from '@shared/git'
import { DiarySyncChoice, diarySyncChoiceReady } from './DiarySyncChoice'
import { defaultRepositoryName } from '../project-sync/ProjectSyncSettings'
import {
  deferProjectSync,
  setupProjectSync,
  type ProjectSyncSetupChoice,
} from '../project-sync/project-sync-view-state'
import { useProjectSyncPath } from '../project-sync/ProjectSyncCard'
import { ProjectSyncSettings } from '../project-sync/ProjectSyncSettings'
import type { ActivityPanel } from '../../types'
import { defaultDiaryDirectory, defaultDiaryTimezone } from '@shared/personal-diary-source'
import { useFixedSpacesStore } from './fixed-spaces-store'
import type { GitRepositorySnapshot } from '@shared/git'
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
import { openWorkspaceRef } from './workspace-open-controller'
import { useTabStore } from '../../stores/tab-store'
import './workspace-settings.css'
import { TechDailySettingsSection } from '../techdaily/TechDailySettingsSection'

const descriptions: Record<WorkspaceType, string> = {
  general: '项目首页、文件、会话与通用工具',
  diary: '今天、日记、计划和定时整理',
  company: '公司首页、业务项目、推广、客户与售后、公司账目',
  electronics: '设计文件、生产资料与检查；保留现有查看和受限修改能力',
}

export function openWorkspaceSettings(): void {
  showWorkspaceHome(useWorkspaceStore.getState().activeWorkspaceRef, 'user', 'workspace')
}

function TypeSelector({
  value,
  onChange,
}: {
  value: WorkspaceType
  onChange: (type: WorkspaceType) => void
}): React.ReactElement {
  return (
    <label>
      项目类型
      <select
        aria-label="项目类型"
        value={value}
        onChange={(e) => onChange(e.target.value as WorkspaceType)}
      >
        {workspaceTypes.map((type) => (
          <option key={type} value={type}>
            {workspaceTypeLabels[type]}
          </option>
        ))}
      </select>
      <small>{descriptions[value]}</small>
    </label>
  )
}

const toolOptions: [ActivityPanel, string][] = [
  ['browser', '浏览器'],
  ['terminal', '终端'],
  ['article-publishing', '文章发布'],
  ['affairs', '事务'],
  ['scheduled-tasks', '定时任务'],
  ['data-sources', '数据源'],
  ['video-creation', '视频创作'],
  ['production', '硬件生产'],
]

function SidebarPreferences(): React.ReactElement {
  const storedPins = useUIStore((state) => state.pinnedTools)
  const pinned = storedPins.filter((id) => toolOptions.some(([key]) => key === id))
  const setPinned = useUIStore((state) => state.setPinnedTools)
  const move = (index: number, delta: number): void => {
    const next = [...pinned]
    ;[next[index], next[index + delta]] = [next[index + delta], next[index]]
    setPinned(next)
  }
  return (
    <section aria-label="本机侧栏设置">
      <h3>本机侧栏</h3>
      <p>固定常用工具并调整顺序，自动保存在本机当前项目；不改变资料或共享配置。</p>
      {toolOptions.map(([id, label]) => (
        <label key={id}>
          <input
            type="checkbox"
            aria-label={'固定' + label}
            checked={pinned.includes(id)}
            onChange={(event) =>
              setPinned(
                event.target.checked ? [...pinned, id] : pinned.filter((item) => item !== id),
              )
            }
          />
          {label}
        </label>
      ))}
      {pinned.map((id, index) => (
        <div key={id}>
          {toolOptions.find(([key]) => key === id)?.[1]}{' '}
          <button aria-label={id + '上移'} disabled={index === 0} onClick={() => move(index, -1)}>
            上移
          </button>{' '}
          <button
            aria-label={id + '下移'}
            disabled={index === pinned.length - 1}
            onClick={() => move(index, 1)}
          >
            下移
          </button>
        </div>
      ))}
      <button
        onClick={() => {
          setPinned([])
          useUIStore.getState().setToolsExpanded(false)
        }}
      >
        恢复本机侧栏默认
      </button>
    </section>
  )
}

export function WorkspaceSettingsForm(): React.ReactElement {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const snapshot = useWorkspaceStore((s) => s.settingsSnapshot)
  const [git, setGit] = useState<GitRepositorySnapshot | null>(null)
  useEffect(() => {
    let alive = true
    setGit(null)
    if (ref.kind === 'local')
      void window.cclinkStudio.git
        .getSnapshot(ref.path)
        .then((value) => {
          if (alive) setGit(value)
        })
        .catch(() => {})
    return () => {
      alive = false
    }
  }, [ref, snapshot?.revision])
  const personalPath = useFixedSpacesStore((state) => state.spaces?.personal?.workspacePath)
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
  if (ref.kind !== 'local') return <p>当前项目设置仅支持本地目录；远程文件、会话与终端仍可使用。</p>
  const isPersonal = ref.path === personalPath
  if (!draft || !snapshot) return <p role="status">正在读取项目设置…</p>
  const save = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setNotice('')
    const target = useWorkspaceStore.getState().generation
    try {
      const settings = { ...draft }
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
      useDiaryNavigation.getState().setPage('今天')
      showWorkspaceHome(ref)
      useToastStore.getState().show('项目设置已保存；原文件与任务保持原位。', 'success')
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="workspace-settings-form" aria-label="当前项目设置">
      <h2>项目设置 · {isPersonal ? '我的空间' : snapshot.settings.name}</h2>
      {isPersonal ? (
        // My Space: fixed name, type and folder (mockup 23); history is only copied in.
        <dl className="diary-facts">
          <dt>名称</dt>
          <dd>
            我的空间 <span className="diary-tag">固定</span>
          </dd>
          <dt>目录</dt>
          <dd>
            {ref.path}{' '}
            <button
              onClick={() =>
                void window.cclinkStudio.fs
                  .revealPath({ workspacePath: ref.path, targetPath: ref.path })
                  .catch((e) => setError(String(e)))
              }
            >
              在访达中显示
            </button>
          </dd>
          <dt>日记目录</dt>
          <dd>{directory}</dd>
        </dl>
      ) : (
        <>
          <p className="workspace-home-path">{ref.path}</p>
          <label>
            显示名称
            <input
              aria-label="项目显示名称"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <TypeSelector value={draft.type} onChange={(type) => setDraft({ ...draft, type })} />
        </>
      )}
      {draft.type !== snapshot.settings.type && (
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
      {isPersonal && (
        <div className="workspace-diary-extras">
          <button
            onClick={() => {
              useDiaryNavigation.getState().setPage('导入历史')
              showWorkspaceHome(ref)
            }}
          >
            从历史导入…
          </button>
          <button
            onClick={() => {
              useDiaryNavigation.getState().setPage('Git')
              showWorkspaceHome(ref)
            }}
          >
            同步设置 ›
          </button>
        </div>
      )}
      {draft.type === 'diary' && (
        <div className="workspace-diary-extras">
          <button
            onClick={() => {
              const dir = draft.diary?.directory ?? defaultDiaryDirectory
              const target = `${ref.path}/${dir}/模板/日记模板.md`
              void window.cclinkStudio.fs
                .readDir(`${ref.path}/${dir}/模板`)
                .catch(async () => {
                  await window.cclinkStudio.fs.mkdir(`${ref.path}/${dir}/模板`)
                  return []
                })
                .then(async (entries) => {
                  if (!entries.some((entry) => entry.name === '日记模板.md'))
                    await window.cclinkStudio.fs.writeFile(
                      target,
                      '# YYYY-MM-DD 周X\n\n## 昨日总结\n\n## 今日待做\n\n## 强调事项\n\n## 今日打卡\n\n| 时间 | 事项 | 详细记录 |\n| --- | --- | --- |\n',
                    )
                  useTabStore.getState().openTab({
                    type: 'editor',
                    title: '日记模板.md',
                    filePath: target,
                    workspaceRef: ref,
                    icon: '📄',
                  })
                })
                .catch((e) => setError(String(e)))
            }}
          >
            编辑日记模板
          </button>
        </div>
      )}
      {syncPath === ref.path && <ProjectSyncSettings path={ref.path} />}
      <div className="workspace-form-actions"></div>
      <p>配置位置：.cclink-studio/workspace-settings.json</p>
      <button
        onClick={() => {
          void window.cclinkStudio.fs
            .revealPath({
              workspacePath: ref.path,
              targetPath: ref.path + '/.cclink-studio/workspace-settings.json',
            })
            .catch((e) => setError(String(e)))
        }}
      >
        在文件夹中显示项目配置
      </button>
      <p>
        项目设置：{git?.workspaceSettingsTracked ? '已纳入 Git' : '仅在本机'}
        {git?.changes.some((item) => item.path === '.cclink-studio/workspace-settings.json')
          ? ' · 配置有未提交变更'
          : ''}
        {git?.ahead ? ` · ${git.ahead} 个提交未推送` : ''}
      </p>
      <button
        disabled={busy || git?.availability !== 'available' || snapshot.status !== 'saved'}
        onClick={() => {
          setBusy(true)
          setError('')
          void window.cclinkStudio.git
            .shareWorkspaceSettings(ref.path)
            .then((result) => {
              if (!result.success) throw Error(result.message)
              setGit(result.snapshot)
              setNotice(result.message)
            })
            .catch((e) => setError(String(e)))
            .finally(() => setBusy(false))
        }}
      >
        将项目配置纳入 Git（仅暂存）
      </button>
      {snapshot.error && <p role="alert">{snapshot.error}</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="workspace-form-actions">
        <button
          disabled={busy || !['saved', 'missing'].includes(snapshot.status)}
          onClick={() => void save()}
        >
          保存项目设置
        </button>
        <button disabled={busy} onClick={() => void useWorkspaceStore.getState().refreshSettings()}>
          重新加载
        </button>
      </div>
      {isPersonal && <TechDailySettingsSection workspaceRef={ref} />}
      <SidebarPreferences />
    </section>
  )
}

export function WorkspaceCreationForm({
  onOpened,
  initialType = 'general',
  onCreated,
}: {
  onOpened: () => void
  initialType?: WorkspaceType
  onCreated?: (path: string) => Promise<void>
}): React.ReactElement {
  const [type, setType] = useState<WorkspaceType>(initialType)
  const [name, setName] = useState('')
  const [parent, setParent] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // 同步到哪里（效果稿 ①）：已保存 GitHub 账号时 DiarySyncChoice 默认选“新建私有仓库”。
  const [sync, setSync] = useState<ProjectSyncSetupChoice>({ mode: 'none', name: '', url: '' })
  const [repoTouched, setRepoTouched] = useState(false)
  const [syncSettled, setSyncSettled] = useState(false)
  const syncChoice = type === 'diary' ? { ...sync, mode: 'none' as const } : sync
  const repoName = repoTouched ? sync.name : defaultRepositoryName(name.trim() || 'studio-project')
  const syncReady =
    syncChoice.mode === 'none' ||
    (diarySyncChoiceReady({ ...syncChoice, name: repoName }) &&
      (syncChoice.mode !== 'url' || Boolean(parseGitHubHttpsRepository(syncChoice.url))))
  const create = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const result = await window.cclinkStudio.workspaceState.createWorkspace({
        parentPath: parent,
        directoryName: name,
        settings: { version: 1, name, type },
      })
      await onCreated?.(result.workspacePath)
      const ref = await openWorkspaceRef({ kind: 'local', path: result.workspacePath })
      await useWorkspaceStore.getState().refreshSettings()
      if (ref.kind === 'local' && type !== 'diary') {
        // 暂不同步 is recorded before the home shows; a sync choice runs in the background and,
        // if GitHub is unreachable, the home choice shows why with 重试 / 改为暂不同步 (效果稿 ⑤).
        if (syncChoice.mode === 'none') await deferProjectSync(ref.path).catch(() => {})
        else void setupProjectSync(ref.path, { ...syncChoice, name: repoName })
      }
      useDiaryNavigation.getState().setPage('今天')
      showWorkspaceHome(ref)
      onOpened()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="workspace-settings-form" aria-label="新建项目表单">
      <h2>新建项目</h2>
      <TypeSelector value={type} onChange={setType} />
      <label>
        名称
        <input aria-label="新项目名称" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        父目录
        <input aria-label="项目父目录" readOnly value={parent} />
      </label>
      <button
        disabled={busy}
        onClick={() => {
          void window.cclinkStudio.dialog
            .showOpenDialog({ selectDirectory: true, title: '选择新项目的父目录' })
            .then((r) => {
              if (!r.canceled) setParent(r.filePaths[0] ?? '')
            })
            .catch((e) => setError(String(e)))
        }}
      >
        选择父目录
      </button>
      <p>将创建：{parent && name ? `${parent}/${name}` : '请选择位置并填写名称'}</p>
      <p>只创建新目录和项目配置。资料、模板与任务在首页按需接回或创建。</p>
      {type !== 'diary' && (
        <section className="project-sync-create" aria-label="同步到哪里">
          <h3>
            同步到哪里 <span className="muted">（必选）</span>
          </h3>
          <DiarySyncChoice
            value={{ ...sync, name: repoName }}
            onChange={(value) => {
              if (value.name !== repoName) setRepoTouched(true)
              setSync(value)
            }}
            disabled={busy}
            noneLabel="暂不同步"
            noneHint="只在这台电脑；手机和 iPad 上看不到，之后可在项目设置里开启"
            onDefaultSettled={() => setSyncSettled(true)}
          />
          {sync.mode === 'url' && sync.url.trim() && !parseGitHubHttpsRepository(sync.url) && (
            <p role="alert">
              只接受 GitHub 私有仓库地址，例如 https://github.com/你的账号/仓库.git
            </p>
          )}
          {sync.mode !== 'none' && (
            <span className="muted">
              选了同步，手机和 iPad
              也能打开这个项目。仓库只能是私有的；新项目几乎没有文件，创建后直接完成第一次同步。
            </span>
          )}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      <button
        disabled={
          busy || !parent || !name.trim() || !syncReady || (type !== 'diary' && !syncSettled)
        }
        onClick={() => void create()}
      >
        {busy ? '正在创建…' : syncChoice.mode === 'none' ? '创建并打开' : '创建并同步'}
      </button>
    </section>
  )
}

export function WorkspaceGitAcquire({ onOpened }: { onOpened: () => void }): React.ReactElement {
  const [url, setUrl] = useState('')
  const [parent, setParent] = useState('')
  const [username, setUsername] = useState('')
  const [token, setToken] = useState('')
  const [sshKeyPath, setSshKeyPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const acquire = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const result = await window.cclinkStudio.git.transfer({
        action: 'clone',
        url,
        destinationParent: parent,
        username,
        token: token || undefined,
        sshKeyPath: sshKeyPath || undefined,
      })
      if (!result.success) throw Error(result.error.message)
      const ref = await openWorkspaceRef({ kind: 'local', path: result.snapshot.workspacePath })
      await useWorkspaceStore.getState().refreshSettings()
      useDiaryNavigation.getState().setPage('今天')
      showWorkspaceHome(ref)
      onOpened()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
      setToken('')
    }
  }
  return (
    <section className="workspace-settings-form" aria-label="从 Git 获取项目">
      <h2>从 Git 获取</h2>
      <label>
        仓库地址
        <input aria-label="获取项目仓库地址" value={url} onChange={(e) => setUrl(e.target.value)} />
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
        在所选位置创建独立新副本，不合并已有目录。下载后读取项目类型；本机账号与任务启用状态不会复制。
      </p>
      <details>
        <summary>本次认证（可选）</summary>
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
      <button disabled={busy || !url.trim() || !parent} onClick={() => void acquire()}>
        {busy ? '正在获取…' : '获取并打开'}
      </button>
    </section>
  )
}
