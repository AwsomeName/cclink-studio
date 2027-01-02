import React, { useRef, useId, useState } from 'react'
import { FloatingSurface } from '../common/FloatingSurface'
import {
  IconCheck,
  IconSearch,
  IconPlus,
  IconClose,
  IconLock,
  IconPin,
  IconChevronDown,
  IconChevronRight,
} from '../common/Icons'
import { ActivityHomeIcon, ActivityProjectsIcon } from './activity-bar-icons'
import { ActivityButton } from './activity-entry'
import { useCommandStore } from '../../stores/command-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  diaryScheduleLayout,
  hasDiarySchedule,
  layoutEntries,
  defaultCapabilities,
  moveCapability,
  type Placement,
} from '../../stores/capability-layout'
import {
  refreshCapabilityList,
  useCanCreateCapability,
  useCapabilities,
} from '../../features/custom-capability/custom-capability-store'
import { CapabilityMore } from '../../features/custom-capability/CapabilityHome'
import { CreateCapability } from './create-capability'
import './capability-grid.css'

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
  open: () => void
}
interface Props {
  entries: Capability[]
  openDefault: () => void
  defaultHint: string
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
  openDefault,
  defaultHint,
  root,
  generation,
  note,
  retry,
}: Props & { generation: number }) {
  const saved = useUIStore((s) => s.capabilities)
  const layout = hasDiarySchedule(entries) ? diaryScheduleLayout(saved) : saved
  const home: Capability = {
    id: 'default',
    label: '默认能力',
    hint: defaultHint,
    Icon: ActivityHomeIcon,
    locked: true,
    open: openDefault,
  }
  const { pinned, others, movable } = layoutEntries([home, ...entries], layout)
  const [layer, setLayer] = useState<'select' | 'all' | null>(null)
  const open = layer === 'all'
  const selecting = layer === 'select'
  const listId = useId()
  const selector = useRef<HTMLButtonElement>(null)
  const initial = useRef<HTMLButtonElement>(null)
  const [query, search] = useState('')
  const [create, setCreate] = useState<string | null>(null)
  const [dragging, drag] = useState<string | null>(null)
  const [target, over] = useState<string | null>(null)
  const anchor = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const ids = movable.map((e) => e.id)
  const shown = entries.find((item) => item.active) ?? home
  const current = others.includes(shown) ? shown : undefined
  const waiting = entries.filter((item) => !item.reason && item.pending?.length)
  const count = (items: Capability[]) =>
    items.reduce((sum, item) => sum + (item.reason ? 0 : (item.waiting ?? 0)), 0)
  const close = React.useCallback(
    (focusTarget: HTMLButtonElement | null = (selecting ? selector : anchor).current) => {
      setLayer(null)
      search('')
      drag(null)
      over(null)
      focusTarget?.focus({ preventScroll: true })
    },
    [selecting],
  )
  function activate(item: Capability, focusTarget?: HTMLButtonElement) {
    if (generation !== useWorkspaceStore.getState().generation) return
    if (layer) close(focusTarget)
    item.open()
  }
  React.useEffect(() => {
    if (!layer) return
    // Only successful commands update recents, including opening the same activity twice.
    return useCommandStore.subscribe((state, previous) => {
      if (
        state.recentCommandIds !== previous.recentCommandIds &&
        [
          'activity.open',
          'activity.capabilityHome',
          'activity.removeCapability',
          'activity.renameCapability',
          'activity.restoreCapability',
        ].includes(state.recentCommandIds[0])
      )
        close()
    })
  }, [layer, close])
  function trigger(name: 'select' | 'all') {
    const show = () => {
      search('')
      setLayer(name)
    }
    return {
      'aria-expanded': layer === name,
      onClick: () => (layer === name ? close() : show()),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault()
          show()
        }
      },
    }
  }
  function navigate(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.altKey) return
    const enter = e.target === input.current && e.key === 'Enter'
    if (!enter && !['ArrowUp', 'ArrowDown'].includes(e.key)) return
    const buttons = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-capability]:not(:disabled)'),
    )
    if (!buttons.length) return
    e.preventDefault()
    if (enter) return buttons[0].click()
    const index = buttons.indexOf(e.target as HTMLButtonElement)
    const next = e.key === 'ArrowDown' ? index + 1 : (index < 0 ? 0 : index) - 1
    buttons[(next + buttons.length) % buttons.length].focus()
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
  function tile(item: Capability, fixed: boolean) {
    const { id, Icon, label, locked, waiting = 0 } = item
    const active = shown === item
    return (
      <ActivityButton
        key={id}
        data-capability={id}
        data-pinned={fixed}
        Icon={Icon}
        label={label}
        ref={selecting && item === (shown.reason ? home : shown) ? initial : undefined}
        className={locked ? 'cap-locked' : ''}
        role={selecting ? 'option' : undefined}
        aria-selected={selecting ? active : undefined}
        aria-label={label}
        active={active}
        aria-pressed={selecting ? undefined : active}
        aria-current={!selecting && active && !item.panel ? 'page' : undefined}
        disabled={!!item.reason}
        title={item.reason || item.hint || label}
        contextTarget={
          item.reason
            ? !locked && fixed
              ? {
                  kind: 'activity',
                  activityId: id,
                  capability: { pinned: true, generation, panel: false },
                }
              : undefined
            : locked
              ? item.panel
                ? { kind: 'activity', activityId: id }
                : undefined
              : {
                  kind: 'activity',
                  activityId: id,
                  capability: { pinned: fixed, generation, panel: !!item.panel },
                }
        }
        onClick={() => activate(item)}
      >
        {item.badge}
        {selecting && item === home && <small className="cap-description">{defaultHint}</small>}
        {item.reason ? (
          <small>{item.reason}</small>
        ) : (
          <>
            {!selecting && locked && <small>常驻</small>}
            {!selecting && item.unfinished ? <small>{item.unfinished} 未完成</small> : null}
            {!item.badge && waitBadge(waiting, label)}
            {selecting && active && <IconCheck size={14} />}
          </>
        )}
      </ActivityButton>
    )
  }
  function group(list: Capability[], fixed: boolean) {
    const q = query.trim().toLowerCase()
    const found = list.filter(
      (e) => !q || [e.label, e.short, e.hint].some((n) => n?.toLowerCase().includes(q)),
    )
    if (!found.length) return null
    return (
      <section>
        <div className="cap-section">
          <b>
            {fixed ? '常驻列表清单' : '未加入常驻'} ({found.length})
          </b>
          <span>{fixed ? '拖动或用方向键排序' : '点名称临时打开'}</span>
        </div>
        {found.map((item) => {
          const { id, locked, label } = item
          const i = ids.indexOf(id)
          const sort = fixed && !locked && !q
          const step = (amount: number) => {
            if (ids[i + amount]) move(id, ids[i + amount])
          }
          return (
            <div
              key={id}
              className="cap-row"
              data-active={item === shown}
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
                <span className="cap-lock" aria-hidden="true">
                  <IconLock size={12} />
                </span>
              ) : sort ? (
                <button
                  type="button"
                  className="cap-grip"
                  aria-label={'调整' + label + '顺序'}
                  title="拖动或按上下键排序"
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 12 12"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <circle cx="4" cy="2.5" r="1" />
                    <circle cx="8" cy="2.5" r="1" />
                    <circle cx="4" cy="6" r="1" />
                    <circle cx="8" cy="6" r="1" />
                    <circle cx="4" cy="9.5" r="1" />
                    <circle cx="8" cy="9.5" r="1" />
                  </svg>
                </button>
              ) : (
                <span className="cap-gap" aria-hidden="true" />
              )}
              {tile(item, fixed)}
              {id.startsWith('custom-html:') && (
                <>
                  {id === 'custom-html:' + homeId && <small>首页</small>}
                  <CapabilityMore
                    surface="directory"
                    pinned={fixed}
                    id={id.slice('custom-html:'.length)}
                  />
                </>
              )}
              {sort && (
                <>
                  <button
                    type="button"
                    className="cap-move cap-move-up"
                    aria-label={'上移' + label}
                    title="上移"
                    disabled={!i}
                    onClick={() => step(-1)}
                  >
                    <IconChevronDown size={12} />
                  </button>
                  <button
                    type="button"
                    className="cap-move cap-move-down"
                    aria-label={'下移' + label}
                    title="下移"
                    disabled={i === ids.length - 1}
                    onClick={() => step(1)}
                  >
                    <IconChevronDown size={12} />
                  </button>
                </>
              )}
              {!locked && (
                <button
                  type="button"
                  className="cap-pin"
                  aria-label={(fixed ? '移出常用：' : '固定到常用：') + label}
                  aria-pressed={fixed}
                  title={fixed ? '移出常驻列表' : '加入常驻列表'}
                  disabled={!fixed && !!item.reason}
                  onClick={() => {
                    if (generation !== useWorkspaceStore.getState().generation) return
                    useUIStore.getState().pinCapability(id, !fixed)
                    input.current?.focus()
                  }}
                >
                  <IconPin size={13} />
                </button>
              )}
            </div>
          )
        })}
      </section>
    )
  }
  const homeId = useCapabilities((s) => s.homeId)
  const common = open && group(pinned, true),
    more = open && group(others, false)
  const warning = useCapabilities((s) => s.warning)
  const remote = useWorkspaceStore((s) => s.activeWorkspaceRef.kind === 'remote')
  const canCreate = useCanCreateCapability()
  const activeRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const project =
    activeRef.kind === 'remote'
      ? canCreate
        ? activeRef
        : undefined
      : root
        ? { kind: 'local' as const, path: root }
        : undefined
  const launch = (name: string) => {
    close()
    setCreate(name)
  }
  return (
    <>
      <div className="activity-nav">
        <button
          type="button"
          className="activity-bar-icon activity-home"
          aria-label={home.label}
          aria-pressed={shown === home}
          title={defaultHint}
          onClick={(event) => activate(home, event.currentTarget)}
        >
          <ActivityHomeIcon size={16} />
        </button>
        <button
          type="button"
          className="cap-select-btn"
          ref={selector}
          aria-label={'当前能力：' + shown.label}
          aria-haspopup="listbox"
          aria-controls={selecting ? listId : undefined}
          title={'当前能力：' + shown.label + '（点击切换能力）'}
          {...trigger('select')}
        >
          {shown !== home && <shown.Icon size={16} />}
          <span className="activity-nav-current">{shown.label}</span>
          {waitBadge(count(pinned.filter((item) => item !== shown)), '常驻能力')}
          <IconChevronDown size={14} />
        </button>
        <button
          type="button"
          aria-label="全部"
          ref={anchor}
          title="管理常驻列表清单与查看全部能力"
          aria-pressed={!!current}
          aria-haspopup="dialog"
          className={'activity-bar-icon activity-all' + (current ? ' active' : '')}
          {...trigger('all')}
        >
          <ActivityProjectsIcon size={16} />
          <span className="activity-bar-label">全部</span>
          {waitBadge(count(others), '未加入常驻的能力')}
          {retry && (
            <span
              className="cap-error"
              role="status"
              aria-label="能力状态读取失败"
              title="能力状态读取失败"
            />
          )}
        </button>
      </div>
      <FloatingSurface
        anchorRef={selector}
        alignToParent
        matchAnchorWidth
        placement="bottom-start"
        gap={2}
        viewportPadding={6}
        open={selecting}
        onRequestClose={() => close()}
        initialFocusRef={initial}
        className="activity-popup cap-select-menu"
        style={{ zIndex: 9990, maxHeight: 'min(440px, calc(100vh - 110px))' }}
      >
        <div role="listbox" id={listId} aria-label="常驻能力列表" onKeyDown={navigate}>
          {tile(home, true)}
          <div className="cap-section">
            <span>常驻能力列表 ({pinned.length - 1})</span>
            <span>点击切换</span>
          </div>
          {pinned.slice(1).map((item) => tile(item, true))}
          {current && (
            <>
              <div className="cap-section">当前临时打开</div>
              {tile(current, false)}
            </>
          )}
        </div>
        <button className="cap-manage" onClick={() => setLayer('all')}>
          从「全部」调整常驻列表清单…
          <IconChevronRight size={14} />
        </button>
      </FloatingSurface>
      <FloatingSurface
        anchorRef={anchor}
        alignToParent
        placement="bottom-start"
        viewportPadding={6}
        open={open}
        onRequestClose={() => close()}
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
          onKeyDown={navigate}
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
                  type="button"
                  className="cap-search-clear"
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
              type="button"
              className="cap-new"
              disabled={!project}
              title={project ? '新建自定义能力' : '当前连接没有可用的远端 Agent，无法新建能力'}
              onClick={() => launch('')}
            >
              <IconPlus size={14} />
              新建能力
            </button>
          </header>
          {retry && (
            <div className="cap-alerts">
              能力状态读取失败<button onClick={retry}>重试</button>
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
            {note && (
              <p className="remote-tools-note">
                {note}
                {remote && (
                  <button onClick={() => void refreshCapabilityList()}>刷新能力列表</button>
                )}
              </p>
            )}
            {warning && <p role="alert">{warning}</p>}
            {common}
            {more}
            {!common && !more && (
              <div className="cap-empty">
                没有匹配的能力
                {project && (
                  <button className="cap-new" onClick={() => launch(query.trim().slice(0, 40))}>
                    新建「{query.trim().slice(0, 40)}」
                  </button>
                )}
              </div>
            )}
          </div>
          <footer>
            <span>常驻清单仅作用于当前工作空间</span>
            <button
              type="button"
              className="cap-reset"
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
      {create !== null && project && (
        <CreateCapability
          root={project}
          initial={create}
          names={[home, ...entries].flatMap((e) => [e.label, e.short ?? e.label])}
          close={() => setCreate(null)}
        />
      )}
    </>
  )
}
