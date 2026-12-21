import React, { useRef, useEffect, useState } from 'react'
import { FloatingSurface } from '../common/FloatingSurface'
import { IconSearch, IconPlus, IconClose, IconLock, IconPin } from '../common/Icons'
import { ActivityProjectsIcon } from './activity-bar-icons'
import { ActivityButton } from './activity-entry'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  layoutEntries,
  defaultCapabilities,
  moveCapability,
  type Placement,
} from '../../stores/capability-layout'
import { CreateCapability } from './create-capability'
import './capability-grid.css'

function ActivityGrid({
  children,
  className = 'activity-grid',
  label = '项目功能',
}: {
  children: React.ReactNode
  className?: string
  label?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const grid = ref.current
    if (!grid?.classList.contains('project-grid')) return
    // Custom homepages scroll the whole activity bar. Spaces with a calendar or
    // company shortcuts scroll only their grid.
    const viewport = grid.classList.contains('custom-project-grid')
      ? grid.closest<HTMLElement>('.activity-bar')
      : grid
    if (!viewport) return
    // Keep the sole directory reachable even when a user shrinks the grid to one row.
    // Measure the normal grid, not the number of rows occupied by the sticky button.
    const fit = () => {
      if (!viewport.clientHeight || !grid.clientWidth) return
      const style = getComputedStyle(grid)
      const columns = style.gridTemplateColumns.split(' ').length
      const gap = parseFloat(style.rowGap) || 0
      const height = grid.querySelector<HTMLElement>(
        '.activity-bar-icon:not(.activity-all)',
      )?.offsetHeight
      if (!height) return
      const n = grid.children.length
      const overflow = Math.ceil(n / columns) * (height + gap) - gap > viewport.clientHeight
      const compact = overflow && viewport.clientHeight < height + 34 && columns > 1
      grid.classList.toggle('cap-long', overflow && !compact)
      grid.classList.toggle('cap-compact', compact)
      if (compact)
        grid.style.gridTemplateRows = `repeat(${Math.ceil((n - 1) / (columns - 1))}, ${height}px)`
      else grid.style.removeProperty('grid-template-rows')
    }
    // Follow the selected tile on reflow without scrolling the whole sidebar or
    // fighting manual scrolling. An open menu keeps its trigger in view.
    const reveal = () => {
      fit()
      if (viewport.scrollHeight <= viewport.clientHeight || !viewport.clientHeight) return
      const tile = grid.querySelector('[aria-expanded="true"]') ?? grid.querySelector('.active')
      if (!tile) return
      const box = viewport.getBoundingClientRect()
      if (
        tile.classList.contains('activity-all') &&
        (grid.classList.contains('cap-long') || grid.classList.contains('cap-compact'))
      )
        return
      const bottom = box.bottom - (grid.classList.contains('cap-long') ? 34 : 0)
      const item = tile.getBoundingClientRect()
      if (item.top < box.top) viewport.scrollTop += item.top - box.top
      else if (item.bottom > bottom) viewport.scrollTop += item.bottom - bottom
    }
    const resize = new ResizeObserver(reveal)
    resize.observe(grid)
    if (viewport !== grid) resize.observe(viewport)
    const changes = new MutationObserver((records) => {
      // Updating a count or a waiting dot must not undo a user's scroll.
      if (
        records.some(
          ({ target, type }) =>
            target === grid || (type === 'attributes' && target.parentElement === grid),
        )
      )
        reveal()
    })
    changes.observe(grid, {
      childList: true,
      subtree: true,
      attributeFilter: ['class', 'aria-expanded'],
    })
    return () => {
      resize.disconnect()
      changes.disconnect()
    }
  }, [className])
  return (
    <div ref={ref} className={className} role="group" aria-label={label}>
      {children}
    </div>
  )
}

