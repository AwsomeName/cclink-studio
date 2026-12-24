import { RelayV2Transport } from './relay-v2-transport'
import type {
  CodexHostConnectFailure,
  CodexHostConnectionInput,
  CodexHostInputPreview,
  CodexHostVerification,
  CodexHostSaveOutcome,
  ComputeSlotAccount,
  ComputeSlotErrorCode,
  ComputeSlotNode,
  ComputeSlotNodeStatus,
  ComputeSlotRuntime,
  ComputeSlotRuntimeStatus,
  ComputeSlotSourceStatus,
  SaveCodexHostConnectionInput,
} from '../../shared/compute-slots'
import { agyAccountsStatus, agyPoolScopeFromLabel, quotaStatus } from '../../shared/compute-slots'
import {
  failedNode,
  retainQuotaWindows,
  type ComputeSlotNodeDescriptor,
  type ComputeSlotProbeOptions,
  type ComputeSlotSourceAdapter,
} from '../compute-slots/source-adapter'
import { accountLabel, formatPlan } from '../compute-slots/plan-label'
import {
  CodexHostClient,
  CodexHostError,
  type CodexHostErrorCode,
  type CodexHostManifest,
} from './codexhost-client'
import { parseCodexHostOrigin, type CodexHostOriginKind } from './codexhost-origin'
import {
  maskCodexHostToken,
  parseCodexHostConnection,
  type ParsedCodexHost,
} from './codexhost-connection-input'
import type {
  CodexHostConnection,
  CodexHostConnectionStore,
  CodexHostConnectionSummary,
} from './codexhost-connection-store'
import {
  probeCodexHost,
  type CodexHostAccount,
  type CodexHostProbeSnapshot,
  type CodexHostRuntimeStatus,
} from './codexhost-probe'

const NODE_PREFIX = 'codexhost:'
const MAX_NAME = 64

/** Adapter-level outcome; the service adds the board to `saved`. */
export type CodexHostSaveResult =
  | { status: 'saved'; nodeId: string }
  | Exclude<CodexHostSaveOutcome, { status: 'saved' }>

const CAPABILITIES = {
  canRename: true,
  canRemove: true,
  canUpdateAuth: true,
  reportsAccounts: true,
  reportsQuotas: true,
}

/**
 * Thin mapping from CodexHost's read-only probe to the neutral board model. Connection settings
 * stay owned by {@link CodexHostConnectionStore}; this adapter keeps no state of its own.
 */
export class CodexHostSlotAdapter implements ComputeSlotSourceAdapter {
  readonly source = 'codexhost' as const

  constructor(
    private readonly store: CodexHostConnectionStore,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly probeClient?: (connection: CodexHostConnection) => CodexHostClient | null,
  ) {}

  get routes() {
    return this.store.routes
  }
  addresses(nodeId: string) {
    const id = connectionIdOf(nodeId)
    return id ? this.store.addresses(id) : undefined
  }

  async getSourceStatus(): Promise<ComputeSlotSourceStatus> {
    const count = this.store.list().length
    return {
      source: 'codexhost',
      state: count > 0 ? 'ready' : 'unconfigured',
      nodeCount: count,
    }
  }

  async listNodes(): Promise<ComputeSlotNodeDescriptor[]> {
    return this.store.list().map(describe)
  }

