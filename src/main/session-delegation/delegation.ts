export const SESSION_WORKTREE_NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/i
export const MAX_DELEGATE_TASK_LENGTH = 20_000
export const MAX_DELEGATE_WAIT_MS = 600_000
export const DEFAULT_DELEGATE_WAIT_MS = 300_000
export const MAX_DELEGATE_PARALLEL_SESSIONS = 12
const MAX_REPLY_CHARS = 24_000
const POLL_FALLBACK_MS = 3_000
/** A streaming turn emits many events; never turn each one into a remote read. */
const MIN_REFRESH_GAP_MS = 400
// Only fixed rejection codes are suitable for diagnostics. Backend errors can contain content.
export class DelegationRefusal extends Error {
  constructor(
    readonly reason:
      | 'special-session'
      | 'cycle'
      | 'depth'
      | 'source'
      | 'workspace'
      | 'unavailable'
      | 'stale'
      | 'busy'
      | 'overlap'
      | 'capacity'
      | 'budget'
      | 'burst'
      | 'fanout'
      | 'circuit'
      | 'worktree',
    message: string,
  ) {
    super(message)
  }
}
export type DelegatedSessionStatus =
  | 'running'
  | 'completed'
  | 'waiting_approval'
  | 'waiting_question'
  | 'interrupted'
  | 'failed'
  | 'offline'
  | 'unknown'

export interface DelegatedInteractionSummary {
  requestId: string | number
  title: string
  description: string
  questions?: Array<{ id: string; prompt: string; choices: string[] }>
  actions: Array<{ id: string; label: string }>
}

export interface DelegatedCommandStepSummary {
  command: string
  status: string
  exitCode?: number
  outputSnippet?: string
}

export interface DelegatedSessionSnapshot {
  sessionId: string
  machineId: string
  machineName: string
  workspacePath: string
  harness: string
  status: DelegatedSessionStatus
  link: string
  activeTurnId?: string
  turnCount: number
  reply: string
  replyTruncated?: boolean
  recentCommands: DelegatedCommandStepSummary[]
  worktree?: { path: string; branch: string; base: string }
  totalChangedFiles?: number
  warning?: string
  changedFiles: string[]
  pendingInteractions: DelegatedInteractionSummary[]
  error?: string
  actionHint?: string
  watchError?: DelegationRefusal['reason'] | 'execution-failed'
}

export interface TrackedDelegation {
  sessionId: string
  machineId: string
  machineName: string
  workspacePath: string
  harness: string
}

export function clipText(value: string, max: number): { text: string; truncated: boolean } {
  if (value.length <= max) return { text: value, truncated: false }
  return { text: `${value.slice(0, max)}\n…(已截断，共 ${value.length} 字符)`, truncated: true }
}

export function emptySnapshot(
  meta: TrackedDelegation,
  facts: Partial<DelegatedSessionSnapshot> = {},
): DelegatedSessionSnapshot {
  return {
    sessionId: meta.sessionId,
    machineId: meta.machineId,
    machineName: meta.machineName,
    workspacePath: meta.workspacePath,
    harness: meta.harness,
    status: 'unknown',
    link: 'offline',
    turnCount: 0,
    reply: '',
    recentCommands: [],
    changedFiles: [],
    pendingInteractions: [],
    ...facts,
  }
}

export function isDelegationTerminal(status: DelegatedSessionStatus): boolean {
  return status === 'completed' || status === 'interrupted' || status === 'failed'
}

// A tool may return control to the caller while the delegated turn is still waiting.
export function isTerminalOrActionable(status: DelegatedSessionStatus): boolean {
  return (
    isDelegationTerminal(status) || status === 'waiting_approval' || status === 'waiting_question'
  )
}

export function turnStatus(state: string, link: string): DelegatedSessionStatus {
  switch (state) {
    case 'running':
    case 'running-elsewhere':
    case 'stopping':
      return 'running'
    case 'waiting-question':
      return 'waiting_question'
    case 'waiting-approval':
      return 'waiting_approval'
    case 'completed':
      return 'completed'
    case 'interrupted':
      return 'interrupted'
    case 'failed':
      return 'failed'
    default:
      return link === 'offline' || link === 'reconnecting' ? 'offline' : 'unknown'
  }
}

export function formatSnapshot(meta: TrackedDelegation, facts: Partial<DelegatedSessionSnapshot>) {
  const clipped = clipText(facts.reply ?? '', MAX_REPLY_CHARS)
  return emptySnapshot(meta, {
    ...facts,
    reply: clipped.text,
    ...(clipped.truncated ? { replyTruncated: true } : {}),
  })
}

