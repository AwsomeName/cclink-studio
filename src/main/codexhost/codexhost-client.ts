import type { CodexHostRequestId } from '../../shared/codexhost-session'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { RelayFailure, type RelayV2Transport } from './relay-v2-transport'
/**
 * HTTP client for one CodexHost Web server (client channel v1, `/api/ch/v1`, and the peer
 * workspace-files endpoint).
 *
 * Studio uses the HTTP protocol directly or inside an authenticated Relay v2 channel. Every call goes through
 * an allowlist enforced here (ADR 0045 §6 and 0069). Reading workspace files and creating
 * a scope thread do not authorize chat. Only the session service can start, steer or interrupt
 * a turn on a machine where chat is enabled.
 */
export const CODEXHOST_CHANNEL_VERSION = 1

// External harnesses use negative integers for elicitation. Preserve the wire type.
export const codexHostRequestIdSchema = z.union([z.string().max(512).regex(/\S/), z.int()])

export const CODEXHOST_READ_METHODS = [
  // Session list and content without loading the Thread on the Host (ADR 0058 §1, §3).
  'thread/list',
  'thread/read',
  'thread/turns/list',
  'codexhost/thread/ownership/list',
  'codexhost/thread/inspect',
  // Context window and token counts the Host already holds; it does not run the AI.
  'codexhost/thread/usage/inspect',
  // Delegation edges of that whole computer; the directory keeps those of listed Threads only.
  'codexhost/thread/tree/read',
  'codexhost/thread/handoff/history',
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

/**
 * Methods that make an AI run on that computer (ADR 0045 §6). Only `CodexHostSessionService`
 * calls them, and only after the user turned on chat for that machine.
 */
export const CODEXHOST_CHAT_METHODS = [
  'thread/start',
  'thread/fork',
  'turn/start',
  'turn/interrupt',
  'turn/steer',
  'codexhost/thread/handoff',
  'codexhost/thread/model/select',
] as const
export type CodexHostChatMethod = (typeof CODEXHOST_CHAT_METHODS)[number]

export interface CodexHostEventCursor {
  epoch: string
  sequence: number
}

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
  rpcCode?: number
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

export interface CodexHostManifestProject {
  id: string
  name: string
  path: string
  threadIds: string[]
}

export interface CodexHostManifestDetails extends CodexHostManifest {
  homeDir?: string
  epoch?: string
  /** Only Studio pairing restricts chat separately from file access. */
  chat?: boolean
  officePreview?: boolean
  /** `capabilities.attachments`: the Host accepts files for a conversation. */
  attachments?: boolean
  /** `capabilities.workspaceFiles`: the Host's file service (dsh) is up. */
  workspaceFiles: boolean
  projects: CodexHostManifestProject[]
}

/** Read-only methods of `/api/peer/v1/workspace-files/rpc` that Studio may call. */
export const CODEXHOST_WORKSPACE_FILE_METHODS = [
  'workspaceFiles/list',
  'workspaceFiles/read',
  'workspaceFiles/stat',
] as const

export type CodexHostWorkspaceFileMethod = (typeof CODEXHOST_WORKSPACE_FILE_METHODS)[number]

/** A workspace-files call answered by the Host; `ok: false` carries the Host's own error code. */
export type CodexHostWorkspaceFileResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; code: string; message: string }

const MAX_MANIFEST_PROJECTS = 500
const MAX_PROJECT_THREAD_IDS = 2000

export class CodexHostIdentityError extends CodexHostError {
  constructor() {
    super('incompatible', '主机身份与原记录不符，已阻止连接。请核对原电脑的登录链接。')
  }
}

export interface CodexHostClientOptions {
  remoteNodeId?: string
  origin: string
  token: string
  timeoutMs?: number
  /** Bound to the current event stream, never to the lifetime of the machine. */
  onHostFailure?: (failure: CodexHostError) => void
  fetchImpl?: typeof fetch
  relayTransport?: RelayV2Transport
}

export interface CodexHostRequestOptions {
  /** Caller cancellation (e.g. the board closed); reported as `cancelled`, not `timeout`. */
  signal?: AbortSignal
}

