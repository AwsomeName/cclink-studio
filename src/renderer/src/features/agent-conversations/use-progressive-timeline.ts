import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { hasNewReply, lastReply } from './conversation-entry'
import { savedConversationScroll } from './use-conversation-scroll'
import type { AgentPanelTimelineItem } from '../../components/agent-panel/agent-panel-view'

export const INITIAL_TIMELINE_ITEMS = 16
const BATCH_ITEMS = 12
const CONTEXT_ITEMS = 4

interface TimelineItem {
  id: string
  kind?: string
  conversationId?: string
  message?: { id: string; role?: string; timestamp?: number; isStreaming?: boolean }
}

const messageIndex = (items: TimelineItem[], id: string) =>
  items.findIndex((item) => (item.message?.id ?? item.id) === id)

function hasUnreadReply(items: TimelineItem[], saved: ReturnType<typeof savedConversationScroll>) {
  if (!saved?.reply) return false
  const typed = items as AgentPanelTimelineItem[]
  return hasNewReply(saved.reply, lastReply(typed), typed)
}

/** Index of the first item to show when a conversation opens. Zero shows everything. */
export function initialTimelineStart(scrollKey: string, items: TimelineItem[]): number {
  const tail = Math.max(0, items.length - INITIAL_TIMELINE_ITEMS)
  const saved = savedConversationScroll(scrollKey)
  if (!tail || !saved || saved.atBottom || hasUnreadReply(items, saved)) return tail
  // A pixel position only makes sense in the complete list.
  if (!saved.anchor) return 0
  const anchor = messageIndex(items, saved.anchor.id)
  return anchor < 0 ? tail : Math.max(0, Math.min(tail, anchor - CONTEXT_ITEMS))
}

type Reveal = (surface: string, conversationId: string, messageId: string) => void
const timelines = new Set<Reveal>()

/** Renders a message that may still be above the loaded part, so that it can be scrolled to. */
export const revealTimelineMessage: Reveal = (...target) =>
  timelines.forEach((reveal) => reveal(...target))

/**
 * Laying out a whole long conversation blocks the screen when switching projects. Show only
 * the part being read, and add older items when the reader comes within a screen of the top.
 * `prepend` must keep the reading position in the same step, as the user is still scrolling.
 */
export function useProgressiveTimelineStart(
  surface: string,
  timelineKey: string,
  items: TimelineItem[],
  listRef: RefObject<HTMLDivElement | null>,
  prepend: (update: () => void) => void,
): number {
  const scrollKey = `${surface}:${timelineKey}`
  // Remember the item, not its index: paging and new replies move indexes.
  // Null shows everything. Undefined waits for the first items to arrive.
  const [firstId, setFirstId] = useState<string | null>()
  let start = firstId ? items.findIndex((item) => item.id === firstId) : 0
  let next = start
  if (items.length && (firstId === undefined || start < 0)) {
    next = initialTimelineStart(scrollKey, items)
  } else if (start > 0) {
    // After a reconnect the row being read can come back above the part on screen.
    const saved = savedConversationScroll(scrollKey)
    const anchor =
      saved?.anchor && !hasUnreadReply(items, saved) ? messageIndex(items, saved.anchor.id) : -1
    if (anchor >= 0 && anchor < start) next = Math.max(0, anchor - CONTEXT_ITEMS)
  }
  if (items.length && (firstId === undefined || next !== start)) {
    start = next
    setFirstId(start > 0 ? items[start]!.id : null)
  }
  start = Math.max(0, start)

  const latest = useRef({ items, start })
  useLayoutEffect(() => {
    latest.current = { items, start }
  })

  useEffect(() => {
    const list = listRef.current
    if (!list || start === 0) return
    let frame: number | null = null
    const check = () => {
      frame ??= requestAnimationFrame(() => {
        frame = null
        // A hidden list has no height. It reports a new size once it is shown.
        if (!list.clientHeight || list.scrollTop >= list.clientHeight) return
        const { items, start } = latest.current
        if (start <= 0) return
        const next = Math.max(0, start - BATCH_ITEMS)
        prepend(() => setFirstId(next > 0 ? items[next]!.id : null))
      })
    }
    check()
    list.addEventListener('scroll', check)
    const resize = new ResizeObserver(check)
    resize.observe(list)
    return () => {
      if (frame !== null) cancelAnimationFrame(frame)
      list.removeEventListener('scroll', check)
      resize.disconnect()
    }
  }, [listRef, prepend, start])

  useEffect(() => {
    const reveal: Reveal = (targetSurface, conversationId, messageId) => {
      if (targetSurface !== surface) return
      const { items, start } = latest.current
      const index = items.findIndex(
        (item) => item.conversationId === conversationId && item.message?.id === messageId,
      )
      if (index < 0 || index >= start) return
      const next = Math.max(0, index - CONTEXT_ITEMS)
      prepend(() => setFirstId(next > 0 ? items[next]!.id : null))
    }
    timelines.add(reveal)
    return () => {
      timelines.delete(reveal)
    }
  }, [surface, prepend])
  return start
}
