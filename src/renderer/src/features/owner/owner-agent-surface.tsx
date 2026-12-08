import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import { registerAgentPanelSurface } from '../../components/agent-panel/agent-panel-surfaces'
import { useOwners } from './owner-store'
import { useOwnerShared } from './owner-view-store'
import { ResearchView } from './research-view'
import { workerLabel } from './research-model'
import { workersOf } from '@shared/owner/research'
import { activeQuestion, interrupted, subscribeWork } from './research-work'
import { affairPill, affairWaiting } from './affair-chat'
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
      <div className="owner-host-agent-strip own-affair-strip-wrap">
        <SessionStrip a={a} mode={mode} view={view} hasConversation={!!parsed} />
      </div>
      {mode === 'main' && view === 'tidy' ? (
        <div className="owner-host-agent-body own-affair-body">
          <ResearchView a={a} key={a.id} part="officer" />
        </div>
      ) : parsed ? (
        // The standard conversation view keeps Studio's own styling: outside Owner's CSS scope.
        <div className="own-agent-standard">{standard}</div>
      ) : (
        <div className="owner-dialog owner-host-agent-body">
          <p className="own-agent-empty">Bot 还没开始工作，暂无原始会话。</p>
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
  const owner = useOwnerProfiles((s) => s.items.find((p) => p.id === a.ownerId))
  const active = useSyncExternalStore(subscribeWork, () => !interrupted(a.id))
  const questionId = useSyncExternalStore(subscribeWork, () => activeQuestion(a.id))
  const permissions = useAgentStore(
    (s) =>
      s.pendingConfirmations.filter((p) => !!p.conversationId?.startsWith('owner-' + a.id + '-'))
        .length,
  )
  const [menu, setMenu] = useState(false)
  const more = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!menu) return
    const close = (e: PointerEvent) => {
      if (!more.current?.contains(e.target as Node)) setMenu(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [menu])
  const show = (v: 'tidy' | 'raw') => {
    setMenu(false)
    useOwnerShared.getState().setAgentView(a.id, v)
    showOwnerConversation(a.id, 'main')
  }
  const r = a.research
  const waiting = r ? affairWaiting(a, { active, questionId, permissions }).count : 0
  const pill = r ? affairPill(a, active || !!questionId, waiting) : null
  const tidy = mode === 'main' && view === 'tidy'
  const workers = r ? workersOf(r).filter((w) => w.key !== mode) : []
  return (
    <div className="own-agent-strip own-affair-strip">
      <div className="own-affair-strip-row">
        {owner && (
          <button
            className="own-affair-icon"
            onClick={() => openOwnerDesk(owner.id)}
            title={'回到和' + owner.name + '的主聊天'}
            aria-label="回主聊天"
            data-back-to-desk={owner.id}
          >
            ←
          </button>
        )}
        {owner && <OwnerAvatar p={owner} size={20} />}
        <b className="own-affair-who">{owner?.name ?? 'Bot'}</b>
        <small>
          {mode !== 'main'
            ? '执行会话 ' + workerLabel(mode)
            : view === 'raw'
              ? '原始会话'
              : '专属对话'}
        </small>
        {pill && (
          <span className={'own-affair-pill ' + pill.tone} data-owner-waiting={waiting}>
            <i />
            {pill.label}
          </span>
        )}
        <span className="own-affair-more" ref={more}>
          <button
            className={'own-affair-icon' + (menu ? ' open' : '')}
            aria-label="会话菜单"
            aria-expanded={menu}
            title="原始会话、执行会话"
            onClick={() => setMenu(!menu)}
          >
            ⋯
          </button>
          {menu && (
            <div className="own-affair-menu" role="group" aria-label="切换会话">
              {!tidy && <button onClick={() => show('tidy')}>回到对话</button>}
              {(mode !== 'main' || view !== 'raw') && (
                <button onClick={() => show('raw')}>
                  原始会话 <small>查问题用</small>
                </button>
              )}
              {workers.map((w) => (
                <button
                  key={w.key}
                  onClick={() => {
                    setMenu(false)
                    showOwnerConversation(a.id, w.key)
                  }}
                >
                  执行会话 {workerLabel(w.key)} <small>{w.purpose}</small>
                </button>
              ))}
            </div>
          )}
        </span>
      </div>
      <div className="own-affair-title" title={a.title}>
        {affairTitle(a)}
      </div>
      {!tidy && (
        <div className="own-affair-note">
          <small>
            {mode !== 'main'
              ? '由 Bot 派工的执行会话；要改做法请回到对话。'
              : hasConversation
                ? '原始协议，供查问题；在这里发消息会打乱事务流程。'
                : '原始协议，供查问题。'}
          </small>
          <button onClick={() => show('tidy')}>回到对话</button>
        </div>
      )}
    </div>
  )
}

registerAgentPanelSurface({
  id: 'owner',
  useClaim: useOwnerClaim,
  leave: () => useOwnerShared.getState().setFocus(null),
})
