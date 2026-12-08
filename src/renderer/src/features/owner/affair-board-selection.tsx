import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { AffairSelection } from './use-affair-selection'

type Point = { x: number; y: number }

/** Only the gaps initiate a marquee. Pointer capture keeps the release paired with its start. */
export function AffairBoardSelection({
  selection,
  children,
}: {
  selection: AffairSelection
  children: ReactNode
}) {
  const start = useRef<(Point & { pointerId: number }) | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const [end, setEnd] = useState<Point | null>(null)
  const cancel = () => {
    const pointer = start.current
    start.current = null
    if (pointer && box.current?.hasPointerCapture(pointer.pointerId))
      box.current.releasePointerCapture(pointer.pointerId)
    setEnd(null)
  }
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [])
  function move(e: PointerEvent<HTMLDivElement>) {
    const from = start.current
    if (!from || from.pointerId !== e.pointerId) return
    const rect = e.currentTarget.getBoundingClientRect()
    const to = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    if (!end && Math.hypot(to.x - from.x, to.y - from.y) < 3) return
    setEnd(to)
    const ids = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-select-affair]'))
      .filter((el) => {
        const card = el.getBoundingClientRect()
        return (
          card.left < rect.left + Math.max(from.x, to.x) &&
          card.right > rect.left + Math.min(from.x, to.x) &&
          card.top < rect.top + Math.max(from.y, to.y) &&
          card.bottom > rect.top + Math.min(from.y, to.y)
        )
      })
      .map((el) => el.dataset.selectAffair!)
    selection.replace(ids)
  }
  const from = start.current
  return (
    <div
      ref={box}
      className="own-board-selection"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || e.pointerType === 'touch') return
        const target = e.target as HTMLElement
        if (!target.matches('.own-board-selection, .own-card-grid, .own-people-sec')) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        start.current = {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
          pointerId: e.pointerId,
        }
        e.currentTarget.setPointerCapture(e.pointerId)
        selection.replace([])
      }}
      onPointerMove={move}
      onPointerUp={(e) => {
        if (start.current?.pointerId === e.pointerId) {
          move(e)
          cancel()
        }
      }}
      onLostPointerCapture={cancel}
      onPointerCancel={cancel}
    >
      {children}
      {from && end && (
        <div
          className="own-board-marquee"
          aria-hidden
          style={{
            left: Math.min(from.x, end.x),
            top: Math.min(from.y, end.y),
            width: Math.abs(from.x - end.x),
            height: Math.abs(from.y - end.y),
          }}
        />
      )}
    </div>
  )
}
