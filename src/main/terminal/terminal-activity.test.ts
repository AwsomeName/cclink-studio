import { describe, expect, it, vi } from 'vitest'
import { inspectTerminalActivities, parseProcessRows, shellActivity } from './terminal-activity'
import type { TerminalSessionState } from './terminal-session-state'

const shell = '  100     1   100   100 /bin/zsh -l -i'

function session(patch: Partial<TerminalSessionState> = {}): TerminalSessionState {
  return {
    sessionId: 's1',
    runtime: {
      location: 'local',
      transport: 'local',
      backend: 'local-shell',
      workspaceRef: { kind: 'local', path: '/w' },
    },
    status: 'running',
    processId: 100,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}

describe('terminal activity', () => {
  it('treats a shell at its prompt as idle, including prompt helpers', () => {
    const rows = parseProcessRows(
      [
        shell,
        '  101   100   101   100 /opt/p10k/gitstatusd-darwin-arm64 -s -1',
        '  102   100   102   100 -zsh',
      ].join('\n'),
    )
    expect(shellActivity(rows, 100)).toEqual({ state: 'idle' })
  })

  it('names the foreground command', () => {
    const rows = parseProcessRows(
      ['  100     1   100   120 /bin/zsh -l -i', '  120   100   120   120 pnpm dev'].join('\n'),
    )
    expect(shellActivity(rows, 100)).toEqual({ state: 'busy', command: 'pnpm dev' })
  })

  it('counts background jobs, including scripts run by a shell', () => {
    const rows = parseProcessRows([shell, '  130   100   130   100 zsh build.sh'].join('\n'))
    expect(shellActivity(rows, 100)).toEqual({ state: 'busy', command: 'zsh build.sh' })
  })

  it('never reports idle when the process list or a remote shell cannot be read', async () => {
    const failing = vi.fn().mockRejectedValue(new Error('ps'))
    expect((await inspectTerminalActivities([session()], failing)).get('s1')).toEqual({
      state: 'unknown',
    })
    const remote = session({
      runtime: { ...session().runtime, location: 'remote', transport: 'cclink' },
    })
    expect((await inspectTerminalActivities([remote], async () => [])).get('s1')).toEqual({
      state: 'unknown',
    })
  })

  it('reports a command waiting for confirmation and skips finished sessions', async () => {
    const result = await inspectTerminalActivities(
      [
        session({ status: 'blocked', lastCommand: 'rm x' }),
        session({ sessionId: 's2', status: 'exited' }),
      ],
      async () => [],
    )
    expect(result.get('s1')).toEqual({ state: 'awaiting-confirmation', command: 'rm x' })
    expect(result.has('s2')).toBe(false)
  })
})