  async probeNode(
    nodeId: string,
    options: ComputeSlotProbeOptions,
  ): Promise<ComputeSlotNode | null> {
    const id = connectionIdOf(nodeId)
    if (id) await this.store.routes.ensure(id)
    if (options.signal.aborted) return null
    const connection = id ? this.store.get(id) : null
    if (!connection) return null
    if (connection.routePending)
      return failedNode(
        describe({ ...connection, originKind: parseCodexHostOrigin(connection.origin).kind }),
        this.source,
        'unreachable',
        'UNREACHABLE',
        '暂无可用地址，请管理连接地址',
        this.now(),
      )
    const client = this.probeClient
      ? this.probeClient(connection)
      : new CodexHostClient({
          ...connection,
          fetchImpl: connection.fetchImpl ?? this.fetchImpl,
        })
    if (!client) return null
    const snapshot = await probeCodexHost(client, { signal: options.signal, now: this.now })
    if (options.signal.aborted) {
      if (options.signal.reason?.name !== 'TimeoutError') return null
      return failedNode(
        describe({ ...connection, originKind: parseCodexHostOrigin(connection.origin).kind }),
        this.source,
        'timeout',
        'TIMEOUT',
        'CodexHost 额度探测超时',
        this.now(),
      )
    }
    const latest = this.store.get(connection.id)
    if (!latest || latest.origin !== connection.origin || latest.token !== connection.token)
      return null
    const remoteNodeId = snapshot.machine?.nodeId
    if (remoteNodeId && !latest.remoteNodeId && !options.signal.aborted) {
      try {
        this.store.setRemoteNodeId(connection.id, remoteNodeId)
      } catch {
        // Only used to recognise the same computer later; the probe result stands.
      }
    }
    const summary = this.store.list().find((item) => item.id === connection.id)
    return mapCodexHostSnapshot(
      describe(summary ?? { ...connection, originKind: 'https' }),
      snapshot,
      options.previous,
    )
  }

  /** Offline: what the pasted text would connect to. Never reaches the network. */
  preview(connection: CodexHostConnectionInput): CodexHostInputPreview {
    const parsed = parseCodexHostConnection(connection)
    if (!parsed.ok) {
      return parsed
    }
    const existing = this.store.owner(parsed.origin)
    return {
      ok: true,
      host: new URL(parsed.origin).host,
      originKind: parsed.originKind,
      maskedToken: parsed.originKind === 'relay-v2' ? '••••••••' : maskCodexHostToken(parsed.token),
      tokenLength: parsed.token.length,
      fromPairJson: parsed.fromPairJson,
      sourceFormat: parsed.sourceFormat,
      existing: existing ? { nodeId: `${NODE_PREFIX}${existing.id}`, name: existing.name } : null,
    }
  }

  /**
   * Verifies the link with one read-only `manifest` call, then saves it. Nothing is saved when the
   * call fails, or when the machine is already on the board (same address or same device id):
   * that comes back as `duplicate` so the user can update the existing card instead.
   */
  async add(
    input: SaveCodexHostConnectionInput,
    signal?: AbortSignal,
    verifiedManifest?: CodexHostManifest,
  ): Promise<CodexHostSaveResult> {
    const parsed = parseCodexHostConnection(input.connection)
    if (!parsed.ok) return inputFailure(parsed.message, parsed.host)
    const verified = verifiedManifest
      ? { ok: true as const, manifest: verifiedManifest }
      : await this.verify(parsed, signal)
    if (!verified.ok) return { status: 'failed', failure: verified.failure }
    const { manifest } = verified
    const duplicate = this.duplicate(parsed, manifest)
    if (duplicate) return duplicate
    const name = (input.name?.trim() || manifest.hostname).slice(0, MAX_NAME)
    const saved = this.store.add({
      name,
      origin: parsed.origin,
      token: parsed.token,
      ...(manifest.nodeId ? { remoteNodeId: manifest.nodeId } : {}),
    })
    return { status: 'saved', nodeId: `${NODE_PREFIX}${saved.id}` }
  }

