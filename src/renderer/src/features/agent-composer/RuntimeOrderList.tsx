import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { moveSlot, type RuntimeOrders } from '@shared/runtime-order'
import { useSettingsStore } from '../../stores/settings-store'

// Serialize rapid key presses across menu remounts. Each move starts from the last confirmed settings.
let writes = Promise.resolve()

function Grip() {
  return (
    <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden>
      {[3, 7, 11].map((y) => (
        <g key={y}>
          <circle cx="3" cy={y} r="1.1" />
          <circle cx="7" cy={y} r="1.1" />
        </g>
      ))}
    </svg>
  )
}

export function RuntimeOrderList<T extends string>({
  caption,
  order,
  read,
  name,
  sortable,
  warning,
  save,
  render,
}: {
  caption: string
  order: T[]
  read(current: RuntimeOrders): T[]
  name(id: T): string
  sortable(id: T): boolean
  warning?: string
  save(order: T[], current: RuntimeOrders): RuntimeOrders
  render(id: T, tag: ReactNode): ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<{ id: T; x: number; y: number; to: number }>()
  const [moved, setMoved] = useState<T>()
  const focus = useRef<T | undefined>(undefined)
  const [error, setError] = useState(false)
  const visible = order.filter(sortable)
  useLayoutEffect(() => {
    if (!focus.current) return
    const row = root.current?.querySelector<HTMLElement>('[data-slot="' + focus.current + '"]')
    const target =
      row?.querySelector<HTMLButtonElement>('.move-up:enabled') ??
      row?.querySelector<HTMLButtonElement>('.drag-handle')
    target?.focus()
    focus.current = undefined
  }, [moved, order])
  function dropIndex(from: number, y: number) {
    const rows = Array.from(root.current!.querySelectorAll('.sortable-row'))
    return rows.filter((row, i) => {
      const rect = row.getBoundingClientRect()
      return i !== from && y >= rect.top + rect.height / 2
    }).length
  }
  function move(id: T, target: number | 'up') {
    writes = writes
      .then(async () => {
        const store = useSettingsStore.getState()
        const current = store.settings.runtimeOrders
        const full = read(current)
        const from = full.filter((item) => visible.includes(item)).indexOf(id)
        const changed = moveSlot(full, visible, id, target === 'up' ? from - 1 : target)
        if (changed === full) return
        setMoved(undefined)
        const ok = await store.updateSettings({ runtimeOrders: save(changed, current) })
        setError(!ok)
        if (ok) {
          focus.current = id
          setMoved(id)
        }
      })
      .catch(() => setError(true))
  }
  return (
    <>
      <div className="handoff-caption runtime-order-caption">
        <span>{caption}</span>
        <span>拖动或点 ↑ 调序，首位默认</span>
      </div>
      {error && (
        <div className="handoff-note" role="alert">
          顺序保存失败，请重试
        </div>
      )}
      <div ref={root}>
        {order.map((id, index) => {
          const n = visible.indexOf(id)
          const label = name(id)
          const from = drag ? visible.indexOf(drag.id) : -1
          const indicator =
            drag && n === drag.to && n !== from ? (n < from ? ' drop-before' : ' drop-after') : ''
          const tag =
            index === 0 ? (
              <span
                className={'default-tag' + (warning ? ' warn' : '')}
                title={
                  warning === '检查中' || warning === '离线'
                    ? '等待主机确认'
                    : warning
                      ? '首位' + warning + '，新会话将顺延至下一可用项'
                      : '新建会话默认使用'
                }
              >
                {warning ? '首位·' + warning : '默认'}
              </span>
            ) : null
          return (
            <div
              key={id}
              data-slot={id}
              className={
                'handoff-row' +
                (n >= 0 ? ' sortable-row' : '') +
                (drag?.id === id ? ' dragging' : '') +
                indicator +
                (id === moved ? ' just-moved' : '')
              }
            >
              {n >= 0 && (
                <button
                  type="button"
                  className="drag-handle"
                  title="拖动调整顺序"
                  aria-label={'拖动调整 ' + label + ' 顺序'}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || !e.isPrimary) return
                    e.preventDefault()
                    e.currentTarget.setPointerCapture(e.pointerId)
                    setDrag({ id, x: e.clientX, y: e.clientY, to: n })
                  }}
                  onPointerMove={(e) => {
                    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                    setDrag({ id, x: e.clientX, y: e.clientY, to: dropIndex(n, e.clientY) })
                  }}
                  onPointerUp={(e) => {
                    // A quick release can precede the render of the last move; trust the pointer.
                    if (e.currentTarget.hasPointerCapture(e.pointerId))
                      move(id, dropIndex(n, e.clientY))
                    setDrag(undefined)
                  }}
                  onLostPointerCapture={() => setDrag(undefined)}
                >
                  <Grip />
                </button>
              )}
              {render(id, tag)}
              {n >= 0 && (
                <button
                  type="button"
                  className="handoff-icon move-up"
                  disabled={n === 0}
                  title={n === 0 ? '已在首位' : '上移一位'}
                  aria-label={'上移 ' + label}
                  onClick={() => move(id, 'up')}
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" />
                  </svg>
                </button>
              )}
            </div>
          )
        })}
      </div>
      {drag &&
        createPortal(
          <div className="runtime-order-ghost" style={{ left: drag.x, top: drag.y }}>
            <Grip />
            {name(drag.id)}
          </div>,
          document.body,
        )}
    </>
  )
}