export const CODEXHOST_REQUEST_TIMEOUT_MS = 15_000
const UPLOAD_TIMEOUT_MS = 10 * 60_000
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
/** A snapshot cannot be paged, and a running turn's tool output comes untruncated. */
const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024
const MAX_ERROR_BODY_CHARS = 2048
/** CodexHost counts failed sign-ins per minute and sends no Retry-After. */
const DEFAULT_RETRY_AFTER_SEC = 60

export class OfficePreviewError extends Error {}

/** The answer exceeded its size limit; asking for less may work. */
export class CodexHostTooLargeError extends CodexHostError {
  constructor() {
    super('protocol', 'CodexHost 响应过大')
  }
}

export interface CodexHostKnownTurn {
  id: string
  fingerprint: string
}

export class CodexHostClient {
  private streamVersion?: string
  // Only negotiate fingerprints for the protocol version verified on the event connection.
  get supportsKnownTurns() {
    return this.streamVersion === '0.55.0'
  }
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(private readonly options: CodexHostClientOptions) {
    if (options.origin.startsWith('relay-v2:')) {
      if (!options.relayTransport) throw new CodexHostError('incompatible', '缺少 Relay v2 连接')
      this.fetchImpl = options.relayTransport.fetch
    } else this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? CODEXHOST_REQUEST_TIMEOUT_MS
  }

  /** Buffer only a bounded peer response, including multipart framing; never surface its error body. */
  private async peerResponse(
    route: string,
    limit: number,
    rpc?: Record<string, unknown>,
    timeoutMs = this.timeoutMs,
    signal?: AbortSignal,
  ): Promise<Response> {
    const response = await this.fetchImpl(this.options.origin + '/api/peer/v1/' + route, {
      method: rpc ? 'POST' : 'GET',
      redirect: 'error',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
      headers: {
        Authorization: 'Bearer ' + this.options.token,
        ...(rpc ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(rpc ? { body: JSON.stringify(rpc) } : {}),
    })
    const reader = response.body?.getReader()
    if (!response.ok || !reader || Number(response.headers.get('content-length')) > limit) {
      await reader?.cancel()
      throw new Error('CodexHost 请求失败或响应过大')
    }
    const chunks: Buffer[] = []
    let size = 0
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new Error('CodexHost 响应超过大小限制')
      }
      chunks.push(Buffer.from(part.value))
    }
    return new Response(new Uint8Array(Buffer.concat(chunks, size)), { headers: response.headers })
  }

  async directories(path: string): Promise<Record<string, unknown>> {
    return record(
      await (
        await this.peerResponse('dirs?' + new URLSearchParams({ path }), MAX_RESPONSE_BYTES)
      ).json(),
    )
  }

  async searchPaths(threadId: string, q: string): Promise<string[]> {
    const result = record(
      await (
        await this.peerResponse(
          'workspace-files/search?' + new URLSearchParams({ threadId, q }),
          MAX_RESPONSE_BYTES,
        )
      ).json(),
    )
    if (!Array.isArray(result.items)) throw new Error('搜索协议不兼容')
    return result.items
      .slice(0, 100)
      .map(record)
      .flatMap((item) => (item.kind === 'file' && typeof item.path === 'string' ? [item.path] : []))
  }

  async readBytes(
    threadId: string,
    path: string,
    limit: number,
    range?: { offset: number; length: number },
    signal?: AbortSignal,
  ) {
    const response = await this.peerResponse(
      'workspace-files/rpc',
      limit + 65536,
      {
        type: 'client-request',
        rpcId: 'studio-preview',
        method: 'workspaceFiles/readBytes',
        payload: {
          args: { workspaceFileScopeId: threadId, path, ...(range ? { options: { range } } : {}) },
        },
      },
      this.timeoutMs,
      signal,
    )
    return this.binaryPart(response, limit)
  }

