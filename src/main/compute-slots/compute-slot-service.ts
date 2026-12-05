import type {
  AddCodexHostNodeInput,
  ComputeSlotBoard,
  ComputeSlotNode,
  ComputeSlotSource,
  ComputeSlotSourceStatus,
} from '../../shared/compute-slots'
import type { CodexHostSlotAdapter } from '../codexhost/codexhost-slot-adapter'
import { unprobedNode, type ComputeSlotSourceAdapter } from './source-adapter'

const PROBE_CONCURRENCY = 4
const NODE_TIMEOUT_MS = 20_000
const SOURCE_ORDER: ComputeSlotSource[] = ['local', 'cclink', 'codexhost', 'ssh']

interface InFlight {
  controller: AbortController
  promise: Promise<ComputeSlotNode | null>
}

/**
 * Sole owner of the board's snapshot. It only aggregates: each adapter owns its source's facts and
 * settings. Snapshots live in memory only; nothing is probed at startup or in the background —
 * only an explicit refresh reaches the network or starts a child process.
 */
export class ComputeSlotService {
  private readonly cache = new Map<string, ComputeSlotNode>()
  private readonly inFlight = new Map<string, InFlight>()
  private refreshedAt: number | null = null
  private disposed = false

  constructor(
    private readonly adapters: ComputeSlotSourceAdapter[],
    private readonly codexHost: CodexHostSlotAdapter | null,
    private readonly now: () => number = Date.now,
  ) {}

  async getBoard(): Promise<ComputeSlotBoard> {
    const sorted = [...this.adapters].sort(
      (a, b) => SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source),
    )
    const nodes: ComputeSlotNode[] = []
    const sources: ComputeSlotSourceStatus[] = []
    for (const adapter of sorted) {
      sources.push(
        await adapter.getSourceStatus().catch((error: unknown) => ({
          source: adapter.source,
          state: 'error' as const,
          nodeCount: 0,
          detail: messageOf(error),
        })),
      )
      const descriptors = await adapter.listNodes().catch(() => [])
      for (const descriptor of descriptors) {
        const cached = this.cache.get(descriptor.nodeId)
        const node = cached
          ? {
              ...cached,
              name: descriptor.name,
              capabilities: descriptor.capabilities,
            }
          : unprobedNode(descriptor, adapter.source)
        nodes.push(this.inFlight.has(descriptor.nodeId) ? { ...node, status: 'probing' } : node)
      }
    }
    // Drop cache entries for nodes that no longer exist (e.g. removed connections).
    const live = new Set(nodes.map((node) => node.nodeId))
    for (const nodeId of this.cache.keys()) if (!live.has(nodeId)) this.cache.delete(nodeId)
    return { nodes, sources, refreshedAt: this.refreshedAt }
  }

  /** Probes one node, or every node when `nodeId` is omitted. Concurrent calls share work. */
  async refresh(nodeId?: string): Promise<ComputeSlotBoard> {
    if (this.disposed) throw new Error('算力位服务已停止')
    const targets: Array<{ adapter: ComputeSlotSourceAdapter; nodeId: string }> = []
    for (const adapter of this.adapters) {
      for (const descriptor of await adapter.listNodes().catch(() => [])) {
        if (!nodeId || descriptor.nodeId === nodeId) {
          targets.push({ adapter, nodeId: descriptor.nodeId })
        }
      }
    }
    if (nodeId && targets.length === 0) throw new Error('找不到这台机器，请刷新看板')
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < targets.length) {
        const target = targets[next++]
        await this.probe(target.adapter, target.nodeId)
      }
    }
    await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, targets.length) }, worker))
    if (!nodeId) this.refreshedAt = this.now()
    return this.getBoard()
  }

  cancel(nodeId?: string): void {
    for (const [id, flight] of this.inFlight) {
      if (!nodeId || id === nodeId) flight.controller.abort()
    }
  }

  async addCodexHost(input: AddCodexHostNodeInput): Promise<ComputeSlotBoard> {
    const adapter = this.requireCodexHost()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), NODE_TIMEOUT_MS)
    try {
      const nodeId = await adapter.add(input, controller.signal)
      // First probe right after adding, as the design requires; failures stay on the node.
      return await this.refresh(nodeId)
    } finally {
      clearTimeout(timer)
    }
  }

  async renameNode(nodeId: string, name: string): Promise<ComputeSlotBoard> {
    this.requireCodexHostNode(nodeId).rename(nodeId, name)
    return this.getBoard()
  }

  async updateNodeToken(nodeId: string, token: string): Promise<ComputeSlotBoard> {
    this.requireCodexHostNode(nodeId).updateToken(nodeId, token)
    return this.refresh(nodeId)
  }

  async removeNode(nodeId: string): Promise<ComputeSlotBoard> {
    this.cancel(nodeId)
    if (!this.requireCodexHostNode(nodeId).remove(nodeId)) {
      throw new Error('找不到这台机器，请刷新看板')
    }
    this.cache.delete(nodeId)
    return this.getBoard()
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.cancel()
    await Promise.allSettled([...this.inFlight.values()].map((flight) => flight.promise))
    await Promise.allSettled(this.adapters.map((adapter) => adapter.dispose()))
    this.cache.clear()
  }

  private probe(
    adapter: ComputeSlotSourceAdapter,
    nodeId: string,
  ): Promise<ComputeSlotNode | null> {
    const existing = this.inFlight.get(nodeId)
    if (existing) return existing.promise
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), NODE_TIMEOUT_MS)
    const promise = adapter
      .probeNode(nodeId, { signal: controller.signal })
      .catch((error: unknown) => {
        const previous = this.cache.get(nodeId)
        if (!previous) return null
        return {
          ...previous,
          status: controller.signal.aborted ? previous.status : ('unreachable' as const),
          errorCode: controller.signal.aborted ? ('CANCELLED' as const) : ('UNKNOWN' as const),
          detail: messageOf(error),
          probedAt: this.now(),
        }
      })
      .then((node) => {
        if (node) this.cache.set(nodeId, this.mergeWithPrevious(node))
        return node
      })
      .finally(() => {
        clearTimeout(timer)
        this.inFlight.delete(nodeId)
      })
    this.inFlight.set(nodeId, { controller, promise })
    return promise
  }

  /**
   * A failed probe must not wipe what was just seen: keep the last observed runtimes, greyed out,
   * together with their original observation time.
   */
  private mergeWithPrevious(node: ComputeSlotNode): ComputeSlotNode {
    const previous = this.cache.get(node.nodeId)
    // A cancelled probe tells nothing new; keep the previous result as it was.
    if (node.errorCode === 'CANCELLED' && previous) return previous
    if (node.online) return node
    if (!previous || previous.observedAt === null || previous.runtimes.length === 0) return node
    return {
      ...node,
      observedAt: previous.observedAt,
      platform: node.platform ?? previous.platform,
      sourceVersion: node.sourceVersion ?? previous.sourceVersion,
      runtimes: previous.runtimes.map((runtime) => ({ ...runtime, status: 'node-offline' })),
    }
  }

  private requireCodexHost(): CodexHostSlotAdapter {
    if (!this.codexHost) throw new Error('CodexHost 来源不可用')
    return this.codexHost
  }

  private requireCodexHostNode(nodeId: string): CodexHostSlotAdapter {
    if (!nodeId.startsWith('codexhost:')) throw new Error('这台机器不支持该操作')
    return this.requireCodexHost()
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
