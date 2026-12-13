import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../context-actions/context-menu-trigger'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import type { Affair } from './affair'
import { affairMenuTarget, registerAffairRows } from './owner-affair-context-surface'

type Row = Pick<Affair, 'id' | 'ownerId' | 'title'>
const empty: string[] = []

export function useAffairSelection(rows: Row[], view: string) {
  const instance = useId()
  const tab = useTabStore((s) => s.activeTabId)
  const generation = useWorkspaceStore((s) => s.generation)
  const surfaceId = JSON.stringify([instance, generation, tab, view])
  const [selected, setSelected] = useState<string[]>(empty)
  const anchor = useRef<string | null>(null)
  const ids = rows.map((row) => row.id)
  const clear = () => {
    setSelected(empty)
    anchor.current = null
  }
  useLayoutEffect(() => registerAffairRows(surfaceId, rows), [rows, surfaceId])
  useLayoutEffect(() => {
    clear()
    return () => {
      const menu = useContextMenuStore.getState()
      if (menu.target?.kind === 'owner-affair' && menu.target.surfaceId === surfaceId)
        menu.hide('target-invalidated')
    }
  }, [surfaceId])
  useLayoutEffect(() => {
    if (selected.some((id) => !ids.includes(id))) clear()
    if (anchor.current && !ids.includes(anchor.current)) anchor.current = null
  })
  useEffect(() => {
    if (!selected.length) return
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !e.repeat && !useContextMenuStore.getState().open) clear()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [selected.length])

  function select(id: string, range: boolean) {
    const start = anchor.current ? ids.indexOf(anchor.current) : -1
    if (range && start >= 0) {
      const end = ids.indexOf(id)
      setSelected(ids.slice(Math.min(start, end), Math.max(start, end) + 1))
    } else {
      anchor.current = id
      setSelected(
        selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id],
      )
    }
  }
  function targetFor(id: string) {
    const targets = selected.includes(id) ? ids.filter((item) => selected.includes(item)) : [id]
    if (!selected.includes(id)) {
      anchor.current = id
      setSelected(targets)
    }
    return affairMenuTarget(surfaceId, targets)
  }
  return {
    surfaceId,
    replace(ids: string[]) {
      anchor.current = ids[0] ?? null
      setSelected(ids)
    },
    row(id: string) {
      return {
        'data-select-affair': id,
        'data-affair-selected': selected.includes(id),
        tabIndex: 0,
        onClickCapture(e: MouseEvent<HTMLElement>) {
          if (
            !(e.metaKey || e.ctrlKey || e.shiftKey) ||
            (e.target as Element).closest('.own-affair-check')
          )
            return
          e.preventDefault()
          e.stopPropagation()
          select(id, e.shiftKey)
        },
        onMouseDownCapture(e: MouseEvent<HTMLElement>) {
          if (e.button === 0 && (e.metaKey || e.ctrlKey || e.shiftKey)) e.preventDefault()
        },
        onContextMenu(e: MouseEvent<HTMLElement>) {
          e.preventDefault()
          e.stopPropagation()
          useContextMenuStore.getState().show({
            target: targetFor(id),
            x: e.clientX,
            y: e.clientY,
            focusReturn: e.currentTarget,
          })
        },
        onKeyDownCapture(e: KeyboardEvent<HTMLElement>) {
          if (e.key === ' ' && !e.repeat && e.target === e.currentTarget) {
            e.preventDefault()
            select(id, e.shiftKey)
            return
          }
          if (!isContextMenuKeyboardEvent(e)) return
          e.preventDefault()
          e.stopPropagation()
          useContextMenuStore
            .getState()
            .show(buildKeyboardContextMenuInput(targetFor(id), e.currentTarget))
        },
      }
    },
    checkbox(row: Row) {
      return (
        <input
          className="own-affair-check"
          type="checkbox"
          aria-label={'选择交办：' + row.title}
          checked={selected.includes(row.id)}
          readOnly
          onClick={(e) => {
            e.stopPropagation()
            select(row.id, e.shiftKey)
          }}
        />
      )
    },
  }
}
export type AffairSelection = ReturnType<typeof useAffairSelection>
