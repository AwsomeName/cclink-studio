import { useEffect } from 'react'
import { useAgentStore, useTabStore } from '../../stores'
import { useAppPageStore } from '../../stores/app-page-store'
import { HubAgent } from '../../features/project-hub/HubAgent'
import { LocalAgentPanelController } from '../agent-panel/AgentPanel'

/** A tab owns navigation only. It never switches the side panel's selected conversation. */
export function WorkbenchAgentConversation({
  tabId,
  conversationId,
}: {
  tabId: string
  conversationId: string
}): React.ReactElement {
  const inHub = useAppPageStore((s) => s.page === 'project-hub')
  const title = useAgentStore((state) => state.conversations[conversationId]?.title)
  const updateTabTitle = useTabStore((state) => state.updateTabTitle)
  useEffect(() => {
    if (title !== undefined) updateTabTitle(tabId, title === '新会话' ? '新工作会话' : title)
  }, [title, tabId, updateTabTitle])
  if (title === undefined)
    return <div className="workbench-agent-empty">这个工作会话不存在，可能已经被关闭或迁移。</div>
  const panel = <LocalAgentPanelController pinnedId={conversationId} variant="center" />
  if (!inHub) return panel
  return (
    <HubAgent active pinnedId={conversationId}>
      {(header) => (
        <div className="agent-workspace agent-workspace-center">
          {header}
          {panel}
        </div>
      )}
    </HubAgent>
  )
}
