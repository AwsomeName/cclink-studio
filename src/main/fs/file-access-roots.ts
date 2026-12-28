import { isAbsolute, relative, resolve, sep } from 'node:path'

export interface FileAccessRoots {
  workspace: string
  readRoots: string[]
  deniedRoots: string[]
}
function comparisonPath(path: string): string {
  const absolute = resolve(path)
  return process.platform === 'darwin' || process.platform === 'win32'
    ? absolute.normalize('NFC').toLowerCase()
    : absolute
}
export function withinRoot(root: string, path: string): boolean {
  const rel = relative(comparisonPath(root), comparisonPath(path))
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

/** Fold restrictions even on case-sensitive macOS/Windows volumes. An actual grant must
 * also match the physical root returned by realpath, so a distinct sibling cannot inherit it. */
export function scopedPathAccess(
  files: FileAccessRoots,
  path: string,
  spelling: 'physical' | 'lexical' = 'physical',
  fullLocalAccess = false,
): 'write' | 'read' | 'deny' {
  const grants = (root: string) =>
    spelling === 'lexical' ||
    path === root ||
    path.startsWith(root.endsWith(sep) ? root : root + sep)
  let strongestRead = -1,
    strongestDeny = -1
  for (const root of files.readRoots) {
    if (!withinRoot(root, path)) continue
    const length = comparisonPath(root).length
    if (grants(root)) strongestRead = Math.max(strongestRead, length)
    else strongestDeny = Math.max(strongestDeny, length)
  }
  for (const root of files.deniedRoots) {
    if (withinRoot(root, path)) strongestDeny = Math.max(strongestDeny, comparisonPath(root).length)
  }
  if (strongestRead >= 0 || strongestDeny >= 0)
    return strongestRead > strongestDeny ? 'read' : 'deny'
  return fullLocalAccess || (withinRoot(files.workspace, path) && grants(files.workspace))
    ? 'write'
    : 'deny'
}

export function containsProtectedRoot(files: FileAccessRoots, path: string) {
  return [...files.readRoots, ...files.deniedRoots].some(
    (root) => comparisonPath(path) !== comparisonPath(root) && withinRoot(path, root),
  )
}
