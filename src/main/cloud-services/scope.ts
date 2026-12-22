import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import type { CloudScope } from './service'

export function captureCloudScope(
  guard: TrustedRendererGuard,
  root: string,
  isProject: (root: string) => boolean,
  alive: () => boolean,
): CloudScope | null {
  const initial = guard.workspaceActivation?.()
  if (!initial || initial.workspacePath !== root || !isProject(root)) return null
  const directory = workspaceDirectoryIdentity(root)
  if (!directory) return null
  return {
    root,
    generation: initial.generation,
    directory,
    current: () => {
      const current = guard.workspaceActivation?.()
      return (
        current?.generation === initial.generation &&
        current.workspacePath === root &&
        alive() &&
        isProject(root) &&
        workspaceDirectoryIdentity(root) === directory
      )
    },
    checkOrigin: async () => {
      await guard.assertWorkspaceOrigin?.(root)
    },
  }
}
