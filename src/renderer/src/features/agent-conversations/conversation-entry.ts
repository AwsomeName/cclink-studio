import type { AgentPanelTimelineItem } from '../../components/agent-panel/agent-panel-view'

// Only navigation reads participate. Do not subscribe the reader to subsequent
// stream refreshes, paging or reconnects, even when they return the same data.
const opening = new Map<string, Promise<void>>()

export function trackConversationEntry(
  workspace: string | null,
  session: string | null,
  read: Promise<void>,
): Promise<void> {
  const key = JSON.stringify([workspace, session])
  read = Promise.resolve(read)
  opening.set(key, read)
  const release = () => {
    if (opening.get(key) === read) opening.delete(key)
  }
  void read.then(release, release)
  return read
}

export function conversationEntryRead(workspace: string | null, session?: string | null) {
  return (
    opening.get(JSON.stringify([workspace, session])) ??
    opening.get(JSON.stringify([workspace, null]))
  )
}

export interface ReplyPosition {
  id: string
  timestamp: number
  streaming: boolean
  prompt?: boolean
}

type MessageRow = Extract<AgentPanelTimelineItem, { kind: 'message' }>
function replyId(row: MessageRow) {
  return JSON.stringify([row.conversationId, row.message.id])
}

export function lastReply(items: AgentPanelTimelineItem[]): ReplyPosition | undefined {
  // A long first prompt can already be scrolled before the first reply arrives.
  const row =
    items.findLast(
      (item): item is MessageRow => item.kind === 'message' && item.message.role === 'assistant',
    ) ??
    items.findLast(
      (item): item is MessageRow => item.kind === 'message' && item.message.role === 'user',
    )
  if (!row) return
  return {
    id: replyId(row),
    timestamp: row.message.timestamp,
    streaming: !!row.message.isStreaming,
    prompt: row.message.role === 'user',
  }
}

export function hasNewReply(
  previous: ReplyPosition | undefined,
  next: ReplyPosition | undefined,
  items: AgentPanelTimelineItem[],
): boolean {
  if (!previous || !next || next.prompt) return false
  if (previous.id === next.id) return previous.streaming && !next.streaming
  // A truncated snapshot can expose an older tail. Require either forward
  // ordering in the same window, or a strictly newer turn in a disjoint one.
  const prior = items.findLastIndex(
    (item) => item.kind === 'message' && replyId(item) === previous.id,
  )
  if (prior < 0) return previous.timestamp > 0 && next.timestamp > previous.timestamp
  return items.findLastIndex((item) => item.kind === 'message' && replyId(item) === next.id) > prior
}