export interface Capability extends Placement {
  label: string
  short?: string
  Icon: React.ComponentType<{ size?: number }>
  active?: boolean
  hint?: string
  reason?: string
  panel?: boolean
  badge?: React.ReactNode
  unfinished?: number
  waiting?: number
  pending?: { path: string; title: string; open: () => void }[]
  open: (fromMenu: boolean) => void
  direct?: React.ReactElement
}
interface Props {
  entries: Capability[]
  className: string
  label?: string
  root?: string
  note?: string
  retry?: () => void
}
function waitBadge(count: number, label: string) {
  if (!count) return null
  const hint = label + '：' + count + ' 件等你确认'
  return (
    <span
      className="project-mode-dot"
      role="status"
      aria-label={hint}
      title={hint}
      data-count={count > 99 ? '99+' : count}
    />
  )
}
export function CapabilityGrid(props: Props) {
  const generation = useWorkspaceStore((s) => s.generation)
  return <Directory key={generation} {...props} generation={generation} />
}
function Directory({
  entries,
  className,
  label,
  root,
  generation,
  note,
  retry,
}: Props & { generation: number }) {
  const layout = useUIStore((s) => s.capabilities)
  const { pinned, others, movable } = layoutEntries(entries, layout)
  const [open, setOpen] = useState(false)
  const [query, search] = useState('')
  const [create, setCreate] = useState<string | null>(null)
  const [dragging, drag] = useState<string | null>(null)
  const [target, over] = useState<string | null>(null)
  const anchor = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const ids = movable.map((e) => e.id)
  const current = others.find((e) => e.active)
  const waiting = others.filter((e) => e.waiting)
  const count = waiting.reduce((sum, e) => sum + (e.waiting ?? 0), 0)
  function close() {
    setOpen(false)
    search('')
    anchor.current?.focus()
  }
  function move(from: string, to: string) {
    if (generation !== useWorkspaceStore.getState().generation) return
    useUIStore.getState().setCapabilityLayout(moveCapability(layout, pinned, from, to))
  }
  function sortable(item: Capability) {
    if (item.locked) return {}
    return {
      draggable: true,
      onDragStart: (e: React.DragEvent) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('application/x-studio-capability', item.id)
        drag(item.id)
      },
      onDragOver: (e: React.DragEvent) => {
        if (dragging && item.id !== dragging) {
          e.preventDefault()
          over(item.id)
        }
      },
      onDrop: (e: React.DragEvent) => {
        if (dragging) {
          e.preventDefault()
          move(dragging, item.id)
        }
        drag(null)
        over(null)
      },
      onDragEnd: () => {
        drag(null)
        over(null)
      },
      'data-drop': target === item.id || undefined,
    }
  }
  function tile(item: Capability, fromMenu = false, fixed = true) {
    const { id, Icon, label, short, locked, active, waiting = 0 } = item
    if (!fromMenu && item.direct) return item.direct
    return (
      <ActivityButton
        key={id}
        data-capability={id}
        Icon={Icon}
        label={fromMenu ? label : (short ?? label)}
        aria-label={label}
        active={active}
        aria-pressed={!!active}
        aria-current={active && !item.panel ? 'page' : undefined}
        disabled={!!item.reason}
        title={item.reason || item.hint || label}
        contextTarget={
          locked
            ? item.panel
              ? { kind: 'activity', activityId: id }
              : undefined
            : {
                kind: 'activity',
                activityId: id,
                capability: { pinned: fixed, generation, panel: !!item.panel },
              }
        }
        onClick={() => {
          if (generation !== useWorkspaceStore.getState().generation) return
          if (fromMenu) close()
          item.open(fromMenu)
        }}
        {...(!fromMenu ? sortable(item) : {})}
      >
        {item.badge}
        {fromMenu && item.unfinished ? <small>{item.unfinished} 未完成</small> : null}
        {waitBadge(waiting, label)}
      </ActivityButton>
    )
  }
  function group(list: Capability[], fixed: boolean) {
    const q = query.trim().toLowerCase()
    const found = list.filter(
      (e) => !q || [e.label, e.short].some((n) => n?.toLowerCase().includes(q)),
    )
    if (!found.length) return null
    return (
      <section>
        <div className="cap-section">
          <b>
            {fixed ? '已固定常用' : '未固定'} ({found.length})
          </b>
          <span>{fixed ? '拖动或用方向键排序' : '点名称临时打开'}</span>
        </div>
        {found.map((item) => {
          const { id, locked, Icon, label } = item
          const i = ids.indexOf(id)
          const sort = fixed && !locked && !q
          const step = (amount: number) => {
            if (ids[i + amount]) move(id, ids[i + amount])
          }
          return (
            <div
              key={id}
              className="cap-row"
              data-active={item.active}
              {...(sort ? sortable(item) : {})}
              onKeyDown={(e) => {
                if (
                  sort &&
                  (e.altKey || (e.target as HTMLElement).classList.contains('cap-grip')) &&
                  ['ArrowUp', 'ArrowDown'].includes(e.key)
                ) {
                  e.preventDefault()
                  e.stopPropagation()
                  step(e.key === 'ArrowUp' ? -1 : 1)
                }
              }}
            >
              {locked ? (
                <IconLock size={12} />
              ) : sort ? (
                <button
                  className="cap-grip"
                  aria-label={'调整' + label + '顺序'}
                  title="拖动或按上下键排序"
                >
                  ⠿
                </button>
              ) : (
                <span className="cap-gap" />
              )}
              {locked ? (
                <button
                  className="cap-locked"
                  disabled={!!item.reason}
                  title={item.reason || item.hint || label}
                  onClick={() => {
                    const grid = anchor.current?.parentElement
                    close()
                    const direct = grid?.querySelector<HTMLButtonElement>(
                      `[data-capability="${id}"]`,
                    )
                    if (!direct) return
                    direct.focus()
                    if (id !== 'bots' && id !== 'handoffs') direct.click()
                  }}
                >
                  <Icon size={16} />
                  {label}
                  <small>
                    {item.reason || (id === 'bots' || id === 'handoffs' ? '顶部直达' : '常驻')}
                  </small>
                </button>
              ) : (
                tile(item, true, fixed)
              )}
              {!locked && item.reason && <small title={item.reason}>{item.reason}</small>}
              {sort && (
                <>
                  <button
                    aria-label={'上移' + label}
                    title="上移"
                    disabled={!i}
                    onClick={() => step(-1)}
                  >
                    ⌃
                  </button>
                  <button
                    aria-label={'下移' + label}
                    title="下移"
                    disabled={i === ids.length - 1}
                    onClick={() => step(1)}
                  >
                    ⌄
                  </button>
                </>
              )}
              {!locked && (
                <button
                  className="cap-pin"
                  aria-label={(fixed ? '移出常用：' : '固定到常用：') + label}
                  aria-pressed={fixed}
                  title={fixed ? '移出常用区' : '固定到常用区'}
                  disabled={!fixed && !!item.reason}
                  onClick={() => {
                    if (generation !== useWorkspaceStore.getState().generation) return
                    useUIStore.getState().pinCapability(id, !fixed)
                    input.current?.focus()
                  }}
                >
                  <IconPin size={14} />
                </button>
              )}
            </div>
          )
        })}
      </section>
    )
  }
  const common = open && group(pinned, true),
    more = open && group(others, false)
  const launch = (name: string) => {
    close()
    setCreate(name)
  }
  return (
    <>
      <ActivityGrid className={className} label={label}>
        {pinned.map((e) => tile(e))}
        <button
          type="button"
          aria-label="全部"
          ref={anchor}
          title={current ? '全部 · ' + current.label : '全部能力与管理'}
          aria-pressed={!!current}
          aria-expanded={open}
          aria-haspopup="dialog"
          className={'activity-bar-icon activity-all' + (current ? ' active' : '')}
          onClick={() => (open ? close() : setOpen(true))}
          onKeyDown={(e) => {
            if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
              e.preventDefault()
              setOpen(true)
            }
          }}
        >
          <ActivityProjectsIcon size={18} />
          <span className="activity-bar-label">全部</span>
          {waitBadge(count, '隐藏的能力')}
          {retry && (
            <span
              className="cap-error"
              role="status"
              aria-label="工作状态读取失败"
              title="工作状态读取失败"
            />
          )}
        </button>
      </ActivityGrid>
      <FloatingSurface
        anchorRef={anchor}
        alignToParent
        placement="bottom-start"
        viewportPadding={6}
        open={open}
        onRequestClose={close}
        initialFocusRef={input}
        role="dialog"
        className="activity-popup cap-popup"
        style={{ zIndex: 9990 }}
      >
        <div
          className="cap-directory"
          ref={menu}
          role="group"
          aria-label="全部能力"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            const buttons = Array.from(
              menu.current!.querySelectorAll<HTMLButtonElement>(
                '.cap-row :is(.activity-bar-icon,.cap-locked):not(:disabled)',
              ),
            )
            if (e.target === input.current && e.key === 'Enter') {
              e.preventDefault()
              buttons[0]?.click()
              return
            }
            if (e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key) || !buttons.length) return
            e.preventDefault()
            const i = buttons.indexOf(e.target as HTMLButtonElement)
            buttons[
              i < 0
                ? e.key === 'ArrowDown'
                  ? 0
                  : buttons.length - 1
                : (i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
            ].focus()
          }}
        >
          <header>
            <label>
              <IconSearch size={14} />
              <input
                ref={input}
                aria-label="查找能力"
                placeholder="查找能力，回车打开…"
                value={query}
                onChange={(e) => {
                  search(e.target.value)
                  menu.current?.querySelector('.cap-list')?.scrollTo?.(0, 0)
                }}
              />
              {query && (
                <button
                  aria-label="清空搜索"
                  onClick={() => {
                    search('')
                    input.current?.focus()
                  }}
                >
                  <IconClose size={12} />
                </button>
              )}
            </label>
            <button
              className="cap-new"
              disabled={!root}
              title={root ? '从模板创建能力' : '此工作空间不支持创建能力'}
              onClick={() => launch('')}
            >
              <IconPlus size={14} />
              新建能力
            </button>
          </header>
          {retry && (
            <div className="cap-alerts">
              工作状态读取失败<button onClick={retry}>重试</button>
            </div>
          )}
          {!query && waiting.length > 0 && (
            <div className="cap-alerts">
              等你确认
              {waiting.flatMap((e) =>
                e.pending?.map((job) => (
                  <button
                    key={job.path}
                    title={job.title}
                    onClick={() => {
                      close()
                      job.open()
                    }}
                  >
                    {e.label} · {job.title}
                  </button>
                )),
              )}
            </div>
          )}
          {!query && current && !current.waiting && (
            <div className="cap-current">当前未固定 · {current.label}</div>
          )}
          <div className="cap-list">
            {note && <p className="remote-tools-note">{note}</p>}
            {common}
            {more}
            {!common && !more && (
              <div className="cap-empty">
                没有匹配的能力
                {root && (
                  <button className="cap-new" onClick={() => launch(query.trim().slice(0, 20))}>
                    新建「{query.trim().slice(0, 20)}」
                  </button>
                )}
              </div>
            )}
          </div>
          <footer>
            <span>布局仅作用于当前工作空间</span>
            <button
              onClick={() => {
                useUIStore.getState().setCapabilityLayout(defaultCapabilities())
                search('')
                input.current?.focus()
              }}
            >
              恢复默认
            </button>
          </footer>
        </div>
      </FloatingSurface>
      {create !== null && root && (
        <CreateCapability
          root={root}
          initial={create}
          names={entries.flatMap((e) => [e.label, e.short ?? e.label])}
          close={() => setCreate(null)}
        />
      )}
    </>
  )
}
