import type { BrowserWindow } from 'electron'
import type { ComputeSlotResult } from '../../shared/compute-slots'
import { computeSlotsIpcEvents } from '../../shared/ipc/compute-slots'
import { computeSlotsContracts as computeSlotsIpc } from '../../shared/ipc/compute-slots-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { ComputeSlotService } from './compute-slot-service'

export function registerComputeSlotsIpc(
  getService: () => ComputeSlotService | null,
  guard: TrustedRendererGuard,
  mainWindow?: BrowserWindow | null,
): void {
  const service = getService()
  if (service && mainWindow) {
    service.onChanged((revision) => {
      if (!mainWindow.isDestroyed()) {
        mainWindow.webContents.send(computeSlotsIpcEvents.changed, revision)
      }
    })
  }
  async function result<T>(
    action: (service: ComputeSlotService) => Promise<T>,
  ): Promise<ComputeSlotResult<T>> {
    const service = getService()
    if (!service) {
      return {
        success: false,
        error: { code: 'UNAVAILABLE', message: '运行时额度看板当前不可用。' },
      }
    }
    try {
      return { success: true, value: await action(service) }
    } catch (error) {
      // Messages come from Studio's own validation and CodexHost error mapping; never tokens.
      const message = error instanceof Error ? error.message : '操作失败'
      return { success: false, error: { code: 'COMPUTE_SLOTS_FAILED', message } }
    }
  }
  registerTrustedIpcContract(computeSlotsIpc.getBoard, guard, () =>
    result((service) => service.getBoard()),
  )
  registerTrustedIpcContract(computeSlotsIpc.refresh, guard, (_event, input) =>
    result((service) => service.refresh(input.nodeId, input.scope)),
  )
  registerTrustedIpcContract(computeSlotsIpc.cancel, guard, (_event, input) =>
    result(async (service) => {
      service.cancel(input.nodeId)
      return null
    }),
  )
  registerTrustedIpcContract(computeSlotsIpc.previewCodexHostInput, guard, (_event, input) =>
    result(async (service) => service.previewCodexHostInput(input.connection)),
  )
  registerTrustedIpcContract(computeSlotsIpc.addCodexHost, guard, (_event, input) =>
    result((service) =>
      service.addCodexHost({
        connection: input.connection,
        ...(input.name ? { name: input.name } : {}),
      }),
    ),
  )
  registerTrustedIpcContract(computeSlotsIpc.renameNode, guard, (_event, input) =>
    result((service) => service.renameNode(input.nodeId, input.name)),
  )
  registerTrustedIpcContract(computeSlotsIpc.updateCodexHostConnection, guard, (_event, input) =>
    result((service) => service.updateCodexHostConnection(input.nodeId, input.connection)),
  )
  registerTrustedIpcContract(computeSlotsIpc.removeNode, guard, (_event, input) =>
    result((service) => service.removeNode(input.nodeId)),
  )
  registerTrustedIpcContract(computeSlotsIpc.discoverLocalCodexHost, guard, () =>
    result((service) => service.discoverLocalCodexHost()),
  )
  registerTrustedIpcContract(computeSlotsIpc.importLocalCodexHost, guard, (_event, input) =>
    result((service) => service.importLocalCodexHost(input.origin)),
  )
}
