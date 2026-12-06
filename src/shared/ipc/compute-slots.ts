import { defineIpcCall } from './contract'
import type {
  AddCodexHostNodeInput,
  ComputeSlotBoard,
  ComputeSlotRefreshScope,
  ComputeSlotResult,
  LocalCodexHostCandidate,
} from '../compute-slots'

export interface ComputeSlotRefreshInput {
  nodeId?: string
  scope?: ComputeSlotRefreshScope
}

/** The board's only IPC surface. Reads never probe; probing happens only on explicit refresh. */
export const computeSlotsIpc = {
  getBoard: defineIpcCall<[], ComputeSlotResult<ComputeSlotBoard>>('compute-slots:get-board'),
  refresh: defineIpcCall<[ComputeSlotRefreshInput], ComputeSlotResult<ComputeSlotBoard>>(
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
  /** Reads only the address and version of this computer's CodexHost; never its token. */
  discoverLocalCodexHost: defineIpcCall<[], ComputeSlotResult<LocalCodexHostCandidate | null>>(
    'compute-slots:discover-local-codexhost',
  ),
  /** After the user confirmed: the main process reads the token itself and saves the node. */
  importLocalCodexHost: defineIpcCall<[{ origin: string }], ComputeSlotResult<ComputeSlotBoard>>(
    'compute-slots:import-local-codexhost',
  ),
} as const

/** Main → renderer: the board snapshot changed; payload is a revision number only. */
export const computeSlotsIpcEvents = {
  changed: 'compute-slots:changed',
} as const

export function parseComputeSlotsChangedEvent(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export interface ComputeSlotsApiContract {
  getBoard(): Promise<ComputeSlotResult<ComputeSlotBoard>>
  refresh(input: ComputeSlotRefreshInput): Promise<ComputeSlotResult<ComputeSlotBoard>>
  cancel(input: { nodeId?: string }): Promise<ComputeSlotResult<null>>
  addCodexHost(input: AddCodexHostNodeInput): Promise<ComputeSlotResult<ComputeSlotBoard>>
  renameNode(input: { nodeId: string; name: string }): Promise<ComputeSlotResult<ComputeSlotBoard>>
  updateNodeToken(input: {
    nodeId: string
    token: string
  }): Promise<ComputeSlotResult<ComputeSlotBoard>>
  removeNode(input: { nodeId: string }): Promise<ComputeSlotResult<ComputeSlotBoard>>
  discoverLocalCodexHost(): Promise<ComputeSlotResult<LocalCodexHostCandidate | null>>
  importLocalCodexHost(input: { origin: string }): Promise<ComputeSlotResult<ComputeSlotBoard>>
  /** Subscribes to board changes; returns an unsubscribe function. */
  onChanged(callback: (revision: number) => void): () => void
}
