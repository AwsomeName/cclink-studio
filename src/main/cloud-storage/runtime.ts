import { isFixedSpacePath } from '../../shared/fixed-spaces'
import { app } from 'electron'
import { join } from 'node:path'
import { cloudStorageIpcEvents } from '../../shared/ipc/cloud-storage'
import { TrustedIpcRegistrationScope } from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeService } from '../runtime/service-registry'
import { CloudStorageService } from './service'
import { registerCloudStorageIpc } from './cloud-storage-ipc'

export function createCloudStorageRuntime(runtime: CclinkStudioRuntimeState): RuntimeService {
  const name = 'cloud-storage'
  let registrations: TrustedIpcRegistrationScope | undefined
  async function stop() {
    const service = runtime.cloudStorage
    runtime.cloudStorage = undefined
    registrations?.dispose()
    registrations = undefined
    await service?.stop()
    runtime.capabilities.unavailable(name, '云盘已停止')
  }
  return {
    name,
    stop,
    async start() {
      if (registrations) return
      const guard = runtime.trustedRendererGuard,
        credentials = runtime.credentialService
      if (!guard || !credentials) {
        runtime.capabilities.unavailable(name, '云盘依赖未就绪')
        return
      }
      try {
        await credentials.ensureLoaded()
        let scheduled = false
        function changed() {
          if (scheduled) return
          scheduled = true
          queueMicrotask(() => {
            scheduled = false
            if (runtime.cloudStorage !== service) return
            try {
              const { state, reason } = service.connectionStatus()
              runtime.capabilities.set(
                name,
                state,
                state === 'ready' ? undefined : (reason ?? '请在设置中连接或核验 Google Drive'),
              )
            } catch {
              runtime.capabilities.degraded(name, '本地凭证不可用')
            }
            const win = runtime.mainWindow
            if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
              win.webContents.send(cloudStorageIpcEvents.changed)
          })
        }
        const service = (runtime.cloudStorage = new CloudStorageService(
          join(app.getPath('userData'), name),
          credentials,
          changed,
          runtime.fileService ?? undefined,
          async (path) => {
            if (!runtime.editorModule || !runtime.mainWindow || runtime.mainWindow.isDestroyed())
              return false
            const state = await runtime.editorModule.querySessionState(path)
            return !state.dirty && !state.conflict
          },
        ))
        if (runtime.settingsService?.getAll().disabledAgentToolModules?.includes(name))
          service.queue.disable()
        registrations = new TrustedIpcRegistrationScope()
        const unsubscribe = guard.onWorkspaceChanged?.(changed)
        if (unsubscribe) registrations.onDispose(unsubscribe)
        registerCloudStorageIpc(
          service,
          {
            ...guard,
            assert: (event) => guard.assertRole(event, ['main']),
            isTrusted: guard.isTrusted.bind(guard),
            ipcRegistrations: registrations,
          },
          (root) =>
            !!runtime.workspaceStateService &&
            !isFixedSpacePath(runtime.workspaceStateService.getFixedSpaces(), root),
        )
        changed()
      } catch {
        await stop()
        runtime.capabilities.failed(name, '云盘初始化失败，请检查本地存储')
      }
    },
  }
}
