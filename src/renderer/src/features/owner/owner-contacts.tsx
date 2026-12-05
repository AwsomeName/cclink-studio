import { useEffect, useState, useSyncExternalStore } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useToastStore } from '../../components/common/Toast'
import { useOwners } from './owner-store'
import { activeWork, subscribeWork } from './research-work'
import { groupOf, useOwnerPrefs, waitsForMe } from './owner-status'
import type { Affair } from './affair'
import {
  affairTitle,
  newAffairFor,
  openOwnerBoard,
  openOwnerDesk,
  openOwnerHome,
} from './owner-workbench'
import { createBotNow } from './bot-create'
import { BotCreateError } from './bot-create-error'
import { useBotGrayTotal, useBotRedTotal } from './owner-signals'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { OwnerAvatar } from './owner-people'
import { ownerDeskConversation, type OwnerProfile } from '@shared/owner/profile'
import { PAUSED_BY_USER } from './owner-affair-actions'
import { homeGroups } from './affair-home'
import { recheckHomes, useHomeLocations } from './home-locations'
import { HomeSelect } from './affair-home-bar'
import { affairBadge } from './owner-affair-card'
import { openAffair } from './owner-quick-actions'
import './owner.css'

// The Bot list (ADR 0042; docs/design/owner-topbar-nav-2026-12-05): the top bar's「Bot」shows it in
// the left column. 我的 Bot lists the Bots; 全部交办 is a summary of every affair by home. Each
// affair still lives in one project's 交办, and temporary conversations in the list on the right.

/** Red: an affair blocked on the user. Gray: news to read when free (a memory to confirm). */
export function employeeSignals(
  p: Pick<OwnerProfile, 'id'>,
  affairs: Affair[],
  active: ReadonlySet<string>,
  pendingMemories: number,
): { red: number; gray: boolean; waiting?: Affair; working?: Affair } {
  const mine = affairs.filter((a) => a.ownerId === p.id && !a.paused)
  const blocked = mine.filter((a) => waitsForMe(a, active.has(a.id)))
  return {
    red: blocked.length,
    gray: pendingMemories > 0,
    waiting: blocked.sort((x, y) => y.updated - x.updated)[0],
    working: mine
      .filter((a) => groupOf(a, active.has(a.id)) === 'active')
      .sort((x, y) => y.updated - x.updated)[0],
  }
}

/**
 * Clicking a Bot shows its main chat on the right; the left and the middle stay as they are
 * (docs/design/owner-topbar-nav-2026-12-05). Its board opens from 看板.
 */
export function selectEmployee(ownerId: string): void {
  openOwnerDesk(ownerId)
}

/** 新建 Bot: created at once with a generated name and avatar, then its main chat opens. */
async function createAndOpen(setError: (e: string) => void): Promise<void> {
  try {
    const p = await createBotNow()
    selectEmployee(p.id)
    useToastStore.getState().show('已新建「' + p.name + '」，在它的看板里可以改名字和头像', 'info')
  } catch (e) {
    setError(e instanceof Error ? e.message : String(e))
  }
}

export function BotListPanel() {
  // 我的 Bot / 全部交办 (ADR 0042 §3): a passing view, not saved with the project's layout.
  const [view, setView] = useState<'bots' | 'affairs'>('bots')
  return (
    <div className="owner-dialog own-contacts own-bot-list" aria-label="Bot 列表">
      <div className="own-bot-list-head">
        <b>Bot</b>
      </div>
      <div className="own-bot-list-tabs" role="group" aria-label="Bot 列表视图">
        <button type="button" aria-pressed={view === 'bots'} onClick={() => setView('bots')}>
          我的 Bot
        </button>
        <button
          type="button"
          aria-pressed={view === 'affairs'}
          data-all-affairs
          onClick={() => {
            setView('affairs')
            recheckHomes()
          }}
        >
          全部交办
        </button>
      </div>
      {view === 'affairs' ? <AllAffairs /> : <MyBots />}
      <div className="own-tree-foot">
        <button onClick={() => openOwnerHome('settings')}>⚙ Bot 设置</button>
      </div>
    </div>
  )
}

/** The right panel's Bot channel list (docs/design/right-channel-switch-2026-12-05): 我的 Bot only. */
export function BotChannelList() {
  return (
    <div
      className="owner-dialog own-contacts own-bot-list own-bot-channel-list"
      aria-label="我的 Bot"
    >
      <MyBots />
      <div className="own-tree-foot">
        <button onClick={() => openOwnerHome('settings')}>⚙ Bot 设置</button>
      </div>
    </div>
  )
}

