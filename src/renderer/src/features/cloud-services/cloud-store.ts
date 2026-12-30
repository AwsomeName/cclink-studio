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
// Split panes and the sidebar share one IPC listener for each workspace generation.
const subscriptions = new Map<string, { users: number; stop: () => void }>()

function subscribe(root: string, generation: number) {
  let epoch = 0
  const off = window.cclinkStudio.cloudServices.onChanged((changed) => {
    if (root !== changed) return
    const token = ++epoch
    void window.cclinkStudio.cloudServices
      .workspace(root, { action: 'list' })
      .then((result) => {
        if (token === epoch && result.ok) publishCloud(root, generation, result.value)
      })
      .catch(() => {})
  })
  return {
    users: 0,
    stop() {
      epoch++
      off()
    },
  }
}

export function useCloudChanges(root: string) {
  const generation = useWorkspaceStore((s) => s.generation)
  useEffect(() => {
    const key = JSON.stringify([root, generation])
    const subscription = subscriptions.get(key) ?? subscribe(root, generation)
    subscriptions.set(key, subscription)
    subscription.users++
    return () => {
      if (--subscription.users === 0) {
        subscriptions.delete(key)
        subscription.stop()
      }
    }
  }, [root, generation])
}
