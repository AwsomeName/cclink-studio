/**
 * Host-neutral model for the compute-slot board (设置 → 模型与服务 → 运行时额度; each entry is a 算力位).
 *
 * Machine → runtime → account → quota window. Every source (local, CCLink, CodexHost, SSH) maps
 * its own protocol into these types inside its adapter; nothing here may name a host protocol.
 * Quotas are timestamped observations, never authorization or billing facts: a value that was not
 * reported stays `null` and is shown as “未知”, never filled with 0 % or 100 %.
 * See docs/design/compute-slots-board-2026-12-04/README.md §5–§6.
 */
export type ComputeSlotSource = 'local' | 'cclink' | 'codexhost' | 'ssh'

export type ComputeSlotErrorCode =
  | 'UNREACHABLE'
  | 'TIMEOUT'
  | 'NOT_READY'
  | 'AUTH_FAILED'
  | 'HOST_KEY_FAILED'
  | 'TUNNEL_DISCONNECTED'
  | 'INCOMPATIBLE'
  | 'CLI_NOT_FOUND'
  | 'CLI_NOT_LOGGED_IN'
  | 'PROBE_PARSE_FAILED'
  | 'PARTIAL_FAILURE'
  | 'CANCELLED'
  | 'UNKNOWN'

export type ComputeSlotNodeStatus =
  /** Registered but not probed since Studio started (startup never probes). */
  | 'not-probed'
  | 'online'
  | 'probing'
  | 'offline'
  | 'unreachable'
  | 'timeout'
  | 'not-ready'
  | 'auth-failed'
  | 'host-key-failed'
  | 'incompatible'
  | 'degraded'

export type ComputeSlotRuntimeStatus =
  | 'ready'
  | 'quota-unknown'
  | 'cooldown'
  | 'exhausted'
  | 'not-logged-in'
  | 'not-installed'
  | 'incompatible'
  | 'unavailable'
  | 'node-offline'
  | 'probe-failed'
  /** The host reported an account for an agent it did not list; never shown as ready. */
  | 'unknown'

export type ComputeSlotPeriodType = 'five_hour' | 'weekly' | 'seven_day' | 'monthly' | 'unknown'

export interface ComputeSlotQuotaWindow {
  windowId: string
  /** Last observation kept after a failed account refresh. */
  retained?: boolean
  label: string
  scope: string | null
  periodType: ComputeSlotPeriodType
  /** 0–100 used; null when not reported. */
  usedPercent: number | null
  /** ISO time; null when missing or a 1970 placeholder. */
  resetsAt: string | null
  observedAt: number | null
}

export interface ComputeSlotAccount {
  accountId: string
  authState: 'authenticated' | 'api-key' | 'unauthenticated' | 'unknown'
  /** Already masked (e.g. `zh****@gmail.com`) or a neutral label; never a credential. */
  displayLabel: string
  plan: string | null
  windows: ComputeSlotQuotaWindow[]
  balance: { amount: number; currency: string; label?: string } | null
  observedAt: number | null
}

export interface ComputeSlotRuntime {
  runtimeId: string
  name: string
  status: ComputeSlotRuntimeStatus
  version: string | null
  /** Whether Studio itself can run this agent, or only the host/remote machine can. */
  executionScope: 'studio-direct' | 'host-mediated'
  isolationNote: string | null
  accounts: ComputeSlotAccount[]
  observedAt: number | null
  errorCode: ComputeSlotErrorCode | null
  detail: string | null
}

export interface ComputeSlotNodeCapabilities {
  canRename: boolean
  canRemove: boolean
  canUpdateAuth: boolean
  reportsAccounts: boolean
  reportsQuotas: boolean
}

export interface ComputeSlotDiagnosticEntry {
  step: string
  errorCode: ComputeSlotErrorCode | null
  detail: string | null
}

export interface CodexHostAddress {
  id: string
  address: string
  kind: CodexHostOriginKind
  status: 'pending' | 'checking' | 'selected' | 'failed' | 'blocked' | 'trust' | 'limited'
  detail: string
}

export type CodexHostRouteAction = { nodeId: string } & (
  | { action: 'add'; addresses: string[] }
  | { action: 'link'; draftId: string }
  | { action: 'check' }
  | { action: 'remove' | 'trust'; addressId: string }
)

