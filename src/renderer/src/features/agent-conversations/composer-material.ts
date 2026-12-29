import type { AgentConversationState } from './conversation-state'
import { isTransientMount } from './payload'

// A next-message mount follows the conversation across pages but participates in
// the same submit, queue and failure recovery as other one-shot attachments.
const followsObject = (resource: AgentConversationState['mountedResources'][number]) =>
  isTransientMount(resource) && resource.lifetime !== 'next-message'

export type ComposerMaterial = Pick<AgentConversationState, 'pendingImages' | 'mountedResources'>

export function draftMaterial(chat: ComposerMaterial): ComposerMaterial {
  return {
    pendingImages: chat.pendingImages,
    mountedResources: chat.mountedResources.filter(followsObject),
  }
}

export function restoreMaterial(chat: ComposerMaterial, next?: ComposerMaterial): ComposerMaterial {
  return {
    pendingImages: next?.pendingImages ?? [],
    mountedResources: [
      ...chat.mountedResources.filter((r) => !followsObject(r)),
      ...(next?.mountedResources ?? []),
    ],
  }
}
