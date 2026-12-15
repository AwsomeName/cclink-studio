type HorizontalBounds = Pick<DOMRect, 'left' | 'right'>

/** Measure ordinary tabs inside .tab-strip. +N sits outside .tab-strip as a flex sibling,
 * so reclaiming buttonWidth must never cause +N to flicker once all tabs fit without it. */
export function measureTabOverflow(
  tabs: HorizontalBounds[],
  viewport: HorizontalBounds,
  buttonWidth: number,
  hiddenPins: number,
): { count: number; after: boolean } {
  if (!tabs.length) return { count: hiddenPins, after: false }
  const last = tabs[tabs.length - 1]
  if (
    !hiddenPins &&
    last.right - tabs[0].left <= viewport.right - viewport.left + buttonWidth + 1
  ) {
    return { count: 0, after: false }
  }
  const clipped = tabs.filter(
    (tab) => tab.left < viewport.left - 1 || tab.right > viewport.right + 1,
  )
  return { count: hiddenPins + clipped.length, after: last.right > viewport.right + 1 }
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

/** A resize can only clamp the old offset to the new scroll range. */
export function shouldKeepActiveTab(
  keepActive: boolean,
  previousLeft: number,
  {
    scrollLeft,
    scrollWidth,
    clientWidth,
  }: Pick<HTMLElement, 'scrollLeft' | 'scrollWidth' | 'clientWidth'>,
  activeVisible: boolean,
): boolean {
  const maxLeft = Math.max(0, scrollWidth - clientWidth)
  const clamped = previousLeft > maxLeft && Math.abs(scrollLeft - maxLeft) <= 1
  return scrollLeft === previousLeft || clamped ? keepActive : activeVisible
}