/** 我的 Bot: every Bot, blocked ones first, with 新建 Bot and 交办一件事. */
function MyBots() {
  const [error, setError] = useState('')
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const affairs = useOwners((s) => s.items)
  const profiles = useOwnerProfiles((s) => s.items)
  const profileError = useOwnerProfiles((s) => s.error)
  const memory = useOwnerMemory((s) => s.entries)
  const currentConversation = useAgentStore((s) => s.activeConversationId)
  useEffect(() => {
    for (const p of profiles) void useOwnerMemory.getState().load(p.id)
  }, [profiles])
  const rows = profiles
    .map((p) => ({ p, s: employeeSignals(p, affairs, active, pendingMemory(memory[p.id]).length) }))
    .sort(
      (x, y) =>
        Number(x.p.status === 'disabled') - Number(y.p.status === 'disabled') ||
        y.s.red - x.s.red ||
        x.p.createdAt - y.p.createdAt,
    )
  return (
    <>
      <div className="own-tree-group-head">
        <span>我的 Bot</span>
        <button title="新建 Bot" aria-label="新建 Bot" onClick={() => void createAndOpen(setError)}>
          ＋
        </button>
      </div>
      <BotCreateError message={error} />
      {profileError && (
        <small className="own-side-note" role="alert">
          {profileError}
        </small>
      )}
      <div className="own-contact-list" role="list">
        {!rows.length && (
          <small className="own-side-note">
            还没有 Bot。
            <button className="own-link" onClick={() => void createAndOpen(setError)}>
              新建一个
            </button>
          </small>
        )}
        {rows.map(({ p, s }) => {
          const current = currentConversation === ownerDeskConversation(p.id)
          const paused = affairs.filter(
            (a) => a.ownerId === p.id && a.paused?.reason.startsWith(PAUSED_BY_USER),
          ).length
          const preview =
            p.status === 'disabled'
              ? '已停用'
              : s.waiting
                ? '等你：' + affairTitle(s.waiting)
                : s.working
                  ? '在做：' + affairTitle(s.working)
                  : paused
                    ? '你暂停了 ' + paused + ' 件 · 在看板里恢复'
                    : p.duty || '空闲'
          return (
            <div
              key={p.id}
              role="listitem"
              className={
                'own-contact' +
                (current ? ' current' : '') +
                (p.status === 'disabled' ? ' disabled' : '')
              }
              data-owner-contact={p.id}
              onClick={() => selectEmployee(p.id)}
              title={p.duty || p.name}
            >
              <OwnerAvatar p={p} size={28} />
              <span className="own-contact-main">
                <span className="own-contact-name">{p.name}</span>
                <small className={'own-contact-preview' + (s.red ? ' urgent' : '')}>
                  {preview}
                </small>
              </span>
              {p.status !== 'disabled' && s.red > 0 ? (
                <span className="own-contact-red" aria-label={s.red + ' 件卡住，等你处理'}>
                  {s.red}
                </span>
              ) : p.status !== 'disabled' && s.gray ? (
                <span className="own-contact-gray" aria-label="有消息，有空再看" />
              ) : null}
              <button
                className="own-contact-board"
                title={'看' + p.name + '的看板'}
                aria-label={'看' + p.name + '的看板'}
                onClick={(e) => {
                  e.stopPropagation()
                  openOwnerBoard(p.id)
                }}
              >
                看板
              </button>
            </div>
          )
        })}
        {rows.some(({ p }) => p.status === 'active') && (
          <button className="own-bot-list-new" onClick={() => newAffairFor(null)}>
            ＋ 交办一件事
          </button>
        )}
      </div>
    </>
  )
}

/**
 * 全部交办 (ADR 0042 §3): every affair once, grouped by its home, including closed projects,
 * projects that cannot be found, and old affairs (My Space). A summary, not a second home.
 */
