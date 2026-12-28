import type { BrowserWindow } from 'electron'
import {
  updateIpc,
  updateIpcEvents,
  updateSnapshotChangedEventSchema,
  type UpdateSnapshot,
} from '../../shared/update'
import type { UpdateService } from '../update/update-service'
import { registerTrustedIpcContract, type TrustedRendererGuard } from './trusted-renderer-guard'

export function registerUpdaterIpc(
  service: UpdateService,
  mainWindow: BrowserWindow,
  trustedRendererGuard: TrustedRendererGuard,
): () => void {
  registerTrustedIpcContract(updateIpc.getSnapshot, trustedRendererGuard, () =>
    service.getSnapshot(),
  )
  registerTrustedIpcContract(updateIpc.check, trustedRendererGuard, () => service.check(true))
  registerTrustedIpcContract(updateIpc.startDownload, trustedRendererGuard, () =>
    service.startDownload(),
  )
  registerTrustedIpcContract(updateIpc.cancelDownload, trustedRendererGuard, () =>
    service.cancelDownload(),
  )
  registerTrustedIpcContract(updateIpc.defer, trustedRendererGuard, () => service.defer())
  registerTrustedIpcContract(updateIpc.ignoreVersion, trustedRendererGuard, () =>
    service.ignoreVersion(),
  )
  registerTrustedIpcContract(updateIpc.openManualInstaller, trustedRendererGuard, () =>
    service.openManualInstaller(),
  )
  registerTrustedIpcContract(updateIpc.manualAction, trustedRendererGuard, (_event, input) =>
    service.manualAction(input),
  )
  registerTrustedIpcContract(updateIpc.prepareInstall, trustedRendererGuard, () =>
    service.prepareInstall(),
  )
  registerTrustedIpcContract(updateIpc.installAndRestart, trustedRendererGuard, (_event, input) =>
    service.installAndRestart(input),
  )

  const publish = (snapshot: UpdateSnapshot): void => {
    if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
    const event = updateSnapshotChangedEventSchema.parse({ snapshot })
    mainWindow.webContents.send(updateIpcEvents.snapshotChanged, event)
  }
  // The renderer can ask for the snapshot before this handler exists and never asks again.
  publish(service.getSnapshot())
  return service.subscribe(publish)
}
