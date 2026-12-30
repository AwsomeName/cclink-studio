import { intersectsSurface } from '@shared/surface-rect'

export type SlotRect = { x: number; y: number; width: number; height: number } | null
/** Withdraw a native surface while its pane is hidden or covered by workbench UI. */
export function observeNativeSlot(
  el: HTMLDivElement,
  bounds: (rect: SlotRect) => Promise<unknown>,
) {
  let previous = ''
  const measure = () => {
    const r = el.getBoundingClientRect()
    const x = Math.max(0, Math.ceil(r.left)),
      y = Math.max(0, Math.ceil(r.top))
    const width = Math.floor(Math.min(r.right, window.innerWidth)) - x
    const height = Math.floor(Math.min(r.bottom, window.innerHeight)) - y
    // A short menu at the edge can fit entirely between the visibility probes.
    // Detach only the overlapping native view, keeping its page and state alive.
    const covered = Array.from(
      document.querySelectorAll('.floating-surface, .unified-context-menu'),
    ).some((menu) => {
      const box = menu.getBoundingClientRect()
      return intersectsSurface(
        { x, y, width, height },
        { x: box.left, y: box.top, width: box.width, height: box.height },
      )
    })
    const clear =
      width > 16 &&
      height > 16 &&
      !document.hidden &&
      !covered &&
      [
        [0.5, 0.5],
        [0.1, 0.1],
        [0.9, 0.1],
        [0.1, 0.9],
        [0.9, 0.9],
      ].every(([i, j]) => document.elementFromPoint(x + width * i, y + height * j) === el)
    const rect = clear ? { x, y, width, height } : null
    const key = JSON.stringify(rect)
    if (previous === key) return
    previous = key
    void bounds(rect).catch(() => {})
  }
  const observer = new ResizeObserver(measure)
  observer.observe(el)
  const interval = window.setInterval(measure, 120)
  measure()
  return () => {
    observer.disconnect()
    window.clearInterval(interval)
    void bounds(null).catch(() => {})
  }
}
