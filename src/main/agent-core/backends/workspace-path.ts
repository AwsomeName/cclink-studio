import type { AgentSendOptions } from './types'

/** Only a local resource context supplies a directory to a local backend. */
export function backendWorkspacePath(
  options?: AgentSendOptions,
  legacyPath?: () => string,
): string {
  const workspace = options?.resourceContext?.workspace
  if (workspace)
    return workspace.ref.kind === 'local' ? (workspace.rootPath ?? workspace.ref.path) : ''
  return options?.workspacePath?.trim() || legacyPath?.().trim() || ''
}