  /**
   * New link for a card already on the board. Verifies first; refuses a link of another computer
   * (device id differs); the old address and token stay until the new ones answered.
   */
  async updateConnection(
    nodeId: string,
    connection: CodexHostConnectionInput,
    signal?: AbortSignal,
    verifiedManifest?: CodexHostManifest,
  ): Promise<CodexHostSaveResult> {
    const id = requireConnectionId(nodeId)
    const current = this.store.primary(id)
    if (!current) throw new Error('找不到这台机器，请刷新看板')
    const parsed = parseCodexHostConnection(connection)
    if (!parsed.ok) return inputFailure(parsed.message, parsed.host)
    const verified = verifiedManifest
      ? { ok: true as const, manifest: verifiedManifest }
      : await this.verify(parsed, signal)
    if (!verified.ok) return { status: 'failed', failure: verified.failure }
    const { manifest } = verified
    if (
      (parsed.originKind === 'relay-v2' &&
        parseCodexHostOrigin(current.origin).kind === 'loopback') ||
      (current.remoteNodeId && manifest.nodeId !== current.remoteNodeId) ||
      (!current.remoteNodeId && parsed.origin !== current.origin)
    ) {
      return {
        status: 'other-machine',
        expectedName: current.name,
        incomingHostname: manifest.hostname,
      }
    }
    const latest = this.store.primary(id)
    if (!latest || latest.origin !== current.origin || latest.token !== current.token)
      throw new Error('连接已变化，请重新测试')
    this.store.replaceConnection(id, {
      origin: parsed.origin,
      token: parsed.token,
      ...(manifest.nodeId ? { remoteNodeId: manifest.nodeId } : {}),
    })
    return { status: 'saved', nodeId }
  }

  private duplicate(
    parsed: ParsedCodexHost,
    manifest: CodexHostManifest,
  ): Extract<CodexHostSaveOutcome, { status: 'duplicate' }> | undefined {
    const sameOrigin = this.store.owner(parsed.origin)
    const sameMachine =
      sameOrigin ?? (manifest.nodeId ? this.store.findByRemoteNodeId(manifest.nodeId) : null)
    if (sameMachine) {
      return {
        status: 'duplicate',
        existing: {
          nodeId: `${NODE_PREFIX}${sameMachine.id}`,
          name: sameMachine.name,
          host: new URL(sameMachine.origin).host,
          thisMachine: parseCodexHostOrigin(sameMachine.origin).kind === 'loopback',
        },
        incoming: {
          hostname: manifest.hostname,
          host: new URL(parsed.origin).host,
          originKind: parsed.originKind,
        },
      }
    }
    return undefined
  }

  async verifyInput(
    connection: CodexHostConnectionInput,
    signal: AbortSignal,
  ): Promise<CodexHostVerification> {
    const parsed = parseCodexHostConnection(connection)
    if (!parsed.ok) throw new Error(parsed.message)
    const verified = await this.verify(parsed, signal)
    if (verified.ok && !verified.manifest.nodeId)
      return {
        ok: false as const,
        failure: connectFailure(
          new CodexHostError('incompatible', '主机未提供 nodeId'),
          new URL(parsed.origin).host,
          parsed.originKind,
          this.platform,
        ),
      }
    if (verified.ok) {
      const duplicate = this.duplicate(parsed, verified.manifest)
      const match = this.store.findByRemoteNodeId(verified.manifest.nodeId!)
      // Before node IDs were recorded, only the very same origin can identify a card.
      const byOrigin = duplicate && this.store.get(requireConnectionId(duplicate.existing.nodeId))
      if (
        parsed.originKind === 'relay-v2' &&
        byOrigin?.remoteNodeId &&
        byOrigin.remoteNodeId !== verified.manifest.nodeId
      ) {
        return {
          ok: false,
          failure: connectFailure(
            new CodexHostError(
              'incompatible',
              '这条 Relay v2 链接的主机身份已变化，已保留原连接。',
            ),
            new URL(parsed.origin).host,
            parsed.originKind,
            this.platform,
          ),
        }
      }
      const matchedNodeId = match
        ? NODE_PREFIX + match.id
        : byOrigin && !byOrigin.remoteNodeId && byOrigin.origin === parsed.origin
          ? NODE_PREFIX + byOrigin.id
          : null
      return { ...verified, matchedNodeId, ...(duplicate ? { duplicate } : {}) }
    }
    return verified
  }

