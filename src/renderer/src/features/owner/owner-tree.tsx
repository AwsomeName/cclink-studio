import { useAffairSelection, type AffairSelection } from './use-affair-selection'
import { AffairClaim } from './affair-claim'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { useOwners, loadDirectories } from './owner-store'
import { activeWork, queuedWork, subscribeWork } from './research-work'
import { OWNER_MAX_ACTIVE } from '@shared/owner/research-work-core'
import { groupOf, legacyState, waitsForMe } from './owner-status'
import { next, type Affair } from './affair'
import { OwnerAffairChildren } from './owner-sidebar'
import {
  affairTitle,
  newAffairFor,
  showAllAffairs,
  openOwnerAffair,
  openOwnerHome,
} from './owner-workbench'
import { useOwnerShared, useOwnerView } from './owner-view-store'
import { activeOwners, useOwnerProfiles } from './owner-profiles-store'
import type { OwnerProfile } from '@shared/owner/profile'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeMatches, homeOf } from './affair-home'
import { useHomeLocations } from './home-locations'
import { AllAffairs } from './owner-all-affairs'
import './owner.css'

/** Status dot tone from the affair's group, like the 短工作 tree. */
function tone(a: Affair, active: boolean): string {
  if (waitsForMe(a, active)) return 'wait'
  const group = groupOf(a, active)
  return group === 'done' ? 'done' : a.confirmed ? 'run' : 'draft'
}

function AffairRow({
  a,
  depth,
  expanded,
  toggle,
  selection,
  currentAffair,
  notify,
  action,
  meta,
}: {
  a: Affair
  depth: number
  expanded: boolean
  toggle: () => void
  selection: AffairSelection
  currentAffair: string | null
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
      <div {...selection.row(a.id)}>
        {selection.checkbox(a)}
        <div
          className={'own-tree-row' + (currentAffair === a.id ? ' current' : '')}
          style={{ paddingLeft: 20 + depth * 12 }}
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
      </div>
      {expanded && (
        <div style={{ paddingLeft: depth * 12 }}>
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
 * and its agreed scope. Expanding a row shows its documents.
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
  const [openAffairs, setOpenAffairs] = useState<Record<string, boolean>>({})
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  const [notice, setNotice] = useState('')
  // 本项目 | 全部: a passing view. Another project opens on 本项目 again.
  const generation = useWorkspaceStore((s) => s.generation)
  const showAll = useOwnerView((s) => s.allAffairsGeneration === generation)
  useEffect(() => {
    void loadProfiles()
  }, [loadProfiles])
  const current = useTabStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    return tab?.type === 'owner' ? (tab.ownerAffair ?? null) : null
  })
  const currentAffair = current?.affairId ?? null
  const usable = activeOwners(profiles)
  const renderClaim = (a: Affair) => (
    <AffairClaim
      a={a}
      owners={usable}
      workspace={workspace}
      spaces={spaces}
      at={at[a.id]}
      notify={setNotice}
    />
  )
  const toggleAffair = (id: string) => setOpenAffairs((v) => ({ ...v, [id]: !v[id] }))
  const grouped = new Map<HandoffGroup, Affair[]>()
  for (const a of [...items].sort((x, y) => y.updated - x.updated)) {
    const owner = profiles.find((p) => p.id === a.ownerId)
    const key = handoffGroup(a, active.has(a.id), owner)
    grouped.set(key, [...(grouped.get(key) ?? []), a])
  }
  const visible = showAll
    ? []
    : HANDOFF_GROUPS.flatMap((g) =>
        (openGroups[g.key] ?? !g.folded) ? (grouped.get(g.key) ?? []) : [],
      )
  const selection = useAffairSelection(visible, showAll ? 'all' : 'project')
  return (
    <div className="owner-dialog own-exec-tree" aria-label="交办">
      <div className="own-tree-group-head">
        <div className="own-scope-tabs" role="group" aria-label="交办范围">
          <button
            type="button"
            aria-pressed={!showAll}
            onClick={() => useOwnerView.getState().setAllAffairsGeneration(null)}
          >
            本项目
          </button>
          <button
            type="button"
            aria-pressed={showAll}
            data-all-affairs
            title="所有项目的交办，按归属分组"
            onClick={showAllAffairs}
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
        <AllAffairs renderClaim={renderClaim} />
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
                        selection={selection}
                        depth={0}
                        expanded={!!openAffairs[a.id]}
                        toggle={() => toggleAffair(a.id)}
                        currentAffair={currentAffair}
                        notify={setNotice}
                        meta={
                          (owner ? owner.name : '待指派') +
                          ' · ' +
                          (scope.length ? '涉及 ' + scope.join('、') : '未涉及项目')
                        }
                        action={
                          g.key === 'assign' || g.key === 'archived' ? renderClaim(a) : undefined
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
