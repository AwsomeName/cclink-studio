import { useEffect } from 'react'
import { useAgentStore, useUIStore, useWorkspaceStore } from '../../stores'
import {
  conversationsByActivity,
  getWorkspaceConversationGroups,
  SESSION_ACTIVITY_LABELS,
} from '../../features/agent-conversations/local-session-sidebar'
import { AgentPanel } from './AgentPanel'
import './agent-workspace.css'

const shortLabels = { 待确认: '确认', 运行中: '运行', 新完成: '完成' }

/**
 * 右侧只显示当前这一段对话（2026-12-04：会话列表只留左侧）。
 * 其他会话有待确认、运行中或新完成时，顶部摘要点一下就在左侧「会话」里只看这一类。
 * Presentation only. Run subscriptions and cancellation stay outside this component.
 */
export function AgentWorkspace(): React.ReactElement {
  const workspace = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const conversations = useAgentStore((state) => state.conversations)
  const order = useAgentStore((state) => state.conversationOrder)
  const activeId = useAgentStore((state) => state.activeConversationId)
  const pending = useAgentStore((state) => state.pendingConfirmations)
  const groups = getWorkspaceConversationGroups(order, conversations, workspace)
  const byStatus = conversationsByActivity(groups.current, activeId, pending)
  const statuses = SESSION_ACTIVITY_LABELS.filter((label) => byStatus[label].length)
  const active = conversations[activeId]
  useEffect(() => {
    if (
      workspace.kind !== 'remote' &&
      active?.runStatus === 'completed' &&
      active.lastRunEventAt &&
      active.viewedCompletionAt !== active.lastRunEventAt
    ) {
      useAgentStore.getState().markCompletionViewed(active.id)
    }
  }, [workspace, active])

  return (
    <div className="agent-workspace" data-agent-navigation="chat">
      {workspace.kind !== 'remote' && statuses.length > 0 && (
        <div className="agent-workspace-header">
          <div className="agent-workspace-actions">
            <div
              className="agent-other-updates"
              role="group"
              aria-label="其他会话动态"
              data-large-count={statuses.some((label) => byStatus[label].length > 9) || undefined}
            >
              {statuses.map((label) => {
                const count = byStatus[label].length
                return (
                  <button
                    type="button"
                    className="agent-update-count"
                    key={label}
                    data-status={label}
                    aria-label={label + ' ' + count}
                    title={label + ' · ' + count + ' 个其他会话，在左侧查看'}
                    onClick={() => useUIStore.getState().showAgentSessions(label)}
                  >
                    <i aria-hidden="true" />
                    <span>{count > 99 ? '99+' : count}</span>
                    <span className="agent-update-label">{label}</span>
                    <span className="agent-update-short">{shortLabels[label]}</span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
      <div className="agent-workspace-body">
        <div className="agent-workspace-chat">
          <AgentPanel variant="side" />
        </div>
      </div>
    </div>
  )
}
