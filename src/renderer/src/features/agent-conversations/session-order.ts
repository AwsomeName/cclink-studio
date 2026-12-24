import { comparePinOrder } from './session-pins'
import { sessionTimeMs } from './session-sidebar-primitives'

/** Keyed by the immutable messages array, so only sessions whose history changed are rescanned. */
const lastUserAtCache = new WeakMap<object, number>()

/**
 * Newest message the user sent, in ms; 0 if none. Local messages carry `role`, CCLink messages
 * carry `type` and may arrive out of order, so take the maximum rather than the last one.
 */
export function lastUserMessageAt(
  messages?: readonly { role?: string; type?: string; timestamp: number }[],
): number {
  if (!messages) return 0
  const cached = lastUserAtCache.get(messages)
  if (cached !== undefined) return cached

  let latest = 0
  for (const { role, type, timestamp } of messages) {
    if ((role === 'user' || type === 'user') && Number.isFinite(timestamp)) {
      latest = Math.max(latest, sessionTimeMs(timestamp))
    }
  }
  lastUserAtCache.set(messages, latest)
  return latest
}

/**
 * Only creating a session or sending a message moves it. Run state and `updatedAt` never do;
 * without loaded history the creation time is the stable fallback. Archives keep their last update.
 * `lastUserAt` is already in ms.
 */
export function sessionSortTime(
  session: { createdAt: number; updatedAt: number },
  archived: boolean,
  lastUserAt = 0,
): number {
  return archived
    ? sessionTimeMs(session.updatedAt)
    : Math.max(sessionTimeMs(session.createdAt), lastUserAt)
}

/** `sessionSortTime` of a local conversation, whose full history is always loaded. */
export function localSessionSortTime(conversation: {
  createdAt: number
  updatedAt: number
  archivedAt?: number | null
  messages: Parameters<typeof lastUserMessageAt>[0]
}): number {
  return sessionSortTime(
    conversation,
    !!conversation.archivedAt,
    lastUserMessageAt(conversation.messages),
  )
}

/** Manual pins first, then `sortedAt` from `sessionSortTime`. */
export function sortedSessionRows<T extends { id: string; sortedAt: number; pinOrder?: number }>(
  rows: readonly T[],
): T[] {
  return [...rows].sort(
    (a, b) =>
      comparePinOrder(a.pinOrder, b.pinOrder) ||
      b.sortedAt - a.sortedAt ||
      a.id.localeCompare(b.id),
  )
}
