import {
  CodexHostClient,
  CodexHostError,
  record,
  text,
  type CodexHostManifest,
  type CodexHostRequestOptions,
} from './codexhost-client'

/**
 * Read-only observation of one CodexHost computer: which agents it has and what each logged-in
 * account reports about its own quota. Output is a host-neutral shape so the compute board can
 * treat CodexHost as one source among others (local, CCLink). Quotas are observations with a
 * timestamp, never authorization facts; missing values stay `null`, never 0 % or 100 %.
 */
export type CodexHostRuntimeStatus =
  | 'ready'
  | 'not-installed'
  | 'not-logged-in'
  | 'unavailable'
  | 'error'

export interface CodexHostRuntime {
  harnessId: string
  name: string
  status: CodexHostRuntimeStatus
  detail?: string
}

export interface CodexHostQuotaWindow {
  label: string
  scope?: string
  periodType: 'five_hour' | 'weekly' | 'seven_day' | 'monthly' | 'unknown'
  /** 0–100, or null when the account did not report it. */
  usedPercent: number | null
  /** ISO time, or null when unknown (including CodexHost's 1970 placeholder). */
  resetsAt: string | null
}

export interface CodexHostAccount {
  harnessId: string
  harnessName: string
  email?: string
  label?: string
  plan?: string
  windows: CodexHostQuotaWindow[]
  balance?: { amount: number; currency: string; label?: string }
}

export interface CodexHostProbeError {
  step: 'manifest' | 'runtimes' | 'accounts' | 'codex-account'
  code: string
  message: string
}

export interface CodexHostProbeSnapshot {
  observedAt: number
  machine: CodexHostManifest | null
  runtimes: CodexHostRuntime[]
  accounts: CodexHostAccount[]
  /** Partial failures; an empty list means every step answered. */
  errors: CodexHostProbeError[]
}

const INSPECT_CONCURRENCY = 4
const PERIODS = new Set(['five_hour', 'weekly', 'seven_day', 'monthly'])

export interface ProbeCodexHostOptions {
  signal?: AbortSignal
  now?: () => number
}

export async function probeCodexHost(
  client: CodexHostClient,
  options: ProbeCodexHostOptions = {},
): Promise<CodexHostProbeSnapshot> {
  const now = options.now ?? Date.now
  const request = { signal: options.signal }
  const errors: CodexHostProbeError[] = []
  const machine = await client.manifest(request).catch((error: unknown) => {
    errors.push(toProbeError('manifest', error))
    return null
  })
  // Authentication or reachability failures will repeat for every call; stop early.
  if (!machine && errors.some((error) => isFatal(error.code))) {
    return { observedAt: now(), machine: null, runtimes: [], accounts: [], errors }
  }
  const [runtimes, accounts, codexAccount] = await Promise.all([
    readRuntimes(client, request).catch((error: unknown) => {
      errors.push(toProbeError('runtimes', error))
      return []
    }),
    readAccounts(client, request).catch((error: unknown) => {
      errors.push(toProbeError('accounts', error))
      return []
    }),
    readCodexAccount(client, request).catch((error: unknown) => {
      errors.push(toProbeError('codex-account', error))
      return null
    }),
  ])
  return {
    observedAt: now(),
    machine,
    runtimes,
    accounts: codexAccount ? [codexAccount, ...accounts] : accounts,
    errors,
  }
}

async function readRuntimes(
  client: CodexHostClient,
  request: CodexHostRequestOptions,
): Promise<CodexHostRuntime[]> {
  const plugins = arrayOf(
    record(await client.call('codexhost/harness/plugins/list', {}, request))['plugins'],
  )
    .map(record)
    // `kind: "usage"` entries (e.g. codex-usage) are meters, not agents that can run work.
    .filter((plugin) => text(plugin['id']) && plugin['kind'] !== 'usage')
    .map((plugin) => ({
      id: text(plugin['id'])!,
      name: text(plugin['name']) ?? text(plugin['id'])!,
    }))
  // Codex is native to CodexHost and never listed as a plugin; inspect it explicitly.
  if (!plugins.some((plugin) => plugin.id === CODEX_HARNESS_ID)) {
    plugins.unshift({ id: CODEX_HARNESS_ID, name: 'Codex' })
  }
  const runtimes: CodexHostRuntime[] = new Array(plugins.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < plugins.length) {
      if (request.signal?.aborted) throw new CodexHostError('cancelled', '已取消')
      const index = next++
      runtimes[index] = await inspectRuntime(client, plugins[index], request)
    }
  }
  await Promise.all(Array.from({ length: Math.min(INSPECT_CONCURRENCY, plugins.length) }, worker))
  return runtimes
}