export interface WaitOptions {
  timeoutMs?: number
  signal?: AbortSignal
  wait?: boolean
}
export function watchFailure(error: unknown): NonNullable<DelegatedSessionSnapshot['watchError']> {
  return error instanceof DelegationRefusal ? error.reason : 'execution-failed'
}
export async function followSubmitted(
  meta: TrackedDelegation & Pick<DelegatedSessionSnapshot, 'watchError'>,
  input: WaitOptions,
  read: () => Promise<DelegatedSessionSnapshot>,
  wait: () => Promise<DelegatedSessionSnapshot[]>,
  local = false,
  watchError = meta.watchError,
): Promise<DelegatedSessionSnapshot> {
  const result = await submittedSnapshot(
    meta,
    watchError ? { ...input, wait: false } : input,
    read,
    wait,
    local,
  )
  // The first authoritative read can still invalidate the receipt.
  watchError ??= meta.watchError
  if (!watchError) return result
  const tool = local ? 'studio_delegate_read' : 'codexhost_delegate_read'
  return {
    ...result,
    watchError,
    actionHint: [
      watchError === 'capacity' ? '委派记录已满，请先处理未完成的续接。' : '盯防登记失败。',
      (result.status === 'running' ? '任务已在运行' : '任务已提交') +
        '，不要重新发起；请用 ' +
        tool +
        ' 查看进度。',
      result.actionHint,
    ]
      .filter(Boolean)
      .join(''),
  }
}
async function submittedSnapshot(
  meta: TrackedDelegation,
  input: WaitOptions,
  read: () => Promise<DelegatedSessionSnapshot>,
  wait: () => Promise<DelegatedSessionSnapshot[]>,
  local: boolean,
) {
  try {
    if (input.wait === false) return await read()
    const [snapshot] = await wait()
    if (snapshot) return snapshot
    throw Error('未收到会话状态')
  } catch (error) {
    return emptySnapshot(meta, {
      status: 'unknown',
      error: error instanceof Error ? error.message : String(error),
      actionHint: local
        ? '任务已提交，请用此 sessionId 调用 studio_delegate_wait 或 studio_delegate_read 核对，不要重新发起。'
        : '任务已提交到远端，但暂时读不到进度。请用此 sessionId 调用 codexhost_delegate_wait 或 codexhost_delegate_read 核对，不要重新发起。',
    })
  }
}

export function sessionIds(values: string[]) {
  const ids = [...new Set(values.map((s) => s.trim()).filter(Boolean))]
  if (!ids.length) throw Error('至少需要提供一个 sessionId')
  if (ids.length > MAX_DELEGATE_PARALLEL_SESSIONS)
    throw Error('单次最多同时等待 ' + MAX_DELEGATE_PARALLEL_SESSIONS + ' 个会话')
  return ids
}

