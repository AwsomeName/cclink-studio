import { useToastStore } from '../../components/common/Toast'
import { useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useUIStore, useWorkspaceStore, useBrowserStore, useTabStore } from '../../stores'
import { useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { useEditorGroupsStore } from '../editor-groups/editor-groups-store'
import { WorkbenchTabIcon } from '../../components/workbench/TabBar'
import { useWebAccountLabels } from '../tab-identity/TabIdentityIcon'
import {
  isDesktopSessionLive,
  useDesktopSessionStore,
} from '../remote-desktop/desktop-session-store'
import {
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconSearch,
} from '../../components/common/Icons'
import { closeTabWithDraftPolicy } from '../../utils/close-tab'
import { isContextMenuKeyboardEvent } from '../context-actions/context-menu-trigger'
import { showTabMenu } from './show-tab-menu'
import { pageList } from './page-list'
import { CreateMenu } from './create-menu'
import './open-pages.css'

type Page = ReturnType<typeof pageList>['rows'][number]
async function activate(page: Page) {
  if (page.detached) {
    try {
      const result = await window.cclinkStudio.workbenchWindow.focusTabWindow({
        tabId: page.tab.id,
        workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
      })
      if (!result.success) throw new Error(result.error.message)
    } catch (error) {
      useToastStore
        .getState()
        .show(
          '无法聚焦独立窗口：' + (error instanceof Error ? error.message : String(error)),
          'error',
        )
    }
    return
  }
  const ui = useUIStore.getState()
  if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
  useTabStore.getState().activateTab(page.tab.id)
}
function PageRow({
  page,
  current,
  secondary,
  compact,
  labels,
}: {
  page: Page
  current: boolean
  secondary: boolean
  compact: boolean
  labels: Record<string, string>
}) {
  const { tab, title, location, hint, detached } = page
  const live = useDesktopSessionStore(
    (s) => tab.type === 'remote-desktop' && isDesktopSessionLive(s.sessions[tab.id]),
  )
  const tooltip = [title + (tab.pinned ? '（已固定）' : ''), location, detached ? '独立窗口' : '']
    .filter(Boolean)
    .join('\n')
  return (
    <div
      className={
        'open-page-row' +
        (compact ? ' compact' : '') +
        (current ? ' current' : secondary ? ' secondary' : '')
      }
    >
      <button
        type="button"
        data-open-page={tab.id}
        aria-label={
          [title, hint].filter(Boolean).join(' ') +
          (tab.pinned ? '（已固定）' : '') +
          (tab.dirty ? '（未保存）' : '') +
          (detached ? '（独立窗口）' : '')
        }
        aria-current={current ? 'page' : undefined}
        title={tooltip}
        onClick={() => activate(page)}
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault()
        }}
        onAuxClick={(e) => {
          if (e.button === 1) {
            e.preventDefault()
            void closeTabWithDraftPolicy(tab.id)
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          void showTabMenu(tab.id, e.clientX, e.clientY, e.currentTarget)
        }}
        onKeyDown={(e) => {
          if (isContextMenuKeyboardEvent(e)) {
            e.preventDefault()
            const r = e.currentTarget.getBoundingClientRect()
            void showTabMenu(tab.id, r.left, r.bottom, e.currentTarget)
          }
        }}
      >
        <WorkbenchTabIcon tab={tab} live={live} accountLabels={labels} />
        {!compact && (
          <>
            <span className="open-page-title">{title}</span>
            {hint && <small>{hint}</small>}
            {detached && <small>独立窗口</small>}
          </>
        )}
        {tab.dirty && <span className="tab-dirty-dot" aria-hidden="true" />}
      </button>
      {!compact && (
        <button
          type="button"
          className="open-page-close"
          aria-label={'关闭 ' + title}
          onClick={() => void closeTabWithDraftPolicy(tab.id)}
        >
          <IconClose size={12} />
        </button>
      )}
    </div>
  )
}

