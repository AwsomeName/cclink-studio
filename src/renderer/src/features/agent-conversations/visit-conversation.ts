import { workspaceRefKey } from '@shared/workspace-ref'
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
import { revealProjectChat, selectProjectConversation } from './project-conversations'

/** Notifications and background work must land on the requested conversation or explain why. */
export async function visitConversation(id: string) {
  if (id.startsWith('owner-desk-')) {
    useAppPageStore.getState().showWorkbench()
    await (await import('../owner/owner-workbench')).openOwnerDesk(id.slice('owner-desk-'.length))
    return
  }
  const c = useAgentStore.getState().conversations[id]
  if (!c || c.archivedAt) throw Error('来源会话已不可用')
  const ref = c.runtime.workspaceRef
  const current = () => useWorkspaceStore.getState().activeWorkspaceRef
  if (c.hubSource) {
    const target = captureActiveWorkspaceTarget()
    const fixed = await window.cclinkStudio.workspaceState.getFixedSpaces()
    if (!isWorkspaceTargetCurrent(target)) throw Error('工作区已切换，请重试')
    if (!ref || !isHubWorkspace(ref, fixed)) throw Error('该研发会话保存在原工作区，未重新绑定')
    if ((fixed.hubRepository ?? fixed.hubDirectory) !== c.hubSource)
      throw Error('资料来源已切换，请先在项目管理中切回该会话的来源')
    if (!isHubWorkspace(current(), fixed) && !(await openResearchBoard()))
      throw Error('打开项目管理已取消')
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
  if (!ref || ref.kind === 'global') {
    if (current().kind !== 'global') await useFsStore.getState().closeWorkspace()
    if (current().kind !== 'global') throw Error('未归档工作区未打开')
  } else if (workspaceRefKey(current()) !== workspaceRefKey(ref)) {
    await openWorkspaceRef(ref)
    if (workspaceRefKey(current()) !== workspaceRefKey(ref)) throw Error('工作区已切换，请重试')
  }
  if (!openConversationInWorkbench(id)) throw Error('无法打开会话')
}
