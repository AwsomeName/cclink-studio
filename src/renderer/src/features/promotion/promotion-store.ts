import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  getWorkspaceOwnerRevision,
  useWorkspacePersistenceStore,
} from '../../utils/workspace-state'

// A stage's sidebar and tab mount independently but share one store per workspace activation.
export function createPromotionProjection<T>(
  create: (
    ref: LocalWorkspaceRef,
    generation: number,
    ownerRevision: number,
    ownerKey: string | null,
  ) => T,
) {
  const projections = new WeakMap<
    LocalWorkspaceRef,
    { generation: number; ownerRevision: number; store: T }
  >()
  function getStore(ref: LocalWorkspaceRef) {
    const { generation } = useWorkspaceStore.getState()
    const ownerKey = useWorkspacePersistenceStore.getState().ownerKey
    const ownerRevision = getWorkspaceOwnerRevision()
    let entry = projections.get(ref)
    if (!entry || entry.generation !== generation || entry.ownerRevision !== ownerRevision) {
      entry = { generation, ownerRevision, store: create(ref, generation, ownerRevision, ownerKey) }
      projections.set(ref, entry)
    }
    return entry.store
  }
  function useProjection(ref: LocalWorkspaceRef) {
    useWorkspaceStore((s) => s.generation)
    const committing = useWorkspaceStore((s) => s.committing)
    useWorkspacePersistenceStore((s) => s.ownerKey)
    return { store: getStore(ref), committing }
  }
  return Object.assign(useProjection, { getStore })
}
