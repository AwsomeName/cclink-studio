import { useAffairSelection } from './use-affair-selection'
import { useState, type ReactElement } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import { AgentPanelHeaderOverride } from '../../components/agent-panel/agent-panel-view'
import { homeLabel } from './affair-home'
import { registerAgentPanelSurface } from '../../components/agent-panel/agent-panel-surfaces'
import type { OwnerProfile } from '@shared/owner/profile'
import { useOwners } from './owner-store'
import { useAffairPresentations } from './use-affair-presentations'
import { useTabStore } from '../../stores/tab-store'
import { recentlyDelivered, askOrder } from './owner-signals'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { affairTitle, openOwnerBoard } from './owner-workbench'
import { affairAsk, openAffair, QuickActions } from './owner-quick-actions'
import { BotRuntimeBadge, HabitChip, OwnerAvatar } from './owner-people'
import './owner.css'

// An employee's main chat in the Agent panel (docs/design/owner-im-2026-12-04 §3, §4): who you
// are talking to, and what it needs from you with the buttons that answer it, above the
// conversation itself. Red is blocked on you; gray is news to read when free.

const DESK = 'owner-desk-'
function useDeskClaim(): ((standard: ReactElement) => ReactElement) | null {
  const activeId = useAgentStore((s) => s.activeConversationId)
  const ownerId = activeId?.startsWith(DESK) ? activeId.slice(DESK.length) : null
  const p = useOwnerProfiles((s) => (ownerId ? s.items.find((x) => x.id === ownerId) : undefined))
  const error = useOwnerProfiles((s) => s.error)
  if (!ownerId) return null
  return (standard) => (
    <div className="owner-host-agent" data-owner-desk={ownerId}>
      <AgentPanelHeaderOverride.Provider
        value={(header) =>
          p ? (
            <div className="owner-dialog owner-host-agent-strip own-desk-strip">
              <header className="own-agent-strip own-desk-head" data-agent-landmark="header">
                <OwnerAvatar p={p} size={28} />
                <div className="own-desk-who">
                  <b>{p.name}</b>
                  <small>
                    <BotRuntimeBadge profile={p} /> · 所在项目：
                    {homeLabel(p.workspaceHome)}
                  </small>
                </div>
                <button onClick={() => openOwnerBoard(p.id)}>看板</button>
                <details className="own-desk-menu" key={ownerId}>
                  <summary aria-label="Bot 主聊天菜单">⋯</summary>
                  <div>
                    <span>{header.runtimeLabel}</span>
                    <span title={header.status.detail}>{header.status.label}</span>
                    {header.diagnostics.state !== 'hidden' && (
                      <button
                        type="button"
                        disabled={header.diagnostics.state !== 'enabled'}
                        onClick={header.diagnostics.onInvoke}
                      >
                        {header.diagnostics.label}
                      </button>
                    )}
                    {(header.title !== p.name + ' · 主聊天' || header.editTitle?.annotation) && (
                      <section>
                        <b>历史备注</b>
                        {header.title !== p.name + ' · 主聊天' && <p>{header.title}</p>}
                        {header.editTitle?.annotation && <p>{header.editTitle.annotation}</p>}
                      </section>
                    )}
                  </div>
                </details>
              </header>
              <DeskAsks key={p.id} p={p} />
            </div>
          ) : (
            <header data-agent-landmark="header">{error || 'Bot 档案暂不可用'}</header>
          )
        }
      >
        <div className="own-agent-standard">{standard}</div>
      </AgentPanelHeaderOverride.Provider>
    </div>
  )
}

function DeskAsks({ p }: { p: OwnerProfile }) {
  const views = useAffairPresentations()
  const current = useTabStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId)?.ownerAffair?.affairId,
  )
  const affairs = useOwners((s) => s.items).filter((a) => a.ownerId === p.id)
  const habits = pendingMemory(useOwnerMemory((s) => s.entries[p.id]))
  const [open, setOpen] = useState<boolean | null>(null)
  const asks = affairs
    .map((a) => ({ a, ask: affairAsk(a, views[a.id]) }))
    .filter((x) => !!x.ask)
    .sort((x, y) => askOrder(x.a, y.a, views))
  const red = asks.filter((x) => x.ask!.tone === 'red')
  const news = asks.filter((x) => x.ask!.tone === 'gray' && recentlyDelivered(x.a, views[x.a.id]))
  const count = red.length + news.length + habits.length
  const shown = open ?? (red.length > 0 || habits.length > 0)
  const visible = shown ? [...red, ...news] : []
  const selection = useAffairSelection(
    visible.map(({ a }) => a),
    p.id,
  )
  if (!count) return null
  return (
    <div className="own-desk-asks" data-desk-asks={red.length}>
      <button className="own-desk-asks-head" aria-expanded={shown} onClick={() => setOpen(!shown)}>
        {shown ? '▾' : '▸'} 找你的事
        {red.length > 0 && <span className="own-contact-red">{red.length}</span>}
        {news.length + habits.length > 0 && <small>有空再看 {news.length + habits.length}</small>}
      </button>
      {shown && (
        <div className="own-desk-asks-list">
          {visible.map(({ a, ask }) => (
            <div
              key={a.id}
              className={
                'own-desk-ask ' +
                ask!.tone +
                ' tone-' +
                views[a.id].tone +
                (current === a.id ? ' current' : '')
              }
              data-desk-ask={a.id}
              {...selection.row(a.id)}
            >
              {selection.checkbox(a)}
              <small className={current === a.id ? 'own-viewing-tag' : undefined}>
                {current === a.id
                  ? '当前查看'
                  : '另一件 · 更新于 ' +
                    new Date(a.updated).toLocaleString('zh-CN', { hour12: false })}
              </small>
              <button className="own-desk-ask-title" onClick={openAffair(a)} title="打开交办页">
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
