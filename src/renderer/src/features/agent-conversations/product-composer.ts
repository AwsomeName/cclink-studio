import { parseProductMessage, withProductTarget } from '@shared/message-parts'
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
  return context && text ? withProductTarget(text, context) : text
}

/** A waiting message may only return to the composer of the object it was written for. */
export function queuedEditBlock(content: string, context?: ProductContext): string | null {
  const { target } = parseProductMessage(content)
  if (target?.target === context?.target && (target?.round ?? null) === (context?.round ?? null))
    return null
  return target
    ? `这条消息属于「${target.name} · ${target.round ?? '未分轮'}」，请先定位到该对象再编辑`
    : '这条消息属于普通会话，请先离开 App 开发标签再编辑'
}
