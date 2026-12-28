/** Reserved historical IDs must never be opened as ordinary or managed sessions. */
export const isOwnerConversationId = (id: string | null | undefined) => !!id?.startsWith('owner-')

// owner-desk-<ownerId> is an Owner's 总台, not an affair conversation.
const OWNER_CONVERSATION = /^owner-(?!desk-)(.+)-(main|chat|[a-z])$/
/** The affair and session a conversation id belongs to, if it is an Owner conversation. */
export function parseOwnerConversation(
  id: string | null | undefined,
): { affairId: string; mode: string } | null {
  const match = id ? OWNER_CONVERSATION.exec(id) : null
  return match ? { affairId: match[1], mode: match[2] } : null
}
