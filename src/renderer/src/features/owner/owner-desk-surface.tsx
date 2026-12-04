import { useState, useSyncExternalStore, type ReactElement } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import { registerAgentPanelSurface } from '../../components/agent-panel/agent-panel-surfaces'
import type { OwnerProfile } from '@shared/owner/profile'
import { useOwners } from './owner-store'
import { activeWork, subscribeWork } from './research-work'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { affairTitle, openOwnerBoard } from './owner-workbench'
import { affairAsk, openAffair, QuickActions } from './owner-quick-actions'
import { HabitChip, OwnerAvatar } from './owner-people'
import './owner.css'

// An employee's main chat in the Agent panel (docs/design/owner-im-2026-12-04 §3, §4): who you
// are talking to, and what it needs from you with the buttons that answer it, above the
// conversation itself. Red is blocked on you; gray is news to read when free.

const DESK = 'owner-desk-'
/** Delivered within this window still shows as news in the main chat. */
const RECENT_MS = 2 * 24 * 3600 * 1000

function useDeskClaim(): ((standard: ReactElement) => ReactElement) | null {
  const activeId = useAgentStore((s) => s.activeConversationId)
  const ownerId = activeId?.startsWith(DESK) ? activeId.slice(DESK.length) : null
  const p = useOwnerProfiles((s) => (ownerId ? s.items.find((x) => x.id === ownerId) : undefined))
  if (!p) return null
  return (standard) => (
    <div className="owner-host-agent" data-owner-desk={p.id}>
      <div className="owner-dialog owner-host-agent-strip">
        <div className="own-agent-strip own-desk-head">
          <OwnerAvatar p={p} size={28} />
          <div className="own-desk-who">
            <b>{p.name}</b>
            <small>{p.status === 'disabled' ? '已停用' : p.duty || '主聊天：派新活、问近况'}</small>
          </div>
          <button onClick={() => openOwnerBoard(p.id)}>看板</button>
        </div>
        <DeskAsks p={p} />
      </div>
      <div className="own-agent-standard">{standard}</div>
    </div>
  )
}

function DeskAsks({ p }: { p: OwnerProfile }) {
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const affairs = useOwners((s) => s.items).filter((a) => a.ownerId === p.id)
  const habits = pendingMemory(useOwnerMemory((s) => s.entries[p.id]))
  const [open, setOpen] = useState<boolean | null>(null)
  const asks = affairs
    .map((a) => ({ a, ask: affairAsk(a, active.has(a.id)) }))
    .filter((x) => !!x.ask)
    .sort((x, y) => y.a.updated - x.a.updated)
  const red = asks.filter((x) => x.ask!.tone === 'red')
  const news = asks.filter((x) => x.ask!.tone === 'gray' && Date.now() - x.a.updated < RECENT_MS)
  const count = red.length + news.length + habits.length
  if (!count) return null
  const shown = open ?? red.length > 0
  return (
    <div className="own-desk-asks" data-desk-asks={red.length}>
      <button className="own-desk-asks-head" aria-expanded={shown} onClick={() => setOpen(!shown)}>
        {shown ? '▾' : '▸'} 找你的事
        {red.length > 0 && <span className="own-contact-red">{red.length}</span>}
        {news.length + habits.length > 0 && <small>有空再看 {news.length + habits.length}</small>}
      </button>
      {shown && (
        <div className="own-desk-asks-list">
          {[...red, ...news].map(({ a, ask }) => (
            <div key={a.id} className={'own-desk-ask ' + ask!.tone} data-desk-ask={a.id}>
              <button className="own-desk-ask-title" onClick={openAffair(a)} title="进专属对话">
                📌 {affairTitle(a)} ›
              </button>
              <b>{ask!.title}</b>
              {ask!.detail && <small>{ask!.detail}</small>}
              <QuickActions actions={ask!.actions} />
            </div>
          ))}
          {!!habits.length && (
            <div className="own-desk-ask gray">
              <b>想记住的习惯，你确认了才算数</b>
              <div className="own-desk-habits">
                {habits.map((e) => (
                  <HabitChip key={e.id} ownerId={p.id} e={e} />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

registerAgentPanelSurface({ id: 'owner-desk', useClaim: useDeskClaim })
