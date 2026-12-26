import { describe, expect, it, vi } from 'vitest'
import { withClaudeControlQuery } from './claude-control-query'
import type { ClaudeActiveQuery, ClaudeTransport } from './claude-transport-types'

function createFakeProbe(): ClaudeActiveQuery & { close: ReturnType<typeof vi.fn> } {
  return {
    pid: 12345,
    pushUserMessage: vi.fn(),
    closeInput: vi.fn(),
    getContextUsage: vi.fn(async () => null),
    supportedCommands: vi.fn(async () => []),
    supportedModels: vi.fn(async () => []),
    initializationResult: vi.fn(async () => ({})),
    getUsage: vi.fn(async () => ({ supported: false as const, reason: 'unused' })),
    close: vi.fn(),
    forceKill: vi.fn(),
    [Symbol.asyncIterator]: () => ({
      next: async () => ({ value: undefined, done: true }),
    }),
  }
}

describe('withClaudeControlQuery', () => {
  it('closes a late-resolving probe when aborted while startQuery is still in flight', async () => {
    let resolveStart!: (probe: ClaudeActiveQuery) => void
    const probe = createFakeProbe()
    const transport: ClaudeTransport = {
      startQuery: vi.fn(
        () =>
          new Promise<ClaudeActiveQuery>((resolve) => {
            resolveStart = resolve
          }),
      ),
      forkSession: vi.fn(),
    }

    const controller = new AbortController()
    const pending = withClaudeControlQuery(
      {
        lane: 'own-login',
        executablePath: '/usr/local/bin/claude',
        env: {},
      },
      controller.signal,
      async () => 'never',
      transport,
    )

    controller.abort(new Error('cancelled while starting'))
    await expect(pending).rejects.toThrow('cancelled while starting')
    expect(probe.close).not.toHaveBeenCalled()

    resolveStart(probe)
    await Promise.resolve()
    expect(probe.close).toHaveBeenCalledTimes(1)
  })
})
