import { app } from 'electron'
import { join } from 'node:path'
import { isFixedSpacePath } from '../../shared/fixed-spaces'
import { modalIpc, modalIpcEvents } from '../../shared/ipc/modal-compute'
import {
  registerTrustedIpcContract,
  TrustedIpcRegistrationScope,
} from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeService } from '../runtime/service-registry'
import { ModalComputeService } from './service'

export function createModalRuntime(runtime: CclinkStudioRuntimeState): RuntimeService {
  let registrations: TrustedIpcRegistrationScope | undefined
  async function stop() {
    registrations?.dispose()
    registrations = undefined
    const service = runtime.modalCompute
    runtime.modalCompute = undefined
    await service?.stop()
  }
  return {
    name: 'modal-compute',
    stop,
    async start() {
      const guard = runtime.trustedRendererGuard
      if (process.platform !== 'darwin' || !guard) return
      try {
        const service = new ModalComputeService(
          join(app.getPath('userData'), 'modal-compute'),
          () => {
            const win = runtime.mainWindow
            if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
              win.webContents.send(modalIpcEvents.changed)
          },
          undefined,
          (root) => {
            const ws = runtime.workspaceStateService
            return (
              !!ws && ws.isLocalProjectOpen(root) && !isFixedSpacePath(ws.getFixedSpaces(), root)
            )
          },
          async (path) => runtime.fileService?.assertMachineBrowsable?.(path) ?? path,
          async (root) => {
            const ws = runtime.workspaceStateService
            if (!ws) throw Error('项目状态未就绪')
            await ws.assertWorkspaceOrigin(root)
          },
        )
        runtime.modalCompute = service
        await service.start()
        registrations = new TrustedIpcRegistrationScope()
        registerTrustedIpcContract(
          modalIpc.request,
          {
            assert: guard.assert.bind(guard),
            isTrusted: guard.isTrusted.bind(guard),
            ipcRegistrations: registrations,
          },
          (_event, input) => service.request(input, input.workspaceId),
        )
      } catch {
        await stop()
        console.warn('[Modal] 任务记录加载失败，云端任务可能仍在运行，请核对控制台')
      }
    },
  }
}
