import { posix } from 'node:path'

/**
 * Path fence for CodexHost remote workspaces (ADR 0045 §5).
 *
 * CodexHost confines directory listing to the scope root but lets reads leave it (`..`, absolute
 * paths, and folders that are symlinks to elsewhere all resolve). Studio therefore checks every
 * path twice: the requested path before asking, and the Host-resolved `absolutePath` before using
 * what came back. Only POSIX hosts are supported for now.
 */

export type FenceResult = { ok: true; relative: string } | { ok: false; reason: string }

const CONTROL = /[\u0000-\u001f\u007f]/u

/** Normalised POSIX root of a workspace, without a trailing slash (except `/`). */
export function normalizeRoot(root: string): string | null {
  if (!root.startsWith('/') || root.includes('\\') || CONTROL.test(root)) return null
  const normalized = posix.normalize(root)
  return normalized.length > 1 ? normalized.replace(/\/+$/u, '') : normalized
}

/**
 * Turns an absolute path the renderer asked for into a path relative to the workspace root.
 * Returns `.` for the root itself. Anything that leaves the root is refused.
 */
export function relativeInsideRoot(root: string, requested: string): FenceResult {
  const base = normalizeRoot(root)
  if (!base) return { ok: false, reason: '仅支持 macOS 或 Linux 上的 CodexHost 工作空间' }
  if (!requested.startsWith('/') || requested.includes('\\') || CONTROL.test(requested)) {
    return { ok: false, reason: '路径无效' }
  }
  if (requested.split('/').includes('..')) return { ok: false, reason: '路径不能包含 ..' }
  const target = posix.normalize(requested).replace(/(.)\/+$/u, '$1')
  if (target === base) return { ok: true, relative: '.' }
  const prefix = base === '/' ? '/' : `${base}/`
  if (!target.startsWith(prefix)) return { ok: false, reason: '只能查看工作空间以内的文件' }
  return { ok: true, relative: target.slice(prefix.length) }
}

/** Absolute path for a child entry the Host listed under `directory`. */
export function childPath(directory: string, name: string): string | null {
  if (!name || name === '.' || name === '..' || name.includes('/') || CONTROL.test(name)) {
    return null
  }
  return directory === '/' ? `/${name}` : `${directory}/${name}`
}

/** Whether a Host-resolved real path lies inside the workspace's real root. */
export function isInsideRealRoot(realRoot: string, resolved: string): boolean {
  const base = normalizeRoot(realRoot)
  if (!base || !resolved.startsWith('/') || CONTROL.test(resolved)) return false
  const target = posix.normalize(resolved)
  if (target === base) return true
  return target.startsWith(base === '/' ? '/' : `${base}/`)
}

/**
 * Derives the root's real path from a file's resolved path and its path relative to the root,
 * e.g. `/private/tmp/w/a/b.txt` + `a/b.txt` → `/private/tmp/w` (macOS `/tmp` alias).
 */
export function realRootFrom(resolvedFile: string, relative: string): string | null {
  const segments = relative.split('/').filter((part) => part && part !== '.').length
  if (segments === 0 || !resolvedFile.startsWith('/')) return null
  let root = posix.normalize(resolvedFile)
  for (let index = 0; index < segments; index += 1) root = posix.dirname(root)
  return root
}
