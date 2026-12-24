import type { AgentConversationState } from './conversation-state'

export interface ProductContext {
  key: string
  target: string
  name: string
  path: string
  round: string | null
}

// Keep ordinary and product drafts in the same workspace conversation snapshot.
// The active scope is ephemeral: only a freshly verified selection may restore it.
export function switchProductComposer(
  chat: AgentConversationState,
  next?: ProductContext,
): AgentConversationState {
  const old = chat.productContext
  if (old?.key === next?.key) {
    return old?.path === next?.path && old?.name === next?.name
      ? chat
      : { ...chat, productContext: next }
  }
  const drafts = { ...chat.productDrafts }
  if (old) {
    if (chat.input) drafts[old.key] = chat.input
    else delete drafts[old.key]
  }
  const general = old ? (chat.productBaseInput ?? '') : chat.input
  const input = next ? (drafts[next.key] ?? '') : general
  if (next) delete drafts[next.key]
  return {
    ...chat,
    input,
    productBaseInput: next ? general : undefined,
    productContext: next,
    productDrafts: Object.keys(drafts).length ? drafts : undefined,
  }
}

// Capture once before queueing. A later selection must not retarget queued text.
export function productMessage(text: string, context?: ProductContext) {
  if (!context || !text) return text
  const { name, path, round, target } = context
  return (
    text +
    '\n\n〔App 开发 · 当前讨论对象，仅供定位〕' +
    JSON.stringify({ name, path, round, target })
  )
}