async function inspectRuntime(
  client: CodexHostClient,
  plugin: { id: string; name: string },
  request: CodexHostRequestOptions,
): Promise<CodexHostRuntime> {
  const harnessId = plugin.id
  const name = plugin.name
  try {
    const { status, detail } = await inspectCodexHostHarness(client, harnessId, request)
    return { harnessId, name, status, ...(detail ? { detail } : {}) }
  } catch (error) {
    if (error instanceof CodexHostError && error.code === 'cancelled') throw error
    return { harnessId, name, status: 'error', detail: messageOf(error) }
  }
}

/** Host discovery concerns the executable visible to the service, independent of account usage.
 * Never pass through the plugin's stderr, local paths or authentication messages. */
export async function inspectCodexHostHarness(
  client: CodexHostClient,
  harnessId: string,
  request: CodexHostRequestOptions,
  refresh = false,
  cwd?: string,
): Promise<{
  status: CodexHostRuntimeStatus
  detail?: string
  permissionModes?: unknown
  catalog?: unknown
  capabilities?: unknown
}> {
  const method = 'codexhost/harness/inspect'
  const params = cwd ? { harnessId, cwd } : { harnessId }
  const result = refresh
    ? await readFreshObservation(client, method, params, request)
    : record(await client.call(method, params, request))
  if (result.status === 'ready') {
    return {
      status: 'ready',
      permissionModes: result.permissionModes,
      catalog: result.catalog,
      capabilities: result.capabilities,
    }
  }
  if (result.status === 'notInstalled') {
    return {
      status: 'not-installed',
      detail:
        harnessId === 'claude-code'
          ? '远端 CodexHost 找不到 claude 命令，请检查被控端的 CLI 路径'
          : '远端 CodexHost 未找到 CLI',
    }
  }
  if (record(result.error).code === 'authenticationRequired')
    return { status: 'not-logged-in', detail: '请在被控端登录该 CLI 后刷新' }
  return {
    status: result.status === 'unavailable' ? 'unavailable' : 'error',
    detail: '远端 CLI 未就绪或无法确认',
  }
}

async function readFreshObservation(
  client: CodexHostClient,
  method:
    | 'codexhost/harness/inspect'
    | 'codexhost/harness/accounts/list'
    | 'codexhost/account/usage/inspect',
  params: Record<string, unknown>,
  request: CodexHostRequestOptions,
): Promise<Record<string, unknown>> {
  try {
    return record(await client.call(method, { ...params, refresh: true }, request))
  } catch (error) {
    // Older hosts reject the extra parameter. Never repeat an auth failure or timeout.
    if (
      !(error instanceof CodexHostError) ||
      error.code !== 'remote-error' ||
      error.detail.rpcCode !== -32602 ||
      request.signal?.aborted
    )
      throw error
    return record(await client.call(method, params, request))
  }
}

async function readAccounts(
  client: CodexHostClient,
  request: CodexHostRequestOptions,
): Promise<CodexHostAccount[]> {
  const result = await readFreshObservation(client, 'codexhost/harness/accounts/list', {}, request)
  if (!Array.isArray(result.accounts))
    throw new CodexHostError('protocol', 'CodexHost 未返回账号列表')
  return arrayOf(result['accounts']).flatMap((value) => {
    const account = normalizeAccount(record(value))
    return account ? [account] : []
  })
}

export const CODEX_HARNESS_ID = 'codex'

/**
 * The current Codex login and its official quota. CodexHost loads the login lazily, so a list in
 * phase `unavailable` is re-read once with `account/refresh` before concluding there is none.
 */
async function readCodexAccount(
  client: CodexHostClient,
  request: CodexHostRequestOptions,
): Promise<CodexHostAccount | null> {
  let list = record(await client.call('codexhost/account/list', {}, request))
  if (list['phase'] !== 'ready' || !text(list['currentAccountId'])) {
    list = record(await client.call('codexhost/account/refresh', {}, request))
  }
  const accountId = text(list['currentAccountId'])
  if (!accountId) return null
  const account = arrayOf(list['accounts'])
    .map(record)
    .find((item) => item['accountId'] === accountId)
  const usage = await readFreshObservation(
    client,
    'codexhost/account/usage/inspect',
    { accountId },
    request,
  )
  return normalizeCodexAccount(account ?? {}, usage)
}

