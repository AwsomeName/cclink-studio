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
  const scans = new Map<string, AbortController>()
  const cancel = () => {
    for (const scan of scans.values()) scan.abort()
    scans.clear()
  }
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
    if (input.action !== 'list' && input.action !== 'search')
      return service.query(input, undefined, scope ?? undefined)
    const key = (input.action === 'list' && input.surface) || 'browser'
    scans.get(key)?.abort()
    const scan = new AbortController()
    scans.set(key, scan)
    return service.query(input, scan.signal, scope ?? undefined).finally(() => {
      if (scans.get(key) === scan) scans.delete(key)
    })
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
