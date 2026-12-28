import { protectedSource, withinSource, customReadRoots } from '../tools/space-source-protection'
import { join, relative, sep, isAbsolute } from 'node:path'
export type CommandScope = {
  cwd: string
  protected: string[]
  writable: string[]
  deskFiles?: { workspace: string; readRoots: string[]; deniedRoots: string[] }
}
export function containsPath(root: string, path: string) {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

// A named profile uses most-specific-path wins. An optional project subdirectory
// must never introduce a writable exception below a protected ancestor.
export function commandWritableRoots(authority: Pick<CommandScope, 'writable' | 'protected'>) {
  const fold = (path: string) => path.normalize('NFC').toLowerCase()
  return authority.writable.filter(
    (root) => !authority.protected.some((p) => containsPath(fold(p), fold(root))),
  )
}

export function ownerCommandFilesystem(
  authority: Pick<CommandScope, 'writable' | 'protected' | 'deskFiles'>,
) {
  const desk = authority.deskFiles
  const filesystem: Record<string, 'read' | 'write' | 'deny'> = { ':minimal': 'read' }
  const source = protectedSource()
  for (const root of commandWritableRoots(authority)) {
    const protectedPaths = source ? [source, ...customReadRoots(root)] : []
    if (protectedPaths.some((path) => withinSource(root, path))) continue
    filesystem[root] = 'write'
    for (const path of protectedPaths) if (withinSource(path, root)) filesystem[path] = 'deny'
    for (const dir of ['.git', '.agents', '.codex', '.aws']) filesystem[join(root, dir)] = 'read'
  }
  for (const root of desk?.readRoots ?? []) filesystem[root] = 'read'
  for (const root of authority.protected)
    if (!desk?.readRoots.includes(root)) filesystem[root] = 'deny'
  for (const root of desk?.deniedRoots ?? []) filesystem[root] = 'deny'
  return filesystem
}
