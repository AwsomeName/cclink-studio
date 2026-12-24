import type { AgentConversationState } from './conversation-state'
import { isTransientMount } from './payload'

// Only unsent message attachments follow a draft. Persistent mounts belong to the chat.
export type ComposerMaterial = Pick<AgentConversationState, 'pendingImages' | 'mountedResources'>

export function draftMaterial(chat: ComposerMaterial): ComposerMaterial {
  return {
    pendingImages: chat.pendingImages,
    mountedResources: chat.mountedResources.filter(isTransientMount),
  }
}

export function restoreMaterial(chat: ComposerMaterial, next?: ComposerMaterial): ComposerMaterial {
  return {
    pendingImages: next?.pendingImages ?? [],
    mountedResources: [
      ...chat.mountedResources.filter((r) => !isTransientMount(r)),
      ...(next?.mountedResources ?? []),
    ],
  }
}
