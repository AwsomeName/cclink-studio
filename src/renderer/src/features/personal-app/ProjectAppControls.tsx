import { useEffect, useState } from 'react'
import type { CustomStatus } from '@shared/ipc/personal-app'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFsStore } from '../../stores/fs-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { showWorkspaceHome } from '../workspace-open/workspace-home-navigation'
import { useCustomNavigation } from './custom-navigation'
import { useHomeRefresh } from '../workspace-open/home-refresh'
import './custom-space.css'

type ProjectAction =
  | 'projectInfo'
  | 'projectDetect'
  | 'projectInit'
  | 'projectSeed'
  | 'projectDismiss'
export function projectRequest(workspacePath: string, action: ProjectAction) {
  return window.cclinkStudio.personalApp.workspace({
    workspacePath,
    action,
    instance: crypto.randomUUID(),
  })
}
function current(root: string, generation: number) {
  const s = useWorkspaceStore.getState()
  return (
    s.generation === generation &&
    s.activeWorkspaceRef.kind === 'local' &&
    s.activeWorkspaceRef.path === root
  )
}
export function preview(root: string, generation: number) {
  if (!current(root, generation)) return
  useCustomNavigation.setState({ review: { root, generation } })
  showWorkspaceHome({ kind: 'local', path: root })
}
export async function addProjectTemplate(
  root: string,
  create = false,
  remote?: { account: string; repo: string },
  template = true,
) {
  const { generation } = useWorkspaceStore.getState()
  if (!current(root, generation)) throw Error('项目已切换')
  if (create) {
    const state = await projectRequest(root, 'projectInfo')
    if (!state.git) {
      if (!state.canInit) throw Error(state.error || '无法创建独立 Git 仓库')
      const init = await projectRequest(root, 'projectInit')
      if (!init.git) throw Error(init.error || 'Git 初始化失败')
    }
  }
  if (!current(root, generation)) throw Error('项目已切换')
  if (remote) {
    const bound = await window.cclinkStudio.personalApp.workspace({
      action: 'projectRemote',
      instance: crypto.randomUUID(),
      workspacePath: root,
      source: { kind: 'remote', ...remote },
    })
    if (!bound.origin) throw Error(bound.error || '未能确认远端仓库')
    if (!current(root, generation)) return
  }
  if (!template) return
  const result = await projectRequest(root, 'projectSeed')
  if (result.error || !result.exists) throw Error(result.error || '未写入模板')
  if (!current(root, generation)) return
  void useFsStore.getState().refreshWorkspace()
  preview(root, generation)
}
export function ProjectAppControls({ settings = false }: { settings?: boolean }) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const generation = useWorkspaceStore((s) => s.generation)
  const fixed = useFixedSpacesStore((s) => s.spaces)
  const snapshot = useWorkspaceStore((s) => s.settingsSnapshot)
  if (
    ref.kind !== 'local' ||
    ref.path === fixed?.personal?.workspacePath ||
    ref.path === fixed?.company?.workspacePath ||
    snapshot?.workspacePath !== ref.path
  )
    return null
  if (snapshot.customSpace)
    return settings ? (
      <section className="workspace-settings-group">
        <h3>项目应用</h3>
        <button onClick={() => showWorkspaceHome(ref, 'user', 'personalization')}>管理应用</button>
      </section>
    ) : null
  return (
    <Controls
      key={ref.path + ':' + generation}
      root={ref.path}
      generation={generation}
      settings={settings}
    />
  )
}
function Controls({
  root,
  generation,
  settings,
}: {
  root: string
  generation: number
  settings: boolean
}) {
  const { revision } = useHomeRefresh()
  const [state, set] = useState<CustomStatus>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    let active = true
    void projectRequest(root, settings ? 'projectInfo' : 'projectDetect')
      .then((result) => {
        if (active) set(result)
      })
      .catch(() => {
        if (active) set({ error: '项目应用检查失败' })
      })
    return () => {
      active = false
    }
  }, [settings, root, revision])
  if (!state || (!settings && (!state.exists || state.dismissed))) return null
  const run = async (action: ProjectAction) => {
    if (busy || !current(root, generation)) return
    wait(true)
    fail('')
    try {
      if (action === 'projectSeed') await addProjectTemplate(root)
      else {
        const result = await projectRequest(root, action)
        if (action === 'projectDismiss' && result.error) fail(result.error)
        else set(result)
      }
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  const open = () => showWorkspaceHome({ kind: 'local', path: root }, 'user', 'workspace')
  return (
    <section
      className={
        settings ? 'workspace-settings-group project-app-choice' : 'custom-hint project-app-choice'
      }
      aria-label="项目应用"
    >
      <strong>{settings ? '项目应用' : '发现项目应用'}</strong>
      <span>
        {state.exists
          ? '应用/App.tsx · 页面和后台均未运行。'
          : '在当前项目中添加独立的首页和业务导航。'}
      </span>
      {state.git && (
        <small>
          本地 Git · {state.branch} · {state.head?.slice(0, 9) || '尚无提交'}
        </small>
      )}
      {(error || state.error) && <p role="alert">{error || state.error}</p>}
      <div className="space-buttons">
        {state.git && state.exists ? (
          <button disabled={busy} className="primary" onClick={() => preview(root, generation)}>
            预览应用
          </button>
        ) : !settings ? (
          <button onClick={open}>查看启用条件</button>
        ) : state.canInit ? (
          <button disabled={busy} onClick={() => void run('projectInit')}>
            初始化本地 Git
          </button>
        ) : state.git && !state.error ? (
          <button disabled={busy} onClick={() => void run('projectSeed')}>
            添加空白模板并预览
          </button>
        ) : null}
        {settings ? (
          <button disabled={busy} onClick={() => void run('projectInfo')}>
            重新检查
          </button>
        ) : (
          <button disabled={busy} onClick={() => void run('projectDismiss')}>
            仅打开项目
          </button>
        )}
      </div>
      {settings && (
        <small>
          {state.canInit
            ? '只在本机初始化，不提交或上传。'
            : !state.exists
              ? '新建模板会写入并保护 应用/，保留已有文件和历史。'
              : '启用后保护 应用/ 源码，停用仍保留保护。'}
        </small>
      )}
    </section>
  )
}