export interface ComputeSlotNode {
  addresses?: CodexHostAddress[]
  source: ComputeSlotSource
  nodeId: string
  name: string
  online: boolean
  status: ComputeSlotNodeStatus
  /** Last time the node's content was successfully observed; kept across later failures. */
  observedAt: number | null
  /** Last time a probe attempt finished. */
  probedAt: number | null
  /** Masked address summary, never a token or password. */
  endpointSummary: string
  /** True for this computer: the local node and CodexHost nodes on a loopback address. */
  thisMachine: boolean
  platform: string | null
  sourceVersion: string | null
  capabilities: ComputeSlotNodeCapabilities
  runtimes: ComputeSlotRuntime[]
  errorCode: ComputeSlotErrorCode | null
  detail: string | null
  diagnostics: ComputeSlotDiagnosticEntry[]
}

export interface ComputeSlotSourceStatus {
  source: ComputeSlotSource
  state: 'ready' | 'unconfigured' | 'not-logged-in' | 'transport-offline' | 'error'
  nodeCount: number
  detail?: string
}

export interface ComputeSlotBoard {
  nodes: ComputeSlotNode[]
  sources: ComputeSlotSourceStatus[]
  /** Last completed full refresh, or null if never refreshed in this app session. */
  refreshedAt: number | null
}

export type ComputeSlotResult<T> =
  | { success: true; value: T }
  | { success: false; error: { code: string; message: string } }

/** `this-machine` probes only this computer's nodes (local + loopback CodexHost), never remotes. */
export type ComputeSlotRefreshScope = 'all' | 'this-machine'

/**
 * A CodexHost running on this computer, found from its own ready file. Carries no token: the
 * token is read again in the main process only after the user confirms the import.
 */
export interface LocalCodexHostCandidate {
  origin: string
  version: string | null
  /** Node id when this origin is already on the board (the import then only replaces its token). */
  existingNodeId: string | null
}

/**
 * What the user gave to connect a CodexHost machine: the copied login link (or `web pair --json`)
 * pasted whole, or the address and token typed apart. Parsed only in the main process.
 */
export type CodexHostConnectionInput =
  | { kind: 'paste'; text: string }
  | { kind: 'manual'; origin: string; token: string }

export type CodexHostOriginKind = 'loopback' | 'lan' | 'tailscale' | 'https' | 'relay-v2'

export type CodexHostSourceFormat = 'hash-link' | 'url-token-lines' | 'pair-json' | 'manual'

export interface VerifiedCodexHostManifest {
  hostname: string
  version: string
  platform: string
  nodeId?: string
}
export type CodexHostVerification =
  | {
      ok: true
      matchedNodeId: string | null
      manifest: VerifiedCodexHostManifest
      duplicate?: Extract<CodexHostSaveOutcome, { status: 'duplicate' }>
    }
  | { ok: false; failure: CodexHostConnectFailure }

export type CodexHostInputIssue =
  | 'empty'
  /** `127.0.0.1/?token=` or a loopback address: this computer's local token, 401 elsewhere. */
  | 'local-link'
  | 'missing-token'
  | 'token-incomplete'
  | 'public-http'
  /** A `chc_` client token (port 4398): no quota methods, not for the board. */
  | 'client-token'
  | 'unrelated-json'
  | 'pair-json-incomplete'
  | 'ambiguous-input'
  | 'command-text'
  | 'terminal-error'
  | 'pair-json-mismatch'
  | 'bare-token'
  | 'not-a-link'
  | 'invalid-address'

/** Offline preview of an input: no network, and never the token itself. */
export type CodexHostInputPreview =
  | {
      ok: true
      host: string
      originKind: CodexHostOriginKind
      /** `••••` + the last four characters. */
      maskedToken: string
      tokenLength: number
      sourceFormat: CodexHostSourceFormat
      fromPairJson: boolean
      /** A machine on the board with this exact address. */
      existing: { nodeId: string; name: string } | null
    }
  | {
      ok: false
      issue: CodexHostInputIssue
      message: string
      host: string | null
      /** Token-free address the manual form may be prefilled with (missing-token only). */
      prefillOrigin: string | null
      /** Token-free clipboard text echoed so the input box shows what was pasted when unrecognized. */
      maskedEcho: string
      detectedLabel: string
    }

export interface SaveCodexHostConnectionInput {
  connection: CodexHostConnectionInput
  /** Optional; defaults to the host name the machine reports. */
  name?: string
}

export type CodexHostConnectFailureCode =
  | 'input'
  | 'local-token-rejected'
  | 'auth'
  | 'rate-limited'
  | 'unreachable'
  | 'timeout'
  | 'incompatible'
  | 'not-ready'
  | 'other'

