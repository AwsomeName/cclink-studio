import type { ReactNode } from 'react'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../context-actions/context-menu-trigger'

export function PageRow({
  root,
  menu = true,
  generation,
  row,
  name,
  children,
}: {
  root: string
  menu?: boolean
  generation: number
  row: string
  name: string
  children: ReactNode
}) {
  if (!menu) return <div className="hosting-row">{children}</div>
  const target = { kind: 'frontend-page' as const, workspaceKey: root, generation, row }
  const show = (element: HTMLElement) =>
    useContextMenuStore.getState().show(buildKeyboardContextMenuInput(target, element))
  return (
    <div
      className="hosting-row"
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        useContextMenuStore.getState().show({
          target,
          x: e.clientX,
          y: e.clientY,
          focusReturn: e.currentTarget.querySelector('button'),
        })
      }}
      onKeyDown={(e) => {
        if (isContextMenuKeyboardEvent(e.nativeEvent)) {
          e.preventDefault()
          e.stopPropagation()
          show(e.target as HTMLElement)
        }
      }}
    >
      {children}
      <button
        className="hosting-more"
        aria-label={'更多操作 ' + name}
        onClick={(e) => show(e.currentTarget)}
      >
        ···
      </button>
    </div>
  )
}
