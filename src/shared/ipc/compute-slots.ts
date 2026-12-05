import { defineIpcCall } from './contract'
import type { AddCodexHostNodeInput, ComputeSlotBoard, ComputeSlotResult } from '../compute-slots'

/** The board's only IPC surface. Reads never probe; probing happens only on explicit refresh. */
export const computeSlotsIpc = {
  getBoard: defineIpcCall<[], ComputeSlotResult<ComputeSlotBoard>>('compute-slots:get-board'),
  refresh: defineIpcCall<[{ nodeId?: string }], ComputeSlotResult<ComputeSlotBoard>>(
    'compute-slots:refresh',
  ),
  cancel: defineIpcCall<[{ nodeId?: string }], ComputeSlotResult<null>>('compute-slots:cancel'),
  addCodexHost: defineIpcCall<[AddCodexHostNodeInput], ComputeSlotResult<ComputeSlotBoard>>(
    'compute-slots:add-codexhost',
  ),
  renameNode: defineIpcCall<
    [{ nodeId: string; name: string }],
    ComputeSlotResult<ComputeSlotBoard>
  >('compute-slots:rename-node'),
  updateNodeToken: defineIpcCall<
    [{ nodeId: string; token: string }],
    ComputeSlotResult<ComputeSlotBoard>
  >('compute-slots:update-node-token'),
  removeNode: defineIpcCall<[{ nodeId: string }], ComputeSlotResult<ComputeSlotBoard>>(
    'compute-slots:remove-node',
  ),
} as const

export interface ComputeSlotsApiContract {
  getBoard(): Promise<ComputeSlotResult<ComputeSlotBoard>>
  refresh(input: { nodeId?: string }): Promise<ComputeSlotResult<ComputeSlotBoard>>
  cancel(input: { nodeId?: string }): Promise<ComputeSlotResult<null>>
  addCodexHost(input: AddCodexHostNodeInput): Promise<ComputeSlotResult<ComputeSlotBoard>>
  renameNode(input: { nodeId: string; name: string }): Promise<ComputeSlotResult<ComputeSlotBoard>>
  updateNodeToken(input: {
    nodeId: string
    token: string
  }): Promise<ComputeSlotResult<ComputeSlotBoard>>
  removeNode(input: { nodeId: string }): Promise<ComputeSlotResult<ComputeSlotBoard>>
}
