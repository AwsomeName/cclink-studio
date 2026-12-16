import { sep } from 'node:path'
import type { MachineAccessGrant } from '../agent-core/tools/types'

// macOS volumes are case-insensitive by default; fold so another spelling cannot reach the folder.
const fold = (path: string) => path.normalize('NFC').toLowerCase()
const inside = (root: string, path: string) =>
  path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)

/**
 * ADR 0060: Studio's own data stays out of reach of its file tools and patches, so an Agent cannot
 * quietly rewrite its own permissions. `path` must already have its symbolic links resolved.
 */
export function machineWriteProtected(grant: MachineAccessGrant, path: string): boolean {
  return grant.protectedRoots.some((root) => inside(fold(root), fold(path)))
}

/** Moving or deleting a parent folder would carry the protected folder along with it. */
export function machineEntryProtected(grant: MachineAccessGrant, path: string): boolean {
  return (
    machineWriteProtected(grant, path) ||
    grant.protectedRoots.some((root) => inside(fold(path), fold(root)))
  )
}
