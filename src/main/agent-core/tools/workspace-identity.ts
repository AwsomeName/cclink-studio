import type { ToolExecutionContext } from './types'

type LocalWorkspace = Extract<ToolExecutionContext['trustedWorkspace'], { kind: 'local' }>

/** Only a Studio session checkout changes project routing. Keep the original
 * root (and any mismatch checks) for Bot worktrees and other local callers. */
export function projectIdentity(workspace: LocalWorkspace) {
  return workspace.execution === 'session-worktree'
    ? workspace.workspaceKey
    : executionRoot(workspace)
}

export function executionRoot(workspace: LocalWorkspace) {
  return workspace.rootPath
}