  private async verify(
    parsed: ParsedCodexHost,
    signal?: AbortSignal,
  ): Promise<
    { ok: true; manifest: CodexHostManifest } | { ok: false; failure: CodexHostConnectFailure }
  > {
    const relayTransport =
      parsed.originKind === 'relay-v2'
        ? new RelayV2Transport(parsed.origin, parsed.token)
        : undefined
    const client = new CodexHostClient({
      relayTransport,
      origin: parsed.origin,
      token: parsed.token,
      fetchImpl: this.fetchImpl,
    })
    try {
      const manifest = await client.manifest({ signal })
      if (relayTransport && !manifest.nodeId)
        throw new CodexHostError('incompatible', '主机未提供 nodeId')
      return { ok: true, manifest }
    } catch (error) {
      return {
        ok: false,
        failure: connectFailure(
          error,
          new URL(parsed.origin).host,
          parsed.originKind,
          this.platform,
        ),
      }
    } finally {
      relayTransport?.dispose()
    }
  }

  /** Node id of the connection with this origin, if it is already saved. */
  nodeIdForOrigin(origin: string): string | null {
    const found = this.store.list().find((item) => item.origin === origin)
    return found ? `${NODE_PREFIX}${found.id}` : null
  }

  /**
   * Saves this computer's CodexHost from its own ready file: verifies the token with one read-only
   * call, then adds the connection or, when the origin is already saved, replaces only its token.
   */
  async importLocal(
    input: { origin: string; token: string },
    signal?: AbortSignal,
  ): Promise<string> {
    const { origin, kind } = parseCodexHostOrigin(input.origin)
    if (kind !== 'loopback') throw new Error('只能自动接入本机回环地址')
    const client = new CodexHostClient({ origin, token: input.token, fetchImpl: this.fetchImpl })
    const manifest = await client.manifest({ signal }).catch((error: unknown) => {
      throw new Error(userMessage(error))
    })
    const remoteNodeId = manifest.nodeId ? { remoteNodeId: manifest.nodeId } : {}
    const existing = this.nodeIdForOrigin(origin)
    if (existing) {
      this.store.replaceConnection(requireConnectionId(existing), {
        origin,
        token: input.token,
        ...remoteNodeId,
      })
      return existing
    }
    const name = '本机 CodexHost'
    return `${NODE_PREFIX}${this.store.add({ name, origin, token: input.token, ...remoteNodeId }).id}`
  }

  rename(nodeId: string, name: string): void {
    this.store.rename(requireConnectionId(nodeId), name)
  }

  remove(nodeId: string): boolean {
    return this.store.remove(requireConnectionId(nodeId))
  }

  async dispose(): Promise<void> {
    this.store.dispose()
  }
}

