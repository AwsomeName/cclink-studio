import { sameHome } from '@shared/owner/affair'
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
  openOwnerHome,
  parseOwnerConversation,
  showOwnerConversation,
} from './owner-workbench'
import { useOwnerShared } from './owner-view-store'
import { activeOwners, useOwnerProfiles } from './owner-profiles-store'
import { workerLabel } from './research-model'
import { createBotNow } from './bot-create'
import type { OwnerProfile } from '@shared/owner/profile'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeMatches, homeOf } from './affair-home'
import { recheckHomes, useHomeLocations } from './home-locations'
import { AllAffairs } from './owner-all-affairs'
import { workspaceRefKey } from '@shared/workspace-ref'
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
  meta,
}: {
  a: Affair
  depth: number
  expanded: boolean
  toggle: () => void
  currentAffair: string | null
  currentConversation: string | null
  notify: (m: string) => void
  action?: React.ReactNode
  /** Second line: the responsible employee and the agreed scope. */
  meta?: string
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
        {meta ? ' · ' + meta : ''}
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
        setBusy(true)
        try {
          // 新建 Bot is one click: a generated name and avatar, then it claims this affair.
          const owner =
            ownerId === '__new' ? await createBotNow() : owners.find((p) => p.id === ownerId)
          acceptDirectory(
            await window.cclinkStudio.ownerDirectories.assign(
              a.id,
              owner?.id ?? ownerId,
              a.directory!.revision,
            ),
          )
          notify('已认领给 ' + (owner?.name ?? 'Bot'))
        } catch (err) {
          notify('认领失败：' + (err instanceof Error ? err.message : String(err)))
          await loadDirectories()
        } finally {
          setBusy(false)
        }
      }}
    >
      <option value="">认领给…</option>
      {owners
        .filter((p) => sameHome(a.workspaceHome, p.workspaceHome))
        .map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      <option value="__new">＋ 新建 Bot</option>
    </select>
  )
}

type HandoffGroup = 'wait' | 'active' | 'assign' | 'stopped' | 'done' | 'archived'
const HANDOFF_GROUPS: Array<{ key: HandoffGroup; label: string; hint?: string; folded?: boolean }> =
  [
    { key: 'wait', label: '等你处理', hint: '卡住了' },
    { key: 'active', label: '进行中' },
    { key: 'assign', label: '待指派', hint: '还没有负责人' },
    { key: 'stopped', label: '暂停 / 负责人已停用' },
    { key: 'done', label: '已交付', folded: true },
    { key: 'archived', label: '已归档（旧版）', folded: true },
  ]

/** Which 交办 group an affair belongs to. */
export function handoffGroup(
  a: Affair,
  running: boolean,
  owner: OwnerProfile | undefined,
): HandoffGroup {
  const legacy = legacyState(a, running)
  if (legacy) return legacy
  if (a.paused || owner?.status === 'disabled') return 'stopped'
  if (waitsForMe(a, running)) return 'wait'
  return groupOf(a, running) === 'done' ? 'done' : 'active'
}

/** What the confirmed agreement lets the employee touch: local folders and repositories. */
export function affairScope(a: Affair): string[] {
  const plan = a.research?.plan
  if (!plan) return []
  return [...(plan.folders ?? []).map((f) => f.label), ...plan.repos]
}

/**
 * 交办 (docs/design/owner-im-2026-12-04 §9): only things an AI employee is responsible for, plus
 * legacy affairs waiting to be assigned. Grouped by what they need, each row naming its employee
 * and its agreed scope. Expanding a row shows its conversations and documents.
 */
