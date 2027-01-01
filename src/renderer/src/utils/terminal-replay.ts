import { sameTerminalRuntime, type TerminalTabRef } from '@shared/terminal'
import type {
  TerminalPtyStartResult,
  TerminalHistory,
  TerminalSessionSnapshot,
} from '@shared/ipc/terminal'
export interface TerminalReplayDisposable {
  dispose(): void
}

export interface TerminalReplayPort {
  write(data: string, callback?: () => void): void
  onData(listener: (data: string) => void): TerminalReplayDisposable
}

/**
 * Replaces the screen with a live snapshot. The reset travels in-band (RIS), because
 * xterm.reset() would run before output that is still queued and leave it duplicated.
 * While replaying() is true, onData may carry replies to old device queries: drop them.
 */
export function createTerminalSnapshotReplay(terminal: Pick<TerminalReplayPort, 'write'>) {
  let pending = 0
  return {
    replaying: (): boolean => pending > 0,
    replace: (data: string): void => {
      pending += 1
      terminal.write(`\x1bc${data}`, () => {
        pending -= 1
      })
    },
  }
}

/**
 * Historical terminal output can contain device queries. Parse it before wiring
 * onData so xterm's generated replies are not sent back to the live PTY.
 */
export function subscribeTerminalInputAfterReplay(
  terminal: TerminalReplayPort,
  replay: string,
  forwardInput: (data: string) => void,
): TerminalReplayDisposable {
  let disposed = false
  let inputSubscription: TerminalReplayDisposable | null = null

  const subscribe = (): void => {
    if (disposed) return
    inputSubscription = terminal.onData(forwardInput)
  }

  if (replay) {
    terminal.write(replay, subscribe)
  } else {
    subscribe()
  }

  return {
    dispose: () => {
      disposed = true
      inputSubscription?.dispose()
      inputSubscription = null
    },
  }
}

interface HistoryScreen {
  write(data: string, done: () => void): void
  buffer: { active: { type: 'normal' | 'alternate'; cursorX: number } }
}

function historyDivider(endedAt?: number) {
  const date = endedAt ? new Date(endedAt) : null
  const two = (value: number) => String(value).padStart(2, '0')
  const time = date
    ? ` · ${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())} 结束`
    : ''
  return '\x1b[2m── 以上为历史' + time + ' ──\x1b[0m'
}

function launchLocation(cwd?: string, missing = false) {
  const path = (cwd ?? '默认目录').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
  const location = missing ? `原目录已不存在，已回到 ${path}` : `新会话从 ${path} 开始`
  return `\x1b[2m ${location}\x1b[0m\r\n`
}

export function loadTerminalHistory(sessionId: string) {
  return withTerminalTimeout(window.cclinkStudio.terminal.readHistory({ sessionId }))
}

// A persisted running tab can mount before the optional bulk reconciliation finishes.
export async function readMountedTerminal(terminal: TerminalTabRef) {
  const sessionId = terminal.sessionId!
  const record = await withTerminalTimeout(window.cclinkStudio.terminal.readSession({ sessionId }))
  if (
    !record ||
    record.sessionId !== sessionId ||
    !sameTerminalRuntime(record.runtime, terminal.runtime)
  )
    throw Error('原终端已淘汰或运行环境已变化')
  return record
}

async function withTerminalTimeout<T>(operation: Promise<T>) {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(Error('历史加载失败')), 2000)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

export function recordHistory(
  record: TerminalSessionSnapshot,
  history?: TerminalHistory | null,
): TerminalHistory {
  const current = history?.segments.at(-1)
  if (history && current?.sessionId === record.sessionId && current.output) return history

  const output =
    record.outputBuffer
      ?.filter((line) => ['stdout', 'stderr', 'error'].includes(line.kind))
      .map((line) => line.text)
      .join('') ?? ''
  if (history && current?.sessionId === record.sessionId)
    return { ...history, segments: [...history.segments.slice(0, -1), { ...current, output }] }
  return {
    lastCwd: record.lastCwd,
    commandHistory: record.commandHistory,
    segments: [
      { sessionId: record.sessionId, status: record.status, endedAt: record.exitedAt, output },
    ],
    truncated: false,
  }
}

// No input listener may be installed until xterm has parsed the final divider.
export async function replayTerminalHistory(
  screen: HistoryScreen,
  history: TerminalHistory,
  options: {
    cwd?: string
    readOnly?: boolean
    cancelled: () => boolean
    launch?: () => Promise<TerminalPtyStartResult>
  },
) {
  const write = (data: string) => new Promise<void>((done) => screen.write(data, done))
  if (history.truncated) await write('\x1b[2m[仅显示部分历史]\x1b[0m\r\n')
  for (const [index, segment] of history.segments.entries()) {
    if (options.cancelled()) return
    if (segment.output) await write(segment.output)
    if (options.cancelled()) return
    // DECRST 1049 on a normal screen restores a stale cursor and overwrites the first line.
    const reset =
      (screen.buffer.active.type === 'alternate' ? '\x1b[?1049l' : '') +
      '\x1b[!p\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2026l\x1b[?7h\x1b[0m'
    await write(reset)
    if (options.cancelled()) return
    const last = index === history.segments.length - 1
    if (options.readOnly && last) continue
    // Wait for xterm to consume the boundary before launching. Append the actual
    // directory on that same line only after the main process confirms it.
    await write((screen.buffer.active.cursorX ? '\r\n' : '') + historyDivider(segment.endedAt))
    if (options.cancelled()) return
    if (!last) {
      await write('\r\n')
      continue
    }
    let cwd = options.cwd
    let missing = false
    if (history.lastCwd) {
      // Drain historical queries first. Live output stays queued until the launch receipt and divider.
      const result = await options.launch?.()
      if (options.cancelled()) return
      if (result && !result.success) {
        await write('\r\n')
        return
      }
      cwd = result
        ? (result.launchCwd ?? options.cwd)
        : history.lastCwdExists
          ? history.lastCwd
          : options.cwd
      missing = (result?.cwdMissing ?? history.lastCwdExists === false) && cwd !== history.lastCwd
    }
    await write(launchLocation(cwd, missing))
  }
}
