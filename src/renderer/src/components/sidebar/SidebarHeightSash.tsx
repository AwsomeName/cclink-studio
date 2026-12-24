import { useLayoutEffect, useRef } from 'react'
import {
  MIN_LEFT_SESSIONS_HEIGHT,
  MIN_SHORTCUT_HEIGHT,
  UI_DEFAULTS,
  useUIStore,
} from '../../stores/ui-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import './sidebar-height-sash.css'

type Pane = 'shortcuts' | 'sessions'

// The middle panel or the filling session list absorbs the delta.
function measure(sash: HTMLElement, pane: Pane) {
  const above = sash.previousElementSibling
  const below = sash.nextElementSibling
  if (!(above instanceof HTMLElement) || !(below instanceof HTMLElement)) return
  const shortcuts = pane === 'shortcuts'
  const target = shortcuts
    ? (above.querySelector<HTMLElement>('.standard-project-grid') ?? above)
    : below
  const height = target.offsetHeight
  // A tiny window may already hold the dock below its minimum; a click must not save that.
  const min = shortcuts
    ? target === above
      ? 61
      : MIN_SHORTCUT_HEIGHT
    : Math.min(MIN_LEFT_SESSIONS_HEIGHT, height)
  // Only the calendar or plans inside the activity bar may yield to the dock, not the shortcuts.
  const adjacent = shortcuts
    ? below
    : (above.querySelector<HTMLElement>(':scope > .activity-below') ?? above)
  const free =
    adjacent.id === 'project-sessions'
      ? adjacent.classList.contains('fill')
        ? adjacent.offsetHeight - MIN_LEFT_SESSIONS_HEIGHT
        : Infinity // A folded list leaves the rest of the sidebar empty.
      : adjacent.clientHeight -
        (adjacent.classList.contains('activity-below')
          ? parseFloat(getComputedStyle(adjacent).minHeight)
          : 110)
  const limit = shortcuts ? target.scrollHeight : (sash.parentElement?.clientHeight ?? 0) * 0.7
  // offsetHeight rounds the 70% CSS cap. A stationary click must keep that rounded height.
  const max = Math.max(height, min, Math.floor(Math.min(limit, height + free)))
  return { target, height, min, max }
}

export function SidebarHeightSash({ pane }: { pane: Pane }) {
  const ref = useRef<HTMLDivElement>(null)
  const shortcuts = pane === 'shortcuts'
  const label = shortcuts ? '调整快捷入口高度' : '调整会话分区高度'
  const drag = useRef<{
    id: number
    initial: number
    workspace: ReturnType<typeof captureActiveWorkspaceTarget>
    target: HTMLElement
    at: (y: number) => number
  } | null>(null)

  function cancel() {
    const active = drag.current
    if (!active) return
    drag.current = null
    active.target.style.removeProperty('--pane-preview')
    const sash = ref.current
    if (sash?.hasPointerCapture(active.id)) sash.releasePointerCapture(active.id)
  }

  useLayoutEffect(() => {
    const sash = ref.current!
    const sync = () => {
      const size = measure(sash, pane)
      if (!size) return
      sash.setAttribute('aria-valuenow', String(size.height))
      sash.setAttribute('aria-valuemin', String(size.min))
      sash.setAttribute('aria-valuemax', String(size.max))
    }
    const observer = new ResizeObserver(sync)
    if (sash.previousElementSibling) observer.observe(sash.previousElementSibling)
    if (sash.nextElementSibling) observer.observe(sash.nextElementSibling)
    // The other sash resizes this area without changing the activity bar itself.
    const middle = sash.previousElementSibling?.querySelector(':scope > .activity-below')
    if (middle) observer.observe(middle)
    window.addEventListener('blur', cancel)
    return () => {
      cancel()
      observer.disconnect()
      window.removeEventListener('blur', cancel)
    }
  }, [pane])

  function commit(height: number | null) {
    const ui = useUIStore.getState()
    if (shortcuts) ui.setShortcutHeight(height)
    else ui.setLeftSessionsHeight(height ?? UI_DEFAULTS.leftSessionsHeight)
  }

  function start(sash: HTMLElement, y: number) {
    const size = measure(sash, pane)
    if (!size) return
    const { target, height, min, max } = size
    return {
      target,
      initial: height,
      at: (next: number) =>
        Math.max(min, Math.min(max, Math.round(height + (shortcuts ? next - y : y - next)))),
    }
  }

  return (
    <div
      ref={ref}
      className={shortcuts ? 'sidebar-height-sash shortcut-sash' : 'sidebar-height-sash dock-sash'}
      role="separator"
      aria-label={label}
      aria-orientation="horizontal"
      aria-controls={shortcuts ? 'workspace-shortcuts' : 'project-sessions'}
      tabIndex={0}
      title={`拖动${label}，双击恢复默认`}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return
        const size = start(e.currentTarget, e.clientY)
        if (!size) return
        e.preventDefault()
        e.currentTarget.focus({ preventScroll: true })
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { ...size, id: e.pointerId, workspace: captureActiveWorkspaceTarget() }
      }}
      onPointerMove={(e) => {
        const active = drag.current
        if (active?.id === e.pointerId)
          active.target.style.setProperty('--pane-preview', `${active.at(e.clientY)}px`)
      }}
      onPointerUp={(e) => {
        const active = drag.current
        if (!active || active.id !== e.pointerId) return
        const next = active.at(e.clientY)
        const changed = next !== active.initial
        cancel()
        if (changed && active.target.isConnected && isWorkspaceTargetCurrent(active.workspace))
          commit(next)
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onDoubleClick={() => commit(null)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && drag.current) {
          e.stopPropagation()
          cancel()
          return
        }
        if (drag.current || !['ArrowUp', 'ArrowDown', 'Home'].includes(e.key)) return
        e.preventDefault()
        if (e.key === 'Home') return commit(null)
        const size = start(e.currentTarget, 0)
        if (!size) return
        const next = size.at(e.key === 'ArrowUp' ? -16 : 16)
        // A reflow may have capped the visible height below the user's preference.
        if (next !== size.initial) commit(next)
      }}
    />
  )
}
