import { afterEach, expect, it, vi } from 'vitest'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { detectLocalClaudeForOwnLogin } from '../agent/claude-code-detector'
import { probeLocalClaudeUsage } from './local-claude-probe'

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }))
vi.mock('../agent/claude-code-detector', () => ({ detectLocalClaudeForOwnLogin: vi.fn() }))

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})

function setup(usage?: () => Promise<unknown>) {
  vi.mocked(detectLocalClaudeForOwnLogin).mockResolvedValue({
    installed: true,
    path: '/tmp/local-claude',
    source: 'known-path',
  })
  const close = vi.fn()
  vi.mocked(query).mockReturnValue({
    initializationResult: async () => ({}),
    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: usage,
    close,
  } as unknown as ReturnType<typeof query>)
  return close
}

it('uses idle control requests only, with no API overrides, hooks, tools or session writes', async () => {
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'test')
    .stubEnv('ANTHROPIC_BASE_URL', 'https://example.invalid')
    .stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'test')
    .stubEnv('USER', 'local-user')
  const read = vi.fn(async () => ({ rate_limits_available: true }))
  const close = setup(read)
  expect(await probeLocalClaudeUsage(new AbortController().signal)).toEqual({
    usage: { rate_limits_available: true },
  })
  const { prompt, options } = vi.mocked(query).mock.calls[0][0]
  expect(options).toMatchObject({
    env: { USER: 'local-user' },
    settingSources: [],
    tools: [],
    strictMcpConfig: true,
    mcpServers: {},
    persistSession: false,
    settings: { disableAllHooks: true },
    pathToClaudeCodeExecutable: '/tmp/local-claude',
  })
  expect(options?.env?.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
  expect(options?.env?.ANTHROPIC_BASE_URL).toBeUndefined()
  expect(options?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  if (typeof prompt === 'string') throw Error('must not send a prompt')
  expect((await prompt[Symbol.asyncIterator]().next()).done).toBe(true)
  expect(read).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})

it('closes a stalled CLI when the shared refresh is cancelled', async () => {
  const controller = new AbortController()
  const read = vi.fn(() => new Promise<never>(() => {}))
  const close = setup(read)
  const result = probeLocalClaudeUsage(controller.signal)
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
  controller.abort()
  await result
  expect(close).toHaveBeenCalledOnce()
})

it('supports older SDKs without exposing raw errors or falling back to a model turn', async () => {
  const close = setup()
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
})
