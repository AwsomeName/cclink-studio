import { useEffect } from 'react'
import { create } from 'zustand'
import type { CloudSnapshot } from '@shared/ipc/cloud-services'
import { useWorkspaceStore } from '../../stores/workspace-store'

const empty: CloudSnapshot = { items: [], accounts: [] }
const projection = create<{ root?: string; generation?: number; data: CloudSnapshot }>(() => ({
  data: empty,
}))
export function useCloudSnapshot(root: string) {
  const generation = useWorkspaceStore((s) => s.generation)
  return projection((s) => (s.root === root && s.generation === generation ? s.data : empty))
}
export function publishCloud(root: string, generation: number, { items, accounts }: CloudSnapshot) {
  if (useWorkspaceStore.getState().generation === generation)
    projection.setState({ root, generation, data: { items, accounts } })
}

export function readCloud(root: string) {
  const state = projection.getState()
  return state.root === root && state.generation === useWorkspaceStore.getState().generation
    ? state.data
    : empty
}
export function useCloudChanges(root?: string) {
  const generation = useWorkspaceStore((s) => s.generation)
  useEffect(() => {
    if (!root) return
    let live = true,
      epoch = 0
    const off = window.cclinkStudio.cloudServices.onChanged((changed) => {
      if (root !== changed) return
      const token = ++epoch
      void window.cclinkStudio.cloudServices
        .workspace(root, { action: 'list' })
        .then((result) => {
          if (live && token === epoch && result.ok) publishCloud(root, generation, result.value)
        })
        .catch(() => {})
    })
    return () => {
      live = false
      off()
      projection.setState({ data: empty }, true)
    }
  }, [root, generation])
}
