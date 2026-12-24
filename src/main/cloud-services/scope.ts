import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import type { CloudScope } from './service'

export function captureCloudScope(
  guard: TrustedRendererGuard,
  root: string,
  isProject: (root: string) => boolean,
  alive: () => boolean,
  isOpenForInventory?: (root: string) => boolean,
): CloudScope | null {
  const initial = guard.workspaceActivation?.()
  if (!initial) return null
  const available = () => {
    if (!isProject(root) || !alive()) return false
    // Only inventory reads can outlive a change in foreground. Reviews and
    // mutations retain the original activation and generation checks.
    if (isOpenForInventory) return isOpenForInventory(root)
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
