import { useEffect, useSyncExternalStore } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { useOwners } from './owner-store'
import { activeWork, subscribeWork } from './research-work'
import { groupOf, waitsForMe } from './owner-status'
import type { Affair } from './affair'
import { affairTitle, openOwnerBoard, openOwnerDesk, openOwnerHome } from './owner-workbench'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { OwnerAvatar } from './owner-people'
import { ownerDeskConversation, type OwnerProfile } from '@shared/owner/profile'
import './owner.css'

// Contacts (docs/design/owner-im-2026-12-04): the left side lists people only. Things handed to an
// employee live in the separate 交办 list; chat stays on the right.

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

/** Total red count for the 通讯录 icon: affairs blocked on the user, across active employees. */
export function useEmployeeRedTotal(): number {
  const active = useSyncExternalStore(subscribeWork, activeWork, activeWork)
  const affairs = useOwners((s) => s.items)
  const profiles = useOwnerProfiles((s) => s.items)
  return profiles
    .filter((p) => p.status === 'active')
    .reduce((n, p) => n + employeeSignals(p, affairs, active, 0).red, 0)
}

/**
 * Clicking an employee shows its main chat on the right. The middle follows only when it was
 * already showing an employee board (or nothing): a file you are editing is never replaced.
 */
export function selectEmployee(ownerId: string): void {
  openOwnerDesk(ownerId)
  const tabs = useTabStore.getState()
  const current = tabs.tabs.find((t) => t.id === tabs.activeTabId)
  if (!current || (current.type === 'owner' && current.ownerAffair?.ownerId))
    openOwnerBoard(ownerId)
}

export function OwnerContactsSection() {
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
    <div className="owner-dialog own-contacts" aria-label="AI 员工">
      <div className="own-tree-group-head">
        <span>AI 员工</span>
        <button title="新建员工" aria-label="新建员工" onClick={() => openOwnerHome('new-owner')}>
          ＋
        </button>
      </div>
      {profileError && (
        <small className="own-side-note" role="alert">
          {profileError}
        </small>
      )}
      <div className="own-contact-list" role="list">
        {!rows.length && (
          <small className="own-side-note">
            还没有员工。
            <button className="own-link" onClick={() => openOwnerHome('new-owner')}>
              新建一个
            </button>
          </small>
        )}
        {rows.map(({ p, s }) => {
          const current = currentConversation === ownerDeskConversation(p.id)
          const preview =
            p.status === 'disabled'
              ? '已停用'
              : s.waiting
                ? '等你：' + affairTitle(s.waiting)
                : s.working
                  ? '在做：' + affairTitle(s.working)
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
      </div>
    </div>
  )
}
