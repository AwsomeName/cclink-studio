import { useEffect, useLayoutEffect, useRef } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore, useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import {
  conversationsByActivity,
  LocalSessionsList,
  projectConversationGroups,
  SESSION_ACTIVITY_LABELS,
  type WorkspaceConversationGroups,
} from '../../features/agent-conversations/local-session-sidebar'
import { RemoteSessionsSidebar } from '../../features/cclink-remote/RemoteSessionsSidebar'
import type { SessionActivityFilter } from '../../stores/ui-store'
import { AgentPanel } from './AgentPanel'
import {
  agentPanelChannels,
  showChannel,
  showSessionChannel,
  useActiveChannelId,
} from './agent-panel-channels'
import './agent-workspace.css'

const shortLabels = { 待确认: '确认', 运行中: '运行', 新完成: '完成' }

const listScrollPositions = new Map<string, number>()

/**
 * The Agent area shows one page at a time (ADR 0042, 2026-12-05): the current conversation, or —
 * from the top bar's「会话列表」— this project's conversation list in the same place. The chat stays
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
  const listVisible = useUIStore((state) => state.agentContentMode === 'list')
  const filter = useUIStore((state) => state.sessionActivityFilter)
  const archived = useUIStore((state) => state.agentArchivedOnly)
  const scrollRef = useRef<HTMLDivElement>(null)
  const conversations = useAgentStore((state) => state.conversations)
  const order = useAgentStore((state) => state.conversationOrder)
  const activeId = useAgentStore((state) => state.activeConversationId)
  const pending = useAgentStore((state) => state.pendingConfirmations)
  const groups = projectConversationGroups(order, conversations, workspace)
  const byStatus = conversationsByActivity(groups.current, activeId, pending)
  const statuses = SESSION_ACTIVITY_LABELS.filter((label) => byStatus[label].length)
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
      scrollRef.current.scrollTop = filter ? 0 : (listScrollPositions.get(workspaceKey) ?? 0)
  }, [workspaceKey, listVisible, filter])
  const channelId = useActiveChannelId()
  const channel = agentPanelChannels().find((item) => item.id === channelId)
  const showUpdates =
    variant === 'side' &&
    !listVisible &&
    !channel &&
    workspace.kind !== 'remote' &&
    statuses.length > 0
  const showFilter = (next: SessionActivityFilter | null, archivedOnly = false) => {
    useUIStore.getState().setAgentArchivedOnly(archivedOnly)
    useUIStore.getState().setSessionActivityFilter(next)
  }

  return (
    <div
      className={'agent-workspace' + (variant === 'center' ? ' agent-workspace-center' : '')}
      data-agent-navigation={listVisible ? 'list' : 'chat'}
      data-agent-channel={channelId ?? 'session'}
    >
      {(agentPanelChannels().length > 0 || showUpdates) && (
        <div className="agent-workspace-header">
          <AgentChannelSwitch
            channelId={channelId}
            othersWaiting={workspace.kind !== 'remote' && statuses.length > 0}
          />
          {showUpdates && (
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
                      title={label + ' · ' + count + ' 个其他会话，在会话列表里查看'}
                      onClick={() => {
                        useUIStore.getState().setAgentArchivedOnly(false)
                        useUIStore.getState().showAgentSessions(label)
                      }}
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
          )}
        </div>
      )}
      <div className="agent-workspace-body">
        <div className="agent-workspace-chat" hidden={listVisible} inert={listVisible}>
          <AgentPanel variant={variant} />
        </div>
        {listVisible && channel && (
          <nav
            className="agent-navigation-list agent-channel-list"
            aria-label={channel.label + ' 列表'}
            data-agent-channel-list={channel.id}
            style={{ width: '100%' }}
          >
            <channel.List />
          </nav>
        )}
        {listVisible && !channel && (
          <nav className="agent-navigation-list" aria-label="会话列表" style={{ width: '100%' }}>
            <div className="agent-navigation-list-heading">
              {workspace.kind === 'remote' ? (
                <span>会话列表</span>
              ) : filter ? (
                <>
                  <span>
                    {filter} · {byStatus[filter].length}
                  </span>
                  <button type="button" onClick={() => showFilter(null)}>
                    查看全部
                  </button>
                </>
              ) : (
                <div className="agent-list-filters" role="group" aria-label="会话范围">
                  <button type="button" aria-pressed={!archived} onClick={() => showFilter(null)}>
                    全部会话
                  </button>
                  <button
                    type="button"
                    aria-pressed={archived}
                    onClick={() => showFilter(null, true)}
                  >
                    已归档 <span>{groups.closed.length}</span>
                  </button>
                </div>
              )}
            </div>
            <div
              className="agent-navigation-list-content"
              ref={scrollRef}
              onScroll={(event) => {
                if (!filter && event.currentTarget.clientHeight > 0)
                  listScrollPositions.set(workspaceKey, event.currentTarget.scrollTop)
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

/** 会话 | Bot (docs/design/right-channel-switch-2026-12-05): which conversations the panel shows. */
function AgentChannelSwitch({
  channelId,
  othersWaiting,
}: {
  channelId: string | null
  othersWaiting: boolean
}): React.ReactElement | null {
  const channels = agentPanelChannels()
  // The registry is filled at module load and never shrinks, so the hook count is stable.
  const badges = channels.map((channel) => channel.useBadge())
  if (!channels.length) return null
  return (
    <div className="agent-channel-switch" role="group" aria-label="对话类型">
      <button
        type="button"
        aria-pressed={channelId === null}
        data-agent-channel-button="session"
        onClick={showSessionChannel}
        title={othersWaiting && channelId ? '本项目有会话在等确认或在运行' : '本项目的会话'}
      >
        会话
        {othersWaiting && channelId !== null && (
          <i className="agent-channel-dot" aria-label="有会话在等确认或在运行" />
        )}
      </button>
      {channels.map((channel, index) => {
        const badge = badges[index] ?? 0
        const on = channelId === channel.id
        return (
          <button
            type="button"
            key={channel.id}
            aria-pressed={on}
            data-agent-channel-button={channel.id}
            onClick={() => showChannel(channel.id)}
            title={badge ? channel.label + ' · ' + badge + ' 件卡住等你' : channel.label}
          >
            {channel.label}
            {!on && badge > 0 && (
              <span className="agent-channel-badge" aria-label={badge + ' 件卡住等你'}>
                {badge > 99 ? '99+' : badge}
              </span>
            )}
          </button>
        )
      })}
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
  const activeId = useAgentStore((state) => state.activeConversationId)
  const tabs = useTabStore((state) => state.tabs)
  const agent = useAgentStore.getState()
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
      switchConversation={agent.switchConversation}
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
