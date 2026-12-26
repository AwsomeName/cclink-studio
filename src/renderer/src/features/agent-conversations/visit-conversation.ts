import {
  sameWorkspaceIdentity,
  globalWorkspaceRef,
  workspaceRefKey,
  type WorkspaceRef,
} from '@shared/workspace-ref'
import { getWorkspaceOwnerRevision } from '../../utils/workspace-state'
import { useCleanupStore, wasHandled } from '../running-work/work-cleanup'
import { useAgentStore } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useFsStore } from '../../stores/fs-store'
import {
  useWorkspaceStore,
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { openResearchBoard } from '../project-hub/navigation'
import { isHubWorkspace } from '../workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { openConversationInWorkbench } from './conversation-workbench'
import {
  belongsToProject,
  revealProjectChat,
  selectProjectConversation,
} from './project-conversations'

/** Notifications and background work must land on the requested conversation or explain why. */
export async function visitConversation(
  id: string,
  origin?: {
    workspaceKey?: string | null
    runId?: string
    ref?: WorkspaceRef
    createdAt?: number
  },
) {
  const owner = getWorkspaceOwnerRevision()
  const c = useAgentStore.getState().conversations[id]
  const ref = c?.runtime.workspaceRef ?? globalWorkspaceRef()
  // The list can refresh while opening a project. Re-read the original occurrence
  // before revealing anything, including after an A → B → A owner change.
  const check = () => {
    const live = useAgentStore.getState().conversations[id]
    if (
      !live ||
      live.archivedAt != null ||
      !c ||
      live.createdAt !== c.createdAt ||
      owner !== getWorkspaceOwnerRevision() ||
      !belongsToProject(live, ref, c.hubSource) ||
      (origin &&
        (origin.workspaceKey !== workspaceRefKey(ref) ||
          (origin.ref && !sameWorkspaceIdentity(ref, origin.ref)) ||
          (origin.createdAt !== undefined && origin.createdAt !== live.createdAt) ||
          (origin.runId && origin.runId !== (live.activeRunId ?? live.lastRunId)) ||
          wasHandled(live, useCleanupStore.getState().handled)))
    )
      throw Error('来源会话已变化或已不可用，请重新查看后台工作')
  }
  if (id.startsWith('owner-desk-')) {
    const target = captureActiveWorkspaceTarget()
    const desk = await import('../owner/owner-workbench')
    if (!isWorkspaceTargetCurrent(target)) throw Error('工作区已切换，请重试')
    if (origin) check()
    useAppPageStore.getState().showWorkbench({ restoreWorkspace: false })
    await desk.openOwnerDesk(id.slice('owner-desk-'.length))
    return
  }
  check()
  const current = () => useWorkspaceStore.getState().activeWorkspaceRef
  if (c.hubSource) {
    const target = captureActiveWorkspaceTarget()
    const fixed = await window.cclinkStudio.workspaceState.getFixedSpaces()
    if (!isWorkspaceTargetCurrent(target)) throw Error('工作区已切换，请重试')
    check()
    if (!isHubWorkspace(ref, fixed)) throw Error('该研发会话保存在原工作区，未重新绑定')
    if ((fixed.hubRepository ?? fixed.hubDirectory) !== c.hubSource)
      throw Error('资料来源已切换，请先在项目管理中切回该会话的来源')
    if (!isHubWorkspace(current(), fixed) && !(await openResearchBoard()))
      throw Error('打开项目管理已取消')
    check()
    const source = useAppPageStore.getState().hubSource
    if (
      (source && source !== c.hubSource) ||
      !isHubWorkspace(current(), fixed) ||
      !selectProjectConversation(current(), c.hubSource, id)
    )
      throw Error('资料来源或会话已变化，请重试')
    revealProjectChat(c.hubSource)
    return
  }
  if (ref.kind === 'global') {
    if (current().kind !== 'global') await useFsStore.getState().closeWorkspace()
    if (current().kind !== 'global') throw Error('未归档工作区未打开')
  } else if (!sameWorkspaceIdentity(current(), ref)) {
    if (workspaceRefKey(current()) === workspaceRefKey(ref))
      throw Error('原项目目录已变化，请重新确认')
    await openWorkspaceRef(ref)
  }
  check()
  if (!sameWorkspaceIdentity(current(), ref)) throw Error('工作区已切换，请重试')
  if (!openConversationInWorkbench(id)) throw Error('无法打开会话')
}
