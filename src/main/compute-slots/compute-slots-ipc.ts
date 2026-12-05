import type { ComputeSlotResult } from '../../shared/compute-slots'
import { computeSlotsContracts as computeSlotsIpc } from '../../shared/ipc/compute-slots-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { ComputeSlotService } from './compute-slot-service'

export function registerComputeSlotsIpc(
  getService: () => ComputeSlotService | null,
  guard: TrustedRendererGuard,
): void {
  async function result<T>(
    action: (service: ComputeSlotService) => Promise<T>,
  ): Promise<ComputeSlotResult<T>> {
    const service = getService()
    if (!service) {
      return { success: false, error: { code: 'UNAVAILABLE', message: '算力位看板当前不可用。' } }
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
    result((service) => service.refresh(input.nodeId)),
  )
  registerTrustedIpcContract(computeSlotsIpc.cancel, guard, (_event, input) =>
    result(async (service) => {
      service.cancel(input.nodeId)
      return null
    }),
  )
  registerTrustedIpcContract(computeSlotsIpc.addCodexHost, guard, (_event, input) =>
    result((service) => service.addCodexHost(input)),
  )
  registerTrustedIpcContract(computeSlotsIpc.renameNode, guard, (_event, input) =>
    result((service) => service.renameNode(input.nodeId, input.name)),
  )
  registerTrustedIpcContract(computeSlotsIpc.updateNodeToken, guard, (_event, input) =>
    result((service) => service.updateNodeToken(input.nodeId, input.token)),
  )
  registerTrustedIpcContract(computeSlotsIpc.removeNode, guard, (_event, input) =>
    result((service) => service.removeNode(input.nodeId)),
  )
}
