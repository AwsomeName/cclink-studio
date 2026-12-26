import {
  useCallback,
  useLayoutEffect,
  useRef,
  type PointerEventHandler,
  type RefObject,
  type TouchEventHandler,
  type UIEventHandler,
  type WheelEventHandler,
} from 'react'

const BOTTOM_THRESHOLD = 48
const TOP_THRESHOLD = 120
const WHEEL_LINE_HEIGHT = 16
const scrollPositions = new Map<string, ConversationScrollPosition>()

function hasScrollableAncestorUp(target: EventTarget | null, boundary: HTMLElement): boolean {
  let node =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  while (node && node !== boundary) {
    if (node.scrollTop > 0 && node.scrollHeight > node.clientHeight) return true
    node = node.parentElement
  }
  return false
}

// A status line below the answers can still move the row under the pointer
// if following the bottom scrolls by the height of the new line.
function isAnswering(element: HTMLDivElement): boolean {
  return !!element.querySelector(
    '.agent-question-item:hover :enabled, .agent-question-item :enabled:focus-visible',
  )
}

export interface ConversationScrollPosition {
  scrollTop: number
  atBottom: boolean
  anchor?: { id: string; offset: number; index: number }
}

// The same conversation can start with just the recent turns. A pixel position
// from that window would point to a much older reply once history is prepended.
function readingAnchor(list: HTMLDivElement) {
  const top = list.getBoundingClientRect().top
  const rows = list.children
  let first = 0
  let end = rows.length
  while (first < end) {
    const middle = (first + end) >>> 1
    if (rows[middle]!.getBoundingClientRect().bottom <= top) first = middle + 1
    else end = middle
  }
  for (let i = first; i < rows.length; i++) {
    const row = rows[i]!
    const offset = row.getBoundingClientRect().top - top
    if (offset >= list.clientHeight) break
    const id = row.getAttribute('data-scroll-message')
    if (id) return { id, offset, index: i }
  }
}

function isAnchorInPlace(
  list: HTMLDivElement,
  anchor: NonNullable<ConversationScrollPosition['anchor']>,
): boolean {
  return list.children[anchor.index]?.getAttribute('data-scroll-message') === anchor.id
}

function readingTop(list: HTMLDivElement, position?: ConversationScrollPosition) {
  const anchor = position?.anchor
  if (anchor) {
    // The remembered index is only a hint that avoids scanning unchanged lists.
    if (!isAnchorInPlace(list, anchor)) {
      anchor.index = Array.from(list.children).findIndex(
        (row) => row.getAttribute('data-scroll-message') === anchor.id,
      )
    }
    const row = list.children[anchor.index]
    // The previous page may be absent after reconnect. Show the latest available
    // messages until the anchor returns or the user chooses a different position.
    if (!row) return resolveConversationScrollTop(undefined, list)
    return (
      list.scrollTop +
      row.getBoundingClientRect().top -
      list.getBoundingClientRect().top -
      anchor.offset
    )
  }
  return resolveConversationScrollTop(position, list)
}

