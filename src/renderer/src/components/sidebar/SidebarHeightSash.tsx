import { useLayoutEffect, useRef } from 'react'
import { MIN_LEFT_SESSIONS_HEIGHT, UI_DEFAULTS, useUIStore } from '../../stores/ui-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import './sidebar-height-sash.css'

// The middle panel or the filling session list absorbs the delta.
function measure(sash: HTMLElement) {
  const above = sash.previousElementSibling
  const below = sash.nextElementSibling
  if (!(above instanceof HTMLElement) || !(below instanceof HTMLElement)) return
  const target = below
  const height = target.offsetHeight
  const min = Math.min(MIN_LEFT_SESSIONS_HEIGHT, height)
  const adjacent = above.querySelector<HTMLElement>(':scope > .activity-below') ?? above
  const free =
    adjacent.clientHeight -
    (adjacent === above ? 110 : parseFloat(getComputedStyle(adjacent).minHeight))
  const limit = (sash.parentElement?.clientHeight ?? 0) * 0.7
  // offsetHeight rounds the 70% CSS cap. A stationary click must keep that rounded height.
  const max = Math.max(height, min, Math.floor(Math.min(limit, height + free)))
  return { target, height, min, max }
}

export function SidebarHeightSash() {
  const ref = useRef<HTMLDivElement>(null)
  const label = '调整会话分区高度'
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
      const size = measure(sash)
      if (!size) return
      sash.setAttribute('aria-valuenow', String(size.height))
      sash.setAttribute('aria-valuemin', String(size.min))
      sash.setAttribute('aria-valuemax', String(size.max))
    }
    const observer = new ResizeObserver(sync)
    if (sash.previousElementSibling) observer.observe(sash.previousElementSibling)
    if (sash.nextElementSibling) observer.observe(sash.nextElementSibling)
    const middle = sash.previousElementSibling?.querySelector(':scope > .activity-below')
    if (middle) observer.observe(middle)
    window.addEventListener('blur', cancel)
    return () => {
      cancel()
      observer.disconnect()
      window.removeEventListener('blur', cancel)
    }
  }, [])

  function commit(height: number | null) {
    const ui = useUIStore.getState()
    ui.setLeftSessionsHeight(height ?? UI_DEFAULTS.leftSessionsHeight)
  }

  function start(sash: HTMLElement, y: number) {
    const size = measure(sash)
    if (!size) return
    const { target, height, min, max } = size
    return {
      target,
      initial: height,
      at: (next: number) => Math.max(min, Math.min(max, Math.round(height + (y - next)))),
    }
  }

  return (
    <div
      ref={ref}
      className="sidebar-height-sash dock-sash"
      role="separator"
      aria-label={label}
      aria-orientation="horizontal"
      aria-controls="project-sessions"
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
