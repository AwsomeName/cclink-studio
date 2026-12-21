import { useCallback } from 'react'
import { useWorkspaceStore } from '../../stores/workspace-store'

// The sidebar, toolbar and sync dialog invalidate the same reads. Remounting
// the home would discard its drafts and native views.
export function useHomeRefresh() {
  const generation = useWorkspaceStore((s) => s.generation)
  const revision = useWorkspaceStore((s) => s.homeRevision)
  const drafting = useWorkspaceStore((s) => s.homeDrafting)
  const setDrafting = useCallback(
    (editing: boolean) => {
      if (useWorkspaceStore.getState().generation === generation)
        useWorkspaceStore.setState({ homeDrafting: editing })
    },
    [generation],
  )
  return { revision, drafting, setDrafting }
}
