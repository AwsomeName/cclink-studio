import { execFile } from 'node:child_process'
import { hostname, platform, tmpdir } from 'node:os'
import { promisify } from 'node:util'
import {
  maskComputeSlotEmail,
  quotaStatus,
  type ComputeSlotAccount,
  type ComputeSlotErrorCode,
  type ComputeSlotNode,
  type ComputeSlotQuotaWindow,
  type ComputeSlotRuntime,
  type ComputeSlotSourceStatus,
} from '../../shared/compute-slots'
import { isAgyForeignModelPool } from '../../shared/compute-slots'
import { CodexAppServer } from '../agent-core/backends/codex-app-server'
import { claudeWindowTypes, type LocalClaudeQuotaStore } from './local-claude-quota-store'
import { formatPlan } from './plan-label'
import {
  AGY_PROFILE,
  buildAcpEnvironment,
  resolveAcpExecutable,
} from '../agent-core/backends/local-acp-backend'
import { failedNode } from './source-adapter'
import type {
  ComputeSlotNodeDescriptor,
  ComputeSlotProbeOptions,
  ComputeSlotSourceAdapter,
} from './source-adapter'

const execFileAsync = promisify(execFile)

export const LOCAL_NODE_ID = 'local'

/** Facts about Studio's own Claude Code connection; never the key itself. */
export interface LocalClaudeConnection {
  apiKeyConfigured: boolean
  provider: string
}

export interface LocalSlotProbes {
  agy(signal: AbortSignal): Promise<ComputeSlotRuntime>
  codex(signal: AbortSignal): Promise<ComputeSlotRuntime>
  subscription?: Pick<LocalClaudeQuotaStore, 'snapshot' | 'prepareRefresh' | 'lastFailure'>
  claude(): ComputeSlotRuntime
}

function localDescriptor(): ComputeSlotNodeDescriptor {
  return {
    nodeId: LOCAL_NODE_ID,
    name: '本机',
    endpointSummary: hostname(),
    thisMachine: true,
    capabilities: {
      canRename: false,
      canRemove: false,
      canUpdateAuth: false,
      reportsAccounts: true,
      reportsQuotas: true,
    },
  }
}

/** This computer: agents Studio itself runs (agy, Codex, Claude Code with Studio's API key). */
export class LocalSlotAdapter implements ComputeSlotSourceAdapter {
  readonly source = 'local' as const
  private readonly probes: LocalSlotProbes

  constructor(
    claudeConnection: () => LocalClaudeConnection,
    probes?: Partial<LocalSlotProbes>,
    private readonly now: () => number = Date.now,
  ) {
    this.probes = {
      agy: probes?.agy ?? ((signal) => probeLocalAgy(signal, now)),
      codex: probes?.codex ?? ((signal) => probeLocalCodex(signal, now)),
      subscription: probes?.subscription,
      claude: probes?.claude ?? (() => localClaudeRuntime(claudeConnection(), now())),
    }
  }

  async getSourceStatus(): Promise<ComputeSlotSourceStatus> {
    return { source: 'local', state: 'ready', nodeCount: 1 }
  }

  async listNodes(): Promise<ComputeSlotNodeDescriptor[]> {
    return [localDescriptor()]
  }

