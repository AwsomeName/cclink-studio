import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEventHandler,
  type RefObject,
  type TouchEventHandler,
  type UIEventHandler,
  type WheelEventHandler,
} from 'react'
import { flushSync } from 'react-dom'
import { hasNewReply, lastReply, type ReplyPosition } from './conversation-entry'
import type { AgentPanelTimelineItem } from '../../components/agent-panel/agent-panel-view'

export const ConversationVisible = createContext(true)

interface ConversationEntry {
  items: AgentPanelTimelineItem[]
  entryRead?: () => Promise<void> | undefined
}

const BOTTOM_THRESHOLD = 48
const TOP_THRESHOLD = 120
const WHEEL_LINE_HEIGHT = 16
const scrollPositions = new Map<string, ConversationScrollPosition>()
const jumps = new WeakMap<Element, (scroll: () => void) => void>()

/** Scrolls to a row on request, and stays there instead of following the latest message. */
export function jumpInConversation(row: Element, scroll: () => void): void {
  const jump = row.parentElement && jumps.get(row.parentElement)
  if (jump) jump(scroll)
  else scroll()
}

function hasScrollableAncestor(
  target: EventTarget | null,
  boundary: HTMLElement,
  deltaY: number,
): boolean {
  let node =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  while (node && node !== boundary) {
    if (
      node.scrollHeight > node.clientHeight &&
      (deltaY < 0 ? node.scrollTop > 0 : node.scrollTop + node.clientHeight < node.scrollHeight) &&
      /auto|scroll/.test(getComputedStyle(node).overflowY || 'auto')
    )
      return true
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
  reply?: ReplyPosition
  anchor?: { id: string; offset: number; index: number }
}

export function savedConversationScroll(key: string): ConversationScrollPosition | undefined {
  return scrollPositions.get(key)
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
  // Only a question card or a status line is on screen. Measure from the reply above it.
  for (let i = Math.min(first, rows.length) - 1; i >= 0; i--) {
    const id = rows[i]!.getAttribute('data-scroll-message')
    if (id) return { id, offset: rows[i]!.getBoundingClientRect().top - top, index: i }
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
  /** Applies an update that adds rows above the current ones without moving what is on screen. */
  keepPosition: (update: () => void) => void
}

/** Keeps reading position per conversation and only follows output while already at the bottom. */
export function useConversationScroll(
  conversationKey: string,
  contentRevision: unknown,
  onReachTop?: () => void,
  entry?: ConversationEntry,
): ConversationScrollController {
  const active = useContext(ConversationVisible)
  const reply = entry && lastReply(entry.items)
  const latest = useRef({ entry, reply })
  useLayoutEffect(() => {
    latest.current = { entry, reply }
  })
  const activation = useRef<symbol | null>(null)
  const [readComplete, setReadComplete] = useState<symbol>()
  const listRef = useRef<HTMLDivElement>(null)
  const onReachTopRef = useRef(onReachTop)
  onReachTopRef.current = onReachTop
  const viewportRef = useRef<{ width: number; height: number; scrollHeight: number } | null>(null)
  // Where layout handling last left the list, to recognize scroll events it caused.
  const settledTopRef = useRef<number | null>(null)
  const lastScrollTopRef = useRef<number | null>(null)
  const followsLatestRef = useRef(true)
  const restoredKeyRef = useRef<string | null>(null)
  const firstRowRef = useRef<Element | null>(null)
  const restoringRef = useRef(false)
  const pendingRestoreTopRef = useRef<number | null>(null)
  const userScrollIntentRef = useRef<'wheel' | 'direct' | false>(false)
  const userScrollTimerRef = useRef<number | null>(null)
  const restoreFrameRef = useRef<number | null>(null)
  const followFrameRef = useRef<number | null>(null)
  const unmatchedScrollFrame = useRef<number | null>(null)
  const wheelFallbackFrameRef = useRef<number | null>(null)
  const pendingWheelFallbackRef = useRef<{
    startScrollTop: number
    bottom: number
    target: number
    moved: boolean
  } | null>(null)

  // Chromium may acknowledge a script write (both scroll and scrollend)
  // before committing the same input on the compositor. Keep the displacement
  // still outstanding, rather than assuming the next event is the native one.
  const fallbackWrite = useRef<{ top: number; delta: number; nativeTarget?: number } | null>(null)

  const clearUnmatchedScroll = useCallback(() => {
    if (unmatchedScrollFrame.current !== null) cancelAnimationFrame(unmatchedScrollFrame.current)
    unmatchedScrollFrame.current = null
  }, [])

  const moveTo = useCallback(
    (element: HTMLDivElement, top: number) => {
      fallbackWrite.current = null
      clearUnmatchedScroll()
      element.scrollTop = top
      settledTopRef.current = element.scrollTop
      lastScrollTopRef.current = element.scrollTop
    },
    [clearUnmatchedScroll],
  )

  const rememberPosition = useCallback(
    (element: HTMLDivElement) => {
      if (restoringRef.current || restoredKeyRef.current !== conversationKey) return
      const intended = userScrollIntentRef.current
      const viewport = viewportRef.current
      const previousTop = lastScrollTopRef.current ?? element.scrollTop
      // Keyboard scrolling, or a scrollbar held still for a while, has no recent
      // gesture. While reading, still move the anchor so that a later resize does
      // not jump back. Skip scrolls caused by restoring or by shrinking content.
      if (
        (!intended && followsLatestRef.current) ||
        (viewport &&
          element.scrollHeight < viewport.scrollHeight &&
          element.scrollTop <= previousTop &&
          isConversationNearBottom(element))
      )
        return
      // A layout-induced scroll can arrive before ResizeObserver, while a recent
      // wheel gesture is still marked active. It must not change reading intent.
      if (
        viewport &&
        (viewport.width !== element.clientWidth || viewport.height !== element.clientHeight)
      )
        return
      if (
        !element.clientHeight ||
        !element.clientWidth ||
        element.scrollTop === settledTopRef.current
      )
        return
      activation.current = null
      const atBottom = isConversationNearBottom(element)
      lastScrollTopRef.current = element.scrollTop
      settledTopRef.current = element.scrollTop
      pendingRestoreTopRef.current = null
      scrollPositions.set(conversationKey, {
        scrollTop: element.scrollTop,
        atBottom,
        reply: latest.current.reply ?? scrollPositions.get(conversationKey)?.reply,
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

  const cancelWheel = useCallback(() => {
    clearUnmatchedScroll()
    fallbackWrite.current = null
    if (wheelFallbackFrameRef.current !== null) cancelAnimationFrame(wheelFallbackFrameRef.current)
    wheelFallbackFrameRef.current = null
    pendingWheelFallbackRef.current = null
  }, [clearUnmatchedScroll])

  const beginUserScroll = useCallback(
    (source: 'wheel' | 'direct' = 'direct') => {
      if (source === 'direct') cancelWheel()
      activation.current = null
      if (restoreFrameRef.current !== null) cancelAnimationFrame(restoreFrameRef.current)
      restoreFrameRef.current = null
      restoringRef.current = false
      userScrollIntentRef.current = source
      if (userScrollTimerRef.current !== null) window.clearTimeout(userScrollTimerRef.current)
      userScrollTimerRef.current = null
      pendingRestoreTopRef.current = null
    },
    [cancelWheel],
  )

  const followLatest = useCallback(() => {
    activation.current = null
    pendingRestoreTopRef.current = null
    followsLatestRef.current = true
    const element = listRef.current
    if (!element) return
    moveTo(element, element.scrollHeight)
    scrollPositions.set(conversationKey, { scrollTop: element.scrollTop, atBottom: true })
  }, [conversationKey, moveTo])

  // Rows were added above. Everything measured against the old offsets moves along,
  // including input in progress.
  const shiftPosition = useCallback(
    (element: HTMLDivElement, shift: number) => {
      if (!shift) return
      const before = element.scrollTop
      element.scrollTop = before + shift
      const applied = element.scrollTop - before
      if (viewportRef.current) viewportRef.current.scrollHeight += shift
      if (!applied) return
      if (settledTopRef.current !== null) settledTopRef.current += applied
      if (lastScrollTopRef.current !== null) lastScrollTopRef.current += applied
      const saved = scrollPositions.get(conversationKey)
      if (saved) saved.scrollTop += applied
      const wheel = pendingWheelFallbackRef.current
      if (wheel) {
        wheel.startScrollTop += applied
        wheel.bottom += shift
        wheel.target += applied
      }
      const write = fallbackWrite.current
      if (write) {
        write.top += applied
        if (write.nativeTarget !== undefined) write.nativeTarget += applied
      }
    },
    [conversationKey],
  )

  // Waiting for ResizeObserver leaves a gap in which a wheel or scroll event sees the old
  // offset over older rows, and remembers those as the reading position.
  const keepPosition = useCallback(
    (update: () => void) => {
      const element = listRef.current
      const row = element?.firstElementChild
      if (!element || !row) return update()
      const before = row.getBoundingClientRect().top
      flushSync(update)
      firstRowRef.current = element.firstElementChild
      if (listRef.current !== element || !row.isConnected) return
      shiftPosition(element, row.getBoundingClientRect().top - before)
    },
    [shiftPosition],
  )

  const handleWheel = useCallback<WheelEventHandler<HTMLDivElement>>(
    (event) => {
      if (event.defaultPrevented || event.ctrlKey) return
      const element = event.currentTarget
      const deltaY = normalizeConversationWheelDelta(
        event.deltaY,
        event.deltaMode,
        element.clientHeight,
      )
      if (deltaY === 0) return
      activation.current = null
      if (hasScrollableAncestor(event.target, element, deltaY)) return
      if (!userScrollIntentRef.current) fallbackWrite.current = null
      beginUserScroll('wheel')
      if (
        deltaY < 0 &&
        element.scrollTop <= TOP_THRESHOLD &&
        (lastScrollTopRef.current ?? 0) <= TOP_THRESHOLD
      ) {
        onReachTopRef.current?.()
      }

      const pending = pendingWheelFallbackRef.current
      // Chromium can apply the delta on the compositor before dispatching wheel.
      // Compare against the last settled position, not just the event-time value.
      const start = lastScrollTopRef.current ?? element.scrollTop
      const batch = pending ?? {
        startScrollTop: start,
        bottom: element.scrollHeight - element.clientHeight,
        target: start,
        moved: false,
      }
      batch.moved ||=
        element.scrollTop !== batch.startScrollTop || unmatchedScrollFrame.current !== null
      clearUnmatchedScroll()
      batch.target = resolveConversationWheelFallbackScrollTop(batch.target, deltaY, element)
      const write = fallbackWrite.current
      if (write) {
        if (write.delta * deltaY < 0 || (!pending && write.nativeTarget !== undefined))
          fallbackWrite.current = null
        else write.nativeTarget = batch.target
      }
      pendingWheelFallbackRef.current = batch
      if (wheelFallbackFrameRef.current !== null) return

      wheelFallbackFrameRef.current = requestAnimationFrame(() => {
        wheelFallbackFrameRef.current = null
        const fallback = pendingWheelFallbackRef.current
        pendingWheelFallbackRef.current = null
        if (!fallback || restoredKeyRef.current !== conversationKey || listRef.current !== element)
          return
        if (
          !fallback.moved &&
          element.scrollTop === fallback.startScrollTop &&
          fallback.target !== element.scrollTop
        ) {
          element.scrollTop = fallback.target
          const top = element.scrollTop
          const delta = top - fallback.startScrollTop + (fallbackWrite.current?.delta ?? 0)
          fallbackWrite.current = { top, delta }
        }
        // Output can grow between the input and this frame. Evaluate the
        // user's bottom intent against the geometry that received the wheel.
        if (
          element.scrollHeight - element.clientHeight > fallback.bottom &&
          fallback.bottom - element.scrollTop <= BOTTOM_THRESHOLD &&
          !isAnswering(element)
        ) {
          followLatest()
        } else rememberPosition(element)
      })
    },
    [beginUserScroll, conversationKey, rememberPosition, followLatest, clearUnmatchedScroll],
  )

  const handlePointerDown = useCallback<PointerEventHandler<HTMLDivElement>>(
    (event) => {
      activation.current = null
      const bounds = event.currentTarget.getBoundingClientRect()
      if (event.clientX >= bounds.right - 18) beginUserScroll()
    },
    [beginUserScroll],
  )

  useLayoutEffect(() => {
    const element = listRef.current
    if (!element) return
    jumps.set(element, (scroll) => {
      beginUserScroll()
      scroll()
      rememberPosition(element)
    })
    return () => {
      jumps.delete(element)
    }
  }, [beginUserScroll, rememberPosition])

  const restoreReading = useCallback(
    (element: HTMLDivElement) => {
      const saved = scrollPositions.get(conversationKey)
      if (!saved?.anchor || !element.clientHeight || isAnswering(element)) return
      const top = readingTop(element, saved)
      if (Math.abs(element.scrollTop - top) >= 1) moveTo(element, top)
    },
    [conversationKey, moveTo],
  )

  // Sample only the read already started by this navigation (including parent
  // effects). Its completion is a one-shot boundary, never a timer or a revision.
  useEffect(() => {
    const token = activation.current
    if (!active || !token) return
    const started = latest.current.entry?.entryRead?.()
    queueMicrotask(() => {
      if (activation.current !== token) return
      const read = latest.current.entry?.entryRead?.() ?? started
      if (!read) return
      void read.then(
        () => {
          if (activation.current === token) setReadComplete(token)
        },
        () => {
          if (activation.current === token) activation.current = null
        },
      )
    })
  }, [active, conversationKey])

  useLayoutEffect(() => {
    if (!readComplete || readComplete !== activation.current) return
    activation.current = null
    const saved = scrollPositions.get(conversationKey)
    if (entry && !saved?.atBottom && hasNewReply(saved?.reply, reply, entry.items)) followLatest()
  }, [readComplete, conversationKey, followLatest])

  // The single response to any viewport or content size change.
  const syncLayout = useCallback(
    (element: HTMLDivElement) => {
      const previous = viewportRef.current
      viewportRef.current = {
        width: element.clientWidth,
        height: element.clientHeight,
        scrollHeight: element.scrollHeight,
      }
      if (pendingWheelFallbackRef.current) return
      if (
        restoredKeyRef.current !== conversationKey ||
        restoringRef.current ||
        element.clientHeight === 0 ||
        element.clientWidth === 0 ||
        isAnswering(element)
      )
        return
      // Only a reader already following the latest message should move with it.
      if (!followsLatestRef.current) {
        // ResizeObserver can run before the scroll event for a user scroll.
        // Do not snap back to a stale anchor when the scroll was not a clamp.
        if (
          previous &&
          previous.width === element.clientWidth &&
          previous.height === element.clientHeight &&
          element.scrollHeight >= previous.scrollHeight &&
          settledTopRef.current !== null &&
          element.scrollTop !== settledTopRef.current
        ) {
          rememberPosition(element)
          return
        }
        settledTopRef.current = element.scrollTop
        return restoreReading(element)
      }
      moveTo(element, element.scrollHeight)
      scrollPositions.set(conversationKey, { scrollTop: element.scrollTop, atBottom: true })
    },
    [conversationKey, moveTo, rememberPosition, restoreReading],
  )

  useLayoutEffect(() => {
    const element = listRef.current
    if (!active || !element) return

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
    const previous = scrollPositions.get(conversationKey)
    const { entry, reply } = latest.current
    const saved = entry && hasNewReply(previous?.reply, reply, entry.items) ? undefined : previous
    activation.current = saved && !saved.atBottom && entry?.entryRead ? Symbol() : null
    const keyDown = (event: KeyboardEvent) => {
      activation.current = null
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key))
        beginUserScroll()
    }
    element.addEventListener('keydown', keyDown, true)
    restoringRef.current = true
    pendingRestoreTopRef.current =
      saved && !saved.atBottom && !saved.anchor ? saved.scrollTop : null
    moveTo(element, readingTop(element, saved))
    followsLatestRef.current = saved?.atBottom ?? true
    if (previous && !saved) {
      scrollPositions.set(conversationKey, { scrollTop: element.scrollTop, atBottom: true })
    }
    restoredKeyRef.current = conversationKey

    // Two frames cover deferred workspace hydration without treating our own scroll as user intent.
    restoreFrameRef.current = requestAnimationFrame(() => {
      if (restoredKeyRef.current !== conversationKey) return
      if (!isAnswering(element) && !followsLatestRef.current)
        moveTo(element, readingTop(element, saved))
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
      activation.current = null
      restoredKeyRef.current = null
      element.removeEventListener('keydown', keyDown, true)
      cancelWheel()
      if (userScrollTimerRef.current !== null) window.clearTimeout(userScrollTimerRef.current)
      if (restoreFrameRef.current !== null) {
        cancelAnimationFrame(restoreFrameRef.current)
        restoreFrameRef.current = null
      }
    }
  }, [active, conversationKey, moveTo, syncLayout, beginUserScroll, cancelWheel])

  useLayoutEffect(() => {
    const list = listRef.current
    const oldFirst = firstRowRef.current
    const first = list?.firstElementChild ?? null
    firstRowRef.current = first
    if (restoredKeyRef.current !== conversationKey) return
    if (pendingWheelFallbackRef.current) {
      // The anchor does not include this wheel event yet, so it cannot be restored.
      // Move by the height of an older page that arrived in the meantime instead.
      if (list && first && oldFirst && oldFirst !== first && oldFirst.parentElement === list)
        shiftPosition(
          list,
          oldFirst.getBoundingClientRect().top - first.getBoundingClientRect().top,
        )
      return
    }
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
      if (
        restoredKeyRef.current !== conversationKey ||
        !followsLatestRef.current ||
        pendingWheelFallbackRef.current
      )
        return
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
  }, [active, contentRevision, conversationKey, moveTo, restoreReading, shiftPosition])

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

  return {
    listRef,
    onScroll: (event) => {
      const element = event.currentTarget
      const pending = pendingWheelFallbackRef.current
      const write = fallbackWrite.current
      if (write?.nativeTarget !== undefined) {
        // Input overlapped an outstanding write. Either wheel can arrive first.
        // Leave smooth movement alone unless their combined displacement matches.
        const duplicate = resolveConversationWheelFallbackScrollTop(
          write.nativeTarget,
          write.delta,
          element,
        )
        if (element.scrollTop === duplicate && duplicate !== write.nativeTarget) {
          element.scrollTop = write.nativeTarget
          fallbackWrite.current = null
        }
      } else if (write) {
        const moved = element.scrollTop - write.top
        if (!moved) return
        if (moved * write.delta > 0) {
          const duplicate = Math.sign(moved) * Math.min(Math.abs(moved), Math.abs(write.delta))
          write.delta -= duplicate
          if (!write.delta) fallbackWrite.current = null
          element.scrollTop -= duplicate
          if (duplicate === moved) return
        }
        fallbackWrite.current = null
      }
      if (pending) {
        if (element.scrollTop !== pending.startScrollTop) pending.moved = true
      } else if (
        userScrollIntentRef.current !== 'direct' &&
        element.scrollTop !== lastScrollTopRef.current &&
        unmatchedScrollFrame.current === null
      ) {
        // A scroll notification itself can precede wheel in this input frame.
        unmatchedScrollFrame.current = requestAnimationFrame(() => {
          unmatchedScrollFrame.current = null
        })
      }
      rememberPosition(element)
    },
    onWheel: handleWheel,
    onPointerDown: handlePointerDown,
    onTouchStart: () => beginUserScroll(),
    followLatest,
    keepPosition,
  }
}

export function resetConversationScrollMemoryForTests(): void {
  scrollPositions.clear()
}
