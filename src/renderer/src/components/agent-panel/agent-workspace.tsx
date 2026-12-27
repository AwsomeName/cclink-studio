import { ConversationVisible } from '../../features/agent-conversations/use-conversation-scroll'
import { attachAffairPanel } from '../../features/work-task/affair-panel'
import { useContext } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useUIStore, useWorkspaceStore } from '../../stores'
import { LocalSessionsList } from '../../features/agent-conversations/local-session-sidebar'
import { CclinkSessionsList } from '../../features/cclink-remote/cclink-session-list'
import { CodexHostSessionsList } from '../../features/codexhost-workspace/codexhost-session-list'
import { ReadingContext } from '../../features/agent-conversations/reading-context'
import { AgentPanel } from './AgentPanel'
import { ConversationSaveFailureBanner } from '../../features/agent-conversations/conversation-save-failure-banner'
import './agent-workspace.css'

/**
 * The Agent area shows one page at a time (ADR 0042, 2026-12-05): the current conversation, or —
 * from the top bar's「项目会话列表」— this project's conversation list in the same place. The chat stays
 * mounted but hidden while the list shows, so drafts and scroll positions survive.
 * Presentation only. Run subscriptions and cancellation stay outside this component.
 */
export function AgentWorkspace({
  variant = 'side',
  chatHeader,
}: {
  chatHeader?: React.ReactNode
  variant?: 'side' | 'center'
}): React.ReactElement {
  const listVisible = useUIStore((state) => state.agentContentMode === 'list')

  return (
    <div
      className={'agent-workspace' + (variant === 'center' ? ' agent-workspace-center' : '')}
      data-agent-navigation={listVisible ? 'list' : 'chat'}
    >
      {!listVisible && chatHeader}
      {!listVisible && variant === 'side' && (
        <div className="affair-panel-slot" ref={attachAffairPanel} />
      )}
      <ConversationSaveFailureBanner />
      <div className="agent-workspace-body">
        <div className="agent-workspace-chat" hidden={listVisible} inert={listVisible}>
          <ConversationVisible.Provider value={!listVisible}>
            <AgentPanel variant={variant} />
          </ConversationVisible.Provider>
        </div>
        {listVisible && (
          <nav
            className="agent-navigation-list"
            aria-label="项目会话列表"
            style={{ width: '100%' }}
          >
            <AgentSessionList />
          </nav>
        )}
      </div>
    </div>
  )
}

/** Picks where the sessions come from. The list itself is the same for every project. */
function AgentSessionList(): React.ReactElement {
  const workspace = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const source = useContext(ReadingContext)?.source
  const key = JSON.stringify([workspaceRefKey(workspace), source])
  if (workspace.kind !== 'remote')
    return <LocalSessionsList key={key} workspaceRef={workspace} source={source} />
  if (workspace.transport === 'codexhost')
    return <CodexHostSessionsList key={key} workspaceRef={workspace} />
  return (
    <CclinkSessionsList
      key={key}
      workspaceRef={workspace}
      onOpened={() => useUIStore.getState().showAgentChat()}
    />
  )
}
