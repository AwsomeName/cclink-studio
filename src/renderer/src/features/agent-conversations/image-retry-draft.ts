import { parseMessageParts } from '@shared/message-parts'
import { editableBoundText } from './bound-tab-context'
import { switchProductComposer, type ProductContext } from './product-composer'
import { recoverConversationDraft } from './conversation-submission'
import { pauseReplacements } from './conversation-queue'
import { isRetryableAttachment, isTransientMount } from './payload'
import type { AgentImageAttachment } from '@shared/ipc/agent'
import { conversationQueueContextKey, type AgentConversationState } from './conversation-state'
import type { AgentMountedResource } from '../../types'

/** Both IPC rejection and a later Runtime error restore through the same draft rules. */
export function restoreFailedDraft(
  conversation: AgentConversationState,
  content: string,
  images: AgentImageAttachment[],
  mountedResources: AgentMountedResource[],
  contextKey: string,
  browserTargetLost = false,
  originalInput = content,
  origin?: ProductContext | null,
  reference?: import('./message-reference').MessageReference,
): AgentConversationState {
  // A late rejection must go through the sending object's composer, even
  // after the user has switched to a blank page or a normal conversation.
  if (origin !== undefined && origin?.key !== conversation.productContext?.key) {
    const scoped = switchProductComposer(conversation, origin ?? undefined)
    const restored = restoreFailedDraft(
      scoped,
      content,
      images,
      mountedResources,
      contextKey,
      browserTargetLost,
      originalInput,
      undefined,
      reference,
    )
    return switchProductComposer(restored, conversation.productContext)
  }
  const cleared = { ...conversation, activeImageDraft: undefined }
  const containsDraft = (text: string, attachments: AgentImageAttachment[]): boolean =>
    text.trim() === content.trim() &&
    images.length > 0 &&
    images.every((image) => attachments.some((attachment) => attachment.id === image.id))
  if (
    containsDraft(conversation.input, conversation.pendingImages ?? []) ||
    conversation.queuedMessages?.some((item) => containsDraft(item.content, item.pendingImages))
  )
    return cleared

  // Persistent mounts stay in the composer after sending. They are safe to restore
  // only if unchanged; a newly mounted file/browser is also a newer draft.
  const { draft, items } = recoverConversationDraft(
    {
      id: crypto.randomUUID(),
      content,
      createdAt: Date.now(),
      contextKey,
      reference,
      ...(browserTargetLost ? { browserTargetLost } : {}),
      mountedResources,
      pendingImages: images,
    },
    { text: conversation.input, images: conversation.pendingImages },
    conversation.queuedMessages,
    {
      imageScope: 'local:' + conversation.id,
      contextChanged:
        // The composer would resolve the currently open version on Enter. A failed
        // attachment with a captured prompt belongs in the paused queue instead.
        ((images.length > 0 || mountedResources.some(isRetryableAttachment)) &&
          editableBoundText(content, conversation.id) !== content) ||
        conversationQueueContextKey(conversation) !== contextKey ||
        JSON.stringify(conversation.mountedResources) !==
          JSON.stringify(mountedResources.filter((resource) => !isTransientMount(resource))),
    },
  )
  return {
    ...cleared,
    ...(draft
      ? { input: originalInput, pendingImages: draft.images, mountedResources }
      : { queuedMessages: items }),
    messageQueuePauseReason:
      !draft || conversation.queuedMessages?.length
        ? '发送失败，请检查后重试'
        : (conversation.messageQueuePauseReason ?? null),
  }
}

/** Recover once, using the original message preview bytes; never overwrite a newer draft. */
export function recoverFailedImageDraft(
  conversation: AgentConversationState,
  runId: string | null | undefined,
): AgentConversationState {
  const retry = conversation.activeImageDraft
  if (!retry || retry.runId !== runId) return conversation
  const cleared = { ...conversation, activeImageDraft: undefined }
  const message = conversation.messages.find((item) => item.id === retry.messageId)
  const images = previewImages(message?.resources ?? [])
  if (
    !message ||
    !images ||
    (!images.length &&
      !retry.mountedResources.some(isRetryableAttachment) &&
      !parseMessageParts(retry.text ?? message.rawText ?? '').refs.length)
  )
    return cleared
  const origin = retry.queueOrigin
  if (origin) {
    // A queued send always goes back to its own row, even with an empty composer.
    // IPC rejection may already have put it there before the terminal event.
    if (
      conversation.archivedAt ||
      conversation.queuedMessages?.some((item) => item.id === origin.id)
    )
      return cleared
    const [item] = pauseReplacements([{ ...origin, pendingImages: images }], true)
    return {
      ...cleared,
      queuedMessages: [
        {
          ...item,
          contextKey: retry.contextKey,
          mountedResources: retry.mountedResources,
          browserTargetLost: retry.browserTargetLost,
        },
        ...(conversation.queuedMessages ?? []),
      ],
      messageQueuePauseReason: images.length
        ? '图片消息发送失败，请检查后重试'
        : parseMessageParts(origin.content).refs.length
          ? '引用消息发送失败，请检查后重试'
          : '文件消息发送失败，请检查后重试',
    }
  }
  const content =
    retry.text ??
    message.rawText ??
    message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
  return restoreFailedDraft(
    cleared,
    content,
    images,
    retry.mountedResources,
    retry.contextKey,
    retry.browserTargetLost,
    content,
    retry.productOrigin,
    retry.reference,
  )
}

export function previewImages(resources: AgentMountedResource[]) {
  const images: AgentImageAttachment[] = []
  for (const resource of resources) {
    if (resource.kind !== 'image') continue
    const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(
      resource.previewDataUrl ?? '',
    )
    if (!match || !resource.ref.size) return
    images.push({
      id: resource.id,
      name: resource.label,
      mediaType: match[1] as AgentImageAttachment['mediaType'],
      data: match[2],
      size: resource.ref.size,
    })
  }
  return images
}
