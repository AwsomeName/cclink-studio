import type { ReactElement } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import { registerAgentPanelSurface } from '../../components/agent-panel/agent-panel-surfaces'
import { useOwners } from './owner-store'
import { useOwnerShared } from './owner-view-store'
import { ResearchView } from './research-view'
import { workerLabel } from './research-model'
import {
  affairTitle,
  openOwnerDesk,
  parseOwnerConversation,
  showOwnerConversation,
} from './owner-workbench'
import { useOwnerProfiles } from './owner-profiles-store'
import { OwnerAvatar } from './owner-people'
import type { Affair } from './affair'
import './owner.css'

// An affair's conversations inside Studio's Agent panel. The panel keeps its frame; this strip
// names the affair and the session shown (switching sessions happens in the left tree, since the
// right side shows only the current conversation), and shows the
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
  const setView = (v: 'tidy' | 'raw') => {
    useOwnerShared.getState().setAgentView(a.id, v)
    showOwnerConversation(a.id, 'main')
  }
  const owner = useOwnerProfiles((s) => s.items.find((p) => p.id === a.ownerId))
  return (
    <div className="own-agent-strip">
      {owner && (
        <div className="own-agent-back">
          <button
            onClick={() => openOwnerDesk(owner.id)}
            title={'回到和' + owner.name + '的主聊天'}
            data-back-to-desk={owner.id}
          >
            ← 回主聊天
          </button>
          <OwnerAvatar p={owner} size={16} />
          <small>{owner.name} · 这件事的专属对话</small>
        </div>
      )}
      <div className="own-agent-strip-title" title={a.title}>
        ◈ {affairTitle(a)}
      </div>
      {mode !== 'main' && <div className="own-agent-strip-session">执行 {workerLabel(mode)}</div>}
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
