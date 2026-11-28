import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackendConfig } from '../agent-core/backends/types'
import { probeCodexRuntime } from './codex-runtime-diagnostics'
import { CODEX_PROBE_TIMEOUT_MS, selectAutomaticTaskAgent } from './automatic-agent-selection'

vi.mock('./codex-runtime-diagnostics', () => ({ probeCodexRuntime: vi.fn() }))
const probe = vi.mocked(probeCodexRuntime)
const claudeConfig: BackendConfig = {
  type: 'local-claude-code',
  claudeCode: {
    apiKey: 'private-key',
    claudeCodePath: process.execPath,
  },
}
const unavailable = {
  state: 'not-logged-in',
  code: 'CODEX_AUTH_REQUIRED',
  message: 'Codex 未登录',
} as const
beforeEach(() => probe.mockResolvedValue(unavailable as never))
afterEach(() => vi.clearAllMocks())

describe('automatic task Agent selection', () => {
  it('prefers Codex and probes the target workspace without sending a model turn', async () => {
    probe.mockResolvedValue({ state: 'ready', code: 'CODEX_READY' } as never)
    const result = await selectAutomaticTaskAgent({
      workspacePath: '/workspace/task',
      claudeConfig,
      signal: new AbortController().signal,
    })
    expect(result.binding).toEqual({ kind: 'codex' })
    expect(probe).toHaveBeenCalledWith(expect.any(AbortSignal), '/workspace/task')
  })
  it('follows a Claude-first order without probing Codex, and falls back to Codex', async () => {
    probe.mockClear()
    probe.mockResolvedValue({ state: 'ready', code: 'CODEX_READY' } as never)
    const signal = new AbortController().signal
    expect(
      await selectAutomaticTaskAgent({ claudeConfig, signal, order: ['claude-code', 'codex'] }),
    ).toEqual({ binding: { kind: 'claude-code' }, reason: 'CLAUDE_READY' })
    expect(probe).not.toHaveBeenCalled()
    const noKey = { ...claudeConfig, claudeCode: { ...claudeConfig.claudeCode, apiKey: '' } }
    expect(
      await selectAutomaticTaskAgent({
        claudeConfig: noKey as BackendConfig,
        signal,
        order: ['claude-code', 'codex'],
      }),
    ).toEqual({ binding: { kind: 'codex' }, reason: 'CLAUDE_UNAVAILABLE' })
  })
  it('selects configured Claude when Codex is unavailable', async () => {
    expect(
      await selectAutomaticTaskAgent({ claudeConfig, signal: new AbortController().signal }),
    ).toEqual({
      binding: { kind: 'claude-code' },
      reason: 'CODEX_UNAVAILABLE:CODEX_AUTH_REQUIRED',
    })
  })
  it.each([
    { ...claudeConfig, claudeCode: { ...claudeConfig.claudeCode, apiKey: '' } },
    {
      ...claudeConfig,
      claudeCode: { ...claudeConfig.claudeCode, runtimeError: 'private-runtime-error' },
    },
    {
      ...claudeConfig,
      claudeCode: { ...claudeConfig.claudeCode, claudeCodePath: '/missing/studio/claude' },
    },
    { type: 'cclink-agent', cclinkAgent: { baseUrl: 'private-endpoint', token: 'private-token' } },
  ] as BackendConfig[])(
    'rejects unavailable/unsupported fallback without exposing credentials',
    async (config) => {
      const error = await selectAutomaticTaskAgent({
        claudeConfig: config,
        signal: new AbortController().signal,
      }).catch((error: Error) => error)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toContain('Codex 未登录')
      expect((error as Error).message).toContain('Claude Code')
      expect((error as Error).message).not.toMatch(/private-/)
    },
  )
  it('names a probe budget timeout instead of the generic Codex failure', async () => {
    const budget = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(budget.signal)
    try {
      // The budget expiring closes the probe, which reports only a generic failure.
      probe.mockImplementationOnce(async () => {
        budget.abort()
        return {
          state: 'start-failed',
          code: 'CODEX_OPERATION_FAILED',
          message: 'Codex 操作失败',
        } as never
      })
      const noKey = { ...claudeConfig, claudeCode: { ...claudeConfig.claudeCode, apiKey: '' } }
      const error = (await selectAutomaticTaskAgent({
        claudeConfig: noKey as BackendConfig,
        signal: new AbortController().signal,
      }).catch((error: Error) => error)) as Error
      expect(timeout).toHaveBeenCalledWith(CODEX_PROBE_TIMEOUT_MS)
      expect(CODEX_PROBE_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000)
      expect(error.message).toContain('启动检测超时')
      expect(error.message).not.toContain('Codex 操作失败')
    } finally {
      timeout.mockRestore()
    }
  })
  it('does not choose a fallback after cancellation', async () => {
    const controller = new AbortController()
    probe.mockImplementationOnce(async () => {
      controller.abort(new Error('cancelled'))
      return unavailable as never
    })
    await expect(
      selectAutomaticTaskAgent({ claudeConfig, signal: controller.signal }),
    ).rejects.toThrow('cancelled')
  })
})
