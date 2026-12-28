import { useEffect } from 'react'
import { create } from 'zustand'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useProjectAffairs } from './use-project-affairs'

export const usePendingProjects = create<{ paths: Set<string> }>(() => ({ paths: new Set() }))

// Only read the native journal here. Opening the activity bar must not reconcile professional tasks.
export function useProjectBlockers() {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const root = ref.kind === 'local' ? ref.path : null
  const { items } = useProjectAffairs(root, true)
  const blocked = items.filter((item) => item.error || item.needsAttention)
  const total = blocked.length
  useEffect(() => {
    if (!root) return
    const paths = new Set(usePendingProjects.getState().paths)
    if (total) paths.add(root)
    else paths.delete(root)
    usePendingProjects.setState({ paths })
  }, [root, total])
  return { blocked, total }
}