export function OwnerTreeSection() {
  const active = useSyncExternalStore(subscribeWork, activeWork)
  // Only the affairs whose home is the project open in the top bar (ADR 0042).
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const at = useHomeLocations()
  const items = useOwners((s) => s.items).filter((a) =>
    homeMatches(homeOf(a), workspace, spaces, at[a.id]),
  )
  const error = useOwners((s) => s.error)
  const profiles = useOwnerProfiles((s) => s.items)
  const loadProfiles = useOwnerProfiles((s) => s.load)
  const currentConversation = useAgentStore((s) => s.activeConversationId)
  const [openAffairs, setOpenAffairs] = useState<Record<string, boolean>>({})
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  const [notice, setNotice] = useState('')
  // 本项目 | 全部: a passing view. Another project opens on 本项目 again.
  const workspaceKey = workspaceRefKey(workspace) ?? 'global'
  const [allFor, setAllFor] = useState<string | null>(null)
  const showAll = allFor === workspaceKey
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
  const toggleAffair = (id: string) => setOpenAffairs((v) => ({ ...v, [id]: !v[id] }))
  const grouped = new Map<HandoffGroup, Affair[]>()
  for (const a of [...items].sort((x, y) => y.updated - x.updated)) {
    const owner = profiles.find((p) => p.id === a.ownerId)
    const key = handoffGroup(a, active.has(a.id), owner)
    grouped.set(key, [...(grouped.get(key) ?? []), a])
  }
  return (
    <div className="owner-dialog own-exec-tree" aria-label="交办">
      <div className="own-tree-group-head">
        <div className="own-scope-tabs" role="group" aria-label="交办范围">
          <button type="button" aria-pressed={!showAll} onClick={() => setAllFor(null)}>
            本项目
          </button>
          <button
            type="button"
            aria-pressed={showAll}
            data-all-affairs
            title="所有项目的交办，按归属分组"
            onClick={() => {
              setAllFor(workspaceKey)
              recheckHomes()
            }}
          >
            全部
          </button>
        </div>
        <button title="交办一件新事" aria-label="交办一件新事" onClick={() => newAffairFor(null)}>
          ＋
        </button>
        <button
          title="刷新"
          aria-label="刷新交办"
          onClick={() =>
            void Promise.all([loadDirectories(), loadProfiles()]).then(() => setNotice(''))
          }
        >
          ↻
        </button>
      </div>
      {error && (
        <small className="own-side-note" role="alert">
          {error}
        </small>
      )}
      {notice && (
        <small className="own-side-note" role="status">
          {notice}
        </small>
      )}
      {showAll ? (
        <AllAffairs />
      ) : (
        <div className="own-tree-list" role="tree" aria-label="交办">
          {!items.length && (
            <small className="own-side-note">
              这个项目还没有交办。别的项目的事不在这里。
              <button className="own-link" onClick={() => newAffairFor(null)}>
                交办一件
              </button>
            </small>
          )}
          {HANDOFF_GROUPS.map((g) => {
            const list = grouped.get(g.key) ?? []
            if (!list.length) return null
            const open = openGroups[g.key] ?? !g.folded
            return (
              <div key={g.key} role="group" aria-label={g.label} data-handoff-group={g.key}>
                <button
                  className="own-tree-group-head sub own-tree-archive-toggle"
                  aria-expanded={open}
                  onClick={() => setOpenGroups((v) => ({ ...v, [g.key]: !open }))}
                >
                  <span>
                    {open ? '▾' : '▸'} {g.label} · {list.length}
                  </span>
                  {g.hint && <small className="own-handoff-hint">{g.hint}</small>}
                </button>
                {open &&
                  list.map((a) => {
                    const owner = profiles.find((p) => p.id === a.ownerId)
                    const scope = affairScope(a)
                    return (
                      <AffairRow
                        key={a.id}
                        a={a}
                        depth={0}
                        expanded={!!openAffairs[a.id]}
                        toggle={() => toggleAffair(a.id)}
                        currentAffair={currentAffair}
                        currentConversation={currentConversation}
                        notify={setNotice}
                        meta={
                          (owner ? owner.name : '待指派') +
                          ' · ' +
                          (scope.length ? '涉及 ' + scope.join('、') : '未涉及项目')
                        }
                        action={
                          g.key === 'assign' || g.key === 'archived' ? (
                            <Claim a={a} owners={usable} notify={setNotice} />
                          ) : undefined
                        }
                      />
                    )
                  })}
              </div>
            )
          })}
        </div>
      )}
      <div className="own-tree-foot">
        <button onClick={() => openOwnerHome('settings')}>⚙ Bot 设置</button>
      </div>
    </div>
  )
}
