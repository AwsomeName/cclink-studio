/**
 * Read-only HTTP client for one CodexHost Web server (client channel v1, `/api/ch/v1`).
 *
 * Studio only calls CodexHost over HTTP and never links its (LGPL) code. This first slice is
 * deliberately read-only: the allowlist below is enforced here, so nothing in Studio can start,
 * steer, delete or reconfigure work on that computer through this client.
 */
export const CODEXHOST_CHANNEL_VERSION = 1

export const CODEXHOST_READ_METHODS = [
  'codexhost/harness/plugins/list',
  'codexhost/harness/inspect',
  'codexhost/harness/accounts/sources',
  'codexhost/harness/accounts/list',
  'codexhost/harness/accounts/inspect',
  // Codex is CodexHost's native runtime, so its account lives outside the Harness accounts.
  // `account/refresh` only re-reads the current login (CodexHost loads it lazily); it never
  // signs in, switches or signs out. `usage/inspect` reads the official rate limits.
  'codexhost/account/list',
  'codexhost/account/refresh',
  'codexhost/account/usage/inspect',
] as const

export type CodexHostReadMethod = (typeof CODEXHOST_READ_METHODS)[number]

export type CodexHostErrorCode =
  | 'unreachable'
  | 'timeout'
  | 'auth'
  /** 401 because a local (loopback-only) token was sent to another address. */
  | 'local-token-rejected'
  /** 429: too many failed sign-ins from this address (CodexHost: 10 per minute). */
  | 'rate-limited'
  | 'incompatible'
  | 'not-ready'
  | 'remote-error'
  | 'protocol'
  | 'cancelled'

export interface CodexHostErrorDetail {
  /** e.g. `EHOSTUNREACH`; never a URL or token. */
  networkCode?: string
  retryAfterSec?: number
}

export class CodexHostError extends Error {
  constructor(
    readonly code: CodexHostErrorCode,
    message: string,
    readonly detail: CodexHostErrorDetail = {},
  ) {
    super(message)
    this.name = 'CodexHostError'
  }
}

export interface CodexHostManifest {
  version: string
  hostname: string
  platform: string
  nodeId?: string
}

export interface CodexHostClientOptions {
  origin: string
  token: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export interface CodexHostRequestOptions {
  /** Caller cancellation (e.g. the board closed); reported as `cancelled`, not `timeout`. */
  signal?: AbortSignal
}

const DEFAULT_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const MAX_ERROR_BODY_CHARS = 2048
/** CodexHost counts failed sign-ins per minute and sends no Retry-After. */
const DEFAULT_RETRY_AFTER_SEC = 60

export class CodexHostClient {
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(private readonly options: CodexHostClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  /** Identity of the computer behind this address (`/api/peer/v1/manifest`). */
  async manifest(options: CodexHostRequestOptions = {}): Promise<CodexHostManifest> {
    const body = record(await this.request('GET', '/api/peer/v1/manifest', undefined, options))
    const version = text(body['version'])
    const hostname = text(body['hostname'])
    if (!version || !hostname) {
      throw new CodexHostError('incompatible', 'CodexHost 未返回版本或主机名，可能版本过旧')
    }
    return {
      version,
      hostname,
      platform: text(body['platform']) ?? 'unknown',
      ...(text(body['nodeId']) ? { nodeId: text(body['nodeId']) } : {}),
    }
  }

  async call(
    method: CodexHostReadMethod,
    params: Record<string, unknown> = {},
    options: CodexHostRequestOptions = {},
  ): Promise<unknown> {
    if (!(CODEXHOST_READ_METHODS as readonly string[]).includes(method)) {
      throw new CodexHostError('protocol', `方法不在只读白名单内：${method}`)
    }
    const body = record(await this.request('POST', '/api/ch/v1/rpc', { method, params }, options))
    if (body['error'] !== undefined) {
      const error = record(body['error'])
      const code = typeof error['code'] === 'number' ? error['code'] : undefined
      if (code === -32601) {
        throw new CodexHostError('incompatible', `CodexHost 不支持 ${method}，请升级 CodexHost`)
      }
      throw new CodexHostError('remote-error', text(error['message']) ?? `${method} 调用失败`)
    }
    if (!('result' in body)) throw new CodexHostError('protocol', `${method} 响应缺少 result`)
    return body['result']
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    json: unknown,
    options: CodexHostRequestOptions,
  ): Promise<unknown> {
    if (options.signal?.aborted) throw cancelled()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal
    let response: Response
    try {
      response = await this.fetchImpl(`${this.options.origin}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.options.token}`,
          Accept: 'application/json',
          ...(json === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(json === undefined ? {} : { body: JSON.stringify(json) }),
        redirect: 'error',
        signal,
      })
    } catch (error) {
      if (options.signal?.aborted) throw cancelled()
      if (controller.signal.aborted) {
        throw new CodexHostError('timeout', `连接 CodexHost 超时（${this.timeoutMs / 1000} 秒）`)
      }
      const networkCode = networkCodeOf(error)
      throw new CodexHostError(
        'unreachable',
        `无法连接 CodexHost：${networkCode ?? describeNetworkError(error)}`,
        networkCode ? { networkCode } : {},
      )
    } finally {
      clearTimeout(timer)
    }
    if (response.status === 401 || response.status === 403) {
      // Only matched against known wording; the body itself is never kept or logged.
      const body = await readErrorBody(response)
      if (/local token|original local port|web pair/i.test(body)) {
        throw new CodexHostError(
          'local-token-rejected',
          '这是本机令牌，只能在那台电脑本机使用，不能用来跨电脑连接',
        )
      }
      throw new CodexHostError('auth', '访问令牌无效或已被重新生成')
    }
    if (response.status === 429) {
      const retryAfterSec = retryAfterOf(response)
      throw new CodexHostError(
        'rate-limited',
        `验证失败次数过多，对方已暂时限流，请约 ${retryAfterSec} 秒后再试`,
        { retryAfterSec },
      )
    }
    if (response.status === 404) {
      throw new CodexHostError('incompatible', '该地址不是 CodexHost，或版本不支持客户端通道 v1')
    }
    if (response.status === 503) {
      throw new CodexHostError('not-ready', 'CodexHost 正在启动，请稍后刷新')
    }
    const raw = await response.text()
    if (raw.length > MAX_RESPONSE_BYTES) {
      throw new CodexHostError('protocol', 'CodexHost 响应过大')
    }
    if (!response.ok) {
      throw new CodexHostError('remote-error', `CodexHost 返回 HTTP ${response.status}`)
    }
    try {
      return JSON.parse(raw) as unknown
    } catch {
      throw new CodexHostError('protocol', 'CodexHost 响应不是 JSON')
    }
  }
}

function cancelled(): CodexHostError {
  return new CodexHostError('cancelled', '已取消')
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, MAX_ERROR_BODY_CHARS)
  } catch {
    return ''
  }
}

function retryAfterOf(response: Response): number {
  const value = Number(response.headers.get('retry-after'))
  return Number.isFinite(value) && value > 0 && value <= 3600
    ? Math.ceil(value)
    : DEFAULT_RETRY_AFTER_SEC
}

function networkCodeOf(error: unknown): string | undefined {
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined
  return cause && typeof cause.code === 'string' && /^[A-Z_]{2,32}$/.test(cause.code)
    ? cause.code
    : undefined
}

function describeNetworkError(error: unknown): string {
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined
  if (cause && typeof cause.code === 'string') return cause.code
  return error instanceof Error ? error.message : String(error)
}

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
