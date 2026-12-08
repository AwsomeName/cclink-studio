import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { OwnerDeskFiles } from './owner-identity-context'

export function withinDeskRoot(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

/** Both arguments are canonical main-process paths. The most specific affair wins, including
 * inside a personal-space project. Its workspace grant can never override an affair grant. */
export function deskPathAccess(files: OwnerDeskFiles, path: string): 'write' | 'read' | 'deny' {
  const own = files.readRoots.filter((r) => withinDeskRoot(r, path))
  const denied = files.deniedRoots.filter((r) => withinDeskRoot(r, path))
  if (own.length || denied.length) {
    return Math.max(...own.map((r) => r.length)) > Math.max(...denied.map((r) => r.length))
      ? 'read'
      : 'deny'
  }
  return withinDeskRoot(files.workspace, path) ? 'write' : 'deny'
}

export function deskContainsProtected(files: OwnerDeskFiles, path: string) {
  return [...files.readRoots, ...files.deniedRoots].some(
    (root) => resolve(path) !== root && withinDeskRoot(path, root),
  )
}
