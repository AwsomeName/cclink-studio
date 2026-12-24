import type { CloudWorkspaceInput } from '../../../shared/ipc/cloud-services'
import type { PermissionMode, ToolExecutionContext } from './types'
import { isOwnerConversationId } from '../../../shared/owner/profile'

/** One host-issued turn. Never derive authority from tool arguments or backend inventory. */
export function isScopedRun(c: ToolExecutionContext) {
  return !!(
    c.scheduledTaskPolicy ||
    c.workTaskPolicy ||
    c.articlePublishingPolicy ||
    c.imageResearchPolicy ||
    c.boardDesign ||
    c.webSearchSource ||
    c.conversationId?.startsWith('internal-ai-review-')
  )
}

export function hasFullLocalAccess(c: ToolExecutionContext, fallback?: PermissionMode) {
  return (
    (c.permissionMode ?? fallback) === 'full' &&
    (c.agentBackend === 'codex' ||
      c.agentBackend === 'claude-code' ||
      c.agentBackend === 'opencode') &&
    (c.trustedWorkspace?.kind === 'local' || c.trustedWorkspace?.kind === 'global') &&
    !isScopedRun(c)
  )
}

export function isInteractiveRun(c?: ToolExecutionContext) {
  if (!c || isScopedRun(c) || c.ownerExecutionId || c.ownerSession?.affairId || c.ownerAllowedTools)
    return false
  return (
    hasFullLocalAccess(c) ||
    !(
      c.ownerSession ||
      c.ownerDeskFiles ||
      (c.conversationId && isOwnerConversationId(c.conversationId))
    )
  )
}

// These operations previously had only a user-facing entry. Other modes retain
// their existing tools, including explicit proposal actions.
const directTools = new Set([
  'cloud_manage',
  'data_source_save_query',
  'scheduled_task_manage',
  'personal_memory_save',
  'android_shell',
])
export function canUseTool(c: ToolExecutionContext, name: string) {
  if (c.ownerSession && (name === 'reminder_save' || name === 'reminder_list'))
    return isInteractiveRun(c)
  return (
    !directTools.has(name) ||
    (isInteractiveRun(c) &&
      hasFullLocalAccess(c) &&
      c.trustedWorkspace?.kind === 'local' &&
      !!c.agentRunId &&
      !!c.conversationId)
  )
}

function validToolGrant(c: ToolExecutionContext | undefined, name: string) {
  return (
    !!c &&
    directTools.has(name) &&
    canUseTool(c, name) &&
    c.trustedWorkspace?.kind === 'local' &&
    !!c.trustedWorkspace.fullLocalAccess &&
    !!c.confirmationGranted &&
    !c.abortSignal?.aborted &&
    !c.sessionEndSignal?.aborted
  )
}
export function requireToolGrant(c: ToolExecutionContext | undefined, name: string) {
  if (!validToolGrant(c, name)) throw Error('缺少本轮完全访问授权，或本轮已结束')
}

/** Cloud inventory follows the host-bound project, never the foreground tab or tool arguments. */
export function cloudProjectAccess(c?: ToolExecutionContext) {
  if (
    !c?.agentRunId ||
    !c.conversationId ||
    c.trustedWorkspace?.kind !== 'local' ||
    !isInteractiveRun(c) ||
    c.forceVisibleBrowser
  )
    return
  return { root: c.trustedWorkspace.rootPath, full: hasFullLocalAccess(c) }
}

/** Read/proposal calls and direct operations share the same CloudService. */
export function authorizeCloudRequest(
  agent: { conversation: string; run: string; grant?: ToolExecutionContext },
  input: CloudWorkspaceInput,
  root: string,
) {
  if (!agent.grant)
    return ['list', 'status', 'review', 'versions', 'usage', 'logs'].includes(input.action)
  const c = agent.grant
  return (
    c.conversationId === agent.conversation &&
    c.agentRunId === agent.run &&
    c.trustedWorkspace?.kind === 'local' &&
    c.trustedWorkspace.rootPath === root &&
    validToolGrant(c, 'cloud_manage')
  )
}
