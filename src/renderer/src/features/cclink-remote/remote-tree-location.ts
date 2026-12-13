import { create } from 'zustand'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { CclinkTreeNode } from '@shared/cclink'

// A one-shot navigation request. The remote tree continues to own its expanded and selected nodes.
export const useRemoteTreeLocation = create<{ request: { key: string; relative: string } | null }>(
  () => ({ request: null }),
)
export function requestRemoteDirectory(ref: RemoteWorkspaceRef, relative: string) {
  useRemoteTreeLocation.setState({ request: { key: workspaceRefKey(ref)!, relative } })
}
export type ReadRemoteDirectory = (path: string) => Promise<CclinkTreeNode | null>
export function remoteDirectoryReader(ref: RemoteWorkspaceRef): ReadRemoteDirectory {
  const reads = new Map<string, Promise<CclinkTreeNode | null>>()
  return (path) => {
    let pending = reads.get(path)
    if (!pending) {
      pending = window.cclinkStudio.remote.listFileTree({ ref, path, depth: 1 }).then(
        (r) => (r.success ? (r.tree ?? null) : null),
        () => null,
      )
      reads.set(path, pending)
    }
    return pending
  }
}

/** Walk only children listed by the provider, including every ancestor of the target. */
export async function locateRemoteEntry(
  ref: RemoteWorkspaceRef,
  relative: string,
  read: ReadRemoteDirectory,
  onDirectory?: (node: CclinkTreeNode) => void,
) {
  relative = relative.replace(/^(?:\.[/\\])+/, '')
  if (!relative || /^(?:[/\\]|[a-z][\w+.-]*:|\x60|\$ )/i.test(relative)) return null
  const parts = relative.replace(/[/\\]$/, '').split(/[/\\]/)
  if (parts.some((p) => !p || p === '.' || p === '..')) return null
  let path = ref.path
  let entry: CclinkTreeNode | undefined
  for (const name of parts) {
    if (entry?.type === 'file') return null
    const directory = await read(path)
    if (!directory) return null
    onDirectory?.(directory)
    entry = directory.children?.find((child) => child.name === name)
    if (!entry) return null
    path = entry.path
  }
  return entry ?? null
}
