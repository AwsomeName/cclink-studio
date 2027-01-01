import { matchesProjectView, supportsRemoteView } from './project-view'
import { resolveRemoteWorkspaceFilePath } from './remote-file-path'
import { sameWorkspaceIdentity, workspaceRefKey, type WorkspaceRef } from './workspace-ref'

/** Lexical check for already resolved paths. File access and realpath checks stay in main. */
export function isWorkspaceFile(path: string, root: string): boolean {
  if (!root || path.includes('\0') || root.includes('\0')) return false
  const windows = /^[a-z]:[\\/]/i.test(root)
  const normalize = (value: string) => (windows ? value.replaceAll('\\', '/') : value)
  const base = normalize(root).replace(/\/+$/, '')
  const file = normalize(path)
  return (
    (windows || root.startsWith('/')) &&
    file.startsWith(base + '/') &&
    !file.split('/').some((part) => part === '..' || part === '.')
  )
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

/** ADR 0082: a local file outside the project, opened on purpose; it never names a remote file. */
function isLocalExternalFile(tab: Record<string, unknown>): boolean {
  return (
    tab.localExternal === true &&
    typeof tab.filePath === 'string' &&
    /^(\/|[a-z]:[\\/])/i.test(tab.filePath) &&
    !tab.filePath.includes('\0') &&
    tab.remoteFile === undefined &&
    tab.type !== 'remote-file'
  )
}

/** Live terminals rehydrate from the session store. A read-only terminal-record needs its snapshot. */
export function stripLiveTerminalRecord<T extends { type?: unknown; terminalRecord?: unknown }>(
  tab: T,
): T {
  if (tab.type !== 'terminal' || !('terminalRecord' in tab)) return tab
  const copy = { ...tab }
  delete copy.terminalRecord
  return copy
}

/** Missing top-level bindings are allowed only for migration of older workspace snapshots. */
export function tabMatchesWorkspace(
  value: object,
  workspace: WorkspaceRef | string | null,
): boolean {
  const expected = typeof workspace === 'object' ? workspace : null
  const key = typeof workspace === 'string' ? workspace : expected && workspaceRefKey(expected)
  const tab = value as Record<string, unknown>
  const matches = (ref: unknown) =>
    ref === undefined ||
    (!!record(ref) &&
      (expected
        ? sameWorkspaceIdentity(ref as WorkspaceRef, expected)
        : workspaceRefKey(ref as WorkspaceRef) === key))
  if (!matches(tab.workspaceRef)) return false
  if (tab.localExternal === true && !isLocalExternalFile(tab)) return false
  if (tab.type === 'folder-browser') {
    const path = record(tab.folderBrowser)?.path
    if (
      typeof path !== 'string' ||
      !path.startsWith('/') ||
      path.includes('\0') ||
      tab.filePath !== undefined ||
      tab.remoteFile !== undefined
    )
      return false
  }
  for (const item of [tab.conversation, tab.terminal, tab.terminalRecord]) {
    const nested = record(item)
    if (
      !matches(nested?.workspaceRef) ||
      !matches(record(nested?.runtime)?.workspaceRef) ||
      (nested?.workspaceKey !== undefined && nested.workspaceKey !== key)
    )
      return false
  }
  const remote = record(tab.remoteFile)
  const ref = record(tab.workspaceRef)
  if (key && /^(cclink|codexhost):\/\//.test(key)) {
    if (!ref || ref.kind !== 'remote') return false
    if (typeof tab.type === 'string' && supportsRemoteView(tab.type)) {
      const project = tab.workspaceRef as WorkspaceRef
      const design = tab.type === 'product-design'
      const path = tab.filePath
      const root =
        typeof ref.path === 'string' ? ref.path.replaceAll('\\', '/').replace(/\/+$/, '') : ''
      const validPath = design
        ? typeof path === 'string' &&
          typeof ref.path === 'string' &&
          path.startsWith(root + '/') &&
          !path
            .slice(root.length + 1)
            .split('/')
            .some((p) => !p || p === '.' || p === '..' || p.includes('\\')) &&
          resolveRemoteWorkspaceFilePath({ path: ref.path }, path)?.replaceAll('\\', '/') === path
        : path === undefined
      return (
        !remote &&
        !tab.localExternal &&
        validPath &&
        matchesProjectView(expected ?? project, { type: tab.type, workspaceRef: project })
      )
    }
    if (tab.type === 'product-shape' || tab.type === 'production-board') return false
    if (remote)
      return (
        !!ref &&
        typeof ref.path === 'string' &&
        (!expected || (expected.kind === 'remote' && expected.path === ref.path)) &&
        ref.endpointId === remote.serverId &&
        ref.workspaceId === remote.workspaceId &&
        ref.path === remote.workspacePath &&
        typeof remote.path === 'string' &&
        resolveRemoteWorkspaceFilePath({ path: ref.path }, remote.path) === remote.path &&
        (tab.filePath === undefined || tab.filePath === remote.path)
      )
    return (!tab.filePath || isLocalExternalFile(tab)) && tab.type !== 'remote-file'
  }
  if (remote || tab.type === 'remote-file' || tab.type === 'remote-conversation') return false
  if (key === null) return true
  // Board and design tabs bind a project directory, which may be the local root itself.
  const atDirectoryRoot =
    (tab.type === 'production-board' || tab.type === 'product-design') &&
    ref?.kind === 'local' &&
    ref.path === key &&
    tab.filePath === key &&
    /^(\/|[a-z]:[\\/])/i.test(key) &&
    !key.includes('\0') &&
    !key.split(/[\\/]/).some((part) => part === '..' || part === '.')
  if (
    typeof tab.filePath === 'string' &&
    !atDirectoryRoot &&
    !isWorkspaceFile(tab.filePath, key) &&
    !isLocalExternalFile(tab)
  )
    return false
  const gerber = record(tab.hardwareGerber)
  return (
    !gerber ||
    (gerber.workspacePath === key &&
      typeof gerber.packagePath === 'string' &&
      isWorkspaceFile(gerber.packagePath, key))
  )
}
