type HorizontalBounds = Pick<DOMRect, 'left' | 'right'>

/** Measure the tabs themselves. The trailing space used to reveal the last tab under +N
 * must never keep the button visible once all tabs fit again. */
export function measureTabOverflow(
  tabs: HorizontalBounds[],
  viewport: HorizontalBounds,
  buttonWidth: number,
  hiddenPins: number,
): { count: number; after: boolean } {
  if (!tabs.length) return { count: hiddenPins, after: false }
  const last = tabs[tabs.length - 1]
  if (!hiddenPins && last.right - tabs[0].left <= viewport.right - viewport.left + 1) {
    return { count: 0, after: false }
  }
  const right = viewport.right - buttonWidth
  const clipped = tabs.filter((tab) => tab.left < viewport.left - 1 || tab.right > right + 1)
  return { count: hiddenPins + clipped.length, after: last.right > right + 1 }
}

export function scrollTabsOnWheel(strip: HTMLElement, event: WheelEvent): void {
  if (
    event.ctrlKey ||
    strip.scrollWidth <= strip.clientWidth ||
    Math.abs(event.deltaY) <= Math.abs(event.deltaX)
  )
    return
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1
  event.preventDefault()
  strip.scrollLeft += event.deltaY * unit
}
