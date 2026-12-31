import { useEffect, useState } from 'react'
import { savedConversationScroll } from './use-conversation-scroll'

export const INITIAL_TIMELINE_ITEMS = 16
const BATCH_ITEMS = 12
// The scroll controller settles its restored position over the first two frames.
const FIRST_BATCH_DELAY_MS = 60
const BATCH_DELAY_MS = 16

/** Index of the first item to show when a conversation opens. Zero shows everything. */
export function initialTimelineStart(scrollKey: string, ids: string[]): number {
  const tail = Math.max(0, ids.length - INITIAL_TIMELINE_ITEMS)
  const saved = savedConversationScroll(scrollKey)
  if (!tail || !saved || saved.atBottom) return tail
  // A pixel position only makes sense in the complete list.
  if (!saved.anchor) return 0
  const anchor = ids.indexOf(saved.anchor.id)
  return anchor < 0 ? tail : Math.max(0, Math.min(tail, anchor - 4))
}

/**
 * Laying out a whole long conversation blocks the screen when switching projects. Show the
 * part being read first, then prepend older items in small batches. The scroll controller
 * keeps the reading position, as it does when remote history is paged in.
 */
export function useProgressiveTimelineStart(
  scrollKey: string,
  items: { id: string; message?: { id: string } }[],
): number {
  // Remember the item, not its index: paging and new replies move indexes.
  const [firstId, setFirstId] = useState(() => {
    const start = initialTimelineStart(
      scrollKey,
      items.map((item) => item.message?.id ?? item.id),
    )
    return start > 0 ? items[start]!.id : null
  })
  const [first] = useState(firstId)
  const start =
    firstId === null
      ? 0
      : Math.max(
          0,
          items.findIndex((item) => item.id === firstId),
        )
  const nextId = start > BATCH_ITEMS ? items[start - BATCH_ITEMS]!.id : null

  useEffect(() => {
    if (firstId === null) return
    const timer = window.setTimeout(
      () => setFirstId(nextId),
      firstId === first ? FIRST_BATCH_DELAY_MS : BATCH_DELAY_MS,
    )
    return () => window.clearTimeout(timer)
  }, [first, firstId, nextId])
  return start
}
