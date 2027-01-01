import { cloudStorageIpc } from '../../shared/ipc/cloud-storage'
import {
  registerTrustedIpcContract,
  captureForegroundWorkspace,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { captureProjectScope } from '../workspace/project-scope'
import type { CloudStorageService } from './service'
import { failure, DriveError } from './errors'
export function registerCloudStorageIpc(
  service: CloudStorageService,
  guard: TrustedRendererGuard,
  isProject: (path: string) => boolean,
) {
  let active: AbortController | undefined
  const cancel = () => active?.abort()
  const off = guard.onWorkspaceChanged?.(cancel)
  guard.ipcRegistrations?.onDispose(() => {
    cancel()
    off?.()
  })
  registerTrustedIpcContract(cloudStorageIpc.connection, guard, (_event, input) =>
    service.manage(input),
  )
  registerTrustedIpcContract(cloudStorageIpc.query, guard, (event, input) => {
    const path = guard.workspaceActivation?.().workspacePath
    const scope = path
      ? captureProjectScope(guard, path, isProject, captureForegroundWorkspace(guard, event))
      : undefined
    const scan = input.action === 'list' || input.action === 'search'
    if (scan) {
      cancel()
      active = new AbortController()
    }
    return service.query(input, scan ? active?.signal : undefined, scope ?? undefined)
  })
  registerTrustedIpcContract(
    cloudStorageIpc.command,
    guard,
    async (event, { revision, workspacePath, connectionId, ...input }) => {
      const scope = captureProjectScope(
        guard,
        workspacePath,
        isProject,
        captureForegroundWorkspace(guard, event),
      )
      if (!scope || connectionId !== 'default') return failure(new DriveError('workspace'), 'bind')
      try {
        await scope.checkOrigin()
      } catch {
        return failure(new DriveError('workspace'), 'bind')
      }
      if (input.action === 'trash') return service.trash(input, revision, scope)
      if (input.action === 'bind') return service.bind(input, revision, scope)
      const access = { rendererId: event.sender.id }
      if (input.action === 'footprint') return service.footprint(input.paths, scope, revision)
      if (input.action === 'inspect')
        return service.inspect(input.filePath, scope, access, revision)
      return service.transfer(service.prepare(input, scope, access, revision))
    },
  )
}
