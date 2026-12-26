import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { newProjectAffair, openWorkTaskTab } from '../work-task/work-task-actions'
import { useProjectAffairs } from '../work-task/use-project-affairs'
import { useAffairSelection, type AffairSelection } from './use-affair-selection'
import { AffairClaim } from './affair-claim'
import { useEffect, useState } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { useOwners, loadDirectories, retireMigratedDirectory } from './owner-store'
import { GROUPS } from './owner-status'
import { useAffairPresentations } from './use-affair-presentations'
import type { AffairPresentation } from '@shared/owner/affair-presentation'
import type { Affair } from './affair'
import { OwnerAffairChildren } from './owner-sidebar'
import { affairTitle, openOwnerAffair, openOwnerHome } from './owner-workbench'
import { useOwnerShared } from './owner-view-store'
import { activeOwners, useOwnerProfiles } from './owner-profiles-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeMatches, homeOf } from './affair-home'
import { useProfileLocations } from './home-locations'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import type { OwnerProfile } from '@shared/owner/profile'
import type { Tab } from '../../types'
import './owner.css'

function TransferAffair({ a, notify }: { a: Affair; notify: (m: string) => void }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const directory = a.directory
  if (!directory || workspace.kind !== 'local' || directory.error) return null
  async function move() {
    if (!directory || workspace.kind !== 'local' || busy) return
    const intent = captureWorkbenchIntent(workspace)
    setBusy(true)
    try {
      const result = await window.cclinkStudio.workTask.migrateProjectAffair({
        root: workspace.path,
        id: a.id,
        revision: directory.revision,
      })
      if (!result.success) throw Error(result.error)
      const active = intent.current()
      retireMigratedDirectory(a)
      if (!intent.workspaceCurrent()) return
      notify('已备份旧交办。原资料和交付物保留在原目录。')
      if (active) openWorkTaskTab(result.data.path, result.data.title)
    } catch (e) {
      if (intent.workspaceCurrent()) notify(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="own-side-note">
      {confirm ? (
        <>
          <p>
            备份当前目录并转为项目交办，保留资料、交付物和历史。旧 Bot
            停止接管，执行授权需重新确认。
          </p>
          <button className="own-link" disabled={busy} onClick={() => void move()}>
            {busy ? '迁移中…' : '备份并迁移'}
          </button>
          <button className="own-link" disabled={busy} onClick={() => setConfirm(false)}>
            取消
          </button>
        </>
      ) : (
        <button className="own-link" onClick={() => setConfirm(true)}>
          迁为项目交办
        </button>
      )}
    </div>
  )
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
  presentation,
}: {
  a: Affair
  depth: number
  expanded: boolean
  toggle: () => void
  selection: AffairSelection
  currentAffair: string | null
  notify: (m: string) => void
  action?: React.ReactNode
  presentation: AffairPresentation
}) {
  return (
    <div role="treeitem" aria-expanded={expanded} data-owner-row={a.id}>
      <div {...selection.row(a.id)}>
        {selection.checkbox(a)}
        <div
          className={'own-tree-row' + (currentAffair === a.id ? ' current' : '')}
          style={{ paddingLeft: 20 + depth * 12 }}
          onClick={() => openOwnerAffair(a.id)}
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
          <span className="own-tree-kind" aria-hidden>
            ◈
          </span>
          <span className="own-tree-name">{affairTitle(a)}</span>
          {action}
        </div>
        <small
          className="own-tree-state"
          title={presentation.label}
          style={{ paddingLeft: 30 + depth * 12 }}
        >
          {a.ownerId && <>{presentation.ownerName} · </>}
          {presentation.label}
        </small>
      </div>
      {expanded && (
        <div style={{ paddingLeft: depth * 12 }}>
          <TransferAffair a={a} notify={notify} />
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

/**
 * Bot filters apply only to legacy assignments. Project-native tasks never need a profile.
 */
export function resolveContextBot(
  conversation: string | null,
  tab: Tab['ownerAffair'] | null,
  projectBots: OwnerProfile[],
) {
  return (
    projectBots.find((p) => conversation === 'owner-desk-' + p.id) ??
    projectBots.find((p) => !tab?.affairId && p.id === tab?.ownerId)
  )
}

export function OwnerTreeSection() {
  const presentations = useAffairPresentations()
  // Only the affairs whose home is the project open in the top bar (ADR 0042).
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const projectItems = useOwners((s) => s.items).filter((a) =>
    homeMatches(homeOf(a), workspace, spaces),
  )
  const error = useOwners((s) => s.error)
  const profiles = useOwnerProfiles((s) => s.items)
  const loadProfiles = useOwnerProfiles((s) => s.load)
  const [openAffairs, setOpenAffairs] = useState<Record<string, boolean>>({})
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  const [notice, setNotice] = useState('')
  const generation = useWorkspaceStore((s) => s.generation)
  const [scope, setScope] = useState({ key: '', filter: '' })
  useEffect(() => {
    void loadProfiles()
  }, [loadProfiles])
  const current = useTabStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    return tab?.type === 'owner' ? (tab.ownerAffair ?? null) : null
  })
  const locations = useProfileLocations()
  const projectBots = profiles.filter(
    (p) => locations[p.id] && homeMatches(p.workspaceHome, workspace, spaces, locations[p.id]),
  )
  const conversation = useAgentStore((s) => s.activeConversationId)
  const chatVisible = useUIStore(
    (s) => s.agentContentMode === 'chat' && s.agentPanelMode === 'right',
  )
  const context = current?.affairId
    ? undefined
    : resolveContextBot(chatVisible ? conversation : null, current, projectBots)
  const scopeKey = generation + '/' + (context?.id ?? '')
  const selected = projectItems.find((a) => a.id === current?.affairId)
  const selectedOwner = selected && (presentations[selected.id].ownerId ?? 'unassigned')
  const filter = scope.key === scopeKey ? scope.filter : ''
  useEffect(() => {
    if (selectedOwner && !context)
      setScope((s) =>
        s.key === scopeKey && s.filter && s.filter !== selectedOwner
          ? { key: scopeKey, filter: '' }
          : s,
      )
  }, [current?.affairId, selectedOwner, context, scopeKey])
  const select = (value: string) => {
    setScope({ key: scopeKey, filter: value })
    if (!context && value && value !== selectedOwner) {
      const first = projectItems.find(
        (a) => (presentations[a.id].ownerId ?? 'unassigned') === value,
      )
      if (first) openOwnerAffair(first.id)
    }
  }
  const mine = projectItems.filter((a) => context && presentations[a.id].ownerId === context.id)
  const items = context
    ? filter === 'other'
      ? projectItems.filter((a) => presentations[a.id].ownerId !== context.id)
      : mine
    : projectItems.filter(
        (a) => !filter || (presentations[a.id].ownerId ?? 'unassigned') === filter,
      )
  const {
    items: independent,
    refresh,
    listError,
  } = useProjectAffairs(workspace.kind === 'local' ? workspace.path : null)
  const currentPath = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.filePath)
  const create = newProjectAffair
  const currentAffair = current?.affairId ?? null
  const usable = activeOwners(profiles)
  const renderClaim = (a: Affair) => (
    <AffairClaim a={a} owners={usable} workspace={workspace} spaces={spaces} notify={setNotice} />
  )
  const toggleAffair = (id: string) => setOpenAffairs((v) => ({ ...v, [id]: !v[id] }))
  const grouped = new Map<AffairPresentation['group'], Affair[]>()
  for (const a of [...items].sort((x, y) => y.updated - x.updated)) {
    const key = presentations[a.id].lifecycle
    grouped.set(key, [...(grouped.get(key) ?? []), a])
  }
  const lifecycle = selected && presentations[selected.id].lifecycle
  useEffect(() => {
    if (lifecycle)
      setOpenGroups((groups) => (groups[lifecycle] ? groups : { ...groups, [lifecycle]: true }))
  }, [current?.affairId, lifecycle])
  const visible = GROUPS.flatMap((g) =>
    (openGroups[g.key] ?? g.key !== 'done') ? (grouped.get(g.key) ?? []) : [],
  )
  const selection = useAffairSelection(visible, scopeKey + '/' + filter)
  return (
    <div className="owner-dialog own-exec-tree" aria-label="交办">
      <div className="own-tree-group-head">
        <div className="own-scope-tabs" role="group" aria-label="交办范围">
          {context ? (
            <>
              <button
                aria-pressed={!filter}
                title={context.name + '负责'}
                onClick={() => select('')}
              >
                {context.name}负责 ({mine.length})
              </button>
              <button aria-pressed={filter === 'other'} onClick={() => select('other')}>
                本项目其他 ({projectItems.length - mine.length})
              </button>
            </>
          ) : (
            <>
              <span>本项目交办 ({projectItems.length + independent.length})</span>
              {!!projectItems.length && !!projectBots.length && (
                <select aria-label="按 Bot" value={filter} onChange={(e) => select(e.target.value)}>
                  <option value="">按 Bot</option>
                  {projectBots.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  <option value="unassigned">待指派 / 旧归档</option>
                </select>
              )}
            </>
          )}
        </div>
        <button
          title={workspace.kind === 'remote' ? '远程项目暂不支持运行本地交办' : '交办一件新事'}
          aria-label="交办一件新事"
          disabled={workspace.kind === 'remote'}
          onClick={create}
        >
          ＋
        </button>
        <button
          title="刷新"
          aria-label="刷新交办"
          onClick={() =>
            void Promise.all([refresh(), loadDirectories(), loadProfiles()]).then(() =>
              setNotice(''),
            )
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
      <div className="own-tree-list" role="tree" aria-label="交办">
        {listError && (
          <small role="alert" className="own-side-note">
            {listError}
          </small>
        )}
        {independent.map((item) => (
          <div key={item.path} role="treeitem" data-project-affair={item.id}>
            <button
              className={
                'own-tree-row project-affair-row' + (currentPath === item.path ? ' current' : '')
              }
              disabled={!!item.error}
              title={item.error ?? item.path}
              onClick={() => openWorkTaskTab(item.path, item.title)}
            >
              <span className="own-tree-kind">
                {item.kind === 'longterm' ? '◷' : item.kind === 'work' ? '◎' : '◈'}
              </span>
              <span className="own-tree-name">{item.title}</span>
            </button>
            <small className="own-tree-state" style={{ paddingLeft: 30 }}>
              {item.error ?? item.activity ?? '手动讨论'}
            </small>
          </div>
        ))}
        {!items.length && !independent.length && !listError && (
          <small className="own-side-note">
            {workspace.kind === 'remote' ? (
              '远程项目暂不支持运行本地交办。'
            ) : (
              <>
                {projectItems.length ? '此分类下没有交办。' : '本项目还没有交办。'}
                <button className="own-link" onClick={create}>
                  交办一件
                </button>
              </>
            )}
          </small>
        )}
        {workspace.kind === 'local' && projectBots.length > 0 && (
          <button className="own-link" onClick={() => openOwnerHome('new')}>
            旧版调研
          </button>
        )}
        {GROUPS.map((g) => {
          const list = grouped.get(g.key) ?? []
          if (!list.length) return null
          const open = openGroups[g.key] ?? g.key !== 'done'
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
              </button>
              {open &&
                list.map((a) => {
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
                      presentation={presentations[a.id]}
                      action={!a.ownerId && a.directory ? renderClaim(a) : undefined}
                    />
                  )
                })}
            </div>
          )
        })}
      </div>
    </div>
  )
}
