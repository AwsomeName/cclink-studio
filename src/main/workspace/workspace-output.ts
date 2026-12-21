import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { resolveProjectedSymlinkTarget } from '../fs/projected-realpath'

// Pin the physical directory at dispatch. Do not create an identity/manifest
// for a read-only source or infer an owner from the foreground workspace.
export function workspaceDirectoryIdentity(
  root: string | null,
  options: { allowAlias?: boolean } = {},
): string | undefined {
  if (!root || !isAbsolute(root)) return
  try {
    const dir = statSync(root, { bigint: true })
    if (dir.isDirectory() && (options.allowAlias || realpathSync.native(root) === resolve(root)))
      return [dir.dev, dir.ino, dir.birthtimeNs].join(':')
  } catch {
    // Missing or unreadable sources cannot accept a default write.
  }
}

export async function assertWorkspaceOutput(
  root: string,
  identity: string | undefined,
  target: string,
) {
  const disk = await resolveProjectedSymlinkTarget(target)
  const path = relative(root, disk)
  if (
    !identity ||
    identity !== workspaceDirectoryIdentity(root) ||
    isAbsolute(path) ||
    path === '..' ||
    path.startsWith('..' + sep) ||
    disk !== resolve(target)
  )
    throw Error('OUTSIDE_WORKSPACE: 原项目或输出目录已变化，请核对来源后另存为')
}