  async renderOffice(threadId: string, path: string, limit: number) {
    const response = await this.peerResponse(
      'workspace-files/rpc',
      limit + 65536,
      {
        type: 'client-request',
        rpcId: 'studio-office',
        method: 'officeToPdf/render',
        payload: { args: { workspaceFileScopeId: threadId, path, priority: 'foreground' } },
      },
      65000,
    )
    if (response.headers.get('content-type')?.includes('application/json')) {
      const error = record(record(record(await response.json()).result).error)
      const reason = record(error.details).reason
      if (error.code === 'gateway/service-unavailable' || reason === 'unavailable')
        throw new OfficePreviewError('对端 Office 转换服务不可用')
      if (reason === 'downloading') throw new OfficePreviewError('对端正在下载 Office 渲染引擎')
      if (reason === 'output-too-large' || reason === 'input-too-large')
        throw new OfficePreviewError('文档或转换结果超过对端限制')
      if (error.code === 'remote/timeout' || reason === 'timeout')
        throw new OfficePreviewError('对端转换超时')
      throw new OfficePreviewError('对端无法转换此文档')
    }
    return this.binaryPart(response, limit)
  }

  private async binaryPart(response: Response, limit: number) {
    const form = await response.formData()
    const metadata = form.get('metadata')
    const part = form.get('bytes-0')
    if (typeof metadata !== 'string' || !part || typeof part === 'string' || part.size > limit)
      throw new Error('文件预览协议不兼容')
    let result: Record<string, unknown>
    try {
      result = record(record(JSON.parse(metadata)).result)
    } catch {
      throw new Error('文件预览元数据无效')
    }
    if (result.ok !== true) throw new Error('读取文件失败')
    return { value: record(result.value), data: Buffer.from(await part.arrayBuffer()) }
  }

  async downloadBytes(threadId: string, path: string, size: number) {
    const response = await this.peerResponse(
      'workspace-files/download?' + new URLSearchParams({ threadId, path }),
      size,
    )
    if (
      response.headers.get('x-codexhost-peer-workspace-files') !== '1' ||
      response.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream'
    )
      throw new Error('下载协议不兼容')
    return Buffer.from(await response.arrayBuffer())
  }

