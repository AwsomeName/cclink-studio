import { isOwnerConversationId } from '../../../shared/owner/profile'
import type { AgentScope } from '../runtime/scope'
import type { AgentSendOptions } from './types'

/** ADR 0064. Only the interactive IPC entry can opt in, never a task or a resumed session ID. */
export function canInheritNativeMcp(
  options: AgentSendOptions | undefined,
  scope: AgentScope,
  operation: 'message' | 'compact',
): boolean {
  return !!(
    options?.interactiveLocalMessage &&
    options.conversationId &&
    options.runId &&
    operation === 'message' &&
    scope.kind === 'all' &&
    !isOwnerConversationId(options.conversationId) &&
    !options.conversationId.startsWith('internal-ai-review-') &&
    !options.ownerSession &&
    !options.ownerExecutionId &&
    !options.ownerDeskFiles &&
    !options.allowedTools &&
    !options.disableBuiltinTools &&
    !options.forceVisibleBrowser &&
    !options.browserAttachment &&
    !options.scheduledTaskPolicy &&
    !options.workTaskPolicy &&
    !options.articlePublishingPolicy &&
    !options.imageResearchPolicy
  )
}
