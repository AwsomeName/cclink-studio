import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { workspaceDirectoryIdentity } from './workspace-output'
export type ProjectScope = {
  directory: string
  root: string
  generation: number
  current: () => boolean
  checkOrigin: () => Promise<void>
}

export function captureProjectScope(
  guard: TrustedRendererGuard,
  root: string,
  isProject: (root: string) => boolean,
  alive: () => boolean,
  isOpenInBackground?: (root: string) => boolean,
): ProjectScope | null {
  const initial = guard.workspaceActivation?.()
  if (!initial) return null
  const available = () => {
    if (!isProject(root) || !alive()) return false
    // Full-access queries and cloud_manage operations can outlive a foreground
    // switch while the originating project stays open; UI review proposals keep
    // the foreground activation and generation checks.
    if (isOpenInBackground) return isOpenInBackground(root)
    const current = guard.workspaceActivation?.()
    return current?.generation === initial.generation && current.workspacePath === root
  }
  if (!available()) return null
  const directory = workspaceDirectoryIdentity(root)
  if (!directory) return null
  return {
    root,
    generation: initial.generation,
    directory,
    current: () => available() && workspaceDirectoryIdentity(root) === directory,
    checkOrigin: async () => {
      await guard.assertWorkspaceOrigin?.(root)
    },
  }
}