  /**
   * Stores one file among the Host's own conversation attachments, addressed by its SHA-256.
   * A slow or failed upload says nothing about the event stream, so it never reports a Host failure.
   */
  async uploadAttachment(name: string, bytes: Buffer): Promise<{ sha256: string; name: string }> {
    const signal = AbortSignal.timeout(UPLOAD_TIMEOUT_MS)
    let reply: Record<string, unknown>
    try {
      const response = await this.fetchImpl(
        this.options.origin +
          '/api/peer/v1/uploads?' +
          new URLSearchParams({ scope: randomUUID(), name }),
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + this.options.token,
            Accept: 'application/json',
            'Content-Type': 'application/octet-stream',
          },
          body: bytes as Uint8Array<ArrayBuffer>,
          redirect: 'error',
          signal,
        },
      )
      if (response.status === 404) {
        await response.body?.cancel().catch(() => {})
        throw new CodexHostError('incompatible', '主机的 CodexHost 版本不支持接收文件，请先更新')
      }
      reply = record(await this.parseReply(response, 64 * 1024))
    } catch (error) {
      if (signal.aborted) throw new CodexHostError('timeout', '上传文件超时')
      throw this.requestError(error, false)
    }
    if (reply.ok !== true) throw new CodexHostError('remote-error', '主机拒绝接收此文件')
    const file = record(record(reply.value).file)
    const stored = text(file.name)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (
      !stored ||
      stored === '.' ||
      stored === '..' ||
      /[\\/\u0000-\u001f\u007f]/u.test(stored) ||
      file.bytes !== bytes.length ||
      file.attachmentId !== 'web-file:' + sha256 + '/' + encodeURIComponent(stored)
    )
      throw new CodexHostError('protocol', '主机返回的附件信息与本机文件不符')
    return { sha256, name: stored }
  }

  private async verifiedManifest(options: CodexHostRequestOptions) {
    const body = record(await this.request('GET', '/api/peer/v1/manifest', undefined, options))
    if (this.options.remoteNodeId && this.options.remoteNodeId !== text(body['nodeId']))
      throw new CodexHostIdentityError()
    const version = text(body['version'])
    const hostname = text(body['hostname'])
    if (!version || !hostname) {
      throw new CodexHostError('incompatible', 'CodexHost 未返回版本或主机名，可能版本过旧')
    }
    const identity = {
      version,
      hostname,
      platform: text(body['platform']) ?? 'unknown',
      ...(text(body['nodeId']) ? { nodeId: text(body['nodeId']) } : {}),
    }
    return { body, identity }
  }

  /** Identity of the computer behind this address (`/api/peer/v1/manifest`). */
  async manifest(options: CodexHostRequestOptions = {}): Promise<CodexHostManifest> {
    return (await this.verifiedManifest(options)).identity
  }

  /** Manifest with the project list and capabilities, for opening remote workspaces. */
  async manifestDetails(options: CodexHostRequestOptions = {}): Promise<CodexHostManifestDetails> {
    const { body, identity } = await this.verifiedManifest(options)
    const capabilities = record(body['capabilities'])
    const projects = Array.isArray(body['projects']) ? body['projects'] : []
    return {
      ...identity,
      ...(text(body['homeDir']) ? { homeDir: text(body['homeDir']) } : {}),
      ...(text(body['epoch']) ? { epoch: text(body['epoch']) } : {}),
      officePreview: capabilities.officePreview === 1,
      attachments: capabilities.attachments === 1,
      workspaceFiles: Boolean(capabilities['workspaceFiles']),
      projects: projects.slice(0, MAX_MANIFEST_PROJECTS).flatMap((value) => {
        const project = record(value)
        const id = text(project['id'])
        const path = text(project['path'])
        if (!id || !path) return []
        const threadIds = Array.isArray(project['threadIds'])
          ? project['threadIds']
              .filter((item): item is string => typeof item === 'string' && item.length > 0)
              .slice(-MAX_PROJECT_THREAD_IDS)
          : []
        return [{ id, name: text(project['name']) ?? path, path, threadIds }]
      }),
    }
  }

  /** Web terminal endpoints are internal to the main process, outside the chat channel. */
  async terminalRequest(
    method:
      | 'terminal/list'
      | 'terminal/create'
      | 'terminal/environment'
      | 'terminal/close'
      | 'session/create'
      | 'session/list'
      | 'session/delete'
      | 'session/modelCatalog',
    args: Record<string, unknown>,
    signal: AbortSignal,
  ) {
    const body = await this.request(
      'POST',
      '/api/' + method,
      { type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args } },
      { signal },
      1024 * 1024,
    )
    return record(record(body).result)
  }

  /** Only the three read-only Web Git methods. Repository and thread are bound by the provider. */
  async readGit(
    sessionId: string,
    query:
      | { action: 'status' }
      | { action: 'log'; repoPath: string }
      | { action: 'diff'; repoPath: string; path: string; scope: 'staged' | 'unstaged' },
    signal: AbortSignal,
  ) {
    const { action } = query
    if (action !== 'status' && action !== 'log' && action !== 'diff')
      throw new CodexHostError('protocol', '不支持此 Git 操作')
    const method = 'codexhost/git/' + action
    const args =
      action === 'log'
        ? { sessionId, repoPath: query.repoPath, limit: 30 }
        : action === 'diff'
          ? { sessionId, repoPath: query.repoPath, path: query.path, scope: query.scope }
          : { sessionId }
    const body = record(
      await this.request(
        'POST',
        '/api/' + method,
        { type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args } },
        { signal },
        4 * 1024 * 1024,
      ),
    )
    const result = record(body.result)
    if (result.ok !== true) {
      const code = record(result.error).code
      throw new CodexHostError(
        code === 'gateway/lookup-not-found'
          ? 'not-ready'
          : code === 'method-not-found'
            ? 'incompatible'
            : 'remote-error',
        '远程 Git 查询失败',
      )
    }
    return record(result.value)
  }

  /**
   * One read-only workspace-files call (ADR 0045 §4). `scopeId` is the Thread whose cwd is the
   * file root. The Host confines listing but not reads; callers must fence paths themselves.
   */
  async workspaceFiles(
    method: CodexHostWorkspaceFileMethod,
    scopeId: string,
    args: Record<string, unknown>,
    options: CodexHostRequestOptions = {},
  ): Promise<CodexHostWorkspaceFileResult> {
    if (!(CODEXHOST_WORKSPACE_FILE_METHODS as readonly string[]).includes(method)) {
      throw new CodexHostError('protocol', `方法不在文件白名单内：${method}`)
    }
    const body = record(
      await this.request(
        'POST',
        '/api/peer/v1/workspace-files/rpc',
        {
          type: 'client-request',
          rpcId: `studio-${Date.now().toString(36)}`,
          method,
          payload: { args: { ...args, workspaceFileScopeId: scopeId } },
        },
        options,
      ),
    )
    const result = record(body['result'])
    if (result['ok'] === true) return { ok: true, value: record(result['value']) }
    const error = record(result['error'] ?? body['error'])
    return {
      ok: false,
      code: text(error['code']) ?? 'unknown',
      message: text(error['message']) ?? `${method} 失败`,
    }
  }

  /**
   * Creates a Thread on `cwd` to serve only as a file scope (ADR 0045 §4). It sends no model and
   * no turn, so no AI runs; the Thread is not listed and is not used for chat.
   */
  async startScopeThread(cwd: string, options: CodexHostRequestOptions = {}): Promise<string> {
    const body = record(
      await this.request(
        'POST',
        '/api/ch/v1/rpc',
        { method: 'thread/start', params: { cwd } },
        options,
      ),
    )
    if (body['error'] !== undefined) {
      throw new CodexHostError(
        'remote-error',
        text(record(body['error'])['message']) ?? '无法建立文件作用域',
      )
    }
    const thread = record(record(body['result'])['thread'])
    if (thread['cwd'] !== cwd) throw new CodexHostError('protocol', '远端未确认请求的工作目录')
    const id = text(thread['id'])
    if (!id) throw new CodexHostError('protocol', 'thread/start 响应缺少 thread.id')
    return id
  }

  /** Conversation write methods; the caller enforces the per-machine chat switch. */
  async chat(
    method: CodexHostChatMethod,
    params: Record<string, unknown>,
    options: CodexHostRequestOptions = {},
  ): Promise<Record<string, unknown>> {
    if (!(CODEXHOST_CHAT_METHODS as readonly string[]).includes(method)) {
      throw new CodexHostError('protocol', `方法不在对话白名单内：${method}`)
    }
    const body = record(await this.request('POST', '/api/ch/v1/rpc', { method, params }, options))
    if (body['error'] !== undefined) {
      throw new CodexHostError(
        'remote-error',
        text(record(body['error'])['message']) ?? `${method} 调用失败`,
        {
          rpcCode:
            typeof record(body.error).code === 'number'
              ? (record(body.error).code as number)
              : undefined,
        },
      )
    }
    return record(body['result'])
  }

  /** Absolute state of one Thread (`/api/ch/v1/snapshot`). */
  async snapshot(
    threadId: string,
    options: CodexHostRequestOptions & { knownTurns?: CodexHostKnownTurn[] } = {},
  ): Promise<Record<string, unknown>> {
    const body = record(
      await this.request(
        'POST',
        '/api/ch/v1/snapshot',
        {
          threadId,
          truncateToolOutput: true,
          ...(options.knownTurns ? { knownTurns: options.knownTurns } : {}),
        },
        options,
        MAX_SNAPSHOT_BYTES,
      ),
    )
    if (body['error'] !== undefined) {
      throw new CodexHostError(
        'remote-error',
        text(record(body['error'])['message']) ?? '读取会话失败',
      )
    }
    return record(body['result'])
  }

  /** Answers a pending approval; the caller enforces the chat switch. */
  async respond(
    input: { epoch: string; threadId: string; requestId: CodexHostRequestId; result: unknown },
    options: CodexHostRequestOptions = {},
  ): Promise<void> {
    const body = record(await this.request('POST', '/api/ch/v1/respond', input, options))
    if (body['error'] !== undefined) {
      throw new CodexHostError(
        'remote-error',
        text(record(body['error'])['message']) ?? '提交审批失败',
      )
    }
  }

  /**
   * Opens the change-notification stream (`application/x-ndjson`). The stream has no overall
   * timeout; the caller aborts it through `signal`.
   */
  async openEvents(
    cursor: CodexHostEventCursor | undefined,
    signal: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    if (this.options.remoteNodeId) this.streamVersion = (await this.manifest({ signal })).version
    const query = cursor
      ? `?epoch=${encodeURIComponent(cursor.epoch)}&after=${cursor.sequence}`
      : ''
    let response: Response
    try {
      response = await this.fetchImpl(`${this.options.origin}/api/ch/v1/events${query}`, {
        headers: { Authorization: `Bearer ${this.options.token}`, Accept: 'application/x-ndjson' },
        redirect: 'error',
        signal,
      })
    } catch (error) {
      if (signal.aborted) throw cancelled()
      if (error instanceof RelayFailure) throw relayError(error)
      const networkCode = networkCodeOf(error)
      throw new CodexHostError(
        'unreachable',
        `无法连接 CodexHost：${networkCode ?? describeNetworkError(error)}`,
        networkCode ? { networkCode } : {},
      )
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {})
      throw new CodexHostError('auth', '访问令牌无效或已被重新生成')
    }
    if (response.status === 429) {
      await response.body?.cancel().catch(() => {})
      throw new CodexHostError('rate-limited', '服务暂时限流', {
        retryAfterSec: retryAfterOf(response),
      })
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {})
      throw new CodexHostError(
        response.status === 404
          ? 'incompatible'
          : response.status === 503
            ? 'not-ready'
            : 'remote-error',
        `CodexHost 事件流不可用（HTTP ${response.status}）`,
      )
    }
    return response.body
  }

  async call(
    method: CodexHostReadMethod,
    params: Record<string, unknown> = {},
    options: CodexHostRequestOptions = {},
  ): Promise<unknown> {
    if (!(CODEXHOST_READ_METHODS as readonly string[]).includes(method)) {
      throw new CodexHostError('protocol', `方法不在只读白名单内：${method}`)
    }
    // A history page shrunk to one turn cannot shrink further, and even its summary
    // carries the sent images as data URLs.
    const maxBytes =
      method === 'thread/turns/list' && params['limit'] === 1 ? MAX_SNAPSHOT_BYTES : undefined
    const body = record(
      await this.request('POST', '/api/ch/v1/rpc', { method, params }, options, maxBytes),
    )
    if (body['error'] !== undefined) {
      const error = record(body['error'])
      const code = typeof error['code'] === 'number' ? error['code'] : undefined
      if (code === -32601) {
        throw new CodexHostError('incompatible', `CodexHost 不支持 ${method}，请升级 CodexHost`, {
          rpcCode: code,
        })
      }
      throw new CodexHostError('remote-error', text(error['message']) ?? `${method} 调用失败`, {
        rpcCode: code,
      })
    }
    if (!('result' in body)) throw new CodexHostError('protocol', `${method} 响应缺少 result`)
    return body['result']
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    json: unknown,
    options: CodexHostRequestOptions,
    maxBytes = MAX_RESPONSE_BYTES,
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
      return await this.parseReply(response, maxBytes)
    } catch (error) {
      if (options.signal?.aborted) throw cancelled()
      const failure = this.requestError(error, controller.signal.aborted)
      if (
        failure.code === 'rate-limited' ||
        failure.code === 'auth' ||
        failure.code === 'local-token-rejected' ||
        failure.code === 'not-ready' ||
        failure.code === 'timeout' ||
        failure.code === 'unreachable'
      )
        this.options.onHostFailure?.(failure)
      throw failure
    } finally {
      clearTimeout(timer)
    }
  }

  private requestError(error: unknown, timedOut: boolean): CodexHostError {
    if (error instanceof CodexHostError) return error
    if (timedOut)
      return new CodexHostError('timeout', `连接 CodexHost 超时（${this.timeoutMs / 1000} 秒）`)
    if (error instanceof RelayFailure) return relayError(error)
    const networkCode = networkCodeOf(error)
    return new CodexHostError(
      'unreachable',
      `无法连接 CodexHost：${networkCode ?? describeNetworkError(error)}`,
      networkCode ? { networkCode } : {},
    )
  }

  private async parseReply(response: Response, maxBytes: number): Promise<unknown> {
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
    if ([429, 404, 503].includes(response.status)) await response.body?.cancel().catch(() => {})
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
    const raw = await boundedBody(response, maxBytes)
    if (this.options.token && raw.includes(this.options.token))
      throw new CodexHostError('protocol', 'CodexHost 返回了含凭据的响应')
    if (!response.ok) {
      // CodexHost answers bad requests with a JSON-RPC error; keep only its bounded message.
      const { message, rpcCode } = response.status === 400 ? rpcErrorOf(raw) : {}
      // While the Host restarts, the Web keeps answering but reports every operation as
      // "CH is disconnected": the computer is reconnecting, not missing the folder.
      if (message && /\b(CH is disconnected|Host generation changed)\b/iu.test(message)) {
        throw new CodexHostError('not-ready', 'CodexHost 正在重新连接，请稍后再试')
      }
      throw new CodexHostError(
        'remote-error',
        message ? `CodexHost：${message}` : `CodexHost 返回 HTTP ${response.status}`,
        { rpcCode },
      )
    }
    try {
      const value: unknown = JSON.parse(raw)
      const error = record(record(value).error)
      if (/\b(CH is disconnected|Host generation changed)\b/i.test(text(error.message) ?? ''))
        throw new CodexHostError('not-ready', 'CodexHost 正在重新连接，请稍后再试')
      return value
    } catch (error) {
      if (error instanceof CodexHostError) throw error
      throw new CodexHostError('protocol', 'CodexHost 响应不是 JSON')
    }
  }
}

