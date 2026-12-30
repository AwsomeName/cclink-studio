import type { AgentContextUsageSnapshot } from '@shared/agent-protocol'
import type { AgentContextCompactionState, AgentConversationState } from './conversation-state'

/** Below this share the window is as full as before; saying "compacted" alone would mislead. */
const NOTICEABLE_REDUCTION = 0.05

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}m`
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`
  return String(Math.round(tokens))
}

/** What the user is told once a compaction finished: the measured effect, never just "done". */
export function compactionResultText({
  trigger,
  preTokens: before,
  postTokens: after,
}: Pick<AgentContextCompactionState, 'trigger' | 'preTokens' | 'postTokens'>): string {
  const done = trigger === 'auto' ? '上下文已自动压缩' : '上下文已压缩'
  if (after === null) return `${done}，新的占用会在下次回复后显示`
  if (before === null) return `${done}，当前占用 ${formatTokens(after)}`
  const change = `${formatTokens(before)} → ${formatTokens(after)}`
  return before - after < before * NOTICEABLE_REDUCTION
    ? `压缩已执行，但占用没有明显减少：${change}`
    : `${done}：${change}`
}

/** The first report after a compaction is its result. One captured earlier is the old window. */
export function nextContextUsage(
  { contextUsage: current, contextCompaction }: AgentConversationState,
  next: AgentContextUsageSnapshot | null,
): Partial<Pick<AgentConversationState, 'contextUsage' | 'contextCompaction'>> {
  if (next && current && next.capturedAt < current.capturedAt) return {}
  if (!next || contextCompaction.status !== 'completed' || contextCompaction.postTokens !== null)
    return { contextUsage: next }
  if (next.capturedAt < (contextCompaction.updatedAt ?? 0)) return {}
  return {
    contextUsage: next,
    contextCompaction: { ...contextCompaction, postTokens: next.totalTokens },
  }
}
