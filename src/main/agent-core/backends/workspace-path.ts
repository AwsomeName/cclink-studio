import type { AgentSendOptions } from './types'

/** A global conversation has no project, even while a local project is open in Studio. */
export function backendWorkspacePath(
  options?: AgentSendOptions,
  legacyPath?: () => string,
): string {
  const workspace = options?.resourceContext?.workspace
  if (workspace?.ref.kind === 'global') return ''
  if (workspace?.ref.kind === 'local') return workspace.rootPath ?? workspace.ref.path
  return options?.workspacePath?.trim() || legacyPath?.().trim() || ''
}
