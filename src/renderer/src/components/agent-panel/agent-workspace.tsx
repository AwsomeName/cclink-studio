import { useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore, useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import {
  SESSION_ACTIVITY_LABELS,
  conversationsByActivity,
  LocalSessionsList,
  projectConversationGroups,
  type WorkspaceConversationGroups,
} from '../../features/agent-conversations/local-session-sidebar'
import { RemoteSessionsSidebar } from '../../features/cclink-remote/RemoteSessionsSidebar'
import {
  CodexHostSessionsList,
  useCodexHostActivityCounts,
} from '../../features/codexhost-workspace/codexhost-session-list'
import { useCodexHostSessionStore } from '../../features/codexhost-workspace/codexhost-session-store'
import type { SessionActivityFilter } from '../../stores/ui-store'
import { ReadingContext } from '../../features/agent-conversations/reading-context'
import { AgentPanel } from './AgentPanel'
import { OtherSessionCounts } from '../../features/agent-conversations/other-session-updates'
import { ConversationSaveFailureBanner } from '../../features/agent-conversations/conversation-save-failure-banner'
import './agent-workspace.css'

const listScrollPositions = new Map<string, number>()

/**
 * The Agent area shows one page at a time (ADR 0042, 2026-12-05): the current conversation, or —
 * from the top bar's「项目会话列表」— this project's conversation list in the same place. The chat stays
 * mounted but hidden while the list shows, so drafts and scroll positions survive.
 * Presentation only. Run subscriptions and cancellation stay outside this component.
 */
export function AgentWorkspace({
  variant = 'side',
}: {
  variant?: 'side' | 'center'
}): React.ReactElement {
  const workspace = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const workspaceKey = workspaceRefKey(workspace) ?? 'global'
  const reading = useContext(ReadingContext)
  const listKey = reading ? JSON.stringify([workspaceKey, reading.source]) : workspaceKey
  const listVisible = useUIStore((state) => state.agentContentMode === 'list')
  const codexHost = workspace.kind === 'remote' && workspace.transport === 'codexhost'
  const filter = useUIStore((state) => state.sessionActivityFilter)
  const archived = useUIStore((state) => state.agentArchivedOnly)
  const scrollRef = useRef<HTMLDivElement>(null)
  const conversations = useAgentStore((state) => state.conversations)
  const order = useAgentStore((state) => state.conversationOrder)
  const activeId = useAgentStore((state) => reading?.conversationId ?? state.activeConversationId)
  const pending = useAgentStore((state) => state.pendingConfirmations)
  const groups = projectConversationGroups(order, conversations, workspace, reading?.source)
  const codexHostArchived = useCodexHostSessionStore((state) =>
    codexHost
      ? (state.workspaces[workspaceKey]?.data?.sessions.filter((item) => item.archivedAt).length ??
        0)
      : 0,
  )
  const byStatus = conversationsByActivity(groups.current, activeId, pending)
  const codexHostCounts = useCodexHostActivityCounts(codexHost ? workspace : null)
  const countOf = (label: SessionActivityFilter): number =>
    codexHost ? codexHostCounts[label] : byStatus[label].length
  const active = conversations[activeId]
  useEffect(() => {
    if (
      !listVisible &&
      workspace.kind !== 'remote' &&
      active?.runStatus === 'completed' &&
      active.lastRunEventAt &&
      active.viewedCompletionAt !== active.lastRunEventAt
    ) {
      useAgentStore.getState().markCompletionViewed(active.id)
    }
  }, [listVisible, workspace, active])
  useLayoutEffect(() => {
    if (listVisible && scrollRef.current)
      scrollRef.current.scrollTop = filter ? 0 : (listScrollPositions.get(listKey) ?? 0)
  }, [listKey, listVisible, filter])
  const otherSessionCounts =
    variant === 'side' && !listVisible && (workspace.kind !== 'remote' || codexHost)
      ? SESSION_ACTIVITY_LABELS.map((label) => ({ label, count: countOf(label) })).filter(
          ({ count }) => count > 0,
        )
      : []
  const showFilter = (next: SessionActivityFilter | null, archivedOnly = false) => {
    useUIStore.getState().setAgentArchivedOnly(archivedOnly)
    useUIStore.getState().setSessionActivityFilter(next)
  }

  return (
    <div
      className={'agent-workspace' + (variant === 'center' ? ' agent-workspace-center' : '')}
      data-agent-navigation={listVisible ? 'list' : 'chat'}
    >
      <ConversationSaveFailureBanner />
      <div className="agent-workspace-body">
        <div className="agent-workspace-chat" hidden={listVisible} inert={listVisible}>
          <OtherSessionCounts.Provider value={otherSessionCounts}>
            <AgentPanel variant={variant} />
          </OtherSessionCounts.Provider>
        </div>
        {listVisible && (
          <nav
            className="agent-navigation-list"
            aria-label="项目会话列表"
            style={{ width: '100%' }}
          >
            <div className="agent-navigation-list-heading">
              <span>项目会话列表</span>
              {(workspace.kind !== 'remote' || codexHost) &&
                (filter ? (
                  <>
                    <span>
                      {filter} · {countOf(filter)}
                    </span>
                    <button type="button" onClick={() => showFilter(null)}>
                      查看全部
                    </button>
                  </>
                ) : (
                  <div className="agent-list-filters" role="group" aria-label="会话范围">
                    <button type="button" aria-pressed={!archived} onClick={() => showFilter(null)}>
                      全部
                    </button>
                    <button
                      type="button"
                      aria-pressed={archived}
                      onClick={() => showFilter(null, true)}
                    >
                      已归档 <span>{codexHost ? codexHostArchived : groups.closed.length}</span>
                    </button>
                  </div>
                ))}
            </div>
            <div
              className="agent-navigation-list-content"
              ref={scrollRef}
              onScroll={(event) => {
                if (!filter && event.currentTarget.clientHeight > 0)
                  listScrollPositions.set(listKey, event.currentTarget.scrollTop)
              }}
            >
              <AgentSessionList
                key={
                  workspace.kind === 'remote'
                    ? workspaceKey
                    : JSON.stringify([workspaceKey, filter, archived])
                }
                activityFilter={filter}
                archivedOnly={!filter && archived}
                groups={{
                  current: !filter && archived ? [] : filter ? byStatus[filter] : groups.current,
                  closed: !filter && archived ? groups.closed : [],
                }}
              />
            </div>
          </nav>
        )}
      </div>
    </div>
  )
}

function AgentSessionList({
  groups,
  activityFilter,
  archivedOnly,
}: {
  groups: WorkspaceConversationGroups
  activityFilter: SessionActivityFilter | null
  archivedOnly: boolean
}): React.ReactElement {
  const workspace = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const reading = useContext(ReadingContext)
  const activeId = useAgentStore((state) => reading?.conversationId ?? state.activeConversationId)
  const tabs = useTabStore((state) => state.tabs)
  const agent = useAgentStore.getState()
  if (workspace.kind === 'remote' && workspace.transport === 'codexhost')
    return (
      <CodexHostSessionsList
        workspaceRef={workspace}
        archivedOnly={archivedOnly}
        activityFilter={activityFilter}
      />
    )
  if (workspace.kind === 'remote')
    return (
      <RemoteSessionsSidebar
        workspaceRef={workspace}
        onOpened={() => useUIStore.getState().showAgentChat()}
      />
    )
  return (
    <LocalSessionsList
      workspaceRef={workspace}
      sessionGroups={groups}
      activityFilter={activityFilter}
      archivedOnly={archivedOnly}
      activeConversationId={activeId}
      archiveConversation={agent.archiveConversation}
      restoreArchivedConversation={agent.restoreArchivedConversation}
      deleteConversation={agent.deleteConversation}
      renameConversation={agent.renameConversation}
      tabs={tabs}
      closeTab={useTabStore.getState().closeTab}
      revealConversation={useUIStore.getState().showAgentChat}
    />
  )
}
