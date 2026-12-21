import type React from 'react'
import type { ContextTarget } from '../../features/context-actions/context-target'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'

export function ActivityButton({
  Icon,
  label,
  active = false,
  children,
  className = '',
  contextTarget,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  Icon: React.ComponentType<{ size?: number }>
  label: string
  active?: boolean
  contextTarget?: Extract<ContextTarget, { kind: 'activity' }>
}) {
  const showContextMenu = useContextMenuStore((s) => s.show)
  return (
    <button
      type="button"
      className={`activity-bar-icon ${className} ${active ? 'active' : ''}`}
      aria-label={label}
      title={label}
      onContextMenu={(event) => {
        if (!contextTarget) return
        event.preventDefault()
        showContextMenu({
          target: contextTarget,
          x: event.clientX,
          y: event.clientY,
          focusReturn: event.currentTarget,
        })
      }}
      onKeyDown={(event) => {
        if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
        if (!contextTarget) return
        event.preventDefault()
        showContextMenu(buildKeyboardContextMenuInput(contextTarget, event.currentTarget))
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
