import {
  workspaceRefKey,
  type LocalWorkspaceRef,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFsStore } from '../../stores/fs-store'
import {
  captureProjectOpening,
  getProjectCloseSuccessor,
  projectStripEntries,
  useOpenProjectsStore,
} from '../../stores/open-projects-store'
import { openPersonalSpace, useFixedSpacesStore } from './fixed-spaces-store'
import { clearDiaryRepositoryDraft } from './diary-repository-draft-store'
import { openWorkspaceRef } from './workspace-open-controller'

/** Run after any project-specific work/cleanup confirmation. Commit removal only
 * after the chosen successor is active. Never remove a fixed space. */
export async function closeProjectView(ref: LocalWorkspaceRef | RemoteWorkspaceRef) {
  const projects = useOpenProjectsStore.getState()
  const entries = projectStripEntries(projects, useFixedSpacesStore.getState().spaces)
  const key = workspaceRefKey(ref)!
  const keys = entries.map((item) => workspaceRefKey(item)!)
  const stillOpen = captureProjectOpening(key)
  if (!keys.includes(key) || !stillOpen()) return
  const active = () => useWorkspaceStore.getState().activeWorkspaceRef
  if (workspaceRefKey(active()) === key) {
    const nextKey = getProjectCloseSuccessor(keys, key)
    const next = entries.find((item) => workspaceRefKey(item) === nextKey)
    if (next) {
      const opened = await openWorkspaceRef(next)
      if (workspaceRefKey(active()) !== workspaceRefKey(opened)) return
    } else {
      const personal = await openPersonalSpace()
      if (!personal) {
        const fixed = useFixedSpacesStore.getState()
        if (!fixed.firstUse || fixed.spaces?.personal || workspaceRefKey(active()) !== key) return
        await useFsStore.getState().closeWorkspace()
        if (active().kind !== 'global')
          throw Error(useFsStore.getState().error || '关闭失败，已保留原项目')
      }
    }
  }
  if (!stillOpen() || workspaceRefKey(active()) === key) return
  if (ref.kind === 'local') {
    clearDiaryRepositoryDraft(ref.path)
    projects.removeProject(ref.path)
  } else projects.removeRemoteProject(ref)
}
