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
const WHEEL_LINE_HEIGHT = 16
const scrollPositions = new Map<string, ConversationScrollPosition>()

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

function readingTop(list: HTMLDivElement, position?: ConversationScrollPosition) {
  const anchor = position?.anchor
  if (anchor) {
    for (let i = 0; i < list.children.length; i++) {
      const row = list.children[i]!
      if (row.getAttribute('data-scroll-message') === anchor.id) {
        anchor.index = i
        return (
          list.scrollTop +
          row.getBoundingClientRect().top -
          list.getBoundingClientRect().top -
          anchor.offset
        )
      }
    }
    // The previous page may be absent after reconnect. Show the latest available
    // messages until the anchor returns or the user chooses a different position.
    anchor.index = -1
    return resolveConversationScrollTop(undefined, list)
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
): ConversationScrollController {
  const listRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<{ width: number; height: number } | null>(null)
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

  const rememberPosition = useCallback(
    (element: HTMLDivElement) => {
      if (restoringRef.current || !userScrollIntentRef.current) return
      const viewport = viewportRef.current
      // A layout-induced scroll can arrive before ResizeObserver, while a recent
      // wheel gesture is still marked active. It must not change reading intent.
      if (
        viewport &&
        (viewport.width !== element.clientWidth || viewport.height !== element.clientHeight)
      )
        return
      const atBottom = isConversationNearBottom(element)
      pendingRestoreTopRef.current = null
      scrollPositions.set(conversationKey, {
        scrollTop: element.scrollTop,
        atBottom,
        anchor: atBottom ? undefined : readingAnchor(element),
      })
      followsLatestRef.current = atBottom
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
      beginUserScroll()
      if (event.defaultPrevented) return
      const element = event.currentTarget
      const deltaY = normalizeConversationWheelDelta(
        event.deltaY,
        event.deltaMode,
        element.clientHeight,
      )
      if (deltaY === 0) return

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
    element.scrollTop = element.scrollHeight
    scrollPositions.set(conversationKey, { scrollTop: element.scrollTop, atBottom: true })
  }, [conversationKey])

  const restoreAfterPaging = useCallback(
    (element: HTMLDivElement) => {
      const saved = scrollPositions.get(conversationKey)
      const anchor = saved?.anchor
      // Ordinary streaming and appended replies leave the reading row in place.
      if (
        !anchor ||
        element.children[anchor.index]?.getAttribute('data-scroll-message') === anchor.id
      )
        return
      if (!element.clientHeight || isAnswering(element)) return
      const top = readingTop(element, saved)
      if (Math.abs(element.scrollTop - top) >= 1) element.scrollTop = top
    },
    [conversationKey],
  )

  useLayoutEffect(() => {
    const element = listRef.current
    if (!element) return

    viewportRef.current = { width: element.clientWidth, height: element.clientHeight }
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
    element.scrollTop = readingTop(element, saved)
    followsLatestRef.current = saved?.atBottom ?? true
    restoredKeyRef.current = conversationKey

    // Two frames cover deferred workspace hydration without treating our own scroll as user intent.
    restoreFrameRef.current = requestAnimationFrame(() => {
      if (restoredKeyRef.current !== conversationKey) return
      if (!isAnswering(element)) element.scrollTop = readingTop(element, saved)
      restoreFrameRef.current = requestAnimationFrame(() => {
        if (restoredKeyRef.current !== conversationKey) return
        restoringRef.current = false
        const pendingTop = pendingRestoreTopRef.current
        const maximum = Math.max(0, element.scrollHeight - element.clientHeight)
        if (pendingTop !== null && maximum >= pendingTop) pendingRestoreTopRef.current = null
        restoreFrameRef.current = null
      })
    })

    return () => {
      if (restoreFrameRef.current !== null) {
        cancelAnimationFrame(restoreFrameRef.current)
        restoreFrameRef.current = null
      }
    }
  }, [conversationKey])

  useLayoutEffect(() => {
    if (restoredKeyRef.current !== conversationKey) return
    const pendingTop = pendingRestoreTopRef.current
    if (pendingTop !== null) {
      const element = listRef.current
      if (!element) return
      const maximum = Math.max(0, element.scrollHeight - element.clientHeight)
      element.scrollTop = Math.min(pendingTop, maximum)
      if (!restoringRef.current && maximum >= pendingTop) pendingRestoreTopRef.current = null
      return
    }
    if (!followsLatestRef.current) {
      const element = listRef.current
      if (element) restoreAfterPaging(element)
      return
    }
    if (followFrameRef.current !== null) cancelAnimationFrame(followFrameRef.current)
    followFrameRef.current = requestAnimationFrame(() => {
      if (restoredKeyRef.current !== conversationKey || !followsLatestRef.current) return
      const element = listRef.current
      if (!element || isAnswering(element)) return
      element.scrollTop = element.scrollHeight
      scrollPositions.set(conversationKey, { scrollTop: element.scrollTop, atBottom: true })
      followFrameRef.current = null
    })

    return () => {
      if (followFrameRef.current !== null) {
        cancelAnimationFrame(followFrameRef.current)
        followFrameRef.current = null
      }
    }
  }, [contentRevision, conversationKey, restoreAfterPaging])

  useLayoutEffect(() => {
    const element = listRef.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      viewportRef.current = { width: element.clientWidth, height: element.clientHeight }
      // Composer growth changes the viewport without changing message content.
      // Only a reader already following the latest message should move with it.
      if (
        restoredKeyRef.current !== conversationKey ||
        restoringRef.current ||
        isAnswering(element) ||
        element.clientHeight === 0 ||
        element.clientWidth === 0
      )
        return
      if (!followsLatestRef.current) return restoreAfterPaging(element)
      element.scrollTop = element.scrollHeight
      scrollPositions.set(conversationKey, { scrollTop: element.scrollTop, atBottom: true })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [conversationKey, restoreAfterPaging])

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
