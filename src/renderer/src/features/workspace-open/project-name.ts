import { workspaceSettingsSchema } from '@shared/workspace-settings'
import { workspaceRefKey, workspaceRefLabel, type WorkspaceRef } from '@shared/workspace-ref'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'

function parseProjectName(input: string): string {
  const result = workspaceSettingsSchema.shape.name.safeParse(input)
  if (!result.success) throw Error('项目名称需为 1 到 80 个字符，且不能包含换行等控制字符')
  return result.data
}

/** Remote names are presentation only. They never replace the ref other owners compare. */
export function remoteProjectName(ref: WorkspaceRef, names: Record<string, string>): string {
  return names[workspaceRefKey(ref) ?? ''] ?? workspaceRefLabel(ref)
}

export function useRemoteProjectName(ref: WorkspaceRef): string {
  return useOpenProjectsStore((s) => remoteProjectName(ref, s.remoteProjectNames))
}

/** The same settings file as the project settings form. The folder keeps its own name. */
export async function renameLocalProject(path: string, input: string): Promise<void> {
  const name = parseProjectName(input)
  const api = window.cclinkStudio.workspaceState
  const current = await api.getSettings(path)
  if (current.status !== 'saved' && current.status !== 'missing')
    throw Error(current.error || '无法读取项目设置，名称未修改')
  if (current.settings.name === name) return
  const saved = await api.saveSettings({
    workspacePath: current.workspacePath,
    revision: current.revision,
    settings: { ...current.settings, name },
  })
  if (saved.status !== 'saved' || saved.settings.name !== name)
    throw Error(saved.error || '项目名称未能保存，请重试')
  useOpenProjectsStore.getState().refreshProjectNames()
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (active.kind === 'local' && active.path === path)
    await useWorkspaceStore.getState().refreshSettings()
}

export function renameRemoteProject(key: string, input: string): void {
  const name = parseProjectName(input)
  const store = useOpenProjectsStore.getState()
  const ref = store.openRemoteWorkspaceRefs.find((item) => workspaceRefKey(item) === key)
  if (!ref) throw Error('远程项目已关闭')
  store.setRemoteProjectName(key, name === workspaceRefLabel(ref) ? null : name)
}
