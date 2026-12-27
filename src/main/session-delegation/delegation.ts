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
      | 'busy',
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
  changedFiles: string[]
  pendingInteractions: DelegatedInteractionSummary[]
  error?: string
  actionHint?: string
}

export interface TrackedDelegation {
  sessionId: string
  machineId: string
  machineName: string
  workspacePath: string
  harness: string
  /** Submitted here but not yet seen in a snapshot: an older finished turn is not its result. */
  pendingTurnId?: string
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
export async function followSubmitted(
  meta: TrackedDelegation,
  input: WaitOptions,
  read: () => Promise<DelegatedSessionSnapshot>,
  wait: () => Promise<DelegatedSessionSnapshot[]>,
  local = false,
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

export async function waitForSessions(
  metas: TrackedDelegation[],
  input: WaitOptions,
  port: {
    read: (meta: TrackedDelegation) => Promise<DelegatedSessionSnapshot>
    subscribe: (notify: () => void) => () => void
    errorCode?: (error: unknown) => string | undefined
    now?: () => number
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

  const refreshOne = async (meta: TrackedDelegation): Promise<void> => {
    try {
      const snap = await port.read(meta)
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
      if (port.submitted || (port.local && metas.length === 1)) throw error
      // One unreadable local session must not discard results already read from the others.
      latest.set(
        meta.sessionId,
        emptySnapshot(meta, { status: port.local ? 'unknown' : 'failed', error: message }),
      )
      settledIds.add(meta.sessionId)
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
