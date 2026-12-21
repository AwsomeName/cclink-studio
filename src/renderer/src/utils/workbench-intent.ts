import { sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'
import { captureActiveWorkspaceTarget, isWorkspaceTargetCurrent } from '../stores/workspace-store'
import { useAgentStore } from '../stores/agent-store'
import { useTabStore } from '../stores/tab-store'
import { getWorkspaceStateOwnerKey } from './workspace-state'

// Capture before the first await. A receipt may update its original resource
// even after it loses the right to select a tab, edit the composer or focus.
export function captureWorkbenchIntent(expected?: WorkspaceRef) {
  const target = captureActiveWorkspaceTarget()
  const owner = getWorkspaceStateOwnerKey()
  const { activeConversationId, selectedHubConversationId } = useAgentStore.getState()
  const { activeTabId, tabScope } = useTabStore.getState()
  const workspaceCurrent = () =>
    isWorkspaceTargetCurrent(target) &&
    getWorkspaceStateOwnerKey() === owner &&
    (!expected || sameWorkspaceIdentity(target.ref, expected))
  const current = () => {
    const agent = useAgentStore.getState()
    const tabs = useTabStore.getState()
    return (
      workspaceCurrent() &&
      tabs.activeTabId === activeTabId &&
      tabs.tabScope === tabScope &&
      agent.activeConversationId === activeConversationId &&
      agent.selectedHubConversationId === selectedHubConversationId
    )
  }
  const assertCurrent = () => {
    if (!current()) throw Error('工作空间或当前选择已变化，请重新操作')
  }
  return { target, workspaceCurrent, current, assertCurrent }
}
