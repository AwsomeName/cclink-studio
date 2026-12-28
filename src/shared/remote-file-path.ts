import type { RemoteWorkspaceRef } from './workspace-ref'

export function resolveRemoteWorkspaceFilePath(
  workspaceRef: Pick<RemoteWorkspaceRef, 'path'>,
  candidate: string,
): string | null {
  const value = candidate.trim()
  const windows = isWindowsPath(workspaceRef.path)
  const windowsAbsolute = windows && /^[a-z]:[\\/]/iu.test(value)
  if (!value || value.includes('\0') || (/^[a-z][a-z\d+.-]*:/iu.test(value) && !windowsAbsolute)) {
    return null
  }
  const root = normalizeAbsolutePath(workspaceRef.path, windows)
  if (!root) return null

  const absoluteCandidate = normalizeAbsolutePath(value, windows)
  if (!absoluteCandidate && (/^[\\/]/.test(value) || windowsAbsolute)) return null
  const resolved =
    absoluteCandidate ?? normalizeAbsolutePath(`${root}${separator(windows)}${value}`, windows)
  if (!resolved || !isInsideRoot(resolved, root, windows)) return null
  return resolved
}

function isWindowsPath(value: string): boolean {
  return /^[a-z]:[\\/]/iu.test(value) || (value.includes('\\') && !value.includes('/'))
}

function separator(windows: boolean): '/' | '\\' {
  return windows ? '\\' : '/'
}

function normalizeAbsolutePath(value: string, windows: boolean): string | null {
  const normalized = windows ? value.replace(/\//gu, '\\') : value.replace(/\\/gu, '/')
  const prefix = windows
    ? normalized.match(/^([a-z]:|\\\\[^\\]+\\[^\\]+)(?:\\|$)/iu)?.[1]
    : normalized.startsWith('/')
      ? ''
      : null
  if (prefix === null || prefix === undefined) return null

  const body = windows ? normalized.slice(prefix.length + 1) : normalized.slice(1)
  const parts: string[] = []
  for (const part of body.split(separator(windows))) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    parts.push(part)
  }

  if (windows) return `${prefix}\\${parts.join('\\')}`
  return `/${parts.join('/')}`
}

function isInsideRoot(filePath: string, root: string, windows: boolean): boolean {
  const normalizedFile = windows ? filePath.toLocaleLowerCase('en-US') : filePath
  const normalizedRoot = windows ? root.toLocaleLowerCase('en-US') : root
  const rootPrefix = normalizedRoot.endsWith(separator(windows))
    ? normalizedRoot
    : `${normalizedRoot}${separator(windows)}`
  return normalizedFile !== normalizedRoot && normalizedFile.startsWith(rootPrefix)
}

/** Links carry URL syntax. Paths from file trees and inline code are already literal. */
export function decodeFileLinkPath(href: string): string | null {
  const encoded = href.trim().split(/[?#]/)[0]!
  if (!encoded || /%2f/i.test(encoded)) return null
  try {
    const value = decodeURIComponent(encoded)
    return /[\u0000-\u001f\u007f]/.test(value) ? null : value
  } catch {
    return null
  }
}

/** Resolve an attachment against the referring file, never against the local process. */
export function remoteDocumentReference(
  ref: Pick<RemoteWorkspaceRef, 'path'>,
  path: string,
  href: string,
) {
  const raw = decodeFileLinkPath(href)
  if (!raw || raw.startsWith('/') || raw.includes('\\') || raw.includes(':')) return null
  const base = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  return resolveRemoteWorkspaceFilePath(ref, base + raw)
}

export function sameRemoteWorkspace(left: RemoteWorkspaceRef, right: RemoteWorkspaceRef): boolean {
  return (
    left.transport === right.transport &&
    left.endpointId === right.endpointId &&
    left.workspaceId === right.workspaceId &&
    left.path === right.path
  )
}

export function isRemotePathWithin(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}\\`)
}