interface ScrollDimensions {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export function isConversationNearBottom(dimensions: ScrollDimensions): boolean {
  return (
    dimensions.scrollHeight - dimensions.clientHeight - dimensions.scrollTop <= BOTTOM_THRESHOLD
  )
}

export function resolveConversationScrollTop(
  position: ConversationScrollPosition | undefined,
  dimensions: Pick<ScrollDimensions, 'scrollHeight' | 'clientHeight'>,
): number {
  const maximum = Math.max(0, dimensions.scrollHeight - dimensions.clientHeight)
  if (!position || position.atBottom) return maximum
  return Math.min(Math.max(0, position.scrollTop), maximum)
}

export function normalizeConversationWheelDelta(
  deltaY: number,
  deltaMode: number,
  clientHeight: number,
): number {
  if (!Number.isFinite(deltaY)) return 0
  if (deltaMode === 1) return deltaY * WHEEL_LINE_HEIGHT
  if (deltaMode === 2) return deltaY * clientHeight
  return deltaY
}

export function resolveConversationWheelFallbackScrollTop(
  scrollTop: number,
  deltaY: number,
  dimensions: Pick<ScrollDimensions, 'scrollHeight' | 'clientHeight'>,
): number {
  const maximum = Math.max(0, dimensions.scrollHeight - dimensions.clientHeight)
  return Math.min(maximum, Math.max(0, scrollTop + deltaY))
}

export interface ConversationScrollController {
  listRef: RefObject<HTMLDivElement | null>
  onScroll: UIEventHandler<HTMLDivElement>
  onWheel: WheelEventHandler<HTMLDivElement>
  onPointerDown: PointerEventHandler<HTMLDivElement>
  onTouchStart: TouchEventHandler<HTMLDivElement>
  followLatest: () => void
}

/** Keeps reading position per conversation and only follows output while already at the bottom. */
export function useConversationScroll(
  conversationKey: string,
  contentRevision: unknown,
  onReachTop?: () => void,
): ConversationScrollController {
  const listRef = useRef<HTMLDivElement>(null)
  const onReachTopRef = useRef(onReachTop)
  onReachTopRef.current = onReachTop
  const viewportRef = useRef<{ width: number; height: number; scrollHeight: number } | null>(null)
  // Where layout handling last left the list, to recognize scroll events it caused.
  const settledTopRef = useRef<number | null>(null)
  const lastScrollTopRef = useRef<number | null>(null)
  const followsLatestRef = useRef(true)
  const restoredKeyRef = useRef<string | null>(null)
  const restoringRef = useRef(false)
  const pendingRestoreTopRef = useRef<number | null>(null)
  const userScrollIntentRef = useRef(false)
  const userScrollTimerRef = useRef<number | null>(null)
  const restoreFrameRef = useRef<number | null>(null)
  const followFrameRef = useRef<number | null>(null)
  const wheelFallbackFrameRef = useRef<number | null>(null)
  const pendingWheelFallbackRef = useRef<{
    element: HTMLDivElement
    startScrollTop: number
    deltaY: number
  } | null>(null)

  const moveTo = useCallback((element: HTMLDivElement, top: number) => {
    element.scrollTop = top
    settledTopRef.current = element.scrollTop
    lastScrollTopRef.current = element.scrollTop
  }, [])

  const rememberPosition = useCallback(
    (element: HTMLDivElement) => {
      if (restoringRef.current) return
      const intended = userScrollIntentRef.current
      const viewport = viewportRef.current
      // Keyboard scrolling, or a scrollbar held still for a while, has no recent
      // gesture. While reading, still move the anchor so that a later resize does
      // not jump back. Skip scrolls caused by restoring or by shrinking content.
      if (
        !intended &&
        (followsLatestRef.current ||
          !element.clientHeight ||
          !element.clientWidth ||
          element.scrollTop === settledTopRef.current ||
          (viewport &&
            element.scrollHeight < viewport.scrollHeight &&
            isConversationNearBottom(element)))
      )
        return
      // A layout-induced scroll can arrive before ResizeObserver, while a recent
      // wheel gesture is still marked active. It must not change reading intent.
      if (
        viewport &&
        (viewport.width !== element.clientWidth || viewport.height !== element.clientHeight)
      )
        return
      const atBottom = isConversationNearBottom(element)
      const previousTop = lastScrollTopRef.current ?? element.scrollTop
      lastScrollTopRef.current = element.scrollTop
      settledTopRef.current = null
      pendingRestoreTopRef.current = null
      scrollPositions.set(conversationKey, {
        scrollTop: element.scrollTop,
        atBottom,
        anchor: atBottom ? undefined : readingAnchor(element),
      })
      followsLatestRef.current = atBottom
      if (element.scrollTop <= TOP_THRESHOLD && element.scrollTop < previousTop) {
        onReachTopRef.current?.()
      }
      if (!intended) return
      if (userScrollTimerRef.current !== null) window.clearTimeout(userScrollTimerRef.current)
      userScrollTimerRef.current = window.setTimeout(() => {
        userScrollIntentRef.current = false
        userScrollTimerRef.current = null
      }, 400)
    },
    [conversationKey],
  )

  const beginUserScroll = useCallback(() => {
    if (restoreFrameRef.current !== null) cancelAnimationFrame(restoreFrameRef.current)
    restoreFrameRef.current = null
    restoringRef.current = false
    userScrollIntentRef.current = true
    if (userScrollTimerRef.current !== null) window.clearTimeout(userScrollTimerRef.current)
    userScrollTimerRef.current = null
    pendingRestoreTopRef.current = null
    followsLatestRef.current = false
  }, [])

  const handleWheel = useCallback<WheelEventHandler<HTMLDivElement>>(
    (event) => {
      if (event.defaultPrevented) return
      const element = event.currentTarget
      const deltaY = normalizeConversationWheelDelta(
        event.deltaY,
        event.deltaMode,
        element.clientHeight,
      )
      if (deltaY === 0) return
      beginUserScroll()
      if (
        deltaY < 0 &&
        element.scrollTop <= TOP_THRESHOLD &&
        !hasScrollableAncestorUp(event.target, element)
      ) {
        onReachTopRef.current?.()
      }

      const pending = pendingWheelFallbackRef.current
      if (pending && pending.element === element && pending.startScrollTop === element.scrollTop) {
        pending.deltaY += deltaY
      } else {
        pendingWheelFallbackRef.current = {
          element,
          startScrollTop: element.scrollTop,
          deltaY,
        }
      }
      if (wheelFallbackFrameRef.current !== null) return

      wheelFallbackFrameRef.current = requestAnimationFrame(() => {
        wheelFallbackFrameRef.current = null
        const fallback = pendingWheelFallbackRef.current
        pendingWheelFallbackRef.current = null
        if (
          !fallback ||
          restoredKeyRef.current !== conversationKey ||
          fallback.element.scrollTop !== fallback.startScrollTop
        )
          return
        fallback.element.scrollTop = resolveConversationWheelFallbackScrollTop(
          fallback.startScrollTop,
          fallback.deltaY,
          fallback.element,
        )
        // A wheel gesture at the bottom may emit no scroll event. Record the final
        // position even then, so it does not accidentally disable latest-message following.
        rememberPosition(fallback.element)
      })
    },
    [beginUserScroll, conversationKey, rememberPosition],
  )

  const handlePointerDown = useCallback<PointerEventHandler<HTMLDivElement>>(
    (event) => {
      const bounds = event.currentTarget.getBoundingClientRect()
      if (event.clientX >= bounds.right - 18) beginUserScroll()
    },
    [beginUserScroll],
  )

  const followLatest = useCallback(() => {
    pendingRestoreTopRef.current = null
    followsLatestRef.current = true
    const element = listRef.current
    if (!element) return
    moveTo(element, element.scrollHeight)
    scrollPositions.set(conversationKey, { scrollTop: element.scrollTop, atBottom: true })
  }, [conversationKey, moveTo])

  const restoreReading = useCallback(
    (element: HTMLDivElement) => {
      const saved = scrollPositions.get(conversationKey)
      if (!saved?.anchor || !element.clientHeight || isAnswering(element)) return
      const top = readingTop(element, saved)
      if (Math.abs(element.scrollTop - top) >= 1) moveTo(element, top)
    },
    [conversationKey, moveTo],
  )

  // The single response to any viewport or content size change.
  const syncLayout = useCallback(
    (element: HTMLDivElement) => {
      viewportRef.current = {
        width: element.clientWidth,
        height: element.clientHeight,
        scrollHeight: element.scrollHeight,
      }
      settledTopRef.current = element.scrollTop
      if (
        restoredKeyRef.current !== conversationKey ||
        restoringRef.current ||
        element.clientHeight === 0 ||
        element.clientWidth === 0 ||
        isAnswering(element)
      )
        return
      // Only a reader already following the latest message should move with it.
      if (!followsLatestRef.current) return restoreReading(element)
      moveTo(element, element.scrollHeight)
      scrollPositions.set(conversationKey, { scrollTop: element.scrollTop, atBottom: true })
    },
    [conversationKey, moveTo, restoreReading],
  )

  useLayoutEffect(() => {
    const element = listRef.current
    if (!element) return

    viewportRef.current = {
      width: element.clientWidth,
      height: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }
    userScrollIntentRef.current = false
    if (userScrollTimerRef.current !== null) {
      window.clearTimeout(userScrollTimerRef.current)
      userScrollTimerRef.current = null
    }
    if (restoreFrameRef.current !== null) cancelAnimationFrame(restoreFrameRef.current)
    const saved = scrollPositions.get(conversationKey)
    restoringRef.current = true
    pendingRestoreTopRef.current =
      saved && !saved.atBottom && !saved.anchor ? saved.scrollTop : null
    moveTo(element, readingTop(element, saved))
    followsLatestRef.current = saved?.atBottom ?? true
    restoredKeyRef.current = conversationKey

    // Two frames cover deferred workspace hydration without treating our own scroll as user intent.
    restoreFrameRef.current = requestAnimationFrame(() => {
      if (restoredKeyRef.current !== conversationKey) return
      if (!isAnswering(element)) moveTo(element, readingTop(element, saved))
      restoreFrameRef.current = requestAnimationFrame(() => {
        if (restoredKeyRef.current !== conversationKey) return
        restoringRef.current = false
        const pendingTop = pendingRestoreTopRef.current
        const maximum = Math.max(0, element.scrollHeight - element.clientHeight)
        if (pendingTop !== null && maximum >= pendingTop) pendingRestoreTopRef.current = null
        restoreFrameRef.current = null
        // Size changes reported during restoration were deferred until now.
        syncLayout(element)
      })
    })

    return () => {
      if (restoreFrameRef.current !== null) {
        cancelAnimationFrame(restoreFrameRef.current)
        restoreFrameRef.current = null
      }
    }
  }, [conversationKey, moveTo, syncLayout])

  useLayoutEffect(() => {
    if (restoredKeyRef.current !== conversationKey) return
    const pendingTop = pendingRestoreTopRef.current
    if (pendingTop !== null) {
      const element = listRef.current
      if (!element) return
      const maximum = Math.max(0, element.scrollHeight - element.clientHeight)
      moveTo(element, Math.min(pendingTop, maximum))
      if (!restoringRef.current && maximum >= pendingTop) pendingRestoreTopRef.current = null
      return
    }
    if (!followsLatestRef.current) {
      const element = listRef.current
      const anchor = scrollPositions.get(conversationKey)?.anchor
      // Paging moves the anchor to another index. Streaming and appended replies
      // do not, so they skip layout reads here; the observer handles size changes.
      if (element && anchor && !isAnchorInPlace(element, anchor)) restoreReading(element)
      return
    }
    if (followFrameRef.current !== null) cancelAnimationFrame(followFrameRef.current)
    followFrameRef.current = requestAnimationFrame(() => {
      if (restoredKeyRef.current !== conversationKey || !followsLatestRef.current) return
      const element = listRef.current
      if (!element || isAnswering(element)) return
      moveTo(element, element.scrollHeight)
      scrollPositions.set(conversationKey, { scrollTop: element.scrollTop, atBottom: true })
      followFrameRef.current = null
    })

    return () => {
      if (followFrameRef.current !== null) {
        cancelAnimationFrame(followFrameRef.current)
        followFrameRef.current = null
      }
    }
  }, [contentRevision, conversationKey, moveTo, restoreReading])

  useLayoutEffect(() => {
    const element = listRef.current
    if (!element) return
    const sizes = new ResizeObserver(() => syncLayout(element))
    const observeRow = (row: Element) => sizes.observe(row, { box: 'border-box' })
    sizes.observe(element)
    // The list's own box does not grow with its content, so watch each row too.
    // Rows are bound once; afterwards only added and removed rows are touched.
    Array.from(element.children).forEach(observeRow)
    const rows = new MutationObserver((records) => {
      let removed = false
      for (const record of records) {
        record.removedNodes.forEach((node) => {
          if (!(node instanceof Element)) return
          sizes.unobserve(node)
          removed = true
        })
        record.addedNodes.forEach((node) => {
          if (node instanceof Element) observeRow(node)
        })
      }
      if (removed) {
        // A removed row reports no resize. Observing again requests one callback.
        sizes.unobserve(element)
        sizes.observe(element)
      }
    })
    rows.observe(element, { childList: true })
    return () => {
      rows.disconnect()
      sizes.disconnect()
    }
  }, [conversationKey, syncLayout])

  useLayoutEffect(
    () => () => {
      if (userScrollTimerRef.current !== null) window.clearTimeout(userScrollTimerRef.current)
      if (wheelFallbackFrameRef.current !== null) {
        cancelAnimationFrame(wheelFallbackFrameRef.current)
      }
      pendingWheelFallbackRef.current = null
    },
    [],
  )

  return {
    listRef,
    onScroll: (event) => rememberPosition(event.currentTarget),
    onWheel: handleWheel,
    onPointerDown: handlePointerDown,
    onTouchStart: beginUserScroll,
    followLatest,
  }
}

export function resetConversationScrollMemoryForTests(): void {
  scrollPositions.clear()
}
