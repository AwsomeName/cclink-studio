import { useState, useEffect } from 'react'
import type { ReviewRow } from '@shared/ai-review'
import { useAgentStore } from '../stores/agent-store'

import { MemoryProposal } from '../features/personal-memory/MemoryProposal'
export function AiReviews({ conversationId }: { conversationId?: string }) {
  return (
    <>
      {conversationId && <MemoryProposal conversation={conversationId} />}
      <ReviewList conversationId={conversationId} />
    </>
  )
}
function ReviewList({ conversationId }: { conversationId?: string }) {
  const [rows, setRows] = useState<ReviewRow[] | null>()
  // A result belongs to the turn that caused it; under a later turn it would read as that turn's.
  const turnStart = useAgentStore((state) =>
    conversationId
      ? (state.conversations[conversationId]?.messages.findLast(
          (message) => message.role === 'user',
        )?.timestamp ?? 0)
      : 0,
  )
  useEffect(() => {
    const api = window.cclinkStudio?.agent
    if (!api?.onReviewsChanged) return
    let generation = 0
    function refresh() {
      const id = ++generation
      void api.listReviews().then(
        (data) => {
          if (id === generation) setRows(data)
        },
        () => {
          if (id === generation) setRows(null)
        },
      )
    }
    const off = api.onReviewsChanged(refresh)
    refresh()
    return () => {
      generation++
      off()
    }
  }, [])
  if (!rows)
    return conversationId ? null : (
      <p className="agent-capabilities-note">
        {rows === null ? '无法读取 AI 审核记录' : '正在读取…'}
      </p>
    )
  // A conversation shows what is being reviewed now, or else only the latest result.
  const own = rows.filter((r) => r.conversationId === conversationId && r.time >= turnStart)
  const pending = own.filter((r) => r.decision === 'pending')
  const visible = !conversationId ? rows : pending.length ? pending : own.slice(0, 1)
  if (!visible.length)
    return conversationId ? null : <p className="agent-capabilities-note">暂无 AI 审核记录</p>
  return (
    <div
      className={conversationId ? 'ai-reviews ai-reviews-inline' : 'ai-reviews'}
      aria-live="polite"
    >
      {visible.map((r, i) => (
        <div key={i} className="ai-review-row" data-decision={r.decision}>
          <span className="ai-review-decision">
            {r.decision === 'pending'
              ? 'AI 正在审核…'
              : r.decision === 'allow'
                ? 'AI 审核：已允许'
                : 'AI 审核：已拒绝'}
          </span>
          {r.decision === 'pending' ? ` ${r.tool}` : ` ${r.reason}`}
          {!conversationId && (
            <div className="ai-review-detail">
              {new Date(r.time).toLocaleString()} · {r.tool}
              {r.summary ? ` · ${r.summary}` : ''}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
