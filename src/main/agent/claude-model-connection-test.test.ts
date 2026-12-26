import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedClaudeRuntime } from '../../shared/claude-runtime'
import type {
  ClaudeActiveQuery,
  ClaudeQueryStartOptions,
  ClaudeSdkMessage,
  ClaudeTransport,
} from '../agent-core/runtime/claude-transport-types'
import { testClaudeModelConnection } from './claude-model-connection-test'

const claudeConfigDir = await mkdtemp(join(tmpdir(), 'studio-claude-connection-test-'))
afterAll(() => rm(claudeConfigDir, { recursive: true, force: true }))

const runtime: ResolvedClaudeRuntime = {
  source: 'bundled',
  executablePath: '/app/agent-runtime/claude',
  claudeCodeVersion: '2.1.211',
  sdkVersion: '0.3.211',
  fingerprint: 'a'.repeat(64),
  integrity: 'manifest-sha256',
  probedAt: 1,
}

const managedRuntime: ResolvedClaudeRuntime = {
  ...runtime,
  source: 'managed',
  executablePath: '/user-data/runtime-components/claude-runtime/darwin-arm64/2.1.211/claude',
  integrity: 'catalog-sha256',
}

afterEach(() => {
  delete process.env.ANTHROPIC_AUTH_TOKEN
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN
})

describe('testClaudeModelConnection', () => {
  it('runs one isolated tool-free turn with the selected runtime, endpoint, key and model', async () => {
    process.env.ANTHROPIC_AUTH_TOKEN = 'must-not-leak'
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'must-not-leak'
    const sdkQuery = fakeQuery([
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'CCLINK_CONNECTION_OK',
        total_cost_usd: 0.0012,
      },
    ])
    const startQuery = vi.fn(async (_options: ClaudeQueryStartOptions) => sdkQuery)
    const transport: ClaudeTransport = {
      startQuery,
      forkSession: vi.fn(),
    }
    const now = vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(350)

    const result = await testClaudeModelConnection(
      {
        runtime,
        claudeConfigDir,
        apiFormat: 'anthropic',
        apiBaseUrl: 'https://example.com/anthropic',
        apiKey: 'test-key',
        modelName: 'claude-test',
      },
      { transport, now },
    )

    expect(result).toEqual({
      success: true,
      message: '连接成功，API Key 和模型均可用。',
      model: 'claude-test',
      durationMs: 250,
      totalCostUsd: 0.0012,
    })
    const options = startQuery.mock.calls[0]?.[0]
    expect(options).toMatchObject({
      lane: 'studio-api-key',
      executablePath: '/app/agent-runtime/claude',
      tools: [],
      allowedTools: [],
      maxTurns: 1,
      model: 'claude-test',
    })
    expect(options?.env).toMatchObject({
      ANTHROPIC_API_KEY: 'test-key',
      ANTHROPIC_BASE_URL: 'https://example.com/anthropic',
    })
    expect(options?.env?.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(options?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(sdkQuery.pushUserMessage).toHaveBeenCalledOnce()
    expect(sdkQuery.closeInput).toHaveBeenCalledOnce()
    expect(sdkQuery.close).toHaveBeenCalledOnce()
  })

  it('classifies and redacts an authentication failure', async () => {
    const sdkQuery = fakeQuery([
      { type: 'assistant', error: 'authentication_failed' },
      {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        result: 'Invalid API key secret-value',
      },
    ])
    const transport: ClaudeTransport = {
      startQuery: async () => sdkQuery,
      forkSession: vi.fn(),
    }

    const result = await testClaudeModelConnection(
      {
        runtime,
        claudeConfigDir,
        apiFormat: 'anthropic',
        apiBaseUrl: '',
        apiKey: 'secret-value',
        modelName: 'claude-test',
      },
      { transport, now: () => 100 },
    )

    expect(result).toMatchObject({
      success: false,
      code: 'AUTHENTICATION_FAILED',
    })
    expect(result.message).toContain('[REDACTED]')
    expect(result.message).not.toContain('secret-value')
  })

  it('isolates managed runtime auth state from the user Claude subscription', async () => {
    const sdkQuery = fakeQuery([
      { type: 'assistant', error: 'authentication_failed' },
      { type: 'result', is_error: true, result: 'Invalid API key' },
    ])
    const startQuery = vi.fn(async (_options: ClaudeQueryStartOptions) => sdkQuery)
    const transport: ClaudeTransport = {
      startQuery,
      forkSession: vi.fn(),
    }

    await testClaudeModelConnection(
      {
        runtime: managedRuntime,
        claudeConfigDir,
        apiFormat: 'anthropic',
        apiBaseUrl: 'https://api.anthropic.com',
        apiKey: 'invalid-key',
        modelName: 'claude-test',
      },
      { transport, now: () => 100 },
    )

    const options = startQuery.mock.calls[0]?.[0] as ClaudeQueryStartOptions | undefined
    expect(options?.env).toMatchObject({
      CLAUDE_CONFIG_DIR: claudeConfigDir,
      ANTHROPIC_API_KEY: 'invalid-key',
    })
  })

  it('rejects OpenAI-compatible format before launching the runtime', async () => {
    const startQuery = vi.fn()
    const transport: ClaudeTransport = {
      startQuery,
      forkSession: vi.fn(),
    }

    const result = await testClaudeModelConnection(
      {
        runtime,
        claudeConfigDir,
        apiFormat: 'openai',
        apiBaseUrl: 'https://example.com/v1',
        apiKey: 'test-key',
        modelName: 'gpt-test',
      },
      { transport, now: () => 100 },
    )

    expect(result).toMatchObject({
      success: false,
      code: 'API_FORMAT_UNSUPPORTED',
    })
    expect(startQuery).not.toHaveBeenCalled()
  })
})

function fakeQuery(events: ClaudeSdkMessage[]): ClaudeActiveQuery & {
  pushUserMessage: ReturnType<typeof vi.fn>
  closeInput: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
} {
  const iterator = (async function* () {
    for (const event of events) yield event
  })()
  return {
    pid: null,
    pushUserMessage: vi.fn(),
    closeInput: vi.fn(),
    getContextUsage: vi.fn(async () => null),
    supportedCommands: vi.fn(async () => []),
    supportedModels: vi.fn(async () => []),
    initializationResult: vi.fn(async () => ({})),
    getUsage: vi.fn(async () => ({ supported: false as const, reason: 'unused' })),
    close: vi.fn(),
    forceKill: vi.fn(),
    [Symbol.asyncIterator]: () => iterator,
  }
}
