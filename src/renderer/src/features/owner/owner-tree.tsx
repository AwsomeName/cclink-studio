import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { useOwners, loadDirectories, acceptDirectory } from './owner-store'
import { activeWork, queuedWork, subscribeWork } from './research-work'
import { OWNER_MAX_ACTIVE } from '@shared/owner/research-work-core'
import { groupOf, legacyState, waitsForMe } from './owner-status'
import { next, type Affair } from './affair'
import { OwnerAffairChildren } from './owner-sidebar'
import {
  affairTitle,
  newAffairFor,
  openOwnerAffair,
  openOwnerBoard,
  openOwnerDesk,
  openOwnerHome,
  parseOwnerConversation,
  showOwnerConversation,
} from './owner-workbench'
import { useOwnerShared } from './owner-view-store'
import {
  activeOwners,
  pendingMemory,
  useOwnerMemory,
  useOwnerProfiles,
} from './owner-profiles-store'
import { OwnerAvatar } from './owner-people'
import { workerLabel } from './research-model'
import { ownerDeskConversation, type OwnerProfile } from '@shared/owner/profile'
import './owner.css'

/** Status dot tone from the affair's group, like the 短工作 tree. */
function tone(a: Affair, active: boolean): string {
  if (waitsForMe(a, active)) return 'wait'
  const group = groupOf(a, active)
  return group === 'done' ? 'done' : a.confirmed ? 'run' : 'draft'
}

/** The affair's conversations: the Owner's coordination and its execution sessions. */
function AffairSessions({ a, current }: { a: Affair; current: string | null }) {
  const prefix = 'owner-' + a.id + '-'
  const modes = useAgentStore((s) =>
    s.conversationOrder
      .filter((id) => id.startsWith(prefix))
      .map((id) => id.slice(prefix.length))
      .filter((m) => m === 'main' || /^[a-z]$/.test(m))
      .sort((x, y) => (x === 'main' ? -1 : y === 'main' ? 1 : x.localeCompare(y)))
      .join(','),
  )
  const list = modes ? modes.split(',') : []
  if (!list.length) return null
  return (
    <div role="group" aria-label="这件事务的会话">
      {list.map((m) => (
        <div
          key={m}
          role="treeitem"
          className={'own-tree-row own-tree-session' + (current === prefix + m ? ' current' : '')}
          onClick={() => showOwnerConversation(a.id, m)}
          data-owner-session={prefix + m}
        >
          <span className="own-tree-twisty" aria-hidden />
          <span className="own-tree-session-icon" aria-hidden>
            ☰
          </span>
          <span className="own-tree-name">
            {m === 'main' ? '协调对话' : '执行 ' + workerLabel(m)}
          </span>
        </div>
      ))}
    </div>
  )
}

function AffairRow({
  a,
  depth,
  expanded,
  toggle,
  currentAffair,
  currentConversation,
  notify,
  action,
}: {
  a: Affair
  depth: number
  expanded: boolean
  toggle: () => void
  currentAffair: string | null
  currentConversation: string | null
  notify: (m: string) => void
  action?: React.ReactNode
}) {
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const running = active.has(a.id)
  const [state] = a.paused
    ? [a.paused.reason]
    : queuedWork(a.id)
      ? ['排队中 · 同时最多推进 ' + OWNER_MAX_ACTIVE + ' 件']
      : next(a, running)
  return (
    <div role="treeitem" aria-expanded={expanded} data-owner-row={a.id}>
      <div
        className={'own-tree-row' + (currentAffair === a.id ? ' current' : '')}
        style={{ paddingLeft: 6 + depth * 12 }}
        onClick={() => {
          openOwnerAffair(a.id)
          if (!expanded) toggle()
        }}
        title={a.title}
      >
        <button
          className="own-tree-twisty"
          aria-label={expanded ? '折叠' : '展开'}
          onClick={(e) => {
            e.stopPropagation()
            toggle()
          }}
        >
          {expanded ? '▾' : '▸'}
        </button>
        <span className={'own-tree-dot ' + tone(a, running)} aria-hidden />
        <span className="own-tree-kind" aria-hidden>
          ◈
        </span>
        <span className="own-tree-name">{affairTitle(a)}</span>
        {action}
      </div>
      <small
        className={'own-tree-state ' + tone(a, running)}
        style={{ paddingLeft: 30 + depth * 12 }}
      >
        {state}
      </small>
      {expanded && (
        <div style={{ paddingLeft: depth * 12 }}>
          <AffairSessions a={a} current={currentConversation} />
          <OwnerAffairChildren
            a={a}
            notify={(m) => {
              notify(m)
              useOwnerShared.getState().setNotice(a.id, m)
            }}
            focus={() => {
              if (currentAffair !== a.id) openOwnerAffair(a.id)
            }}
          />
        </div>
      )}
    </div>
  )
}

