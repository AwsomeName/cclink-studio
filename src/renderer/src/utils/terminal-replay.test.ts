import {
  recordHistory,
  readMountedTerminal,
  replayTerminalHistory,
  loadTerminalHistory,
} from './terminal-replay'
import { Terminal } from '@xterm/xterm'
import { describe, expect, it, vi } from 'vitest'
import { subscribeTerminalInputAfterReplay, type TerminalReplayDisposable } from './terminal-replay'

class FakeTerminal {
  private replayCallback: (() => void) | undefined
  private listeners = new Set<(data: string) => void>()

  write(_data: string, callback?: () => void): void {
    this.replayCallback = callback
  }

  onData(listener: (data: string) => void): TerminalReplayDisposable {
    this.listeners.add(listener)
    return {
      dispose: () => this.listeners.delete(listener),
    }
  }

  emitData(data: string): void {
    for (const listener of this.listeners) listener(data)
  }

  completeReplay(): void {
    this.replayCallback?.()
  }
}

describe('subscribeTerminalInputAfterReplay', () => {
  it('does not forward device replies generated while historical output is replayed', () => {
    const terminal = new FakeTerminal()
    const forwardInput = vi.fn()

    const subscription = subscribeTerminalInputAfterReplay(
      terminal,
      '\u001b]10;?\u0007',
      forwardInput,
    )
    terminal.emitData('\u001b]10;rgb:d4d4/d4d4/d4d4\u001b\\')
    expect(forwardInput).not.toHaveBeenCalled()

    terminal.completeReplay()
    terminal.emitData('pwd\r')
    expect(forwardInput).toHaveBeenCalledWith('pwd\r')

    subscription.dispose()
    terminal.emitData('ignored')
    expect(forwardInput).toHaveBeenCalledTimes(1)
  })

  it('subscribes immediately when there is no historical output', () => {
    const terminal = new FakeTerminal()
    const forwardInput = vi.fn()

    subscribeTerminalInputAfterReplay(terminal, '', forwardInput)
    terminal.emitData('ls\r')

    expect(forwardInput).toHaveBeenCalledWith('ls\r')
  })

  it('does not subscribe when the view unmounts before replay completes', () => {
    const terminal = new FakeTerminal()
    const forwardInput = vi.fn()

    const subscription = subscribeTerminalInputAfterReplay(terminal, 'history', forwardInput)
    subscription.dispose()
    terminal.completeReplay()
    terminal.emitData('ignored')

    expect(forwardInput).not.toHaveBeenCalled()
  })
})

it.each(['', '\x1b[?1049hVIM\x1b[?1003h'])(
  'preserves the first line and safely exits alternate screen %j',
  async (suffix) => {
    const screen = new Terminal({ cols: 120, rows: 12 })
    const send = vi.fn()
    try {
      await replayTerminalHistory(
        screen,
        {
          segments: [
            { sessionId: 'a', output: 'first\r\nlast' + suffix + '\x1b[6n', status: 'exited' },
          ],
          truncated: false,
        },
        { cwd: '/pro\x1b\r\nject', cancelled: () => false },
      )
      const subscribed = subscribeTerminalInputAfterReplay(screen, '\x1b[6n', send)
      await new Promise<void>((done) => screen.write('new', done))
      expect(send).not.toHaveBeenCalled()
      expect(screen.buffer.active.type).toBe('normal')
      expect(screen.modes.mouseTrackingMode).toBe('none')
      const line = (n: number) => screen.buffer.active.getLine(n)?.translateToString(true)
      expect(line(0)).toBe('first')
      expect(line(1)).toBe('last')
      expect(line(2)).toContain('新会话从 /project 开始')
      expect(line(3)).toBe('new')
      screen.input('ok')
      expect(send).toHaveBeenCalledWith('ok')
      subscribed.dispose()
    } finally {
      screen.dispose()
    }
  },
)

it('times out a stalled history read after two seconds', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    cclinkStudio: { terminal: { readHistory: () => new Promise(() => {}) } },
  })
  try {
    const check = expect(loadTerminalHistory('old')).rejects.toThrow('历史加载失败')
    await vi.advanceTimersByTimeAsync(2000)
    await check
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

it.each([
  [true, '/项目/子目录', '新会话从 /项目/子目录 开始'],
  [false, '/项目', '原目录已不存在，已回到 /项目'],
  [true, '/项目', '新会话从 /项目 开始'],
] as const)(
  'shows the actual launch directory (exists=%s, launched=%s)',
  async (exists, cwd, message) => {
    const screen = new Terminal({ cols: 120, rows: 10 })
    try {
      await replayTerminalHistory(
        screen,
        {
          segments: [{ sessionId: 'old', status: 'exited', output: 'previous' }],
          lastCwd: '/项目/子目录',
          lastCwdExists: exists,
          truncated: false,
        },
        {
          cwd: '/项目',
          cancelled: () => false,
          launch: async () => {
            expect(screen.buffer.active.getLine(1)?.translateToString(true)).toContain('以上为历史')
            return { success: true, launchCwd: cwd }
          },
        },
      )
      expect(screen.buffer.active.getLine(1)?.translateToString(true)).toContain(message)
    } finally {
      screen.dispose()
    }
  },
)

it('checks a restored live id before launch and retains a read-only snapshot after output eviction', async () => {
  const { buildTerminalTabDraft } = await import('./terminal-tab')
  const { terminal } = buildTerminalTabDraft({ kind: 'local', path: '/root' })
  terminal.status = 'running'
  const record = {
    sessionId: terminal.sessionId!,
    runtime: terminal.runtime,
    createdAt: 1,
    updatedAt: 2,
    endedByApp: true as const,
    status: 'exited' as const,
    outputBuffer: [{ id: 'a', kind: 'stdout' as const, text: 'saved', timestamp: 1 }],
  }
  const readSession = vi
    .fn()
    .mockResolvedValueOnce(record)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...record, runtime: { ...terminal.runtime, hostId: 'ssh' } })
  vi.stubGlobal('window', { cclinkStudio: { terminal: { readSession } } })
  try {
    expect(await readMountedTerminal(terminal)).toEqual(record)
    await expect(readMountedTerminal(terminal)).rejects.toThrow('已淘汰')
    await expect(readMountedTerminal(terminal)).rejects.toThrow('运行环境')
  } finally {
    vi.unstubAllGlobals()
  }
  const history = {
    segments: [
      { sessionId: 'prior', status: 'exited' as const, output: 'old' },
      { sessionId: record.sessionId, status: record.status, output: '' },
    ],
    truncated: false,
  }
  expect(recordHistory(record, history).segments.map((s) => s.output)).toEqual(['old', 'saved'])
  expect(recordHistory(record, { segments: [], truncated: false }).segments[0].output).toBe('saved')
})
