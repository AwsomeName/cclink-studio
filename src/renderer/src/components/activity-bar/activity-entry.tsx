import React, { useState, useRef } from 'react'
import { FloatingSurface } from '../common/FloatingSurface'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'

export function EntryMenu({
  label,
  trigger,
  active,
  children,
  className,
  alignToGrid,
}: {
  label: string
  trigger: React.ReactNode
  active: boolean
  children: React.ReactNode
  className: string
  alignToGrid?: boolean
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const close = () => {
    setOpen(false)
    anchor.current?.focus()
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={`activity-bar-icon ${className} ${active ? 'active' : ''}`}
        title={label}
        aria-label={label}
        aria-pressed={active}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
          }
        }}
      >
        {trigger}
      </button>
      <FloatingSurface
        anchorRef={anchor}
        alignToParent={alignToGrid}
        placement={alignToGrid ? 'bottom-end' : 'bottom-start'}
        viewportPadding={alignToGrid ? 6 : undefined}
        open={open}
        onRequestClose={close}
        initialFocusRef={list}
        role="dialog"
        className="activity-popup"
        // Activity context actions open above this surface (ContextMenuHost uses 10000).
        style={{ zIndex: 9990 }}
      >
        <div
          role="group"
          aria-label={label}
          tabIndex={-1}
          ref={list}
          onFocus={(e) => {
            if (e.target === list.current)
              list.current?.querySelector<HTMLElement>('button:not([data-keep-open])')?.focus()
          }}
          onClick={(e) => {
            if ((e.target as Element).closest('button:not([data-keep-open])')) close()
          }}
          onKeyDown={(e) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>('button,summary,input[type=checkbox]'),
            ).filter((el) => el.checkVisibility() && !el.matches(':disabled'))
            const i = items.indexOf(document.activeElement as HTMLElement)
            e.preventDefault()
            items[
              e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? items.length - 1
                  : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
            ]?.focus()
          }}
        >
          {children}
        </div>
      </FloatingSurface>
    </>
  )
}

export function ActivityButton({
  Icon,
  label,
  active = false,
  children,
  className = '',
  contextId,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  Icon: React.ComponentType<{ size?: number }>
  label: string
  active?: boolean
  contextId?: string
}) {
  const showContextMenu = useContextMenuStore((s) => s.show)
  return (
    <button
      type="button"
      className={`activity-bar-icon ${className} ${active ? 'active' : ''}`}
      aria-label={label}
      title={label}
      onContextMenu={(event) => {
        if (!contextId) return
        event.preventDefault()
        showContextMenu({
          target: { kind: 'activity', activityId: contextId },
          x: event.clientX,
          y: event.clientY,
          focusReturn: event.currentTarget,
        })
      }}
      onKeyDown={(event) => {
        if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
        if (!contextId) return
        event.preventDefault()
        showContextMenu(
          buildKeyboardContextMenuInput(
            { kind: 'activity', activityId: contextId },
            event.currentTarget,
          ),
        )
      }}
      {...props}
    >
      <Icon size={18} />
      <span className="activity-bar-label" aria-hidden="true">
        {label}
      </span>
      {children}
    </button>
  )
}
