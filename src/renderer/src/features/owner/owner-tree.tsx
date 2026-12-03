import { useState, useSyncExternalStore } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { IconPlus, IconRefresh } from '../../components/common/Icons'
import { useOwners, loadDirectories } from './owner-store'
import { activeWork, subscribeWork } from './research-work'
import { groupOf, waitsForMe } from './owner-status'
import { next, type Affair } from './affair'
import { OwnerAffairChildren } from './owner-sidebar'
import { affairTitle, openOwnerAffair, openOwnerHome } from './owner-workbench'
import { useOwnerShared } from './owner-view-store'
import './owner.css'

type Filter = 'open' | 'wait' | 'all'
const FILTERS: Array<[Filter, string]> = [
  ['open', '进行中'],
  ['wait', '等你'],
  ['all', '全部'],
]
const FILTER_KEY = 'cclink-studio.owner.filter'

function readFilter(): Filter {
  try {
    const saved = localStorage.getItem(FILTER_KEY)
    return saved === 'wait' || saved === 'all' ? saved : 'open'
  } catch {
    return 'open'
  }
}

/** Status dot tone from the affair's group, like the 短工作 tree. */
function tone(a: Affair, active: boolean): string {
  if (waitsForMe(a, active)) return 'wait'
  const group = groupOf(a, active)
  return group === 'done' ? 'done' : a.confirmed ? 'run' : 'draft'
}

/**
 * Owner's panel in Studio's sidebar (design: docs/design/owner-in-workbench-2026-12-01): every
 * affair as a row; a click opens the affair's Tab and its conversation in the Agent panel;
 * expanding shows the affair's agreement, read-only directories and saved documents.
 */
export function OwnerTreeSidebar() {
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const items = useOwners((s) => s.items)
  const error = useOwners((s) => s.error)
  const loaded = useOwners((s) => s.loaded)
  const [filter, setFilterState] = useState<Filter>(readFilter)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [notice, setNotice] = useState('')
  const currentAffair = useTabStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    return tab?.type === 'owner' ? (tab.ownerAffair?.affairId ?? null) : null
  })
  const setFilter = (value: Filter) => {
    setFilterState(value)
    try {
      localStorage.setItem(FILTER_KEY, value)
    } catch {
      /* the filter is a convenience */
    }
  }
  const shown = items
    .filter((a) => {
      const running = active.has(a.id)
      if (filter === 'all') return true
      if (filter === 'wait') return waitsForMe(a, running)
      return groupOf(a, running) !== 'done'
    })
    .sort((x, y) => y.updated - x.updated)
  const waiting = items.filter((a) => waitsForMe(a, active.has(a.id))).length
  const open = (id: string) => {
    openOwnerAffair(id)
    // Only the affair you are in stays expanded, so the tree stays a list of affairs.
    setExpanded({ [id]: true })
  }
  return (
    <div className="owner-dialog owner-host-side" aria-label="Owner 事务侧栏">
      <div className="own-tree-head">
        <b>Owner 事务</b>
        <button title="交办新事务" aria-label="交办新事务" onClick={() => openOwnerHome('new')}>
          <IconPlus size={14} />
        </button>
        <button
          title="刷新"
          aria-label="刷新事务"
          onClick={() => void loadDirectories().then(() => setNotice(''))}
        >
          <IconRefresh size={14} />
        </button>
        <button title="全部折叠" aria-label="全部折叠" onClick={() => setExpanded({})}>
          ⊟
        </button>
        <button title="我的事务" aria-label="我的事务列表" onClick={() => openOwnerHome('list')}>
          ☰
        </button>
      </div>
      <div className="own-tree-filters" role="group" aria-label="筛选事务">
        {FILTERS.map(([key, label]) => (
          <button
            key={key}
            aria-pressed={filter === key}
            className={filter === key ? 'active' : ''}
            onClick={() => setFilter(key)}
          >
            {label}
            {key === 'wait' && waiting ? ' ' + waiting : ''}
          </button>
        ))}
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
      <div className="own-tree-list" role="tree" aria-label="Owner 事务">
        {!loaded && !items.length ? (
          <small className="own-side-note">读取中…</small>
        ) : !shown.length ? (
          <small className="own-side-note">
            {filter === 'all' ? '还没有事务。' : '这一组现在没有事务。'}
            <button className="own-link" onClick={() => openOwnerHome('new')}>
              交办新事务
            </button>
          </small>
        ) : (
          shown.map((a) => {
            const running = active.has(a.id)
            const isOpen = !!expanded[a.id]
            const [state] = next(a, running)
            return (
              <div key={a.id} role="treeitem" aria-expanded={isOpen} data-owner-row={a.id}>
                <div
                  className={'own-tree-row' + (currentAffair === a.id ? ' current' : '')}
                  onClick={() => open(a.id)}
                  title={a.title}
                >
                  <button
                    className="own-tree-twisty"
                    aria-label={isOpen ? '折叠' : '展开'}
                    onClick={(e) => {
                      e.stopPropagation()
                      setExpanded((v) => ({ ...v, [a.id]: !v[a.id] }))
                    }}
                  >
                    {isOpen ? '▾' : '▸'}
                  </button>
                  <span className={'own-tree-dot ' + tone(a, running)} aria-hidden />
                  <span className="own-tree-name">{affairTitle(a)}</span>
                </div>
                <small className={'own-tree-state ' + tone(a, running)}>{state}</small>
                {isOpen && (
                  <OwnerAffairChildren
                    a={a}
                    notify={(m) => {
                      setNotice(m)
                      useOwnerShared.getState().setNotice(a.id, m)
                    }}
                    focus={() => {
                      if (currentAffair !== a.id) openOwnerAffair(a.id)
                    }}
                  />
                )}
              </div>
            )
          })
        )}
      </div>
      <div className="own-tree-foot">
        <button onClick={() => openOwnerHome('settings')}>⚙ Owner 设置</button>
      </div>
    </div>
  )
}
