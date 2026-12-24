import { readdir } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { resolveProjectedSymlinkTarget } from '../fs/projected-realpath'
import type { OwnerDeskFiles } from './owner-identity-context'
import { AFFAIR_FOLDER } from '../../shared/owner/affair'

function comparisonPath(path: string): string {
  const absolute = resolve(path)
  return process.platform === 'darwin' || process.platform === 'win32'
    ? absolute.normalize('NFC').toLowerCase()
    : absolute
}

export async function canonicalDeskFiles(
  workspace: string,
  personal: string,
  userData: string,
  folders: Pick<OwnerDeskFiles, 'readRoots' | 'deniedRoots'>,
): Promise<OwnerDeskFiles> {
  const canonical = (paths: string[]) =>
    Promise.all(paths.map((p) => resolveProjectedSymlinkTarget(p)))
  const personalRoot = await resolveProjectedSymlinkTarget(personal)
  const [project, privateRoots, owned, denied] = await Promise.all([
    resolveProjectedSymlinkTarget(workspace),
    canonical([join(personalRoot, 'Owner'), userData]),
    canonical(folders.readRoots),
    // The project's 交办 folder is Studio's; only this Bot's own affairs are granted read (ADR 0053 §6).
    canonical([...folders.deniedRoots, join(workspace, AFFAIR_FOLDER)]),
  ])
  return {
    workspace: project,
    readRoots: owned.filter((p) => !privateRoots.some((root) => withinDeskRoot(root, p))),
    deniedRoots: [...denied, ...privateRoots],
  }
}

export function withinDeskRoot(root: string, path: string): boolean {
  const rel = relative(comparisonPath(root), comparisonPath(path))
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

/** Fold restrictions even on case-sensitive macOS/Windows volumes. An actual grant must
 * also match the physical root returned by realpath, so a distinct sibling cannot inherit it. */
export function deskPathAccess(
  files: OwnerDeskFiles,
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
    if (!withinDeskRoot(root, path)) continue
    const length = comparisonPath(root).length
    if (grants(root)) strongestRead = Math.max(strongestRead, length)
    else strongestDeny = Math.max(strongestDeny, length)
  }
  for (const root of files.deniedRoots) {
    if (withinDeskRoot(root, path))
      strongestDeny = Math.max(strongestDeny, comparisonPath(root).length)
  }
  if (strongestRead >= 0 || strongestDeny >= 0)
    return strongestRead > strongestDeny ? 'read' : 'deny'
  return fullLocalAccess || (withinDeskRoot(files.workspace, path) && grants(files.workspace))
    ? 'write'
    : 'deny'
}

export function deskContainsProtected(files: OwnerDeskFiles, path: string) {
  return [...files.readRoots, ...files.deniedRoots].some(
    (root) => comparisonPath(path) !== comparisonPath(root) && withinDeskRoot(path, root),
  )
}

/** A new denial inside a readable exception matters even if its parent tree is protected.
 * Check with full access so newly protected paths outside the project count too. */
export function deskReadRevoked(previous: OwnerDeskFiles, latest: OwnerDeskFiles): boolean {
  const retained = new Set(latest.readRoots)
  if (previous.readRoots.some((path) => !retained.has(path))) return true
  const existing = new Set(previous.deniedRoots)
  return latest.deniedRoots.some(
    (root) => !existing.has(root) && deskPathAccess(previous, root, 'lexical', true) !== 'deny',
  )
}

/** Suggest directories below a refused search root that can be searched recursively. */
export async function searchableDeskRoots(files: OwnerDeskFiles, base: string): Promise<string[]> {
  const candidates = new Set<string>()
  if (deskPathAccess(files, base, 'physical', true) === 'deny') return []
  for (const root of files.readRoots) if (withinDeskRoot(base, root)) candidates.add(root)
  try {
    for (const entry of await readdir(base, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) candidates.add(join(base, entry.name))
    }
  } catch {
    // The hint is optional; an unreadable root simply contributes no suggestions.
  }
  return [...candidates]
    .filter(
      (path) =>
        deskPathAccess(files, path, 'physical', true) !== 'deny' &&
        !deskContainsProtected(files, path),
    )
    .slice(0, 8)
}

// Compare conservatively on case-insensitive volumes too. Moving an ancestor changes the
// protected entry just as surely as writing the entry itself.
export function overlapsProtectedOwnerPath(
  roots: readonly string[],
  path: string,
  includeAncestors = true,
) {
  const normalized = (value: string) => value.normalize('NFC').toLowerCase()
  return roots.some(
    (entry) =>
      withinDeskRoot(normalized(entry), normalized(path)) ||
      (includeAncestors && withinDeskRoot(normalized(path), normalized(entry))),
  )
}