export function normalizeCodexAccount(
  account: Record<string, unknown>,
  usage: Record<string, unknown>,
): CodexHostAccount {
  const credits = record(usage['accountCredits'])
  const normalized = normalizeAccount({
    harnessId: CODEX_HARNESS_ID,
    harnessName: 'Codex',
    email: account['email'],
    label: account['label'],
    plan: account['planType'],
    ...(Object.keys(credits).length > 0 ? { credits } : {}),
  })!
  if (normalized.windows.length > 0) return normalized
  // Older hosts only fill the session-style plan fields.
  const plan = record(usage['usage'])
  const fallback: CodexHostQuotaWindow[] = []
  const add = (
    label: string,
    periodType: CodexHostQuotaWindow['periodType'],
    percent: unknown,
    resetUnix: unknown,
  ) => {
    if (percent === undefined) return
    fallback.push(
      window(
        label,
        undefined,
        periodType,
        percent,
        typeof resetUnix === 'number' ? new Date(resetUnix * 1000).toISOString() : undefined,
      ),
    )
  }
  add('5 小时', 'five_hour', plan['planFiveHourUsedPercent'], plan['planFiveHourResetsAtUnix'])
  add('7 天', 'seven_day', plan['planSevenDayUsedPercent'], plan['planSevenDayResetsAtUnix'])
  return { ...normalized, windows: fallback }
}

export function normalizeAccount(value: Record<string, unknown>): CodexHostAccount | null {
  const harnessId = text(value['harnessId'])
  if (!harnessId) return null
  const credits = record(value['credits'])
  const windows: CodexHostQuotaWindow[] = []
  if (Object.keys(credits).length > 0) {
    windows.push(
      window(
        text(credits['label']) ?? '额度',
        credits['scope'],
        credits['periodType'],
        credits['usedPercent'],
        credits['resetsAt'],
      ),
    )
    for (const product of arrayOf(credits['productUsage']).map(record)) {
      windows.push(
        window(
          text(product['product']) ?? '额度',
          product['scope'],
          product['periodType'],
          // Product rows name the field `usagePercent`, the primary row `usedPercent`.
          product['usagePercent'],
          product['resetsAt'],
        ),
      )
    }
  }
  const balance = record(value['balance'])
  const amount = balance['amount']
  const currency = text(balance['currency'])
  return {
    harnessId,
    harnessName: text(value['harnessName']) ?? harnessId,
    ...(text(value['email']) ? { email: text(value['email']) } : {}),
    ...(text(value['label']) ? { label: text(value['label']) } : {}),
    ...(text(value['plan']) ? { plan: text(value['plan']) } : {}),
    windows,
    ...(typeof amount === 'number' && Number.isFinite(amount) && currency
      ? {
          balance: {
            amount,
            currency,
            ...(text(balance['label']) ? { label: text(balance['label']) } : {}),
          },
        }
      : {}),
  }
}

function window(
  label: string,
  scope: unknown,
  period: unknown,
  percent: unknown,
  resetsAt: unknown,
): CodexHostQuotaWindow {
  const scopeLabel = text(record(scope)['label'])
  return {
    label,
    ...(scopeLabel ? { scope: scopeLabel } : {}),
    periodType:
      typeof period === 'string' && PERIODS.has(period)
        ? (period as CodexHostQuotaWindow['periodType'])
        : 'unknown',
    usedPercent:
      typeof percent === 'number' && Number.isFinite(percent) && percent >= 0 && percent <= 100
        ? percent
        : null,
    resetsAt: validResetTime(resetsAt),
  }
}

/** CodexHost reports `1970-01-01T00:00:00Z` for windows that have not started; treat as unknown. */
function validResetTime(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const time = Date.parse(value)
  return Number.isFinite(time) && time > 0 ? new Date(time).toISOString() : null
}

function isFatal(code: string): boolean {
  return (
    code === 'auth' ||
    code === 'rate-limited' ||
    code === 'local-token-rejected' ||
    code === 'unreachable' ||
    code === 'timeout' ||
    code === 'incompatible' ||
    code === 'cancelled'
  )
}

function toProbeError(step: CodexHostProbeError['step'], error: unknown): CodexHostProbeError {
  return {
    step,
    code: error instanceof CodexHostError ? error.code : 'unknown',
    message: messageOf(error),
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