function AllAffairs() {
  const [error, setError] = useState('')
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const affairs = useOwners((s) => s.items)
  const profiles = useOwnerProfiles((s) => s.items)
  const groups = homeGroups(affairs, useHomeLocations())
  if (!affairs.length) return <small className="own-side-note">还没有交办。</small>
  return (
    <div className="own-contact-list own-all-affairs" role="list" aria-label="全部交办">
      {error && (
        <small className="own-side-note" role="alert">
          {error}
        </small>
      )}
      {groups.map((g) => (
        <div key={g.key} role="listitem" data-home-group={g.key}>
          <div className={'own-home-group-head' + (g.missing ? ' missing' : '')}>
            <span>{g.title}</span>
            <small>{g.items.length}</small>
          </div>
          {g.items.map((a) => {
            const owner = profiles.find((p) => p.id === a.ownerId)
            const badge = affairBadge(a, active.has(a.id), owner)
            const row = (
              <button
                key={a.id}
                type="button"
                className="own-home-row"
                data-all-affair={a.id}
                onClick={openAffair(a)}
                title={affairTitle(a)}
              >
                <span>{affairTitle(a)}</span>
                <small className={'own-badge ' + badge.tone}>{badge.text}</small>
              </button>
            )
            // A project that cannot be found: 改归属 right on the row (ADR 0042 §2.7).
            return g.missing ? (
              <div key={a.id} className="own-home-row-lost" data-home-lost={a.id}>
                {row}
                <HomeSelect a={a} onError={setError} compact />
              </div>
            ) : (
              row
            )
          })}
        </div>
      ))}
    </div>
  )
}

/**
 * Status bar (docs/design/owner-topbar-nav-2026-12-05): the same numbers as the top bar's「Bot」,
 * so nothing blocked on you is missed while the left column is folded away.
 */
export function EmployeeStatusItem({ open }: { open: () => void }) {
  const red = useBotRedTotal()
  const gray = useBotGrayTotal()
  const any = useOwnerProfiles((s) => s.items.some((p) => p.status === 'active'))
  if (!any && !red) return null
  return (
    <button
      type="button"
      className="status-bar-item status-bar-employees"
      onClick={open}
      title="打开 Bot 列表"
      data-employee-status={red + ':' + gray}
    >
      <span className={'status-bar-dot' + (red ? ' red' : '')} aria-hidden />
      <span>卡住等处理：{red}</span>
      <span className="status-bar-dot gray" aria-hidden />
      <span>有空再看：{gray}</span>
    </button>
  )
}

/**
 * The top bar's「Bot」(ADR 0042): a toggle for the Bot list in the left column, mirroring「项目导览」.
 * Red is everything blocked on you across all projects; a gray dot is news when nothing is blocked.
 */
export function BotTopbarButton() {
  const red = useBotRedTotal()
  const gray = useBotGrayTotal()
  const showCount = useOwnerPrefs((s) => s.prefs?.reminders.topbarCount ?? true)
  const load = useOwnerPrefs((s) => s.load)
  useEffect(() => {
    void load()
  }, [load])
  const onWorkbench = useAppPageStore((s) => s.page === 'workbench')
  const on = useUIStore((s) => s.sidebarVisible && s.leftView === 'bots') && onWorkbench
  const label = 'Bot' + (red ? ' · ' + red + ' 件卡住等你' : gray ? ' · 有空再看' : '')
  return (
    <button
      type="button"
      className={'app-topbar-bot' + (on ? ' active' : '')}
      aria-pressed={on}
      aria-label={label}
      title={on ? '收起 Bot 列表' : '在左栏显示 Bot 列表'}
      data-bot-button={red + ':' + gray}
      onClick={() => {
        // 从 Studio 设置回来时只显示 Bot 列表，不顺手收起左栏。
        if (onWorkbench) useUIStore.getState().toggleBotList()
        else useUIStore.getState().showBotList()
      }}
    >
      <IconBots />
      <span className="app-topbar-bot-label">Bot</span>
      {red > 0 && showCount ? (
        <span className="app-topbar-bot-red">{red > 99 ? '99+' : red}</span>
      ) : red > 0 || gray > 0 ? (
        <span className={'app-topbar-bot-dot' + (red ? ' red' : '')} aria-hidden />
      ) : null}
    </button>
  )
}

function IconBots(): React.ReactElement {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="6" cy="5.5" r="2.5" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M1.8 13.5c.5-2.6 2.2-3.8 4.2-3.8s3.7 1.2 4.2 3.8M10.8 3.4a2.3 2.3 0 0 1 0 4.4M12.4 9.9c1 .5 1.6 1.6 1.8 3.6"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  )
}