/**
 * A Web manifest or a replayed hello can outlive the Web → Host channel. Check it with
 * a read that neither opens a Thread nor needs chat permission or an account refresh.
 */
export async function verifyCodexHostRpc(client: CodexHostClient, signal?: AbortSignal) {
  try {
    const result = record(await client.call('codexhost/harness/plugins/list', {}, { signal }))
    if (!Array.isArray(result.plugins))
      throw new CodexHostError('protocol', 'CodexHost 未返回运行环境列表')
  } catch (error) {
    // A method-not-found reply from an older Host also confirms the round trip.
    if (!(error instanceof CodexHostError && error.detail.rpcCode === -32601)) throw error
  }
}

function rpcErrorOf(raw: string): { message?: string; rpcCode?: number } {
  try {
    const error = record(record(JSON.parse(raw))['error'])
    return {
      message: text(error.message)?.slice(0, 300),
      rpcCode: typeof error.code === 'number' ? error.code : undefined,
    }
  } catch {
    return {}
  }
}

function cancelled(): CodexHostError {
  return new CodexHostError('cancelled', '已取消')
}

async function boundedBody(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const part = await reader.read()
    if (part.done) return Buffer.concat(chunks, size).toString('utf8')
    size += part.value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw new CodexHostTooLargeError()
    }
    chunks.push(part.value)
  }
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    return await boundedBody(response, MAX_ERROR_BODY_CHARS)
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

export function networkCodeOf(error: unknown): string | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 3 && current && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(code)) return code
    current = current instanceof Error ? current.cause : (current as { cause?: unknown }).cause
  }
  return undefined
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

function relayError(error: RelayFailure) {
  if (error.reason === 'auth') return new CodexHostError('auth', 'Relay v2 登录链接已失效')
  if (error.reason === 'busy') return new CodexHostError('rate-limited', 'Relay v2 连接数已满')
  if (error.reason === 'protocol')
    return new CodexHostError('protocol', 'Relay v2 主机身份或协议校验失败')
  return new CodexHostError(
    'unreachable',
    error.reason === 'offline'
      ? 'Relay v2 主机离线'
      : error.reason === 'backpressure'
        ? 'Relay v2 数据流积压中断'
        : 'Relay v2 连接中断',
  )
}
