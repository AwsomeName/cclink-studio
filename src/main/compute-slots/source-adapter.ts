import type {
  ComputeSlotAccount,
  ComputeSlotErrorCode,
  ComputeSlotNode,
  ComputeSlotNodeCapabilities,
  ComputeSlotNodeStatus,
  ComputeSlotRuntime,
  ComputeSlotSource,
  ComputeSlotSourceStatus,
} from '../../shared/compute-slots'

export interface ComputeSlotNodeDescriptor {
  nodeId: string
  name: string
  endpointSummary: string
  /** This computer (local node or loopback CodexHost); probed by `this-machine` refreshes. */
  thisMachine: boolean
  capabilities: ComputeSlotNodeCapabilities
}

export interface ComputeSlotProbeOptions {
  /** Last observation of this node only, for partial failures of independent account sources. */
  previous?: Readonly<ComputeSlotNode>
  /** Aborts network requests and child processes of this probe. */
  signal: AbortSignal
}

/**
 * One adapter per source. Adapters translate their own protocol into the neutral board model and
 * own nothing else: connection settings stay with their existing owners (e.g. CodexHost's
 * connection store). Listing never touches the network; only `probeNode` may.
 */
export interface ComputeSlotSourceAdapter {
  readonly source: ComputeSlotSource
  /** Zero-network health of the source itself (for the banner above the nodes). */
  getSourceStatus(): Promise<ComputeSlotSourceStatus>
  /** Zero-network list of known nodes. */
  listNodes(): Promise<ComputeSlotNodeDescriptor[]>
  /**
   * Probes one node. A failing node must resolve to a degraded node carrying an error code, never
   * reject; only cancellation may surface as `CANCELLED`. Returns null for an unknown id.
   */
  probeNode(nodeId: string, options: ComputeSlotProbeOptions): Promise<ComputeSlotNode | null>
  observedRuntimes?(nodeId: string): ComputeSlotRuntime[]
  dispose(): Promise<void>
}

/** A route may become reachable again before the next successful account probe. */
export function retainQuotaWindows(accounts: readonly ComputeSlotAccount[]): ComputeSlotAccount[] {
  return accounts.map((account) => ({
    ...account,
    windows: account.windows.map((window) => ({ ...window, retained: true })),
  }))
}

/** Board status for a node that failed before any content was observed. */
export function failedNode(
  descriptor: ComputeSlotNodeDescriptor,
  source: ComputeSlotSource,
  status: ComputeSlotNodeStatus,
  errorCode: ComputeSlotErrorCode,
  detail: string,
  probedAt: number,
): ComputeSlotNode {
  return {
    source,
    nodeId: descriptor.nodeId,
    name: descriptor.name,
    online: false,
    status,
    observedAt: null,
    probedAt,
    endpointSummary: descriptor.endpointSummary,
    thisMachine: descriptor.thisMachine,
    platform: null,
    sourceVersion: null,
    capabilities: descriptor.capabilities,
    runtimes: [],
    errorCode,
    detail,
    diagnostics: [{ step: 'probe', errorCode, detail }],
  }
}

/** Placeholder shown before the first explicit refresh; startup never probes. */
export function unprobedNode(
  descriptor: ComputeSlotNodeDescriptor,
  source: ComputeSlotSource,
): ComputeSlotNode {
  return {
    source,
    nodeId: descriptor.nodeId,
    name: descriptor.name,
    online: source === 'local',
    status: 'not-probed',
    observedAt: null,
    probedAt: null,
    endpointSummary: descriptor.endpointSummary,
    thisMachine: descriptor.thisMachine,
    platform: null,
    sourceVersion: null,
    capabilities: descriptor.capabilities,
    runtimes: [],
    errorCode: null,
    detail: null,
    diagnostics: [],
  }
}
