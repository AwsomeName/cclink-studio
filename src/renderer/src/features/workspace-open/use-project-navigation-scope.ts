import { isFixedSpacePath } from '@shared/fixed-spaces'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from './fixed-spaces-store'

export function useProjectNavigationScope() {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const workspaceType = useWorkspaceStore((s) =>
    ref.kind === 'local' && s.settingsSnapshot?.workspacePath === ref.path
      ? s.settingsSnapshot.settings.type
      : 'general',
  )
  const fixed = useFixedSpacesStore(
    (s) => ref.kind === 'local' && isFixedSpacePath(s.spaces, ref.path),
  )
  const projectRef =
    ref.kind === 'remote' ||
    (ref.kind === 'local' &&
      !fixed &&
      (workspaceType === 'general' || workspaceType === 'electronics'))
      ? ref
      : null
  return { activeRef: ref, workspaceType, fixed, projectRef }
}
