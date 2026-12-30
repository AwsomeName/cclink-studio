import { isFixedSpacePath } from '@shared/fixed-spaces'
import { useEffect, useState } from 'react'
import type { CustomStatus } from '@shared/ipc/personal-app'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFsStore } from '../../stores/fs-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { legacyApp, openHosting } from './hosting-navigation'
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
  openHosting(root, legacyApp)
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
  return result
}
export function ProjectAppControls() {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const generation = useWorkspaceStore((s) => s.generation)
  const fixed = useFixedSpacesStore((s) => s.spaces)
  const snapshot = useWorkspaceStore((s) => s.settingsSnapshot)
  if (
    ref.kind !== 'local' ||
    isFixedSpacePath(fixed, ref.path) ||
    snapshot?.workspacePath !== ref.path
  )
    return null
  if (snapshot.customSpace)
    return (
      <section className="workspace-settings-group" aria-label="项目应用">
        <div className="workspace-settings-card-head">
          <h3>项目应用</h3>
          <span className="workspace-settings-badge ok">已启用</span>
        </div>
        <div className="space-buttons">
          <button type="button" onClick={() => openHosting(ref.path, 'apps', { autoOpen: false })}>
            管理应用
          </button>
        </div>
      </section>
    )
  return <Controls key={ref.path + ':' + generation} root={ref.path} generation={generation} />
}
function Controls({ root, generation }: { root: string; generation: number }) {
  const [state, set] = useState<CustomStatus>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    let active = true
    void projectRequest(root, 'projectInfo')
      .then((result) => {
        if (active) set(result)
      })
      .catch(() => {
        if (active) set({ error: '项目应用检查失败' })
      })
    return () => {
      active = false
    }
  }, [root])
  if (!state) return null
  const run = async (action: ProjectAction) => {
    if (busy || !current(root, generation)) return
    wait(true)
    fail('')
    try {
      const result =
        action === 'projectSeed'
          ? await addProjectTemplate(root)
          : await projectRequest(root, action)
      if (result && current(root, generation)) set(result)
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  const problem = error || state.error || state.serviceError || state.service?.error
  const hasExistingOrError = Boolean(state.enabled || state.exists || problem)
  const body = (
    <>
      <span>
        {state.enabled
          ? '项目应用已启用。'
          : state.exists
            ? '应用/App.tsx · 预览后可在独立标签中启用。'
            : '在「前端」中添加独立的自定义前端。'}
      </span>
      {state.git && (
        <small>
          本地 Git · {state.branch} · {state.head?.slice(0, 9) || '尚无提交'}
        </small>
      )}
      {problem && <p role="alert">{problem}</p>}
      <div className="space-buttons">
        {state.enabled ? (
          <button
            disabled={busy}
            onClick={() =>
              current(root, generation) && openHosting(root, 'apps', { autoOpen: false })
            }
          >
            管理应用
          </button>
        ) : state.git && state.exists ? (
          <button disabled={busy} className="primary" onClick={() => preview(root, generation)}>
            预览应用
          </button>
        ) : state.canInit ? (
          <button disabled={busy} onClick={() => void run('projectInit')}>
            初始化本地 Git
          </button>
        ) : state.git && !state.error ? (
          <button disabled={busy} onClick={() => void run('projectSeed')}>
            添加空白模板并预览
          </button>
        ) : null}
        <button disabled={busy} onClick={() => void run('projectInfo')}>
          重新检查
        </button>
      </div>
      {!state.enabled && (
        <small>
          {state.canInit
            ? '只在本机初始化，不提交或上传。'
            : !state.exists
              ? '新建模板会写入并保护 应用/，保留已有文件和历史。'
              : '启用后保护 应用/ 源码，停用仍保留保护。'}
        </small>
      )}
    </>
  )
  if (!hasExistingOrError)
    return (
      <details className="workspace-settings-disclosure project-app-choice" aria-label="项目应用">
        <summary>
          <span className="workspace-settings-disclosure-left">
            <strong className="workspace-settings-disclosure-title">项目应用</strong>
            <span className="muted">未启用 · 可选在「应用/」中添加独立自定义前端</span>
          </span>
          <span className="workspace-settings-badge">未启用</span>
        </summary>
        <div className="workspace-settings-disclosure-body">{body}</div>
      </details>
    )
  return (
    <section className="workspace-settings-group project-app-choice" aria-label="项目应用">
      <div className="workspace-settings-card-head">
        <h3>项目应用</h3>
        {state.enabled ? (
          <span className="workspace-settings-badge ok">已启用</span>
        ) : state.exists ? (
          <span className="workspace-settings-badge ok">已存在模板</span>
        ) : null}
      </div>
      {body}
    </section>
  )
}
