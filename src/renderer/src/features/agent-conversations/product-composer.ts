import { draftMaterial, restoreMaterial } from './composer-material'
import type { AgentConversationState } from './conversation-state'

export interface ProductContext {
  checking?: boolean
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
    return old?.path === next?.path && old?.name === next?.name && old?.checking === next?.checking
      ? chat
      : { ...chat, productContext: next }
  }
  const attachments = { ...chat.productAttachments }
  const previous = old?.key ?? ''
  const target = next?.key ?? ''
  const material = draftMaterial(chat)
  if (material.pendingImages?.length || material.mountedResources.length)
    attachments[previous] = material
  else delete attachments[previous]
  const restored = restoreMaterial(chat, attachments[target])
  delete attachments[target]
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
    ...restored,
    productAttachments: Object.keys(attachments).length ? attachments : undefined,
    productBaseInput: next ? general : undefined,
    productContext: next,
    productDrafts: Object.keys(drafts).length ? drafts : undefined,
  }
}

// Capture once before queueing. A later selection must not retarget queued text.
export function productMessage(text: string, context?: ProductContext) {
  if (!context || !text) return text
  const { name, path, round, target } = context
  const suffix =
    '\n\n〔App 开发 · 当前讨论对象，仅供定位〕' + JSON.stringify({ name, path, round, target })
  return text.endsWith(suffix) ? text : text + suffix
}