export async function waitForSessions<T extends TrackedDelegation>(
  metas: T[],
  input: WaitOptions,
  port: {
    read: (meta: T, signal?: AbortSignal) => Promise<DelegatedSessionSnapshot>
    takeoverSignal?: (id: string) => AbortSignal | undefined
    subscribe: (notify: () => void) => () => void
    errorCode?: (error: unknown) => string | undefined
    now?: () => number
    settle?: (id: string) => void
    submitted?: boolean
    local?: boolean
  },
): Promise<DelegatedSessionSnapshot[]> {
  const now = port.now ?? Date.now
  const timeoutMs = Math.min(
    Math.max(1_000, input.timeoutMs ?? DEFAULT_DELEGATE_WAIT_MS),
    MAX_DELEGATE_WAIT_MS,
  )
  const deadline = now() + timeoutMs

  const latest = new Map<string, DelegatedSessionSnapshot>()
  const settledIds = new Set<string>()

  // A renderer query has its own timeout, which may exceed the remaining
  // local wait. Cancel the read too so a late reply cannot consume a wake.
  const readLocal = async (meta: T) => {
    const takeover = port.takeoverSignal?.(meta.sessionId)
    const timeout = new AbortController()
    const signal = AbortSignal.any([
      timeout.signal,
      ...(input.signal ? [input.signal] : []),
      ...(takeover ? [takeover] : []),
    ])
    const remaining = deadline - now()
    if (signal.aborted || remaining <= 0) return
    const timer = setTimeout(() => timeout.abort(), remaining)
    let stop!: () => void
    const stopped = new Promise<undefined>((resolve) => {
      stop = () => resolve(undefined)
      signal.addEventListener('abort', stop, { once: true })
    })
    try {
      return await Promise.race([port.read(meta, signal), stopped])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }

  const refreshOne = async (meta: T): Promise<void> => {
    try {
      const snap = port.local ? await readLocal(meta) : await port.read(meta)
      if (port.takeoverSignal?.(meta.sessionId)?.aborted) {
        latest.set(
          meta.sessionId,
          emptySnapshot(meta, { link: 'local', actionHint: '用户已接管，已停止等待。' }),
        )
        settledIds.add(meta.sessionId)
        return
      }
      if (!snap) return
      latest.set(meta.sessionId, snap)
      if (isTerminalOrActionable(snap.status)) settledIds.add(meta.sessionId)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = port.errorCode?.(error)
      // A superseded read says nothing about the connection. The next round reads again.
      if (code === 'STALE') return
      if (code === 'OFFLINE') {
        // Transient drop during reconnect: keep waiting, but never report it as still running.
        latest.set(meta.sessionId, {
          ...(latest.get(meta.sessionId) ?? emptySnapshot(meta)),
          status: 'offline',
          link: 'reconnecting',
          error: message,
          actionHint: '远程连接暂时中断，正在等待自动重连。',
        })
        return
      }
      if (
        port.submitted ||
        (port.local &&
          (metas.length === 1 || (error instanceof DelegationRefusal && error.reason === 'cycle')))
      )
        throw error
      // A read failure does not prove that a remote or local turn failed.
      latest.set(meta.sessionId, emptySnapshot(meta, { status: 'unknown', error: message }))
      settledIds.add(meta.sessionId)
    } finally {
      if (settledIds.has(meta.sessionId)) port.settle?.(meta.sessionId)
    }
  }

  // Initial authoritative read for all sessions in parallel.
  await Promise.all(metas.map(refreshOne))

  while (settledIds.size < metas.length && !input.signal?.aborted) {
    const remaining = deadline - now()
    if (remaining <= 0) break

    await waitForEventOrTick(port.subscribe, Math.min(remaining, POLL_FALLBACK_MS), input.signal)
    if (input.signal?.aborted) break

    await Promise.all(metas.filter((meta) => !settledIds.has(meta.sessionId)).map(refreshOne))
  }

  const timedOut = settledIds.size < metas.length && !input.signal?.aborted
  return metas.map((meta) => {
    const snap = latest.get(meta.sessionId)
    if (!snap && port.local)
      return emptySnapshot(meta, {
        link: 'local',
        actionHint: input.signal?.aborted ? '等待已取消。' : '等待超时，未能读取会话状态。',
      })
    if (!snap) return emptySnapshot(meta, { actionHint: '未能读取远程会话状态，请稍后重试。' })
    if (timedOut && snap.status === 'offline') {
      return {
        ...snap,
        actionHint:
          '等待已超时，远程主机仍未重连，远端任务状态未知。请稍后用此 sessionId 核对，不要重新发起。',
      }
    }
    if (timedOut && snap.status === 'running') {
      return {
        ...snap,
        actionHint: port.local
          ? '等待超时，可继续 studio_delegate_wait 或用 studio_delegate_interrupt 中断。'
          : '本次等待已超时，但远端任务仍在运行。可继续调用 codexhost_delegate_wait 等待完成，或调用 codexhost_delegate_interrupt 中断任务。',
      }
    }
    if (input.signal?.aborted && snap.status === 'running') {
      return {
        ...snap,
        actionHint: port.local
          ? '等待已取消，子会话仍在运行。'
          : '本地等待已取消，远端任务仍在运行。如需中止远端执行，请调用 codexhost_delegate_interrupt。',
      }
    }
    return snap
  })
}

function waitForEventOrTick(
  subscribe: (notify: () => void) => () => void,
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      off()
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    if (signal?.aborted) {
      resolve()
      return
    }
    signal?.addEventListener('abort', finish, { once: true })
    const started = Date.now()
    let timer = setTimeout(finish, delayMs)
    const off = subscribe(() => {
      if (done) return
      clearTimeout(timer)
      const gap = Math.min(delayMs, MIN_REFRESH_GAP_MS) - (Date.now() - started)
      timer = setTimeout(finish, Math.max(0, gap))
    })
  })
}
