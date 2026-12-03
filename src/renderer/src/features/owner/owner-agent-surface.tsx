import type { ReactElement } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import { registerAgentPanelSurface } from '../../components/agent-panel/agent-panel-surfaces'
import { useOwners } from './owner-store'
import { useOwnerShared } from './owner-view-store'
import { ResearchView } from './research-view'
import { workerLabel } from './research-model'
import { affairTitle, parseOwnerConversation, showOwnerConversation } from './owner-workbench'
import type { Affair } from './affair'
import './owner.css'

// An affair's conversations inside Studio's Agent panel. The panel keeps its frame; this strip
// names the affair, lets you switch between its Owner and execution conversations, and shows the
// Owner conversation as the affair chat by default. The Owner conversation itself carries Studio's
// JSON protocol, so its raw form is only shown on request.

function useOwnerClaim(): ((standard: ReactElement) => ReactElement) | null {
  const activeId = useAgentStore((s) => s.activeConversationId)
  const focus = useOwnerShared((s) => s.focus)
  const parsed = parseOwnerConversation(activeId)
  const claim = parsed
    ? parsed
    : focus && focus.whileConversation === activeId
      ? { affairId: focus.affairId, mode: 'main' }
      : null
  const a = useOwners((s) => (claim ? s.items.find((x) => x.id === claim.affairId) : undefined))
  const view = useOwnerShared((s) => (claim ? (s.agentView[claim.affairId] ?? 'tidy') : 'tidy'))
  if (!claim || !a) return null
  const mode = claim.mode === 'chat' ? 'main' : claim.mode
  // Affairs from before research (摘录简报) keep their chat in the Tab; show the plain conversation.
  if (!a.research && mode === 'main') return null
  return (standard) => (
    <div className="owner-host-agent" data-owner-agent={a.id}>
      <div className="owner-dialog owner-host-agent-strip">
        <SessionStrip a={a} mode={mode} view={view} hasConversation={!!parsed} />
      </div>
      {mode === 'main' && view === 'tidy' ? (
        <div className="owner-dialog owner-host-agent-body">
          <ResearchView a={a} key={a.id} part="officer" />
        </div>
      ) : parsed ? (
        // The standard conversation view keeps Studio's own styling: outside Owner's CSS scope.
        <div className="own-agent-standard">{standard}</div>
      ) : (
        <div className="owner-dialog owner-host-agent-body">
          <p className="own-agent-empty">Owner 还没开始工作，暂无原始会话。</p>
        </div>
      )}
    </div>
  )
}

function SessionStrip({
  a,
  mode,
  view,
  hasConversation,
}: {
  a: Affair
  mode: string
  view: 'tidy' | 'raw'
  hasConversation: boolean
}) {
  const prefix = 'owner-' + a.id + '-'
  const workers = useAgentStore((s) =>
    s.conversationOrder
      .filter((id) => id.startsWith(prefix) && id !== prefix + 'main')
      .map((id) => id.slice(prefix.length))
      .filter((m) => /^[a-z]$/.test(m))
      .sort()
      .join(','),
  )
  const sessions = ['main', ...(workers ? workers.split(',') : [])]
  const setView = (v: 'tidy' | 'raw') => {
    useOwnerShared.getState().setAgentView(a.id, v)
    showOwnerConversation(a.id, 'main')
  }
  return (
    <div className="own-agent-strip">
      <div className="own-agent-strip-title" title={a.title}>
        ◈ {affairTitle(a)}
      </div>
      <div className="own-agent-sessions" role="tablist" aria-label="这件事务的会话">
        {sessions.map((m) => (
          <button
            key={m}
            role="tab"
            aria-selected={m === mode}
            className={m === mode ? 'active' : ''}
            onClick={() => showOwnerConversation(a.id, m)}
          >
            {m === 'main' ? 'Owner' : '执行 ' + workerLabel(m)}
          </button>
        ))}
      </div>
      {mode === 'main' ? (
        <div className="own-agent-view" role="group" aria-label="Owner 会话显示方式">
          <button className={view === 'tidy' ? 'active' : ''} onClick={() => setView('tidy')}>
            对话
          </button>
          <button
            className={view === 'raw' ? 'active' : ''}
            onClick={() => setView('raw')}
            title="Studio 和 Owner 之间的原始协议，供查问题"
          >
            原始会话
          </button>
          {view === 'raw' && hasConversation && (
            <small>原始协议，供查问题；在这里发消息会打乱事务流程。</small>
          )}
        </div>
      ) : (
        <small className="own-agent-note">由 Owner 派工的执行会话；要改做法请切回 Owner。</small>
      )}
    </div>
  )
}

registerAgentPanelSurface({ id: 'owner', useClaim: useOwnerClaim })
