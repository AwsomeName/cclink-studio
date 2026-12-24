import { LoginStartup } from './login-startup'
import { CodexHostAccess } from '../codexhost/codexhost-access'
import { CodexHostDesktop } from '../codexhost/codexhost-desktop'
import type {
  CodexHostConnectionInput,
  CodexHostInputPreview,
  CodexHostSaveOutcome,
  ComputeSlotBoard,
  ComputeSlotNode,
  ComputeSlotRefreshScope,
  ComputeSlotSource,
  ComputeSlotSourceStatus,
  LocalCodexHostCandidate,
  SaveCodexHostConnectionInput,
  VerifiedCodexHostManifest,
} from '../../shared/compute-slots'
import type { CodexHostSaveResult, CodexHostSlotAdapter } from '../codexhost/codexhost-slot-adapter'
import {
  discoverLocalCodexHost,
  readLocalCodexHostToken,
  type LocalCodexHostReady,
} from '../codexhost/codexhost-local-discovery'
import {
  failedNode,
  retainQuotaWindows,
  unprobedNode,
  type ComputeSlotNodeDescriptor,
  type ComputeSlotSourceAdapter,
} from './source-adapter'
import { LOCAL_NODE_ID } from './local-slot-adapter'

const PROBE_CONCURRENCY = 4
const NODE_TIMEOUT_MS = 20_000
/** Minimum gap between automatic refreshes of the same node after Agent runs. */
export const RUN_SETTLED_REFRESH_INTERVAL_MS = 3 * 60_000

export interface LocalCodexHostDiscovery {
  discover(): Promise<LocalCodexHostReady | null>
  readToken(origin: string): Promise<{ origin: string; token: string }>
}

