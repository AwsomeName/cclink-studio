import { ArchivedDesk } from './owner-deletion'
import { DeskRevisionCard } from './desk-revision-card'
import { useOwnerView } from './owner-view-store'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { useAffairSelection } from './use-affair-selection'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import {
  AgentPanelHeaderOverride,
  AgentPanelTimelineNotices,
} from '../../components/agent-panel/agent-panel-view'
import { homeLabel } from './affair-home'
import { registerAgentPanelSurface } from '../../components/agent-panel/agent-panel-surfaces'
import type { OwnerProfile } from '@shared/owner/profile'
import { useOwners } from './owner-store'
import { useAffairPresentations } from './use-affair-presentations'
import { useTabStore } from '../../stores/tab-store'
import { askOrder } from './owner-signals'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { OwnerDeskContext } from './owner-desk-context'
import { affairTitle, openOwnerHome, openOwnerSettings, openOwnerBoard } from './owner-workbench'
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
  const affairs = useOwners((s) => s.items)
  const deleted = useOwnerProfiles((s) => ownerId && s.deletedNames[ownerId])
  const messages = useAgentStore((s) => s.conversations[activeId]?.messages)
  if (!ownerId) return null
  if (deleted) return () => <ArchivedDesk messages={messages ?? []} />
  const notices = affairs.flatMap((a) =>
    (a.directory?.deliveries ?? [])
      .filter((entry) => entry.ownerId === ownerId)
      .map((entry) => ({
        kind: 'status' as const,
        id: 'delivery-' + a.id + '-' + entry.revision,
        timestamp: entry.at,
        label:
          '✓ 交办「' +
          affairTitle(a) +
          '」已交付' +
          (entry.gaps ? '（有 ' + entry.gaps + ' 项缺口）' : ''),
        action: {
          label: entry.file ? '打开报告' : '查看交办',
          run: () => {
            openAffair(a)()
            if (entry.file) useOwnerView.getState().open(a.id, { kind: 'affair', name: entry.file })
          },
        },
      })),
  )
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
                <button
                  aria-label={p.name + ' · 设置'}
                  title="Bot 设置"
                  onClick={() => openOwnerSettings(p.id)}
                >
                  ⚙
                </button>
                <details className="own-desk-menu" key={ownerId}>
                  <summary aria-label="Bot 主聊天菜单">⋯</summary>
                  <div>
                    <span>{header.runtimeLabel}</span>
                    <span title={header.status.detail}>{header.status.label}</span>
                    <OwnerDeskContext ownerId={p.id} />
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
                    <button onClick={() => openOwnerHome('settings')}>Bot 全局默认 ↗</button>
                  </div>
                </details>
              </header>
              {!p.doNotDisturb && <DeskAsks key={p.id} p={p} />}
            </div>
          ) : (
            <header data-agent-landmark="header">{error || 'Bot 档案暂不可用'}</header>
          )
        }
      >
        <AgentPanelTimelineNotices.Provider value={notices}>
          <div className="own-agent-standard">{standard}</div>
        </AgentPanelTimelineNotices.Provider>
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
  const [shown, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const red = affairs
    .filter((a) => views[a.id].blockedOnYou)
    .map((a) => ({ a, ask: affairAsk(a, views[a.id]) }))
    .sort((x, y) => askOrder(x.a, y.a, views))
  const count = red.length + habits.length
  useEffect(() => {
    if (!shown) return
    if (!count) {
      setOpen(false)
      return
    }
    const outside = (event: PointerEvent) => {
      if (
        !container.current?.contains(event.target as Node) &&
        !useContextMenuStore.getState().open
      )
        setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
    }
  }, [shown, count])
  useEscapeDismiss(shown, () => setOpen(false))
  const visible = shown ? red : []
  const selection = useAffairSelection(
    visible.map(({ a }) => a),
    p.id,
  )
  if (!count) return null
  return (
    <div ref={container} className="own-desk-asks" data-desk-asks={red.length}>
      <button className="own-desk-asks-head" aria-expanded={shown} onClick={() => setOpen(!shown)}>
        {shown ? '▾' : '▸'} 找你的事
        {red.length > 0 && <span className="own-contact-red">{red.length}</span>}
        {!!habits.length && <small>待确认规则 {habits.length}</small>}
        <small>{shown ? '收起' : '展开'}</small>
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
              <button
                className="own-desk-ask-title"
                onClick={() => {
                  openAffair(a)()
                  setOpen(false)
                }}
                title="打开交办页"
              >
                📌 {affairTitle(a)} ›
              </button>
              {views[a.id].secondaryAction?.kind === 'rejectDesk' ? (
                <DeskRevisionCard a={a} presentation={views[a.id]} />
              ) : (
                <>
                  <b>{ask?.title ?? '等你处理'}</b>
                  {ask?.detail && <small>{ask.detail}</small>}
                  {ask && <QuickActions actions={ask.actions} />}
                </>
              )}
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