  async probeNode(
    nodeId: string,
    options: ComputeSlotProbeOptions,
  ): Promise<ComputeSlotNode | null> {
    if (nodeId !== LOCAL_NODE_ID) return null
    const settle = (name: string, runtimeId: string, task: Promise<ComputeSlotRuntime>) =>
      task.catch((error: unknown) =>
        failedRuntime(runtimeId, name, 'UNKNOWN', messageOf(error), this.now()),
      )
    const [codex, agy, builtIn, applySubscription] = await Promise.all([
      settle('Codex', 'codex', this.probes.codex(options.signal)),
      settle('Antigravity（agy）', 'antigravity', this.probes.agy(options.signal)),
      Promise.resolve(this.probes.claude()),
      this.probes.subscription?.prepareRefresh(options.signal),
    ])
    if (options.signal.aborted) {
      if (options.signal.reason?.name === 'TimeoutError') {
        return failedNode(
          localDescriptor(),
          'local',
          'timeout',
          'TIMEOUT',
          '本机运行时额度探测超时',
          this.now(),
        )
      }
      throw new Error('本机额度探测已取消')
    }
    applySubscription?.()
    const runtimes = [codex, agy, builtIn, ...this.observedRuntimes()]
    const failure = this.probes.subscription?.lastFailure()
    const missing =
      failure &&
      failure.errorCode !== 'CLI_NOT_FOUND' &&
      !runtimes.some((r) => r.runtimeId === 'claude-local')
    if (missing)
      runtimes.push(
        failedRuntime('claude-local', '本机 Claude', failure.errorCode, failure.detail, this.now()),
      )
    const probedAt = this.now()
    const failed = runtimes.filter((runtime) => runtime.status === 'probe-failed')
    return {
      source: 'local',
      ...localDescriptor(),
      online: true,
      status: failed.length > 0 ? 'degraded' : 'online',
      observedAt: probedAt,
      probedAt,
      platform: platform(),
      sourceVersion: null,
      runtimes,
      errorCode: failed.length > 0 ? 'PARTIAL_FAILURE' : null,
      detail:
        failed.length > 0 ? `${failed.map((runtime) => runtime.name).join('、')} 探测失败` : null,
      diagnostics: runtimes
        .filter((runtime) => runtime.errorCode)
        .map((runtime) => ({
          step: runtime.runtimeId,
          errorCode: runtime.errorCode,
          detail: runtime.detail,
        })),
    }
  }

  observedRuntimes(): ComputeSlotRuntime[] {
    const store = this.probes.subscription
    if (!store) return []
    const subscription = store.snapshot()
    const failure = store.lastFailure()
    const windows: ComputeSlotQuotaWindow[] = []
    for (const key of claudeWindowTypes) {
      const sample = subscription[key]
      if (!sample) continue
      windows.push({
        ...sample,
        windowId: `claude-local:${key}`,
        periodType: key === 'five_hour' ? 'five_hour' : 'weekly',
        label: key === 'five_hour' ? '5 小时' : '每周',
        scope: key === 'seven_day_opus' ? 'Opus' : key === 'seven_day_sonnet' ? 'Sonnet' : null,
      })
    }
    if (windows.length) {
      const observedAt = Math.max(...windows.map((window) => window.observedAt!))
      return [
        {
          ...baseRuntime('claude-local', '本机 Claude', null, observedAt),
          status: failure ? 'probe-failed' : quotaStatus(windows),
          errorCode: failure?.errorCode ?? null,
          detail: failure ? failure.detail + '，显示上次记录' : null,
          accounts: [
            {
              accountId: 'claude-local',
              authState: 'authenticated',
              displayLabel: '本机 Claude Code 登录',
              plan: null,
              balance: null,
              windows,
              observedAt,
            },
          ],
        },
      ]
    }
    return []
  }

  async dispose(): Promise<void> {}
}

// ── agy ────────────────────────────────────────────────────────────────────────────────────────

const AGY_NAME = 'Antigravity（agy）'