const defaultDiscovery: LocalCodexHostDiscovery = {
  discover: () => discoverLocalCodexHost(),
  readToken: (origin) => readLocalCodexHostToken(origin),
}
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
  readonly loginStartup = new LoginStartup()
  readonly localAccess = new CodexHostAccess()
  readonly localDesktop = new CodexHostDesktop()
  private readonly cache = new Map<string, ComputeSlotNode>()
  private readonly inFlight = new Map<string, InFlight>()
  private refreshedAt: number | null = null
  private disposed = false
  private revision = 0
  private readonly listeners = new Set<(revision: number) => void>()

  constructor(
    private readonly adapters: ComputeSlotSourceAdapter[],
    private readonly codexHost: CodexHostSlotAdapter | null,
    private readonly now: () => number = Date.now,
    private readonly localDiscovery: LocalCodexHostDiscovery = defaultDiscovery,
    observedSource?: { subscribe(listener: () => void): () => void },
  ) {
    if (codexHost?.routes) codexHost.routes.onChange = () => this.emitChanged()
    this.unsubscribeObserved = observedSource?.subscribe(() => this.emitChanged())
  }

  private readonly unsubscribeObserved?: () => void

  /**
   * Notifies every view (status bar, settings board, Agent runtime menu) that the snapshot
   * changed; they re-read it with `getBoard`. The payload is only a revision number.
   */
  onChanged(listener: (revision: number) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emitChanged(): void {
    this.revision += 1
    for (const listener of this.listeners) {
      try {
        listener(this.revision)
      } catch {
        // A broken view must not stop the others or the probe.
      }
    }
  }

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
        if (
          adapter.source === 'codexhost' &&
          !descriptor.thisMachine &&
          this.codexHost?.addresses
        ) {
          node.addresses = this.codexHost.addresses(descriptor.nodeId)
          const id = descriptor.nodeId.slice('codexhost:'.length)
          const verified = this.codexHost.routes?.verifiedAt(id)
          if (node.addresses?.some((a) => a.status === 'selected')) {
            node.endpointSummary = descriptor.endpointSummary
            if (verified && verified > (node.probedAt ?? 0)) {
              node.status = 'online'
              node.online = true
              node.probedAt = verified
              node.detail = null
              node.errorCode = null
            }
          } else if (
            this.codexHost.routes?.managed(id) &&
            !node.addresses?.some((a) => a.status === 'checking')
          ) {
            node.online = false
            node.status = 'unreachable'
            node.detail = node.addresses?.length
              ? '暂无通过核验的地址'
              : '已保留配对，请添加连接地址'
          }
        }
        const observed = adapter.observedRuntimes?.(descriptor.nodeId) ?? []
        if (observed.length) {
          for (const runtime of observed) {
            if (
              runtime.observedAt !== null &&
              (node.observedAt === null || runtime.observedAt > node.observedAt)
            ) {
              node.observedAt = runtime.observedAt
            }
          }
          const ids = new Set(observed.map((runtime) => runtime.runtimeId))
          node.runtimes = [
            ...node.runtimes.filter((runtime) => !ids.has(runtime.runtimeId)),
            ...observed,
          ]
        }
        nodes.push(this.inFlight.has(descriptor.nodeId) ? { ...node, status: 'probing' } : node)
      }
    }
    // Drop cache entries for nodes that no longer exist (e.g. removed connections).
    const live = new Set(nodes.map((node) => node.nodeId))
    for (const nodeId of this.cache.keys()) if (!live.has(nodeId)) this.cache.delete(nodeId)
    return { nodes, sources, refreshedAt: this.refreshedAt }
  }

  /**
   * Probes one node, or every node in `scope` when `nodeId` is omitted (`this-machine`: only the
   * local node and loopback CodexHost, so remote hosts never slow the status bar). Concurrent
   * calls share work.
   */
  async refresh(
    nodeId?: string,
    scope: ComputeSlotRefreshScope = 'all',
  ): Promise<ComputeSlotBoard> {
    if (this.disposed) throw new Error('运行时额度看板已停止')
    const targets: Array<{
      adapter: ComputeSlotSourceAdapter
      descriptor: ComputeSlotNodeDescriptor
    }> = []
    for (const adapter of this.adapters) {
      for (const descriptor of await adapter.listNodes().catch(() => [])) {
        const wanted = nodeId
          ? descriptor.nodeId === nodeId
          : scope === 'all' || descriptor.thisMachine
        if (wanted) targets.push({ adapter, descriptor })
      }
    }
    if (nodeId && targets.length === 0) throw new Error('找不到这台机器，请刷新看板')
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < targets.length) {
        const target = targets[next++]
        await this.probe(target.adapter, target.descriptor)
      }
    }
    await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, targets.length) }, worker))
    if (!nodeId && scope === 'all') {
      this.refreshedAt = this.now()
      this.emitChanged()
    }
    return this.getBoard()
  }

  /**
   * After an Agent run ends, refresh only its node, once the user has checked that node, at most
   * every three minutes, and never on top of a probe already running.
   */
  noteAgentRunSettled(nodeId = LOCAL_NODE_ID): void {
    if (this.disposed || this.inFlight.has(nodeId)) return
    const node = this.cache.get(nodeId)
    if (node?.probedAt == null || node.status === 'auth-failed') return
    if (this.now() - node.probedAt < RUN_SETTLED_REFRESH_INTERVAL_MS) return
    void this.refresh(nodeId).catch(() => {})
  }

  /** CodexHost running on this computer and not yet imported (or imported: then its node id). */
  async discoverLocalCodexHost(): Promise<LocalCodexHostCandidate | null> {
    const adapter = this.requireCodexHost()
    const ready = await this.localDiscovery.discover()
    if (!ready) return null
    return {
      origin: ready.origin,
      version: ready.version,
      existingNodeId: adapter.nodeIdForOrigin(ready.origin),
    }
  }

  /**
   * Imports this computer's CodexHost after the user confirmed: re-reads its token from the ready
   * file in this process, verifies it, saves it, then probes the node once.
   */
  async importLocalCodexHost(origin: string): Promise<ComputeSlotBoard> {
    const adapter = this.requireCodexHost()
    const ready = await this.localDiscovery.readToken(origin)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), NODE_TIMEOUT_MS)
    try {
      const nodeId = await adapter.importLocal(ready, controller.signal)
      await this.invalidateProbe(nodeId)
      this.emitChanged()
      return await this.refresh(nodeId)
    } finally {
      clearTimeout(timer)
    }
  }

  private async invalidateProbe(nodeId: string) {
    const pending = this.inFlight.get(nodeId)
    if (pending) {
      pending.controller.abort()
      await pending.promise
    }
    this.cache.delete(nodeId)
  }

  cancel(nodeId?: string): void {
    for (const [id, flight] of this.inFlight) {
      if (!nodeId || id === nodeId) flight.controller.abort()
    }
  }

  /** Offline preview of a pasted link; no network, no token in the result. */
  get routes() {
    return this.requireCodexHost().routes
  }

  previewCodexHostInput(connection: CodexHostConnectionInput): CodexHostInputPreview {
    return this.requireCodexHost().preview(connection)
  }

  verifyCodexHostInput(connection: CodexHostConnectionInput, signal: AbortSignal) {
    return this.requireCodexHost().verifyInput(connection, signal)
  }

  async addCodexHost(
    input: SaveCodexHostConnectionInput,
    manifest?: VerifiedCodexHostManifest,
  ): Promise<CodexHostSaveOutcome> {
    const adapter = this.requireCodexHost()
    return this.saveCodexHost((signal) => adapter.add(input, signal, manifest))
  }

  async updateCodexHostConnection(
    nodeId: string,
    connection: CodexHostConnectionInput,
    manifest?: VerifiedCodexHostManifest,
  ): Promise<CodexHostSaveOutcome> {
    const adapter = this.requireCodexHostNode(nodeId)
    return this.saveCodexHost((signal) =>
      adapter.updateConnection(nodeId, connection, signal, manifest),
    )
  }

  private async saveCodexHost(
    action: (signal: AbortSignal) => Promise<CodexHostSaveResult>,
  ): Promise<CodexHostSaveOutcome> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), NODE_TIMEOUT_MS)
    let result: CodexHostSaveResult
    try {
      result = await action(controller.signal)
    } finally {
      clearTimeout(timer)
    }
    if (result.status !== 'saved') return result
    await this.invalidateProbe(result.nodeId)
    this.emitChanged()
    // First probe right after saving; failures stay on the node.
    return { status: 'saved', nodeId: result.nodeId, board: await this.refresh(result.nodeId) }
  }

  async renameNode(nodeId: string, name: string): Promise<ComputeSlotBoard> {
    this.requireCodexHostNode(nodeId).rename(nodeId, name)
    this.emitChanged()
    return this.getBoard()
  }

  async removeNode(nodeId: string): Promise<ComputeSlotBoard> {
    this.cancel(nodeId)
    if (!this.requireCodexHostNode(nodeId).remove(nodeId)) {
      throw new Error('找不到这台机器，请刷新看板')
    }
    this.cache.delete(nodeId)
    this.emitChanged()
    return this.getBoard()
  }

  async dispose(): Promise<void> {
    this.unsubscribeObserved?.()
    this.loginStartup.dispose()
    this.localAccess.dispose()
    this.localDesktop.dispose()
    this.disposed = true
    this.listeners.clear()
    this.cancel()
    await Promise.allSettled([...this.inFlight.values()].map((flight) => flight.promise))
    await Promise.allSettled(this.adapters.map((adapter) => adapter.dispose()))
    this.cache.clear()
  }

  private probe(
    adapter: ComputeSlotSourceAdapter,
    descriptor: ComputeSlotNodeDescriptor,
  ): Promise<ComputeSlotNode | null> {
    const { nodeId } = descriptor
    const existing = this.inFlight.get(nodeId)
    if (existing) return existing.promise
    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(new DOMException('节点探测超时', 'TimeoutError')),
      NODE_TIMEOUT_MS,
    )
    const timedOut = () => controller.signal.reason?.name === 'TimeoutError'
    const cancelled = () => controller.signal.aborted && !timedOut()
    const timeoutNode = () =>
      failedNode(descriptor, adapter.source, 'timeout', 'TIMEOUT', '节点探测超时', this.now())
    const promise = adapter
      .probeNode(nodeId, { signal: controller.signal, previous: this.cache.get(nodeId) })
      .then(
        // A result arriving after the deadline is still a timeout; keep the adapter's own if it is one.
        // null means the node is gone or was skipped, so there is nothing to mark as timed out.
        (node) => (node && timedOut() && node.status !== 'timeout' ? timeoutNode() : node),
        () => {
          if (cancelled()) return null
          if (timedOut()) return timeoutNode()
          // Unexpected errors may carry paths or other internals; never show their message.
          return failedNode(
            descriptor,
            adapter.source,
            'unreachable',
            'UNKNOWN',
            '读取节点信息失败，请稍后重试',
            this.now(),
          )
        },
      )
      .then((node) => {
        // A cancelled or removed node must not be written back by a late result.
        if (node && !cancelled()) this.cache.set(nodeId, this.mergeWithPrevious(node))
        return node
      })
      .finally(() => {
        clearTimeout(timer)
        this.inFlight.delete(nodeId)
        if (!this.disposed) this.emitChanged()
      })
    this.inFlight.set(nodeId, { controller, promise })
    // Views show the node as probing right away.
    this.emitChanged()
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
      runtimes: previous.runtimes.map((runtime) => ({
        ...runtime,
        status: 'node-offline',
        accounts: retainQuotaWindows(runtime.accounts),
      })),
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