export function mapCodexHostSnapshot(
  descriptor: ComputeSlotNodeDescriptor,
  snapshot: CodexHostProbeSnapshot,
  previous?: Readonly<ComputeSlotNode>,
): ComputeSlotNode {
  const probedAt = snapshot.observedAt
  if (!snapshot.machine) {
    const error = snapshot.errors[0]
    const errorCode = mapErrorCode(error?.code)
    return failedNode(
      descriptor,
      'codexhost',
      nodeStatusFor(errorCode),
      errorCode,
      error?.message ?? 'CodexHost 没有响应',
      probedAt,
    )
  }
  const accountsByHarness = new Map<string, CodexHostAccount[]>()
  for (const account of snapshot.accounts) {
    const list = accountsByHarness.get(account.harnessId) ?? []
    list.push(account)
    accountsByHarness.set(account.harnessId, list)
  }
  const runtimes: ComputeSlotRuntime[] = snapshot.runtimes.map((runtime) =>
    toRuntime(
      runtime.harnessId,
      runtime.name,
      mapRuntimeStatus(runtime.status),
      runtime.detail ?? null,
      accountsByHarness.get(runtime.harnessId) ?? [],
      probedAt,
    ),
  )
  // An account whose agent was not listed keeps its quota but is never presented as ready.
  const listed = new Set(snapshot.runtimes.map((runtime) => runtime.harnessId))
  for (const [harnessId, accounts] of accountsByHarness) {
    if (listed.has(harnessId)) continue
    runtimes.push(
      toRuntime(
        harnessId,
        accounts[0].harnessName,
        'unknown',
        'CodexHost 报告了账号，但没有列出这个 Agent',
        accounts,
        probedAt,
      ),
    )
  }
  const diagnostics = snapshot.errors.map((error) => ({
    step: error.step,
    errorCode: mapErrorCode(error.code),
    detail: error.message,
  }))
  // A successful empty list can mean logout. Only carry observations across a failed
  // account request, never across nodes, credential replacement or a successful read.
  if (previous?.nodeId === descriptor.nodeId && previous.source === 'codexhost') {
    for (const prior of previous.runtimes) {
      if (!prior.accounts.some((account) => account.windows.length)) continue
      const step = prior.runtimeId === 'codex' ? 'codex-account' : 'accounts'
      const failure = diagnostics.find((item) => item.step === step)
      if (!failure || failure.errorCode === 'AUTH_FAILED') continue
      const current = runtimes.find((item) => item.runtimeId === prior.runtimeId)
      if (current?.accounts.length) continue
      const retained: ComputeSlotRuntime = {
        ...(current ?? prior),
        accounts: retainQuotaWindows(prior.accounts),
        observedAt: prior.observedAt,
        status: 'probe-failed',
        errorCode: failure.errorCode,
        detail: '额度刷新失败，显示上次记录',
      }
      if (current) runtimes[runtimes.indexOf(current)] = retained
      else runtimes.push(retained)
    }
  }
  // Web can still serve the manifest when every Host RPC reports a disconnect.
  // Preserve previously observed quota windows while marking the machine unavailable.
  const notReady = ['runtimes', 'accounts', 'codex-account'].every((step) =>
    diagnostics.some((item) => item.step === step && item.errorCode === 'NOT_READY'),
  )
  const partial = snapshot.errors.length > 0
  return {
    source: 'codexhost',
    nodeId: descriptor.nodeId,
    name: descriptor.name,
    online: !notReady,
    status: notReady ? 'not-ready' : partial ? 'degraded' : 'online',
    observedAt: notReady ? null : probedAt,
    probedAt,
    endpointSummary: `${descriptor.endpointSummary} · ${snapshot.machine.hostname}`,
    thisMachine: descriptor.thisMachine,
    platform: snapshot.machine.platform,
    sourceVersion: snapshot.machine.version,
    capabilities: descriptor.capabilities,
    runtimes,
    errorCode: notReady ? 'NOT_READY' : partial ? 'PARTIAL_FAILURE' : null,
    detail: partial ? [...new Set(snapshot.errors.map((error) => error.message))].join('；') : null,
    diagnostics,
  }
}

function toRuntime(
  harnessId: string,
  name: string,
  baseStatus: ComputeSlotRuntimeStatus,
  detail: string | null,
  accounts: CodexHostAccount[],
  observedAt: number,
): ComputeSlotRuntime {
  const mapped = accounts.map((account, index) => toAccount(account, index, observedAt))
  const status =
    baseStatus !== 'ready'
      ? baseStatus
      : harnessId === 'antigravity'
        ? agyAccountsStatus(mapped, observedAt)
        : quotaStatus(mapped.flatMap((account) => account.windows))
  return {
    runtimeId: harnessId,
    name,
    status,
    version: null,
    executionScope: 'host-mediated',
    isolationNote: null,
    accounts: mapped,
    observedAt,
    errorCode: baseStatus === 'probe-failed' ? 'UNKNOWN' : null,
    detail,
  }
}

function toAccount(
  account: CodexHostAccount,
  index: number,
  observedAt: number,
): ComputeSlotAccount {
  return {
    accountId: `${account.harnessId}:${index}`,
    authState: 'authenticated',
    displayLabel: accountLabel(account.email, account.label),
    plan: formatPlan(account.harnessId, account.plan),
    // Stable per window: CodexHost returns windows in a fixed order.
    windows: account.windows.map((window, position) => {
      const scope =
        window.scope ??
        (account.harnessId === 'antigravity' ? agyPoolScopeFromLabel(window.label) : null)
      return {
        windowId: `${account.harnessId}:${scope ?? '-'}:${window.periodType}:${position}`,
        label: window.label,
        scope,
        periodType: window.periodType,
        usedPercent: window.usedPercent,
        resetsAt: window.resetsAt,
        observedAt,
      }
    }),
    balance: account.balance ?? null,
    observedAt,
  }
}