export function OpenPages({ hasPanel }: { hasPanel: boolean }) {
  const key = useWorkspaceStore((s) => workspaceRefKey(s.activeWorkspaceRef))
  const expanded = useUIStore((s) => s.openPagesExpanded)
  const tabs = useTabStore((s) => s.tabs)
  const active = useTabStore((s) => s.activeTabId)
  const layout = useEditorGroupsStore((s) => s.layouts[key ?? 'global'])
  const placements = useWorkbenchWindowStore((s) => s.placements)
  const fields = useBrowserStore(
    useShallow((s) => tabs.flatMap((t) => [s.tabs[t.id]?.title, s.tabs[t.id]?.url])),
  )
  const labels = useWebAccountLabels(tabs)
  const [search, setSearch] = useState(false)
  const [query, setQuery] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const { groups, rows, count } = pageList(tabs, active, layout, placements, fields, query)
  useLayoutEffect(() => {
    if (search && expanded) input.current?.focus()
  }, [search, expanded])
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const reveal = () =>
      el.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(el)
    return () => observer.disconnect()
  }, [active, expanded, search, groups.split])
  const stopSearch = () => {
    setQuery('')
    setSearch(false)
    trigger.current?.focus()
  }
  const row = (p: Page, compact = false) => (
    <PageRow
      key={p.tab.id}
      page={p}
      labels={labels}
      compact={compact}
      current={active === p.tab.id}
      secondary={
        groups.split &&
        groups[groups.focused === 'left' ? 'right' : 'left'].current?.id === p.tab.id
      }
    />
  )
  return (
    <section className={'open-pages' + (hasPanel ? ' with-panel' : '')} aria-label="打开的页面">
      <header>
        <button
          className="open-pages-heading"
          aria-expanded={expanded}
          onClick={() => useUIStore.getState().setOpenPagesExpanded(!expanded)}
        >
          {expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}打开的页面{' '}
          <small>{count}</small>
        </button>
        <button
          ref={trigger}
          aria-label="查找打开的页面"
          title="查找打开的页面"
          aria-expanded={search && expanded}
          onClick={() => {
            if (search && expanded) stopSearch()
            else {
              useUIStore.getState().setOpenPagesExpanded(true)
              setSearch(true)
            }
          }}
        >
          <IconSearch size={13} />
        </button>
        <CreateMenu workspaceKey={key} />
      </header>
      {expanded && (
        <>
          {search && (
            <input
              ref={input}
              aria-label="查找页面"
              placeholder="标题、网址或路径"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  stopSearch()
                }
                if (e.key === 'Enter' && !e.nativeEvent.isComposing)
                  list.current?.querySelector<HTMLButtonElement>('[data-open-page]')?.click()
              }}
            />
          )}
          <div
            role="group"
            aria-label="打开的页面"
            className="open-pages-list"
            ref={list}
            onKeyDown={(e) => {
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
              const buttons = Array.from(
                e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-open-page]'),
              )
              const index = buttons.indexOf(e.target as HTMLButtonElement)
              if (index < 0) return
              e.preventDefault()
              buttons[
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? buttons.length - 1
                    : (index + (e.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
              ]?.focus()
            }}
          >
            {!search && rows.some((p) => p.tab.pinned) && (
              <div className="open-pages-pins">
                {rows.filter((p) => p.tab.pinned).map((p) => row(p, true))}
              </div>
            )}
            {(groups.split ? (['left', 'right'] as const) : (['left'] as const)).map((side) => (
              <div key={side}>
                {groups.split && (
                  <div className="open-pages-side">
                    {side === 'left' ? '左侧' : '右侧'}{' '}
                    {groups.focused === side && <small>当前</small>}
                  </div>
                )}
                {rows
                  .filter((p) => p.side === side && (search || !p.tab.pinned))
                  .map((p) => row(p))}
              </div>
            ))}
            {!rows.length && (
              <div className="open-pages-empty">
                {search && query.trim() ? '没有匹配的页面' : '没有打开的页面，点 + 新建'}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  )
}
