import { afterEach, expect, it, vi } from 'vitest'
import {
  ClaudeSdkUnavailableError,
  installDefaultClaudeTransport,
} from '../agent-core/runtime/claude-transport'
import type {
  ClaudeActiveQuery,
  ClaudeQueryStartOptions,
  ClaudeTransport,
  ClaudeUsageProbeResponse,
} from '../agent-core/runtime/claude-transport-types'
import { detectLocalClaudeForOwnLogin } from '../agent/claude-code-detector'
import { probeLocalClaudeUsage } from './local-claude-probe'

vi.mock('../agent/claude-code-detector', () => ({ detectLocalClaudeForOwnLogin: vi.fn() }))

afterEach(() => {
  installDefaultClaudeTransport(null)
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})

function setup(getUsage: () => Promise<ClaudeUsageProbeResponse>) {
  vi.mocked(detectLocalClaudeForOwnLogin).mockResolvedValue({
    installed: true,
    path: '/tmp/local-claude',
    source: 'known-path',
  })
  const close = vi.fn()
  const pushUserMessage = vi.fn()
  const startQuery = vi.fn(
    async (_options: ClaudeQueryStartOptions): Promise<ClaudeActiveQuery> => ({
      pid: null,
      pushUserMessage,
      closeInput: vi.fn(),
      getContextUsage: vi.fn(async () => null),
      supportedCommands: vi.fn(async () => []),
      supportedModels: vi.fn(async () => []),
      initializationResult: vi.fn(async () => ({})),
      getUsage,
      close,
      forceKill: vi.fn(),
      async *[Symbol.asyncIterator]() {
        // Control-only query never streams events.
      },
    }),
  )
  const transport: ClaudeTransport = {
    startQuery,
    forkSession: vi.fn(),
  }
  installDefaultClaudeTransport(transport)
  return { close, pushUserMessage, startQuery }
}

it('uses idle control requests only, with no API overrides, hooks, tools or session writes', async () => {
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'test')
    .stubEnv('ANTHROPIC_BASE_URL', 'https://example.invalid')
    .stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'test')
    .stubEnv('USER', 'local-user')
  const read = vi.fn(
    async (): Promise<ClaudeUsageProbeResponse> => ({
      supported: true,
      usage: { rate_limits_available: true },
    }),
  )
  const { close, pushUserMessage, startQuery } = setup(read)
  expect(await probeLocalClaudeUsage(new AbortController().signal)).toEqual({
    usage: { rate_limits_available: true },
  })
  const options = startQuery.mock.calls[0]?.[0]
  expect(options).toMatchObject({
    lane: 'own-login',
    executablePath: '/tmp/local-claude',
    env: { USER: 'local-user' },
    settingSources: [],
    tools: [],
    strictMcpConfig: true,
    mcpServers: {},
    persistSession: false,
    settings: { disableAllHooks: true },
  })
  expect(options?.env?.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
  expect(options?.env?.ANTHROPIC_BASE_URL).toBeUndefined()
  expect(options?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  expect(pushUserMessage).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})

it('closes a stalled CLI when the shared refresh is cancelled', async () => {
  const controller = new AbortController()
  const read = vi.fn(() => new Promise<never>(() => {}))
  const { close } = setup(read)
  const result = probeLocalClaudeUsage(controller.signal)
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
  controller.abort()
  await result
  expect(close).toHaveBeenCalledOnce()
})

it('supports older SDKs and missing managed SDK without exposing raw errors or falling back to a model turn', async () => {
  const { close } = setup(async () => ({
    supported: false,
    reason: '当前 Claude SDK 不支持查询订阅额度',
  }))
  expect(await probeLocalClaudeUsage(new AbortController().signal)).toMatchObject({
    errorCode: 'INCOMPATIBLE',
  })
  expect(close).toHaveBeenCalledOnce()

  setup(async () => {
    throw Error('private')
  })
  const result = await probeLocalClaudeUsage(new AbortController().signal)
  expect(result).toMatchObject({ errorCode: 'UNKNOWN' })
  expect(JSON.stringify(result)).not.toContain('private')

  installDefaultClaudeTransport({
    startQuery: async () => {
      throw new ClaudeSdkUnavailableError('CLAUDE_SDK_MISSING', '缺少 Claude 适配组件')
    },
    forkSession: vi.fn(),
  })
  expect(await probeLocalClaudeUsage(new AbortController().signal)).toEqual({
    errorCode: 'INCOMPATIBLE',
    detail: '缺少 Claude 适配组件',
  })
})
