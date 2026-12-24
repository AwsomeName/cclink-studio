import { CodexHostClient } from '../codexhost/codexhost-client'
import { parseCodexHostOrigin } from '../codexhost/codexhost-origin'
import type { TerminalExecutionErrorInfo } from '../../shared/terminal'

export type TerminalMethod = Parameters<CodexHostClient['terminalRequest']>[0]
export interface CodexHostTerminalConnection {
  nodeId: string
  checkPeer?: (signal: AbortSignal) => Promise<void>
  fetchImpl?: typeof fetch
  origin: string
  token: string
  /** 同步确认连接仍有效，失效时抛错。 */
  check: () => void
}

export interface CodexHostTerminalInfo {
  id: string
  cwd: string
  state: string
  exitCode?: number
  signal?: string
}

/** 文案只含固定说明和错误码，不带 Host 原文、地址、草稿 ID 或令牌。 */
export class CodexHostTerminalError extends Error {
  readonly executionError: TerminalExecutionErrorInfo

  constructor(
    code: string,
    message: string,
    retryable = false,
    /** 仅当 Host 明确作答并拒绝时存在；网络失败没有此值。 */
    readonly hostCode?: string,
  ) {
    super(message)
    this.name = 'CodexHostTerminalError'
    this.executionError = { layer: 'execution-backend', code, message, retryable }
  }
}

export function hostRefusal(operation: string, code: unknown): CodexHostTerminalError {
  const hostCode = typeof code === 'string' && /^[\w./-]{1,80}$/u.test(code) ? code : 'unknown'
  if (hostCode === 'host/no-harness')
    return new CodexHostTerminalError(
      'TERMINAL_UNAVAILABLE',
      '远端没有可用的会话环境，请在 CodexHost 检查模型配置后重试',
      true,
      hostCode,
    )
  return new CodexHostTerminalError(
    'TERMINAL_REMOTE_ERROR',
    `CodexHost 拒绝了 ${operation}（${hostCode}）`,
    true,
    hostCode,
  )
}

export function protocolError(): CodexHostTerminalError {
  return new CodexHostTerminalError(
    'TERMINAL_PROTOCOL_ERROR',
    'CodexHost 返回了无法识别的数据',
    true,
  )
}

export function cancelledError(): CodexHostTerminalError {
  return new CodexHostTerminalError('TERMINAL_CANCELLED', '连接已变更或操作已取消', true)
}

export function mismatchError(): CodexHostTerminalError {
  return new CodexHostTerminalError('WORKSPACE_MISMATCH', 'CodexHost 终端与原工作空间不匹配')
}

/** 只接受纯 http(s) origin，防止令牌被发往意外位置。 */
export function normalizeConnection(
  connection: CodexHostTerminalConnection,
): CodexHostTerminalConnection {
  let parsed
  try {
    parsed = parseCodexHostOrigin(connection.origin)
  } catch {
    throw new CodexHostTerminalError('TERMINAL_INVALID_CONNECTION', 'CodexHost 直连地址无效')
  }
  const { origin, kind } = parsed
  if (kind === 'relay-v2' || !connection.token || !connection.nodeId)
    throw new CodexHostTerminalError('TERMINAL_INVALID_CONNECTION', 'CodexHost 直连地址或凭据无效')
  return { ...connection, origin }
}

export async function hostRequest(
  connection: CodexHostTerminalConnection,
  method: TerminalMethod,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  if (signal.aborted) throw cancelledError()
  connection.check()
  let result: Record<string, unknown>
  try {
    result = await new CodexHostClient(connection).terminalRequest(method, args, signal)
  } catch {
    if (signal.aborted) throw cancelledError()
    throw new CodexHostTerminalError('TERMINAL_OFFLINE', `CodexHost 未响应 ${method}`, true)
  }
  if (typeof result.ok !== 'boolean') throw protocolError()
  if (result.ok !== true) throw hostRefusal(method, asRecord(result.error)?.code)
  return result.value
}

export function parseTerminalInfo(value: unknown): CodexHostTerminalInfo {
  const info = asRecord(value)
  if (
    !info ||
    typeof info.id !== 'string' ||
    typeof info.cwd !== 'string' ||
    (info.state !== 'running' && info.state !== 'exited')
  )
    throw protocolError()
  return {
    id: info.id,
    cwd: info.cwd,
    state: info.state,
    ...(typeof info.exitCode === 'number' ? { exitCode: info.exitCode } : {}),
    ...(typeof info.signal === 'string' ? { signal: info.signal } : {}),
  }
}

/** 无法确认列表内容时抛错，不能把解析失败当作终端已消失。 */
export function terminalListContains(value: unknown, id: string): boolean {
  const list = Array.isArray(value) ? value : asRecord(value)?.terminals
  if (!Array.isArray(list)) throw protocolError()
  return list.map((item: unknown) => parseTerminalInfo(item).id).includes(id)
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw protocolError()
  }
}

/** Only a still-blank draft that this binding created may be discarded. Never remove a Thread. */
export async function discardEmptyDraft(
  connection: CodexHostTerminalConnection,
  sessionId: string,
  cwd: string,
  signal: AbortSignal,
) {
  if (!sessionId.startsWith('draft-')) return
  const limit = AbortSignal.any([signal, AbortSignal.timeout(4000)])
  const list = await hostRequest(connection, 'terminal/list', { sessionId }, limit)
  if (!Array.isArray(list) || list.length) return
  const page = asRecord(
    await hostRequest(connection, 'session/list', { request: { sessionId, limit: 1 } }, limit),
  )
  if (!Array.isArray(page?.items) || page.items.length !== 1) return
  const item = asRecord(page.items[0])
  if (
    item?.sessionId === sessionId &&
    item.cwd === cwd &&
    item.blank === true &&
    item.running === false
  )
    await hostRequest(connection, 'session/delete', { sessionId }, limit)
}
