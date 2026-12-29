import type { ToolExecutionContext } from './types'

type LocalWorkspace = Extract<ToolExecutionContext['trustedWorkspace'], { kind: 'local' }>

/** Only Studio session checkouts and capability definitions separate execution
 * from project identity. Other callers retain their root mismatch checks. */
export function projectIdentity(workspace: LocalWorkspace) {
  return workspace.execution === 'session-worktree' ||
    workspace.execution === 'capability-definition'
    ? workspace.workspaceKey
    : executionRoot(workspace)
}

export function executionRoot(workspace: LocalWorkspace) {
  return workspace.rootPath
}
