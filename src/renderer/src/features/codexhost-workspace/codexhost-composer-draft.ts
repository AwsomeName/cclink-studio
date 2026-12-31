import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { CapabilityBinding } from '@shared/custom-capability/capability-prompt'
import type { Page } from '../custom-capability/capability-projection'
import { codexHostDraftKey, codexHostSideDraftKey } from './codexhost-session-store'

export function capabilityDraftKey(ref: RemoteWorkspaceRef, binding: CapabilityBinding) {
  return codexHostDraftKey(ref, null) + ':capability:' + binding.capabilityId + ':' + binding.mode
}

/** Use the same key for the rendered draft, references and first-turn terminal choices. */
export function codexHostComposerDraft(
  ref: RemoteWorkspaceRef,
  sessionId: string | null,
  page?: Page,
  pinned = false,
) {
  const capability =
    page && page.conversationId === '' && !sessionId
      ? { capabilityId: page.id, mode: page.mode }
      : undefined
  const draftKey = capability
    ? capabilityDraftKey(ref, capability)
    : pinned
      ? codexHostDraftKey(ref, sessionId)
      : codexHostSideDraftKey(ref, sessionId)
  return { capability, draftKey }
}
