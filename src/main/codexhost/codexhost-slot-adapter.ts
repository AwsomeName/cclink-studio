import type {
  AddCodexHostNodeInput,
  ComputeSlotAccount,
  ComputeSlotErrorCode,
  ComputeSlotNode,
  ComputeSlotNodeStatus,
  ComputeSlotRuntime,
  ComputeSlotRuntimeStatus,
  ComputeSlotSourceStatus,
} from '../../shared/compute-slots'
import {
  failedNode,
  type ComputeSlotNodeDescriptor,
  type ComputeSlotProbeOptions,
  type ComputeSlotSourceAdapter,
} from '../compute-slots/source-adapter'
import { accountLabel, formatPlan } from '../compute-slots/plan-label'
import { CodexHostClient, CodexHostError, type CodexHostErrorCode } from './codexhost-client'
import { parseCodexHostOrigin } from './codexhost-origin'
import type {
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
  ) {}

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
    const connection = id ? this.store.get(id) : null
    if (!connection) return null
    const client = new CodexHostClient({
      origin: connection.origin,
      token: connection.token,
      fetchImpl: this.fetchImpl,
    })
    const snapshot = await probeCodexHost(client, { signal: options.signal, now: this.now })
    const summary = this.store.list().find((item) => item.id === connection.id)
    return mapCodexHostSnapshot(
      describe(summary ?? { ...connection, originKind: 'https' }),
      snapshot,
    )
  }

  /** Verifies the address and token with one read-only call before saving anything. */
  async add(input: AddCodexHostNodeInput, signal?: AbortSignal): Promise<string> {
    // Validate the address before the token is sent anywhere (no plain HTTP to public hosts).
    const { origin } = parseCodexHostOrigin(input.origin)
    if (this.store.list().some((item) => item.origin === origin)) {
      throw new Error('这个地址已经添加过')
    }
    const client = new CodexHostClient({
      origin,
      token: input.token.trim(),
      fetchImpl: this.fetchImpl,
    })
    await client.manifest({ signal }).catch((error: unknown) => {
      throw new Error(userMessage(error))
    })
    return `${NODE_PREFIX}${this.store.add(input).id}`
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
    await client.manifest({ signal }).catch((error: unknown) => {
      throw new Error(userMessage(error))
    })
    const existing = this.nodeIdForOrigin(origin)
    if (existing) {
      this.store.updateToken(requireConnectionId(existing), input.token)
      return existing
    }
    return `${NODE_PREFIX}${this.store.add({ name: '本机 CodexHost', origin, token: input.token }).id}`
  }

  rename(nodeId: string, name: string): void {
    this.store.rename(requireConnectionId(nodeId), name)
  }

  updateToken(nodeId: string, token: string): void {
    this.store.updateToken(requireConnectionId(nodeId), token)
  }

  remove(nodeId: string): boolean {
    return this.store.remove(requireConnectionId(nodeId))
  }

  async dispose(): Promise<void> {}
}

export function mapCodexHostSnapshot(
  descriptor: ComputeSlotNodeDescriptor,
  snapshot: CodexHostProbeSnapshot,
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
  const partial = snapshot.errors.length > 0
  return {
    source: 'codexhost',
    nodeId: descriptor.nodeId,
    name: descriptor.name,
    online: true,
    status: partial ? 'degraded' : 'online',
    observedAt: probedAt,
    probedAt,
    endpointSummary: `${descriptor.endpointSummary} · ${snapshot.machine.hostname}`,
    thisMachine: descriptor.thisMachine,
    platform: snapshot.machine.platform,
    sourceVersion: snapshot.machine.version,
    capabilities: descriptor.capabilities,
    runtimes,
    errorCode: partial ? 'PARTIAL_FAILURE' : null,
    detail: partial ? snapshot.errors.map((error) => error.message).join('；') : null,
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
  const windows = mapped.flatMap((account) => account.windows)
  let status = baseStatus
  if (baseStatus === 'ready') {
    status =
      windows.length === 0
        ? 'quota-unknown'
        : windows.some((window) => (window.usedPercent ?? 0) >= 100)
          ? 'exhausted'
          : 'ready'
  }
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
    windows: account.windows.map((window, position) => ({
      windowId: `${account.harnessId}:${window.scope ?? '-'}:${window.periodType}:${position}`,
      label: window.label,
      scope: window.scope ?? null,
      periodType: window.periodType,
      usedPercent: window.usedPercent,
      resetsAt: window.resetsAt,
      observedAt,
    })),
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
    case 'not-installed':
      return 'not-installed'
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
    endpointSummary: new URL(summary.origin).host,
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

function userMessage(error: unknown): string {
  if (error instanceof CodexHostError) return error.message
  return error instanceof Error ? error.message : String(error)
}