export interface CodexHostConnectFailure {
  code: CodexHostConnectFailureCode
  message: string
  host: string | null
  originKind: CodexHostOriginKind | null
  /** Low-level network code such as `EHOSTUNREACH`, when one was reported. */
  networkCode: string | null
  retryAfterSec: number | null
  /** macOS may be blocking Studio from the local network (Privacy & Security → Local Network). */
  localNetworkHint: boolean
}

/** Result of adding or updating a CodexHost connection. Nothing is saved unless `saved`. */
export type CodexHostSaveOutcome =
  | { status: 'saved'; nodeId: string; board: ComputeSlotBoard }
  /** The machine answered with the device id of a card already on the board. */
  | {
      status: 'duplicate'
      existing: { nodeId: string; name: string; host: string; thisMachine: boolean }
      incoming: { hostname: string; host: string; originKind: CodexHostOriginKind }
    }
  /** Update refused: the link belongs to a different computer than the card. */
  | { status: 'other-machine'; expectedName: string; incomingHostname: string }
  | { status: 'failed'; failure: CodexHostConnectFailure }

/** Only applies to available runtimes. Quota observations never grant execution access. */
export function quotaStatus(windows: ComputeSlotQuotaWindow[]): ComputeSlotRuntimeStatus {
  const live = windows.filter((window) => !window.retained && window.usedPercent !== null)
  if (live.some((window) => (window.usedPercent ?? 0) >= 100)) return 'exhausted'
  return live.length ? 'ready' : 'quota-unknown'
}

/** Node status that means the node answered; partial failures still count as reachable. */
export function isComputeSlotNodeOnline(status: ComputeSlotNodeStatus): boolean {
  return status === 'online' || status === 'degraded'
}

/** Masks an e-mail local part: `zhangsan@gmail.com` → `zh****an@gmail.com`. */
export function maskComputeSlotEmail(value: string): string {
  const at = value.lastIndexOf('@')
  if (at <= 0) return value
  const local = value.slice(0, at)
  const domain = value.slice(at)
  if (local.length <= 4) return `${local[0]}****${local.length > 1 ? local.at(-1) : ''}${domain}`
  return `${local.slice(0, 2)}****${local.slice(-2)}${domain}`
}

const AGY_POOLS = [
  { id: 'gemini', scope: 'Gemini Models' },
  { id: 'claude-gpt', scope: 'Claude and GPT models' },
] as const

function agyPool(label: string) {
  const head = label.split('·', 1)[0].trim().toLowerCase()
  return AGY_POOLS.find((pool) => pool.scope.toLowerCase() === head)
}

/** CodexHost may only send a product label such as "Gemini Models · Weekly window". */
export function agyPoolScopeFromLabel(label: string): string | null {
  return agyPool(label)?.scope ?? null
}

export function agyPoolId(window: Pick<ComputeSlotQuotaWindow, 'scope' | 'label'>) {
  return agyPool(window.scope || window.label)?.id ?? null
}

/** A window whose reset time has passed shows an old cycle; it no longer counts as current. */
export function isWindowStale(window: ComputeSlotQuotaWindow, now: number): boolean {
  if (window.retained) return true
  if (!window.resetsAt) return false
  const time = Date.parse(window.resetsAt)
  return Number.isFinite(time) && time <= now
}

/**
 * Runtime quota status. agy counts per pool: a pool is exhausted when any live window of it is at
 * 100 %, and agy is exhausted only when every pool with a live reading is exhausted. Retained,
 * unreported and expired windows are ignored. Other runtimes keep `quotaStatus`.
 */
export function runtimeQuotaStatus(
  runtimeId: string,
  windows: ComputeSlotQuotaWindow[],
  now = Date.now(),
): ComputeSlotRuntimeStatus {
  if (runtimeId !== 'antigravity') return quotaStatus(windows)
  const pools = new Map<string, boolean>()
  for (const window of windows) {
    if (isWindowStale(window, now) || window.usedPercent === null) continue
    const key = agyPoolId(window) ?? window.scope ?? 'base'
    pools.set(key, (pools.get(key) ?? false) || window.usedPercent >= 100)
  }
  if (!pools.size) return 'quota-unknown'
  return [...pools.values()].every(Boolean) ? 'exhausted' : 'ready'
}

/** An agy pool belongs to a single account, even when another account reports the same scope. */
export function agyAccountsStatus(
  accounts: ComputeSlotAccount[],
  now: number,
): ComputeSlotRuntimeStatus {
  let status: ComputeSlotRuntimeStatus = 'quota-unknown'
  for (const account of accounts) {
    const current = runtimeQuotaStatus('antigravity', account.windows, now)
    if (current === 'ready') return 'ready'
    if (current === 'exhausted') status = current
  }
  return status
}
