import { projectIdentity } from './workspace-identity'
import { isAbsolute } from 'node:path'
import { toolBelongsToScope } from '../runtime/scope'
import type { CloudWorkspaceInput } from '../../../shared/ipc/cloud-services'
import type { PermissionMode, ToolExecutionContext } from './types'
import { isOwnerConversationId } from '../../../shared/legacy-owner'

/** One host-issued turn. Never derive authority from tool arguments or backend inventory. */
export function isScopedRun(c: ToolExecutionContext) {
  return !!(
    c.scheduledTaskPolicy ||
    c.affairDiscussion ||
    c.articlePublishingPolicy ||
    c.imageResearchPolicy ||
    c.webSearchSource ||
    c.conversationId?.startsWith('internal-ai-review-')
  )
}

export function hasFullLocalAccess(c: ToolExecutionContext, fallback?: PermissionMode) {
  return (
    (c.permissionMode ?? fallback) === 'full' &&
    !!c.agentBackend &&
    (c.trustedWorkspace?.kind === 'local' || c.trustedWorkspace?.kind === 'global') &&
    !isScopedRun(c)
  )
}

/** Global runs have no base directory: require the host grant and explicit absolute paths. */
export function localFileWorkspace(c: ToolExecutionContext | undefined, paths: readonly unknown[]) {
  const workspace = c?.trustedWorkspace
  if (workspace?.kind === 'local') return workspace
  if (
    c &&
    workspace?.kind === 'global' &&
    workspace.fullLocalAccess === true &&
    hasFullLocalAccess(c) &&
    paths.length > 0 &&
    paths.every((path) => typeof path === 'string' && isAbsolute(path))
  )
    return workspace
  return undefined
}

export function isInteractiveRun(c?: ToolExecutionContext) {
  if (
    !c ||
    isScopedRun(c) ||
    c.ownerExecutionId ||
    c.ownerSession ||
    isOwnerConversationId(c.conversationId)
  )
    return false
  return !c.ownerDeskFiles || hasFullLocalAccess(c)
}

/** Interactive tools that only work inside a host-bound local project, in any permission mode. */
export function isLocalProjectRun(c?: ToolExecutionContext) {
  return c?.trustedWorkspace?.kind === 'local' && isInteractiveRun(c)
}

// Colab writes use the broker in all three modes. directTools would hide them outside full.
export function colabWorkspace(c?: ToolExecutionContext) {
  if (
    c?.trustedWorkspace?.kind === 'local' &&
    c.agentRunId &&
    c.conversationId &&
    !c.abortSignal?.aborted &&
    !c.sessionEndSignal?.aborted
  )
    return c.trustedWorkspace
  return undefined
}

// These operations previously had only a user-facing entry. Other modes retain
// their existing tools, including explicit proposal actions.
const directTools = new Map<string, 'project' | 'device' | 'source' | 'session'>([
  ['cloud_manage', 'project'],
  ['data_source_save_query', 'source'],
  ['scheduled_task_manage', 'project'],
  ['personal_memory_save', 'project'],
  ['personal_memory_library', 'project'],
  ['personal_memory_edit', 'project'],
  ['personal_memory_folder', 'project'],
  ['personal_memory_delete', 'project'],
  ['android_shell', 'device'],
  // These native SDK actions execute code or change the runtime's working tree.
  // Restricted turns must not inherit them through a resumed session.
  ['EnterWorktree', 'session'],
  ['ExitWorktree', 'session'],
  ['Monitor', 'session'],
  ['Workflow', 'session'],
  ['REPL', 'session'],
])
export function directToolTarget(name: string) {
  return directTools.get(name.replace(/^mcp__cclink_studio__/, ''))
}

export function canUseTool(c: ToolExecutionContext, name: string) {
  if (isOwnerConversationId(c.conversationId)) return false
  if (c.agentScope && !toolBelongsToScope(name, c.agentScope))
    return c.agentScope.kind === 'browser' && name === 'WebFetch'
  const target = directToolTarget(name)
  return (
    !target ||
    (isInteractiveRun(c) &&
      hasFullLocalAccess(c) &&
      (c.trustedWorkspace?.kind === 'local' ||
        (c.trustedWorkspace?.kind === 'global' && target !== 'project')) &&
      !!c.agentRunId &&
      !!c.conversationId)
  )
}

function validToolGrant(c: ToolExecutionContext | undefined, name: string) {
  return (
    !!c &&
    directTools.has(name) &&
    canUseTool(c, name) &&
    c.trustedWorkspace?.kind !== 'remote' &&
    (!!c.trustedWorkspace?.fullLocalAccess ||
      (c.workspaceAccess === 'workspace' && hasFullLocalAccess(c))) &&
    !!c.confirmationGranted &&
    !c.abortSignal?.aborted &&
    !c.sessionEndSignal?.aborted
  )
}
export function requireToolGrant(c: ToolExecutionContext | undefined, name: string) {
  if (!validToolGrant(c, name)) throw Error('缺少本轮完全访问授权，或本轮已结束')
}

/** Hosting tools follow the host-bound project, never the foreground tab or tool arguments. */
export function hostingProjectAccess(c?: ToolExecutionContext) {
  if (
    !c?.agentRunId ||
    !c.conversationId ||
    c.trustedWorkspace?.kind !== 'local' ||
    !isInteractiveRun(c) ||
    c.forceVisibleBrowser
  )
    return
  return { root: projectIdentity(c.trustedWorkspace), full: hasFullLocalAccess(c) }
}

// Query actions can follow a still-open origin. Deployment reviews stay foreground-bound.
export const cloudQueries = ['list', 'status', 'logs', 'usage', 'versions'] as const
export function isCloudQuery(action: unknown): action is (typeof cloudQueries)[number] {
  return cloudQueries.some((query) => query === action)
}

/** Read/proposal calls and direct operations share the same CloudService. */
export function authorizeCloudRequest(
  agent: { conversation: string; run: string; grant?: ToolExecutionContext },
  input: CloudWorkspaceInput,
  root: string,
) {
  if (!agent.grant) return input.action === 'review' || isCloudQuery(input.action)
  const c = agent.grant
  return (
    c.conversationId === agent.conversation &&
    c.agentRunId === agent.run &&
    c.trustedWorkspace?.kind === 'local' &&
    projectIdentity(c.trustedWorkspace) === root &&
    validToolGrant(c, 'cloud_manage')
  )
}