export async function probeLocalAgy(
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<ComputeSlotRuntime> {
  const executable = await resolveAcpExecutable(AGY_PROFILE)
  if (!executable) {
    return failedRuntime(
      'antigravity',
      AGY_NAME,
      'CLI_NOT_FOUND',
      '未找到 agy',
      now(),
      'not-installed',
    )
  }
  const env = buildAcpEnvironment()
  const version = await execFileAsync(executable, ['--version'], { env, timeout: 5_000, signal })
    .then((result) => result.stdout.trim() || null)
    .catch(() => null)
  const output = await execFileAsync(executable, ['usage'], { env, timeout: 15_000, signal }).then(
    (result) => result.stdout + result.stderr,
    (error: { stdout?: string; stderr?: string; name?: string }) => {
      if (signal.aborted) throw error
      return `${error.stdout ?? ''}${error.stderr ?? ''}`
    },
  )
  const observedAt = now()
  if (/sign in/i.test(output)) {
    return {
      ...baseRuntime('antigravity', AGY_NAME, version, observedAt),
      status: 'not-logged-in',
      errorCode: 'CLI_NOT_LOGGED_IN',
      detail: AGY_PROFILE.loginHint,
    }
  }
  const windows = parseAgyUsage(output, observedAt)
  if (windows.length === 0) {
    return {
      ...baseRuntime('antigravity', AGY_NAME, version, observedAt),
      status: 'probe-failed',
      errorCode: 'PROBE_PARSE_FAILED',
      detail: 'agy usage 输出无法识别',
    }
  }
  return {
    ...baseRuntime('antigravity', AGY_NAME, version, observedAt),
    status: quotaStatus(windows),
    accounts: [
      {
        accountId: 'agy',
        authState: 'authenticated',
        // agy has no read-only identity command; say so instead of guessing.
        displayLabel: '已登录（未提供账号名）',
        plan: null,
        windows,
        balance: null,
        observedAt,
      },
    ],
  }
}

/** `agy usage` prints `<scope>\t<Weekly|Five Hour> Limit Remaining\t<N>%\t<ISO reset>` per line. */
export function parseAgyUsage(output: string, observedAt: number): ComputeSlotQuotaWindow[] {
  const windows: ComputeSlotQuotaWindow[] = []
  for (const line of output.split(/\r?\n/)) {
    const [scope, kind, percent, reset] = line.split('\t').map((part) => part?.trim())
    const remaining = /^(\d{1,3}(?:\.\d+)?)%$/.exec(percent ?? '')
    if (!scope || !kind || !remaining || isAgyForeignModelPool('antigravity', scope)) continue
    const periodType = /five hour/i.test(kind)
      ? 'five_hour'
      : /week/i.test(kind)
        ? 'weekly'
        : 'unknown'
    const left = Number(remaining[1])
    windows.push({
      windowId: `antigravity:${scope}:${periodType}:${windows.length}`,
      label: `${scope} · ${periodType === 'five_hour' ? '5 小时' : periodType === 'weekly' ? '每周' : kind}`,
      scope,
      periodType,
      usedPercent: left >= 0 && left <= 100 ? Math.round((100 - left) * 10) / 10 : null,
      resetsAt: validResetTime(reset),
      observedAt,
    })
  }
  return windows
}

// ── Codex ──────────────────────────────────────────────────────────────────────────────────────

export async function probeLocalCodex(
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<ComputeSlotRuntime> {
  const server = new CodexAppServer(
    () => {},
    () => {},
    10_000,
  )
  const abort = () => server.close()
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    try {
      await server.start(tmpdir())
    } catch (error) {
      const code = (error as { code?: unknown }).code
      if (code === 'CODEX_NOT_FOUND') {
        return failedRuntime(
          'codex',
          'Codex',
          'CLI_NOT_FOUND',
          '未找到 Codex',
          now(),
          'not-installed',
        )
      }
      throw error
    }
    const version = server.getDiagnostic().runtimeVersion ?? null
    // Read-only account facts; refreshToken:false never rotates the login.
    // A failed account read must not hide quota: the two requests fail independently.
    const accountRead = await server
      .request('account/read', { refreshToken: false })
      .then((result) => ({ ok: true as const, result }))
      .catch((error: unknown) => ({ ok: false as const, error }))
    const accountResult = accountRead.ok ? accountRead.result : {}
    const account = record(accountResult['account'])
    const observedAt = now()
    if (accountRead.ok && !accountResult['account']) {
      return {
        ...baseRuntime('codex', 'Codex', version, observedAt),
        status: 'not-logged-in',
        errorCode: 'CLI_NOT_LOGGED_IN',
        detail: '请在终端运行 codex login 登录',
      }
    }
    const limits = await server
      .request('account/rateLimits/read', {})
      .then((result) => ({ ok: true as const, result }))
      .catch((error: unknown) => ({ ok: false as const, error }))
    if (!accountRead.ok && !limits.ok) throw accountRead.error
    const windows = limits.ok ? parseCodexRateLimits(limits.result, observedAt) : []
    const email = typeof account['email'] === 'string' ? account['email'] : null
    const plan = formatPlan(
      'codex',
      text(account['planType']) ??
        (limits.ok ? text(rateLimitsOf(limits.result)['planType']) : null),
    )
    const runtimeAccount: ComputeSlotAccount = {
      accountId: 'codex',
      authState: account['type'] === 'apiKey' ? 'api-key' : 'authenticated',
      displayLabel: email
        ? maskComputeSlotEmail(email)
        : account['type'] === 'apiKey'
          ? 'API Key'
          : '已登录（未提供账号名）',
      plan,
      windows,
      balance: null,
      observedAt,
    }
    return {
      ...baseRuntime('codex', 'Codex', version, observedAt),
      status: quotaStatus(windows),
      accounts: [runtimeAccount],
      ...(!limits.ok
        ? { detail: `额度读取失败：${messageOf(limits.error)}`, errorCode: 'UNKNOWN' as const }
        : !accountRead.ok
          ? { detail: `账号信息读取失败（额度正常）：${messageOf(accountRead.error)}` }
          : {}),
    }
  } finally {
    signal.removeEventListener('abort', abort)
    await server.stop()
  }
}

function rateLimitsOf(result: Record<string, unknown>): Record<string, unknown> {
  // Accept both `{ rateLimits: {...} }` and the snapshot itself.
  return result['rateLimits'] && typeof result['rateLimits'] === 'object'
    ? record(result['rateLimits'])
    : result
}

/** Codex `account/rateLimits/read`: `primary` / `secondary` windows, either may be null. */
export function parseCodexRateLimits(
  result: Record<string, unknown>,
  observedAt: number,
): ComputeSlotQuotaWindow[] {
  const limits = rateLimitsOf(result)
  const windows: ComputeSlotQuotaWindow[] = []
  for (const key of ['primary', 'secondary'] as const) {
    const window = limits[key]
    if (!window || typeof window !== 'object') continue
    const value = record(window)
    const used = value['usedPercent'] ?? value['used_percent']
    const minutes = value['windowDurationMins'] ?? value['window_minutes']
    const periodType =
      minutes === 300 ? 'five_hour' : minutes === 10080 ? 'weekly' : ('unknown' as const)
    windows.push({
      windowId: `codex:-:${periodType}:${windows.length}`,
      label:
        periodType === 'five_hour'
          ? '5 小时'
          : periodType === 'weekly'
            ? '每周'
            : typeof minutes === 'number'
              ? `${Math.round(minutes / 60)} 小时`
              : key === 'primary'
                ? '主窗口'
                : '次窗口',
      scope: null,
      periodType,
      usedPercent: typeof used === 'number' && used >= 0 && used <= 100 ? used : null,
      resetsAt: validResetTime(value['resetsAt'] ?? value['resets_at']),
      observedAt,
    })
  }
  return windows
}

// ── Claude Code (Studio's own API-key connection) ──────────────────────────────────────────────

export function localClaudeRuntime(
  connection: LocalClaudeConnection,
  observedAt: number,
): ComputeSlotRuntime {
  const base = baseRuntime('claude-code', 'Claude Code', null, observedAt)
  const isolationNote =
    '只用 Studio 设置里的 API Key，与本机 Claude 订阅隔离；按量计费，没有订阅窗口'
  if (!connection.apiKeyConfigured) {
    return {
      ...base,
      status: 'not-logged-in',
      isolationNote,
      errorCode: 'CLI_NOT_LOGGED_IN',
      detail: '尚未在“API Key 与连接”里配置 API Key',
    }
  }
  return {
    ...base,
    status: 'quota-unknown',
    isolationNote,
    accounts: [
      {
        accountId: 'claude-code',
        authState: 'api-key',
        displayLabel: `API Key（${connection.provider}）`,
        plan: '按量计费',
        windows: [],
        balance: null,
        observedAt,
      },
    ],
  }
}

// ── helpers ────────────────────────────────────────────────────────────────────────────────────

function baseRuntime(
  runtimeId: string,
  name: string,
  version: string | null,
  observedAt: number,
): ComputeSlotRuntime {
  return {
    runtimeId,
    name,
    status: 'quota-unknown',
    version,
    executionScope: 'studio-direct',
    isolationNote: null,
    accounts: [],
    observedAt,
    errorCode: null,
    detail: null,
  }
}

function failedRuntime(
  runtimeId: string,
  name: string,
  errorCode: ComputeSlotErrorCode,
  detail: string,
  observedAt: number,
  status: ComputeSlotRuntime['status'] = 'probe-failed',
): ComputeSlotRuntime {
  return { ...baseRuntime(runtimeId, name, null, observedAt), status, errorCode, detail }
}

/** ISO string or epoch seconds/milliseconds; 1970 placeholders and junk become null. */
export function validResetTime(value: unknown): string | null {
  let time: number
  if (typeof value === 'number' && Number.isFinite(value)) {
    time = value < 1e12 ? value * 1000 : value
  } else if (typeof value === 'string' && value.trim()) {
    time = Date.parse(value)
  } else {
    return null
  }
  return Number.isFinite(time) && time > 86_400_000 ? new Date(time).toISOString() : null
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
