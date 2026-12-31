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

function isUserAbortOrDraftError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /已取消|草稿|工作空间已发生变化|所有者已切换|保留原|保留当前|保留空间表单|保留角色草稿|项目说明有新的修改|空间表单已变化/.test(
    message,
  )
}

async function isLocalCandidateAvailable(path: string): Promise<boolean> {
  const resolve = window.cclinkStudio?.workspaceState?.resolveLocalWorkspace
  if (!resolve) return true
  try {
    const result = await resolve(path)
    return Boolean(result.valid && result.workspacePath)
  } catch {
    return false
  }
}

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
    const candidates = [
      ...(nextKey ? entries.filter((item) => workspaceRefKey(item) === nextKey) : []),
      ...entries.filter(
        (item) => workspaceRefKey(item) !== key && workspaceRefKey(item) !== nextKey,
      ),
    ]
    let switched = false
    for (const candidate of candidates) {
      if (!stillOpen() || workspaceRefKey(active()) !== key) return
      if (candidate.kind === 'local' && !(await isLocalCandidateAvailable(candidate.path))) {
        continue
      }
      if (!stillOpen() || workspaceRefKey(active()) !== key) return
      try {
        const opened = await openWorkspaceRef(candidate)
        if (workspaceRefKey(active()) === workspaceRefKey(opened)) {
          switched = true
          break
        }
        if (workspaceRefKey(active()) !== key) return
      } catch (error) {
        if (!stillOpen() || workspaceRefKey(active()) !== key) return
        // User cancellation, draft protection, or a failure on an already-verified local target
        // must stop immediately instead of cycling through other tabs and re-prompting.
        if (candidate.kind === 'local' || isUserAbortOrDraftError(error)) throw error
      }
    }
    if (!switched && stillOpen() && workspaceRefKey(active()) === key) {
      let personal: Awaited<ReturnType<typeof openPersonalSpace>> = null
      let personalFailed = false
      try {
        personal = await openPersonalSpace()
      } catch (error) {
        if (!stillOpen() || workspaceRefKey(active()) !== key) return
        if (isUserAbortOrDraftError(error)) throw error
        personalFailed = true
      }
      if (!personal && stillOpen() && workspaceRefKey(active()) === key) {
        const fixed = useFixedSpacesStore.getState()
        if (!personalFailed && (!fixed.firstUse || fixed.spaces?.personal)) return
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
