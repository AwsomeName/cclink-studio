import type { WorkspaceRef } from '@shared/workspace-ref'
import { isFixedSpacePath } from '@shared/fixed-spaces'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from './fixed-spaces-state'

export function navigationScope(ref: WorkspaceRef, type: string | undefined, fixed: boolean) {
  if (ref.kind === 'remote') return 'project'
  if (ref.kind !== 'local') return 'other'
  if (type === 'company') return 'company'
  if (!type) return 'pending'
  return !fixed && (type === 'general' || type === 'electronics') ? 'project' : 'other'
}

export function useProjectNavigationScope() {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const confirmedType = useWorkspaceStore((s) =>
    ref.kind === 'local' && s.settingsSnapshot?.workspacePath === ref.path
      ? s.settingsSnapshot.settings.type
      : undefined,
  )
  const fixed = useFixedSpacesStore(
    (s) => ref.kind === 'local' && isFixedSpacePath(s.spaces, ref.path),
  )
  const projectRef =
    ref.kind !== 'global' && navigationScope(ref, confirmedType, fixed) === 'project' ? ref : null
  return {
    activeRef: ref,
    workspaceType: confirmedType ?? 'general',
    fixed,
    projectRef,
  }
}
