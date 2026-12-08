import { registerPanelResizeCancel } from '../../utils/panel-layout-drag-lifecycle'
import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { MIN_OWNER_BOARD_BOTTOM_HEIGHT, UI_DEFAULTS, useUIStore } from '../../stores/ui-store'

const MIN_TOP_HEIGHT = 120

export function OwnerBoardBottom({ children }: { children: ReactNode }) {
  const panelId = useId()
  const handle = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    id: number
    y: number
    height: number
    target: HTMLDivElement
    unregister: () => void
  } | null>(null)
  const [preview, setPreview] = useState<number | null>(null)
  const preferred = useUIStore((s) => s.ownerBoardBottomHeight)
  const save = useUIStore((s) => s.setOwnerBoardBottomHeight)
  const [max, setMax] = useState(UI_DEFAULTS.ownerBoardBottomHeight)
  const cancel = useCallback(() => {
    const start = drag.current
    if (!start) return
    drag.current = null
    start.unregister()
    setPreview(null)
    if (start.target.hasPointerCapture(start.id)) start.target.releasePointerCapture(start.id)
  }, [])
  useLayoutEffect(() => {
    const sash = handle.current!
    const board = sash.parentElement!
    const measure = () =>
      setMax(
        Math.max(
          MIN_OWNER_BOARD_BOTTOM_HEIGHT,
          board.clientHeight - MIN_TOP_HEIGHT - sash.offsetHeight,
        ),
      )
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(board)
    return () => {
      observer.disconnect()
      cancel()
    }
  }, [cancel])
  const clamp = (h: number) => Math.max(MIN_OWNER_BOARD_BOTTOM_HEIGHT, Math.min(max, Math.round(h)))
  const height = clamp(preview ?? preferred)
  return (
    <>
      <div
        ref={handle}
        className="agent-composer-resize-handle"
        role="separator"
        tabIndex={0}
        aria-label="调整记忆与描述面板高度"
        aria-orientation="horizontal"
        aria-controls={panelId}
        aria-valuemin={MIN_OWNER_BOARD_BOTTOM_HEIGHT}
        aria-valuemax={max}
        aria-valuenow={height}
        title="拖动或按上下方向键调整高度，双击恢复 220px"
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return
          e.preventDefault()
          e.currentTarget.focus()
          cancel()
          e.currentTarget.setPointerCapture(e.pointerId)
          const unregister = registerPanelResizeCancel(cancel)
          drag.current = {
            id: e.pointerId,
            y: e.clientY,
            height,
            unregister,
            target: e.currentTarget,
          }
        }}
        onPointerMove={(e) => {
          const start = drag.current
          if (start?.id === e.pointerId) setPreview(clamp(start.height + start.y - e.clientY))
        }}
        onPointerUp={(e) => {
          const start = drag.current
          if (start?.id !== e.pointerId) return
          cancel()
          if (start.y !== e.clientY) save(clamp(start.height + start.y - e.clientY))
        }}
        onPointerCancel={(e) => {
          if (drag.current?.id === e.pointerId) cancel()
        }}
        onLostPointerCapture={(e) => {
          if (drag.current?.id === e.pointerId) cancel()
        }}
        onDoubleClick={() => save(UI_DEFAULTS.ownerBoardBottomHeight)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          save(clamp(height + (e.key === 'ArrowUp' ? 12 : -12)))
        }}
      />
      <div id={panelId} className="own-people-bottom" style={{ height }}>
        {children}
      </div>
    </>
  )
}