/** Claims a legacy affair for an active Owner (ADR 0038 §7). */
function Claim({
  a,
  owners,
  notify,
}: {
  a: Affair
  owners: OwnerProfile[]
  notify: (m: string) => void
}) {
  const [busy, setBusy] = useState(false)
  if (!a.directory) return null
  return (
    <select
      className="own-tree-claim"
      aria-label={'认领 ' + affairTitle(a)}
      value=""
      disabled={busy}
      onClick={(e) => e.stopPropagation()}
      onChange={async (e) => {
        const ownerId = e.target.value
        if (!ownerId) return
        if (ownerId === '__new') return openOwnerHome('new-owner')
        setBusy(true)
        try {
          acceptDirectory(
            await window.cclinkStudio.ownerDirectories.assign(a.id, ownerId, a.directory!.revision),
          )
          notify('已认领给 ' + (owners.find((p) => p.id === ownerId)?.name ?? 'Owner'))
        } catch (err) {
          notify('认领失败：' + String(err))
          await loadDirectories()
        } finally {
          setBusy(false)
        }
      }}
    >
      <option value="">认领给…</option>
      {owners.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
      <option value="__new">＋ 新建 Owner</option>
    </select>
  )
}

/**
 * The Owner half of the left "会话与 Owner" tree (2026-12-04: the conversation list lives only on
 * the left). Each Owner shows its 总台 and its affairs; each affair shows its conversations and
 * documents. Affairs from before long-lived Owners wait to be assigned or are archived.
 */
export function OwnerTreeSection() {
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const items = useOwners((s) => s.items)
  const error = useOwners((s) => s.error)
  const profiles = useOwnerProfiles((s) => s.items)
  const profileError = useOwnerProfiles((s) => s.error)
  const loadProfiles = useOwnerProfiles((s) => s.load)
  const currentConversation = useAgentStore((s) => s.activeConversationId)
  const memory = useOwnerMemory((s) => s.entries)
  useEffect(() => {
    for (const p of profiles) void useOwnerMemory.getState().load(p.id)
  }, [profiles])
  const [openOwners, setOpenOwners] = useState<Record<string, boolean>>({})
  const [openAffairs, setOpenAffairs] = useState<Record<string, boolean>>({})
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    void loadProfiles()
  }, [loadProfiles])
  const current = useTabStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    return tab?.type === 'owner' ? (tab.ownerAffair ?? null) : null
  })
  const currentAffair =
    current?.affairId ?? parseOwnerConversation(currentConversation)?.affairId ?? null
  const usable = activeOwners(profiles)
  const assign = items.filter((a) => legacyState(a, active.has(a.id)) === 'assign')
  const archived = items.filter((a) => legacyState(a, active.has(a.id)) === 'archived')
  const toggleAffair = (id: string) => setOpenAffairs((v) => ({ ...v, [id]: !v[id] }))
  const ordered = [...profiles].sort(
    (x, y) =>
      Number(x.status === 'disabled') - Number(y.status === 'disabled') ||
      x.createdAt - y.createdAt,
  )
  return (
    <div className="owner-dialog own-exec-tree" aria-label="Owner">
      <div className="own-tree-group-head">
        <span>OWNER</span>
        <button
          title="新建 Owner"
          aria-label="新建 Owner"
          onClick={() => openOwnerHome('new-owner')}
        >
          ＋◉
        </button>
        <button title="新建事务" aria-label="新建事务" onClick={() => newAffairFor(null)}>
          ＋▤
        </button>
        <button
          title="刷新"
          aria-label="刷新 Owner"
          onClick={() =>
            void Promise.all([loadDirectories(), loadProfiles()]).then(() => setNotice(''))
          }
        >
          ↻
        </button>
      </div>
      {(error || profileError) && (
        <small className="own-side-note" role="alert">
          {profileError || error}
        </small>
      )}
      {notice && (
        <small className="own-side-note" role="status">
          {notice}
        </small>
      )}
      <div className="own-tree-list" role="tree" aria-label="Owner 与事务">
        {!ordered.length && (
          <small className="own-side-note">
            还没有 Owner。
            <button className="own-link" onClick={() => openOwnerHome('new-owner')}>
              新建一个
            </button>
          </small>
        )}
        {ordered.map((p) => {
          const mine = items
            .filter((a) => a.ownerId === p.id && groupOf(a, active.has(a.id)) !== 'done')
            .sort((x, y) => y.updated - x.updated)
          const waiting =
            items.filter((a) => a.ownerId === p.id && waitsForMe(a, active.has(a.id))).length +
            pendingMemory(memory[p.id]).length
          const isOpen = openOwners[p.id] ?? true
          return (
            <div key={p.id} role="treeitem" aria-expanded={isOpen} data-owner-profile={p.id}>
              <div
                className={
                  'own-tree-row own-tree-owner' +
                  (current?.ownerId === p.id ? ' current' : '') +
                  (p.status === 'disabled' ? ' disabled' : '')
                }
                onClick={() => openOwnerBoard(p.id)}
                title={p.duty || p.name}
              >
                <button
                  className="own-tree-twisty"
                  aria-label={isOpen ? '折叠' : '展开'}
                  onClick={(e) => {
                    e.stopPropagation()
                    setOpenOwners((v) => ({ ...v, [p.id]: !isOpen }))
                  }}
                >
                  {isOpen ? '▾' : '▸'}
                </button>
                <OwnerAvatar p={p} />
                <span className="own-tree-name">{p.name}</span>
                {p.roleRef && <span className="own-tag own-tag-role">员工</span>}
                {p.status === 'disabled' ? (
                  <small className="own-tree-badge">已停用</small>
                ) : waiting ? (
                  <small className="own-tree-badge wait">{waiting} 等你</small>
                ) : null}
              </div>
              {isOpen && (
                <div role="group">
                  <div
                    role="treeitem"
                    className={
                      'own-tree-row own-tree-session' +
                      (currentConversation === ownerDeskConversation(p.id) ? ' current' : '')
                    }
                    style={{ paddingLeft: 18 }}
                    onClick={() => openOwnerDesk(p.id)}
                    data-owner-desk={p.id}
                  >
                    <span className="own-tree-session-icon" aria-hidden>
                      ☰
                    </span>
                    <span className="own-tree-name">总台</span>
                  </div>
                  {mine.map((a) => (
                    <AffairRow
                      key={a.id}
                      a={a}
                      depth={1}
                      expanded={!!openAffairs[a.id]}
                      toggle={() => toggleAffair(a.id)}
                      currentAffair={currentAffair}
                      currentConversation={currentConversation}
                      notify={setNotice}
                    />
                  ))}
                </div>
              )}
            </div>
          )
        })}
        {!!assign.length && (
          <>
            <div className="own-tree-group-head sub">
              <span>待指派 · {assign.length}</span>
            </div>
            {assign.map((a) => (
              <AffairRow
                key={a.id}
                a={a}
                depth={0}
                expanded={!!openAffairs[a.id]}
                toggle={() => toggleAffair(a.id)}
                currentAffair={currentAffair}
                currentConversation={currentConversation}
                notify={setNotice}
                action={<Claim a={a} owners={usable} notify={setNotice} />}
              />
            ))}
          </>
        )}
        {!!archived.length && (
          <>
            <button
              className="own-tree-group-head sub own-tree-archive-toggle"
              aria-expanded={archiveOpen}
              onClick={() => setArchiveOpen((v) => !v)}
            >
              <span>
                {archiveOpen ? '▾' : '▸'} 已归档 · {archived.length}
              </span>
            </button>
            {archiveOpen &&
              archived.map((a) => (
                <AffairRow
                  key={a.id}
                  a={a}
                  depth={0}
                  expanded={!!openAffairs[a.id]}
                  toggle={() => toggleAffair(a.id)}
                  currentAffair={currentAffair}
                  currentConversation={currentConversation}
                  notify={setNotice}
                  action={<Claim a={a} owners={usable} notify={setNotice} />}
                />
              ))}
          </>
        )}
      </div>
      <div className="own-tree-foot">
        <button onClick={() => openOwnerHome('settings')}>⚙ Owner 设置</button>
      </div>
    </div>
  )
}
