import { app, shell, type WebContents } from 'electron'
import { join, sep } from 'node:path'
import { isFixedSpacePath } from '../../shared/fixed-spaces'
import { kaggleIpc, kaggleIpcEvents } from '../../shared/ipc/kaggle-compute'
import {
  registerTrustedIpcContract,
  TrustedIpcRegistrationScope,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeService } from '../runtime/service-registry'
import { KaggleComputeService } from './service'
import { cliBridge } from './bridge'

export function registerKaggleIpc(service: KaggleComputeService, guard: TrustedRendererGuard) {
  let watcher: WebContents | undefined
  function detach() {
    watcher?.removeListener('destroyed', detach)
    watcher?.removeListener('did-start-loading', detach)
    watcher = undefined
    service.stopLogs()
  }
  registerTrustedIpcContract(kaggleIpc.request, guard, (event, input) => {
    if (input.action === 'logs' && input.mode === 'follow' && watcher !== event.sender) {
      detach()
      watcher = event.sender
      watcher.once('destroyed', detach)
      watcher.once('did-start-loading', detach)
    }
    return service.request(input)
  })
  return detach
}

export function createKaggleRuntime(runtime: CclinkStudioRuntimeState): RuntimeService {
  let registrations: TrustedIpcRegistrationScope | undefined
  let detach: (() => void) | undefined
  async function stop() {
    detach?.()
    detach = undefined
    registrations?.dispose()
    registrations = undefined
    const service = runtime.kaggleCompute
    runtime.kaggleCompute = undefined
    await service?.stop()
  }
  return {
    name: 'kaggle-compute',
    stop,
    async start() {
      const guard = runtime.trustedRendererGuard
      if (process.platform !== 'darwin' || !guard) return
      try {
        const service = new KaggleComputeService(join(app.getPath('userData'), 'kaggle-compute'), {
          bridge: cliBridge(
            (path) =>
              !!runtime.workspaceStateService
                ?.listLocalWorkspaces()
                .some(({ workspacePath: root }) => path === root || path.startsWith(root + sep)),
          ),
          open: (root) => {
            const ws = runtime.workspaceStateService
            return (
              !!ws && ws.isLocalProjectOpen(root) && !isFixedSpacePath(ws.getFixedSpaces(), root)
            )
          },
          origin: async (root) => {
            const ws = runtime.workspaceStateService
            if (!ws) throw Error('项目状态未就绪')
            await ws.assertWorkspaceOrigin(root)
          },
          check: async (path) => {
            if (!runtime.fileService?.assertMachineBrowsable) throw Error('文件服务未就绪')
            return runtime.fileService.assertMachineBrowsable(path)
          },
          changed: () => {
            const win = runtime.mainWindow
            if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
              win.webContents.send(kaggleIpcEvents.changed)
          },
          openUrl: (url) => shell.openExternal(url),
        })
        runtime.kaggleCompute = service
        await service.start()
        registrations = new TrustedIpcRegistrationScope()
        detach = registerKaggleIpc(service, {
          assert: guard.assert.bind(guard),
          isTrusted: guard.isTrusted.bind(guard),
          ipcRegistrations: registrations,
        })
      } catch {
        await stop()
        console.warn('[Kaggle] 服务初始化失败，请在 Kaggle 页面核实云端任务')
      }
    },
  }
}