export function mapErrorCode(code: CodexHostErrorCode | string | undefined): ComputeSlotErrorCode {
  switch (code) {
    case 'unreachable':
      return 'UNREACHABLE'
    case 'timeout':
      return 'TIMEOUT'
    case 'not-ready':
      return 'NOT_READY'
    case 'auth':
    case 'local-token-rejected':
    case 'rate-limited':
      return 'AUTH_FAILED'
    case 'incompatible':
      return 'INCOMPATIBLE'
    case 'cancelled':
      return 'CANCELLED'
    case 'protocol':
      return 'PROBE_PARSE_FAILED'
    default:
      return 'UNKNOWN'
  }
}

function nodeStatusFor(code: ComputeSlotErrorCode): ComputeSlotNodeStatus {
  switch (code) {
    case 'AUTH_FAILED':
      return 'auth-failed'
    case 'TIMEOUT':
      return 'timeout'
    case 'NOT_READY':
      return 'not-ready'
    case 'INCOMPATIBLE':
      return 'incompatible'
    default:
      return 'unreachable'
  }
}

function mapRuntimeStatus(status: CodexHostRuntimeStatus): ComputeSlotRuntimeStatus {
  switch (status) {
    case 'ready':
      return 'ready'
    case 'not-logged-in':
    case 'not-installed':
      return status
    case 'unavailable':
      return 'unavailable'
    default:
      return 'probe-failed'
  }
}

function describe(summary: CodexHostConnectionSummary): ComputeSlotNodeDescriptor {
  return {
    nodeId: `${NODE_PREFIX}${summary.id}`,
    name: summary.name,
    endpointSummary:
      (summary.originKind === 'relay-v2' ? 'Relay v2 · ' : '') + new URL(summary.origin).host,
    thisMachine: summary.originKind === 'loopback',
    capabilities: CAPABILITIES,
  }
}

function connectionIdOf(nodeId: string): string | null {
  return nodeId.startsWith(NODE_PREFIX) ? nodeId.slice(NODE_PREFIX.length) : null
}

function requireConnectionId(nodeId: string): string {
  const id = connectionIdOf(nodeId)
  if (!id) throw new Error('不是 CodexHost 节点')
  return id
}

function inputFailure(message: string, host: string | null): CodexHostSaveResult {
  return {
    status: 'failed',
    failure: {
      code: 'input',
      message,
      host,
      originKind: null,
      networkCode: null,
      retryAfterSec: null,
      localNetworkHint: false,
    },
  }
}

export function connectFailure(
  error: unknown,
  host: string,
  originKind: CodexHostOriginKind,
  platform: NodeJS.Platform,
): CodexHostConnectFailure {
  const known = error instanceof CodexHostError ? error : null
  const code = known ? failureCode(known.code) : 'other'
  return {
    code,
    message: userMessage(error),
    host,
    originKind,
    networkCode: known?.detail.networkCode ?? null,
    retryAfterSec: known?.detail.retryAfterSec ?? null,
    // macOS blocks apps from the LAN until allowed in Privacy & Security → Local Network.
    localNetworkHint: platform === 'darwin' && originKind === 'lan' && code === 'unreachable',
  }
}

function failureCode(code: CodexHostErrorCode): CodexHostConnectFailure['code'] {
  switch (code) {
    case 'local-token-rejected':
    case 'auth':
    case 'rate-limited':
    case 'unreachable':
    case 'timeout':
    case 'incompatible':
    case 'not-ready':
      return code
    default:
      return 'other'
  }
}

function userMessage(error: unknown): string {
  if (error instanceof CodexHostError) return error.message
  return error instanceof Error ? error.message : String(error)
}
