import { app, dialog } from 'electron'
import { join } from 'node:path'
import { colabIpcEvents, colabIpc } from '../../shared/ipc/colab-compute'
import {
  registerTrustedIpcContract,
  TrustedIpcRegistrationScope,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeService } from '../runtime/service-registry'
import { ColabComputeService, failure } from './service'

export function registerColabIpc(service: ColabComputeService, guard: TrustedRendererGuard) {
  registerTrustedIpcContract(colabIpc.request, guard, (_event, input) => service.request(input))
}

export function createColabRuntime(runtime: CclinkStudioRuntimeState): RuntimeService {
  let registrations: TrustedIpcRegistrationScope | undefined
  async function stop() {
    registrations?.dispose()
    registrations = undefined
    const service = runtime.colab
    runtime.colab = undefined
    await service?.stop()
  }
  return {
    name: 'colab-compute',
    stop,
    async start() {
      const guard = runtime.trustedRendererGuard
      if (process.platform !== 'darwin' || !guard) return
      try {
        registrations = new TrustedIpcRegistrationScope()
        const service = new ColabComputeService(
          join(app.getPath('userData'), 'colab-compute'),
          () => {
            const win = runtime.mainWindow
            if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
              win.webContents.send(colabIpcEvents.changed)
          },
          undefined,
          Date.now,
          async (path) => runtime.fileService?.assertMachineBrowsable?.(path) ?? path,
        )
        runtime.colab = service
        registerColabIpc(service, {
          assert: guard.assert.bind(guard),
          isTrusted: guard.isTrusted.bind(guard),
          ipcRegistrations: registrations,
        })
        await service.start(() => !!runtime.mainWindow?.isFocused())
      } catch (e) {
        await stop()
        console.warn('[Colab] 服务启动失败', failure(e).error)
      }
    },
  }
}

// Called by the existing macOS before-quit flush, before the main window is destroyed.
export async function canQuitColab(service?: ColabComputeService) {
  if (!service) return true
  try {
    return await service.confirmQuit(
      async () =>
        (
          await dialog.showMessageBox({
            type: 'warning',
            title: '退出 Studio',
            message: 'Colab 实例可能仍在消耗 CU',
            detail:
              '全部释放将停止当前账号的所有实例（含外部实例），未保存的数据会丢失。保留运行后 Studio 不再执行空闲释放。',
            buttons: ['全部释放并退出（推荐）', '保留运行并退出', '取消'],
            defaultId: 0,
            cancelId: 2,
          })
        ).response,
    )
  } catch (e) {
    await dialog.showMessageBox({
      type: 'error',
      message: '未确认全部释放，已取消退出',
      detail: failure(e).error,
    })
    return false
  }
}
