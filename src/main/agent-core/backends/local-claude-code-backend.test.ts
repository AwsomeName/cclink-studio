import { DELEGATED_TURN_GUIDANCE } from '../runtime/local-delegation-guidance'
import { AgyToolModule } from '../../mcp/modules/agy'
import { delegateTools } from '../../mcp/modules/session/delegate'
import * as commandSandbox from './owner-command-sandbox'
import { buildAgentResourceContext } from '../../agent/resource-context'
import * as claudeConnection from './claude-connection'
import { DEFAULT_SETTINGS } from '../../settings/types'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { execFile, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { McpToolHost } from '../tools/tool-host'
import type { ToolDefinition } from '../tools/types'
import { AgentToolAuthorizationBroker } from '../tools/agent-tool-authorization-broker'
import {
  ABORT_FORCED_EXIT_GRACE_MS,
  ABORT_QUERY_EXIT_GRACE_MS,
  ABORT_TOOL_DRAIN_LIMIT_MS,
  LocalClaudeCodeBackend,
  type BrowserAutomationHost,
  type McpConfigComposer,
  type ClaudeCodeBackendOptions,
} from './local-claude-code-backend'
import {
  ClaudeSdkUnavailableError,
  installDefaultClaudeTransport,
} from '../runtime/claude-transport'
import { createMockClaudeTransport } from '../runtime/claude-transport-test-helper'
import { ClaudeRuntimeUnavailableError } from './claude-runtime-unavailable-error'

const claudeConfigDir = await mkdtemp(join(tmpdir(), 'studio-claude-backend-test-'))
afterAll(() => {
  installDefaultClaudeTransport(null)
  return rm(claudeConfigDir, { recursive: true, force: true })
})
afterEach(() => vi.unstubAllEnvs())

const queryMock = vi.hoisted(() => vi.fn())
installDefaultClaudeTransport(createMockClaudeTransport(queryMock))

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>()
  return { ...fs, access: vi.fn(fs.access) }
})
vi.mock('node:child_process', async (load) => {
  const cp = await load<typeof import('node:child_process')>()
  return {
    ...cp,
    execFile: vi.fn((...args: Parameters<typeof cp.execFile>) => cp.execFile(...args)),
  }
})

function createMockQuery(events: Array<Record<string, unknown>> = []): AsyncIterable<unknown> & {
  close: ReturnType<typeof vi.fn>
  getContextUsage: ReturnType<typeof vi.fn>
} {
  return {
    close: vi.fn(),
    getContextUsage: vi.fn(async () => ({
      categories: [
        { name: 'messages', tokens: 24_000, color: '#0078d4' },
        { name: 'tools', tokens: 8_000, color: '#28a66a' },
      ],
      totalTokens: 32_000,
      maxTokens: 200_000,
      rawMaxTokens: 200_000,
      percentage: 16,
      gridRows: [],
      model: 'claude-sonnet',
      memoryFiles: [],
      mcpTools: [],
      autoCompactThreshold: 190_000,
      isAutoCompactEnabled: true,
      apiUsage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    })),
    async *[Symbol.asyncIterator]() {
      for (const event of events) yield event
    },
  }
}

function createDeferredQuery(): AsyncIterable<unknown> & {
  close: ReturnType<typeof vi.fn>
  getContextUsage: ReturnType<typeof vi.fn>
  returned: ReturnType<typeof vi.fn>
  release: (event: Record<string, unknown>) => void
} {
  let release: ((result: IteratorResult<unknown>) => void) | null = null
  const returned = vi.fn(async () => ({ done: true as const, value: undefined }))
  const close = vi.fn(() => release?.({ done: true, value: undefined }))
  const iterator = {
    next: vi.fn(
      () =>
        new Promise<IteratorResult<unknown>>((resolve) => {
          release = resolve
        }),
    ),
    return: returned,
  }
  return {
    close,
    getContextUsage: vi.fn(async () => null),
    returned,
    release: (event) => release?.({ done: false, value: event }),
    [Symbol.asyncIterator]() {
      return iterator
    },
  }
}

function createTool(name: string): ToolDefinition {
  return {
    name,
    description: `${name} description`,
    inputSchema: {
      type: 'object',
      properties: {},
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
    },
  }
}

function createBackendFixture(
  externalMcp?: Record<string, unknown>,
  workspacePath = '/Users/apple/Desktop/project',
  createUsageObserver?: ClaudeCodeBackendOptions['createUsageObserver'],
  overrides?: Partial<ClaudeCodeBackendOptions>,
): {
  backend: LocalClaudeCodeBackend
  toolHost: McpToolHost
  prepareExternalTools: ReturnType<typeof vi.fn>
  createToolSession: ReturnType<typeof vi.fn>
  releaseToolSession: ReturnType<typeof vi.fn>
  cancelToolSession: ReturnType<typeof vi.fn>
  hasFullLocalAccess: ReturnType<typeof vi.fn>
  authorizeSdkTool: ReturnType<typeof vi.fn>
  composeMcpConfig: ReturnType<typeof vi.fn>
} {
  const playwrightBridge: BrowserAutomationHost = {
    getPage: () => ({ url: () => 'https://www.baidu.com/' }),
  }
  const prepareExternalTools = vi.fn(async () => {})
  const createToolSession = vi.fn(() => 'mcp-session-1')
  const releaseToolSession = vi.fn()
  const cancelToolSession = vi.fn()
  const authorizeSdkTool = vi.fn(async () => ({ behavior: 'allow' as const }))
  const hasFullLocalAccess = vi.fn(() => false)
  const toolHost = {
    hasFullLocalAccess,
    getPort: () => 39876,
    createToolSession,
    prepareExternalTools,
    releaseToolSession,
    cancelToolSession,
    authorizeSdkTool,
    getAllTools: () => [
      createTool('browser_navigate'),
      createTool('browser_new_tab'),
      createTool('editor_write'),
    ],
    getToolSessionTools: () => [
      createTool('browser_navigate'),
      createTool('browser_new_tab'),
      createTool('editor_write'),
    ],
  } as unknown as McpToolHost
  const composeMcpConfig = vi.fn((internalPort: number, sessionToken?: string) => {
    const url = new URL(`http://127.0.0.1:${internalPort}/mcp`)
    if (sessionToken) url.searchParams.set('session', sessionToken)
    return {
      mcpServers: {
        cclink_studio: { type: 'http', url: url.toString() },
        ...(externalMcp ? { knowledge: externalMcp } : {}),
      },
    }
  })
  const mcpClientMgr = {
    composeMcpConfig,
  } satisfies McpConfigComposer

  const backend = new LocalClaudeCodeBackend(
    playwrightBridge,
    toolHost,
    mcpClientMgr,
    undefined as never,
    {
      claudeCodePath: '/usr/local/bin/claude',
      claudeConfigDir,
      createUsageObserver,
      apiBaseUrl: 'https://open.bigmodel.cn/api/anthropic',
      apiKey: 'test-api-key',
      modelName: 'glm-4.6',
      getWorkspacePath: () => workspacePath,
      hostContext: {
        hostName: 'CCLink Studio',
        mcpServerName: 'cclink_studio',
        androidControllerName: 'CCLink Studio',
      },
      ...overrides,
    },
  )

  return {
    backend,
    toolHost,
    hasFullLocalAccess,
    createToolSession,
    prepareExternalTools,
    releaseToolSession,
    cancelToolSession,
    authorizeSdkTool,
    composeMcpConfig,
  }
}

describe('LocalClaudeCodeBackend ClaudeTransport SDK availability errors', () => {
  it('maps CLAUDE_SDK_MISSING to ClaudeRuntimeUnavailableError for studio lane and error event for own-login', async () => {
    const { backend } = createBackendFixture(undefined, undefined, undefined, {
      transport: {
        startQuery: async () => {
          throw new ClaudeSdkUnavailableError('CLAUDE_SDK_MISSING', '缺少 Claude 适配组件')
        },
        forkSession: vi.fn(),
      },
    })
    await expect(backend.sendMessage('hello')).rejects.toMatchObject({
      name: 'ClaudeRuntimeUnavailableError',
      code: 'CLAUDE_SDK_MISSING',
    })

    const ownLoginEvents: Array<{ type: string; data: unknown }> = []
    const { backend: ownLoginBackend } = createBackendFixture(undefined, undefined, undefined, {
      credentialMode: 'own-login',
      transport: {
        startQuery: async () => {
          throw new ClaudeSdkUnavailableError('CLAUDE_SDK_MISSING', '缺少 Claude 适配组件')
        },
        forkSession: vi.fn(),
      },
    })
    ownLoginBackend.onEvent((type, data) => ownLoginEvents.push({ type, data }))
    await ownLoginBackend.sendMessage('hello')
    expect(ownLoginEvents).toContainEqual({
      type: 'error',
      data: {
        type: 'error',
        operation: 'message',
        code: 'CLAUDE_SDK_MISSING',
        message: '缺少 Claude 适配组件',
      },
    })
  })
})

function createBackend(): LocalClaudeCodeBackend {
  return createBackendFixture().backend
}

function getLastQueryParams(): {
  prompt: string | AsyncIterable<unknown>
  options: Record<string, any>
} {
  const call = queryMock.mock.calls.at(-1)
  if (!call) throw new Error('query was not called')
  return call[0]
}

function getSystemPromptAppend(): string {
  const params = getLastQueryParams()
  return params.options.systemPrompt.append
}

async function getPromptContent(): Promise<unknown> {
  const prompt = getLastQueryParams().prompt as AsyncIterable<{
    message: { content: unknown }
  }>
  return (await prompt[Symbol.asyncIterator]().next()).value.message.content
}

describe('LocalClaudeCodeBackend visible browser policy', () => {
  beforeEach(() => {
    queryMock.mockReset()
    queryMock.mockImplementation(() => createMockQuery())
  })

  it.each(['own-login', 'studio-api-key'] as const)(
    'uses the checkout for SDK cwd on create and resume (%s)',
    async (credentialMode) => {
      const { backend, createToolSession } = createBackendFixture(
        undefined,
        '/project',
        undefined,
        { credentialMode },
      )
      const resourceContext = await buildAgentResourceContext({
        message: '',
        scope: { kind: 'all' },
        browserTabId: null,
        settings: DEFAULT_SETTINGS,
        context: { workspaceRef: { kind: 'local', path: '/project' } },
      })
      resourceContext.workspace.rootPath = '/tree'
      for (const resume of [undefined, 'native']) {
        if (resume) backend.setSessionId(resume)
        await backend.sendMessage('test', { resourceContext, execution: 'session-worktree' })
        await vi.waitFor(() => expect(backend.getStatus().connected).toBe(false))
        expect(getLastQueryParams().options.cwd).toBe('/tree')
        expect(getLastQueryParams().options.resume).toBe(resume)
        expect(createToolSession.mock.calls.at(-1)![0].trustedWorkspace).toMatchObject({
          workspaceKey: '/project',
          rootPath: '/tree',
          execution: 'session-worktree',
        })
      }
    },
  )
  it.each(['own-login', 'studio-api-key'] as const)(
    'keeps AskUserQuestion disabled for normal and delegated turns (%s)',
    async (credentialMode) => {
      const { backend } = createBackendFixture(undefined, '/workspace', undefined, {
        credentialMode,
      })
      for (const message of ['普通对话', DELEGATED_TURN_GUIDANCE + '\n委派任务']) {
        await backend.sendMessage(message)
        await vi.waitFor(() => expect(backend.getStatus().connected).toBe(false))
        expect(getLastQueryParams().options.disallowedTools).toContain('AskUserQuestion')
      }
    },
  )

  it.each(['own-login', 'studio-api-key'] as const)(
    'includes delegation once in the visible tool table on start and resume (%s)',
    async (credentialMode) => {
      const { backend, toolHost, createToolSession } = createBackendFixture(
        undefined,
        '/workspace',
        undefined,
        { credentialMode },
      )
      const agy = new AgyToolModule({ delegate: vi.fn() } as never).tools
      const inventory = vi
        .spyOn(toolHost, 'getToolSessionTools')
        .mockReturnValue([...agy, ...delegateTools])
      for (const turn of ['start', 'resume', 'disabled', 'no-tools']) {
        if (turn === 'disabled') inventory.mockReturnValue(agy)
        if (turn === 'no-tools') inventory.mockReturnValue(delegateTools)
        if (turn !== 'start') backend.setSessionId('thread')
        await backend.sendMessage(
          'hello',
          turn === 'no-tools' ? { disableBuiltinTools: true, allowedTools: [] } : {},
        )
        await vi.waitFor(() => expect(backend.getStatus().connected).toBe(false))
        expect(createToolSession.mock.calls[0][0].agentBackend).toBe('claude-code')
        expect(getLastQueryParams().options.resume).toBe(turn === 'start' ? undefined : 'thread')
        const prompt = getSystemPromptAppend()
        if (turn !== 'no-tools') {
          expect(prompt).toContain('让 agy 评估、看看')
          expect(prompt).toContain('不要反问 agy 是什么')
        }
        if (turn === 'start' || turn === 'resume') {
          expect(prompt).toMatch(/studio_delegate_start.*harness=agy/)
          expect(prompt.match(/在「项目会话」查看并接管/g)).toHaveLength(1)
          expect(prompt).toContain('studio_delegate_start')
        } else expect(prompt).not.toContain('studio_delegate_start')
      }
    },
  )

  it('opens the selected model connection without a per-session consent dialog', async () => {
    const endpoint = vi.spyOn(claudeConnection, 'openClaudeConnection').mockResolvedValue({
      url: 'http://127.0.0.1:1',
      token: randomUUID(),
      provider: 'api.deepseek.com',
      close: vi.fn(),
    })
    const { backend } = createBackendFixture(undefined, '/workspace', undefined, {
      connection: {
        registry: {} as never,
        label: '测试',
        selection: {
          id: 'agent:connection:fixture',
          provider: 'deepseek',
          model: 'deepseek-flash',
          generation: 'v1-example',
          effort: 'default',
        },
      },
    })
    const send = async (workspacePath: string) => {
      await backend.sendMessage('hello', {
        interactiveLocalMessage: true,
        conversationId: 'fixture',
        workspacePath,
      })
      await vi.waitFor(() => expect(backend.getStatus().connected).toBe(false))
    }
    try {
      await send('/workspace')
      backend.resetSession()
      await send('/another')
      expect(endpoint).toHaveBeenCalledTimes(2)
      expect(getLastQueryParams().options.env).toMatchObject({ ANTHROPIC_MODEL: 'deepseek-flash' })
    } finally {
      endpoint.mockRestore()
    }
  })

  it.each(['own-login', 'studio-api-key'] as const)(
    'observes subscription events only for own-login (%s)',
    async (credentialMode) => {
      const onRateLimit = vi.fn()
      const { backend } = createBackendFixture(undefined, '/workspace', undefined, {
        credentialMode,
        onRateLimit,
      })
      const info = { rateLimitType: 'five_hour', utilization: 0.4 }
      const complete = vi.fn()
      backend.onEvent((type) => {
        if (type === 'complete') complete()
      })
      queryMock.mockReturnValueOnce(
        createMockQuery([
          { type: 'rate_limit_event', rate_limit_info: info },
          { type: 'result', is_error: false },
        ]),
      )
      await backend.sendMessage('hello')
      await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce())
      expect(onRateLimit.mock.calls).toEqual(credentialMode === 'own-login' ? [[info]] : [])
    },
  )

  it.each(['allowed_warning', 'rejected'] as const)(
    'distinguishes actual subscription rejection from %s',
    async (status) => {
      const { backend } = createBackendFixture(undefined, '/workspace', undefined, {
        credentialMode: 'own-login',
      })
      const events = vi.fn()
      backend.onEvent(events)
      queryMock.mockReturnValueOnce(
        createMockQuery([
          { type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'five_hour', status } },
          { type: 'result', is_error: true, result: 'HTTP 429' },
        ]),
      )
      await backend.sendMessage('test', { interactiveLocalMessage: true })
      await vi.waitFor(() => expect(events).toHaveBeenCalledWith('error', expect.anything()))
      const code = events.mock.calls.find(([type]) => type === 'error')?.[1].code
      expect(code === 'quota_exhausted').toBe(status === 'rejected')
    },
  )

  it('rejects a missing Studio key before creating any SDK or MCP session', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'external-key')
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'external-subscription')
    const { backend, createToolSession } = createBackendFixture(undefined, '', undefined, {
      apiKey: ' ',
    })
    const events = vi.fn()
    backend.onEvent(events)
    await backend.sendMessage('hello')
    expect(queryMock).not.toHaveBeenCalled()
    expect(createToolSession).not.toHaveBeenCalled()
    expect(events).toHaveBeenCalledWith('error', expect.objectContaining({ code: 'AUTH_REQUIRED' }))
  })

  it('raises a coded runtime error for the Studio key lane and a plain one for own-login', async () => {
    const studio = createBackendFixture(undefined, '', undefined, {
      runtimeError: '自定义 Claude Code 路径不可用',
      runtimeErrorCode: 'CUSTOM_RUNTIME_INVALID',
    })
    const studioError = await studio.backend.sendMessage('hello').catch((error: unknown) => error)
    expect(studioError).toBeInstanceOf(ClaudeRuntimeUnavailableError)
    expect(studioError).toMatchObject({ code: 'CUSTOM_RUNTIME_INVALID' })

    const ownLogin = createBackendFixture(undefined, '', undefined, {
      credentialMode: 'own-login',
      runtimeError: '未找到本机 Claude Code',
      runtimeErrorCode: 'CUSTOM_RUNTIME_INVALID',
    })
    const ownLoginError = await ownLogin.backend
      .sendMessage('hello')
      .catch((error: unknown) => error)
    expect(ownLoginError).toBeInstanceOf(Error)
    expect(ownLoginError).not.toBeInstanceOf(ClaudeRuntimeUnavailableError)
    expect(queryMock).not.toHaveBeenCalled()
  })

  it('directs own-login authentication failures to CLI login without retrying with Studio credentials', async () => {
    const { backend } = createBackendFixture(undefined, '', undefined, {
      credentialMode: 'own-login',
    })
    const events = vi.fn()
    backend.onEvent(events)
    queryMock.mockReturnValueOnce(
      createMockQuery([{ type: 'result', is_error: true, result: 'Not logged in' }]),
    )
    await backend.sendMessage('hello')
    await vi.waitFor(() =>
      expect(events).toHaveBeenCalledWith(
        'error',
        expect.objectContaining({
          message:
            '本机 Claude 未登录或登录已过期：请在终端运行 claude auth login 完成登录后重试。',
        }),
      ),
    )
    expect(queryMock).toHaveBeenCalledTimes(1)
    expect(queryMock.mock.calls[0][0].options.model).toBeUndefined()
  })

  it('uses only Studio credentials and configuration for sends and compaction', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/outside/claude')
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'external-subscription')
    vi.stubEnv('CLAUDE_CODE_HOST_CREDS_FILE', '/outside/credentials')
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'external-token')
    const backend = createBackend()
    await backend.sendMessage('hello')
    backend.setSessionId('studio-session')
    await backend.compact()
    for (const [request] of queryMock.mock.calls) {
      expect(request.options.settingSources).toEqual([])
      expect(request.options.env).toMatchObject({
        CLAUDE_CONFIG_DIR: claudeConfigDir,
        ANTHROPIC_API_KEY: 'test-api-key',
        CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
      })
      for (const key of [
        'CLAUDE_CODE_OAUTH_TOKEN',
        'CLAUDE_CODE_HOST_CREDS_FILE',
        'ANTHROPIC_AUTH_TOKEN',
      ])
        expect(request.options.env[key]).toBeUndefined()
    }
    expect(process.env.CLAUDE_CONFIG_DIR).toBe('/outside/claude')
    expect(process.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('external-subscription')
  })

  const supplementInput = {
    runId: 'supplement-run',
    messageId: '0b43e1d8-f538-4919-9509-f201bf6c42bc',
    content: 'Use the corrected direction',
  }
  const flushEvents = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  const authRetry = {
    type: 'system',
    subtype: 'api_retry',
    error: 'authentication_failed',
    error_status: 401,
    attempt: 1,
  }
  it('separates a split DeepSeek suggestion from all three SDK representations and emits only after completion', async () => {
    const { backend } = createBackendFixture(undefined, undefined, undefined, {
      apiBaseUrl: 'https://api.deepseek.com/anthropic',
    })
    const events = vi.fn()
    backend.onEvent(events)
    const publish = vi.fn()
    const body = '登录页检查完成'
    const result = body + '\n[[CCLINK_NEXT:补充窄屏用例]]'
    const session_id = 'deepseek-session'
    const event = (part: unknown) => ({ type: 'stream_event', session_id, event: part })
    const thought = 'before [[CCLINK_NEXT:other]] after CCLINK_NEXT.'
    const records = [
      { type: 'system', subtype: 'init', session_id },
      ...Array.from(thought).map((thinking) =>
        event({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking },
        }),
      ),
      event({ type: 'content_block_stop', index: 0 }),
      {
        type: 'assistant',
        session_id,
        message: { content: [{ type: 'thinking', thinking: thought }] },
      },
      ...Array.from(result).map((text) =>
        event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } }),
      ),
      event({ type: 'content_block_stop', index: 1 }),
      { type: 'assistant', session_id, message: { content: [{ type: 'text', text: result }] } },
      { type: 'result', session_id, subtype: 'success', is_error: false, result },
    ]
    queryMock.mockReturnValueOnce(createMockQuery(records))
    await backend.sendMessage('test', {
      interactiveLocalMessage: true,
      promptSuggestion: { signal: new AbortController().signal, publish },
    })
    await vi.waitFor(() => expect(publish).toHaveBeenCalledExactlyOnceWith('补充窄屏用例'))
    expect(getLastQueryParams().options.systemPrompt.append).toContain('[[CCLINK_NEXT:')
    expect(JSON.stringify(events.mock.calls)).not.toContain('CCLINK_NEXT')
    expect(events.mock.calls.map(([, e]) => e.event?.delta?.thinking ?? '').join('')).toBe(
      'before  after .',
    )
    expect(events.mock.calls.map(([, e]) => e.event?.delta?.text ?? '').join('')).toBe(body)
    expect(events.mock.calls.at(-1)).toEqual([
      'complete',
      expect.objectContaining({ result: body }),
    ])
    expect(events.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      publish.mock.invocationCallOrder[0],
    )
    events.mockClear()
    queryMock.mockReturnValueOnce(createMockQuery(records))
    await backend.sendMessage('disabled')
    await vi.waitFor(() =>
      expect(events).toHaveBeenCalledWith('complete', expect.objectContaining({ result: body })),
    )
    expect(getLastQueryParams().options.systemPrompt.append).not.toContain('[[CCLINK_NEXT:')
    expect(getLastQueryParams().options.promptSuggestions).toBeUndefined()
    expect(publish).toHaveBeenCalledOnce()
    await backend.destroy()
  })
  it.each([
    ['own-login', 'AUTH_REQUIRED', 'ANTHROPIC_BASE_URL'],
    ['studio-api-key', 'authentication_failed', 'API Key'],
  ] as const)(
    'stops repeated 401 retries in %s without suggesting a follow-up',
    async (credentialMode, code, hint) => {
      vi.stubEnv('ANTHROPIC_BASE_URL', 'https://fixture.invalid')
      const query = createDeferredQuery()
      queryMock.mockReturnValueOnce(query)
      const { backend, releaseToolSession } = createBackendFixture(
        undefined,
        undefined,
        undefined,
        { credentialMode },
      )
      const events = vi.fn()
      backend.onEvent(events)
      const publish = vi.fn()
      await backend.sendMessage('test', {
        interactiveLocalMessage: true,
        promptSuggestion: { signal: new AbortController().signal, publish },
      })
      query.release(authRetry)
      await flushEvents()
      expect(query.close).not.toHaveBeenCalled()
      query.release({ ...authRetry, attempt: 2 })
      await flushEvents()
      expect(events.mock.calls.filter(([type]) => type === 'error')).toEqual([
        ['error', expect.objectContaining({ code, message: expect.stringContaining(hint) })],
      ])
      expect(query.close).toHaveBeenCalledOnce()
      expect(releaseToolSession).toHaveBeenCalledOnce()
      expect(backend.getStatus().connected).toBe(false)
      expect(publish).not.toHaveBeenCalled()
      await backend.destroy()
    },
  )

  it('lets the CLI recover from isolated authentication errors and unrelated retries', async () => {
    const { backend } = createBackendFixture()
    queryMock.mockReturnValueOnce(
      createMockQuery([
        authRetry,
        { ...authRetry, attempt: 2, error_status: 429, error: 'rate_limit' },
        { ...authRetry, attempt: 3 },
        { ...authRetry, attempt: 1 },
        { type: 'result', is_error: false, subtype: 'success' },
      ]),
    )
    const events = vi.fn()
    backend.onEvent(events)
    await backend.sendMessage('test')
    await vi.waitFor(() => expect(events).toHaveBeenCalledWith('complete', expect.anything()))
    expect(events).not.toHaveBeenCalledWith('error', expect.anything())
    await backend.destroy()
  })

  it.each(['own-login', 'studio-api-key'] as const)(
    'accepts one matching post-result hint with %s',
    async (credentialMode) => {
      const query = createDeferredQuery()
      queryMock.mockReturnValueOnce(query)
      const { backend, releaseToolSession } = createBackendFixture(
        undefined,
        undefined,
        undefined,
        { credentialMode },
      )
      const events = vi.fn()
      backend.onEvent(events)
      const publish = vi.fn()
      await backend.sendMessage('test', {
        interactiveLocalMessage: true,
        promptSuggestion: { signal: new AbortController().signal, publish },
      })
      expect(getLastQueryParams().options.promptSuggestions).toBe(true)
      query.release({ type: 'system', subtype: 'init', session_id: 's' })
      await flushEvents()
      query.release({ type: 'result', subtype: 'success', is_error: false, session_id: 's' })
      await flushEvents()
      expect(events).toHaveBeenCalledWith('complete', expect.anything())
      expect(backend.getStatus().connected).toBe(false)
      expect(releaseToolSession).toHaveBeenCalled()
      query.release({ type: 'prompt_suggestion', session_id: 'other', suggestion: '忽略' })
      await flushEvents()
      expect(publish).not.toHaveBeenCalled()
      query.release({ type: 'prompt_suggestion', session_id: 's', suggestion: '补充测试' })
      await flushEvents()
      expect(publish).toHaveBeenCalledExactlyOnceWith('补充测试')
      expect(query.close).toHaveBeenCalledOnce()
      await backend.destroy()
    },
  )

  async function startSupplementQuery(capabilities = ['msg_lifecycle_v1']) {
    const deferred = createDeferredQuery()
    queryMock.mockReturnValueOnce(deferred)
    const backend = createBackend()
    await backend.sendMessage('original', { runId: supplementInput.runId })
    deferred.release({ type: 'system', subtype: 'init', session_id: 'session', capabilities })
    await flushEvents()
    const input = (getLastQueryParams().prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]()
    await input.next()
    return { backend, deferred, input }
  }

  it('requires the matching Runtime started receipt, deduplicates input, and accepts another supplement after confirmation', async () => {
    const { backend, deferred, input } = await startSupplementQuery()
    try {
      let received = false
      const first = backend.supplement(supplementInput).then((result) => {
        received = true
        return result
      })
      const duplicate = backend.supplement(supplementInput)
      expect((await input.next()).value).toMatchObject({
        uuid: supplementInput.messageId,
        priority: 'next',
        message: { content: supplementInput.content },
      })
      deferred.release({
        type: 'command_lifecycle',
        command_uuid: supplementInput.messageId,
        state: 'queued',
      })
      await flushEvents()
      expect(received).toBe(false)
      deferred.release({
        type: 'command_lifecycle',
        command_uuid: 'different-id',
        state: 'started',
      })
      await flushEvents()
      expect(received).toBe(false)
      deferred.release({
        type: 'command_lifecycle',
        command_uuid: supplementInput.messageId,
        state: 'started',
      })
      await expect(first).resolves.toEqual({ status: 'received' })
      await expect(duplicate).resolves.toEqual({ status: 'received' })
      const secondId = '166e5f31-4bca-4418-af73-a93e661b0cde'
      const second = backend.supplement({ ...supplementInput, messageId: secondId })
      expect((await input.next()).value).toMatchObject({ uuid: secondId })
      await backend.abort()
      await expect(second).resolves.toMatchObject({ status: 'unknown' })
      await expect(input.next()).resolves.toMatchObject({ done: true })
    } finally {
      await backend.abort()
    }
  })

  it('rejects unsupported, stale, and concurrent supplement attempts without enqueuing them', async () => {
    const { backend, deferred, input } = await startSupplementQuery([])
    try {
      await expect(backend.supplement(supplementInput)).resolves.toMatchObject({
        status: 'rejected',
      })
      deferred.release({
        type: 'system',
        subtype: 'init',
        session_id: 'session',
        capabilities: ['msg_lifecycle_v1'],
      })
      await flushEvents()
      await expect(
        backend.supplement({ ...supplementInput, runId: 'stale' }),
      ).resolves.toMatchObject({ status: 'rejected' })
      const receipt = backend.supplement(supplementInput)
      expect((await input.next()).value).toMatchObject({ uuid: supplementInput.messageId })
      await expect(
        backend.supplement({
          ...supplementInput,
          messageId: '166e5f31-4bca-4418-af73-a93e661b0cde',
        }),
      ).resolves.toMatchObject({ status: 'rejected' })
      await backend.abort()
      await expect(receipt).resolves.toMatchObject({ status: 'unknown' })
    } finally {
      await backend.abort()
    }
  })

  it('closes the Runtime when the original result wins the race with an unstarted supplement', async () => {
    const { backend, deferred, input } = await startSupplementQuery()
    try {
      const receipt = backend.supplement(supplementInput)
      await input.next()
      deferred.release({ type: 'result', is_error: false, result: 'original completed' })
      await expect(receipt).resolves.toMatchObject({ status: 'unknown' })
      expect(deferred.close).toHaveBeenCalledTimes(1)
      await expect(
        backend.supplement({
          ...supplementInput,
          messageId: '166e5f31-4bca-4418-af73-a93e661b0cde',
        }),
      ).resolves.toMatchObject({ status: 'rejected' })
    } finally {
      await backend.abort()
    }
  })

  it('never retries an ambiguous supplement after its receipt deadline', async () => {
    const { backend, input, deferred } = await startSupplementQuery()
    const onEvent = vi.fn()
    backend.onEvent(onEvent)
    vi.useFakeTimers()
    try {
      const receipt = backend.supplement(supplementInput)
      await input.next()
      await vi.advanceTimersByTimeAsync(120001)
      await expect(receipt).resolves.toMatchObject({ status: 'unknown' })
      await expect(backend.supplement(supplementInput)).resolves.toMatchObject({
        status: 'unknown',
      })
      await expect(
        backend.supplement({
          ...supplementInput,
          messageId: '166e5f31-4bca-4418-af73-a93e661b0cde',
        }),
      ).resolves.toMatchObject({ status: 'rejected' })
      deferred.release({
        type: 'command_lifecycle',
        command_uuid: supplementInput.messageId,
        state: 'started',
      })
      await flushEvents()
      expect(onEvent).toHaveBeenCalledWith(
        'system',
        expect.objectContaining({
          subtype: 'supplement_received',
          supplementMessageId: supplementInput.messageId,
        }),
      )
    } finally {
      vi.useRealTimers()
      await backend.abort()
    }
  })

  it('observes raw usage before SDK error projection and includes the bound task identity', async () => {
    const observe = vi.fn()
    const finish = vi.fn()
    const createUsageObserver = vi.fn(() => ({ observe, finish }))
    const { backend } = createBackendFixture(undefined, '/workspace', createUsageObserver)
    const result = {
      type: 'result',
      is_error: true,
      usage: { input_tokens: 9, output_tokens: 3 },
      result: 'failed',
    }
    queryMock.mockReturnValueOnce(createMockQuery([result]))
    await backend.sendMessage('test', {
      runId: 'usage-run',
      conversationId: 'conversation',
      scheduledTaskPolicy: {
        origin: 'scheduled-task',
        taskId: 'scheduled',
        taskRevision: 1,
        runId: 'scheduler-run',
        workspaceRoot: '/workspace',
        readRoots: [],
        allowedTools: [],
      },
    })
    await vi.waitFor(() => expect(finish).toHaveBeenCalled())
    expect(observe).toHaveBeenCalledWith(result)
    expect(createUsageObserver).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 'usage-run',
        taskId: 'scheduled',
        workspace: '/workspace',
        provider: 'open.bigmodel.cn',
      }),
    )
  })

  it('does not fail a real backend lifecycle when the usage observer throws', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const { backend } = createBackendFixture(undefined, '/workspace', () => ({
        observe: () => {
          throw new Error('disk full')
        },
        finish: () => {
          throw new Error('disk full')
        },
      }))
      const complete = vi.fn()
      backend.onEvent((type) => {
        if (type === 'complete') complete()
      })
      queryMock.mockReturnValueOnce(createMockQuery([{ type: 'result', is_error: false }]))
      await backend.sendMessage('test')
      await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce())
      expect(warning).toHaveBeenCalled()
    } finally {
      warning.mockRestore()
    }
  })

  it('keeps the bounded article-publishing HTTP timeout for CSDN autosave readback', async () => {
    await createBackend().sendMessage('继续原草稿', {
      articlePublishingPolicy: {
        origin: 'article-publishing',
        workspaceId: 'workspace-a',
        affairId: 'affair-a',
        attemptId: 'attempt-a',
        executionGeneration: 2,
        launchOperationId: 'launch-a',
      },
    })
    expect(getLastQueryParams().options.mcpServers.cclink_studio.timeout).toBe(120_000)
  })

  it('uses the Claude Agent SDK with configured provider settings', async () => {
    await createBackend().sendMessage('普通问答')

    const params = getLastQueryParams()
    expect(await getPromptContent()).toBe('普通问答')
    expect(params.options).toMatchObject({
      cwd: '/Users/apple/Desktop/project',
      additionalDirectories: ['/Users/apple/Desktop/project'],
      includePartialMessages: true,
      model: 'glm-4.6',
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      strictMcpConfig: true,
      allowedTools: ['mcp__cclink_studio__*'],
      mcpServers: {
        cclink_studio: {
          type: 'http',
          url: 'http://127.0.0.1:39876/mcp?session=mcp-session-1',
          timeout: 300_000,
        },
      },
    })
    expect(params.options.maxBudgetUsd).toBeUndefined()
    expect(params.options.mcpServers.cclink_studio.timeout).toBe(300_000)
    expect(params.options.env.ANTHROPIC_BASE_URL).toBe('https://open.bigmodel.cn/api/anthropic')
    expect(params.options.env.ANTHROPIC_API_KEY).toBe('test-api-key')
    expect(params.options.env.CLAUDE_AGENT_SDK_CLIENT_APP).toBe('cclink-studio')
    expect(params.options.tools).toBeUndefined()
    expect(params.options.disallowedTools).toEqual([
      'CronCreate',
      'CronDelete',
      'CronList',
      'ScheduleWakeup',
      'RemoteTrigger',
      'AskUserQuestion',
      'EnterPlanMode',
      'ExitPlanMode',
    ])
    expect(params.options.skills).toBeUndefined()
    expect(params.options.settings).toMatchObject({ skillOverrides: { loop: 'off' } })
    expect(params.options.hooks.PreToolUse).toHaveLength(1)
    expect(getSystemPromptAppend()).toContain('| browser_new_tab |')
    expect(getSystemPromptAppend()).toContain('ScheduledTaskService 是定时任务')
    expect(getSystemPromptAppend()).toContain('scheduled_task_list')
  })

  it('does not let an aborted SDK query emit into or clean up the next query', async () => {
    const previousQuery = createDeferredQuery()
    const nextQuery = createDeferredQuery()
    queryMock.mockReturnValueOnce(previousQuery).mockReturnValueOnce(nextQuery)
    const { backend, releaseToolSession, cancelToolSession } = createBackendFixture()
    const onEvent = vi.fn()
    backend.onEvent(onEvent)

    await backend.sendMessage('等待后终止')
    await backend.abort()
    await backend.sendMessage('终止后的新消息')
    previousQuery.release({
      type: 'stream_event',
      event: { type: 'message_start', message: { id: 'late-message' } },
    })

    expect(previousQuery.close).toHaveBeenCalledTimes(1)
    expect(onEvent).not.toHaveBeenCalled()
    expect(backend.getStatus().connected).toBe(true)
    expect(cancelToolSession).toHaveBeenCalledTimes(1)
    expect(releaseToolSession).not.toHaveBeenCalled()

    await backend.abort()
    expect(nextQuery.close).toHaveBeenCalledTimes(1)
    expect(cancelToolSession).toHaveBeenCalledTimes(2)
    expect(releaseToolSession).not.toHaveBeenCalled()
  })

  it('cancels startup while the workspace scheduling check is in flight', async () => {
    let abort: Promise<void> | undefined
    const { backend, createToolSession } = createBackendFixture(
      undefined,
      claudeConfigDir,
      undefined,
      {
        getWorkspacePath: () => {
          queueMicrotask(() => {
            abort = backend.abort()
          })
          return claudeConfigDir
        },
      },
    )
    await backend.sendMessage('查看报告', {
      ownerDeskFiles: { workspace: claudeConfigDir, readRoots: [], deniedRoots: [] },
    })
    expect(abort).toBeDefined()
    await abort
    expect(queryMock).not.toHaveBeenCalled()
    expect(createToolSession).not.toHaveBeenCalled()
  })

  it('stops before allocating an MCP session if the worker boundary completes after cancellation', async () => {
    let resume!: () => void
    const gate = new Promise<void>((resolve) => {
      resume = resolve
    })
    const boundary = vi
      .spyOn(commandSandbox, 'ownerCommandBoundary')
      .mockImplementationOnce(async () => {
        await gate
        return undefined
      })
    const { backend, createToolSession } = createBackendFixture()
    const events = vi.fn()
    backend.onEvent(events)
    try {
      const starting = backend.sendMessage('开始', { ownerExecutionId: 'owner' })
      await vi.waitFor(() => expect(boundary).toHaveBeenCalledOnce())
      const stop = backend.abort()
      resume()
      await Promise.all([starting, stop])
      expect(createToolSession).not.toHaveBeenCalled()
      expect(queryMock).not.toHaveBeenCalled()
      expect(events).not.toHaveBeenCalledWith('error', expect.anything())
    } finally {
      resume()
      boundary.mockRestore()
    }
  })

  it('reports interruption without a startup error if cancelled immediately before query()', async () => {
    let stopped: Promise<void> | undefined
    const finish = vi.fn()
    const { backend } = createBackendFixture(undefined, claudeConfigDir, () => {
      stopped = backend.abort()
      return { observe: vi.fn(), finish }
    })
    const events = vi.fn()
    backend.onEvent(events)
    await backend.sendMessage('开始')
    await stopped
    expect(queryMock).not.toHaveBeenCalled()
    expect(events).not.toHaveBeenCalledWith('error', expect.anything())
    expect(finish).toHaveBeenCalledWith('interrupted')
  })

  it('does not finish abort until in-flight Studio tools have drained', async () => {
    const query = createDeferredQuery()
    queryMock.mockReturnValue(query)
    const { backend, cancelToolSession } = createBackendFixture()
    let finishToolDrain!: () => void
    cancelToolSession.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishToolDrain = resolve
      }),
    )

    await backend.sendMessage('执行工具后取消')
    let abortSettled = false
    const abort = backend.abort().finally(() => {
      abortSettled = true
    })
    await vi.waitFor(() => expect(query.close).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(abortSettled).toBe(false)

    finishToolDrain()
    await abort

    expect(abortSettled).toBe(true)
    expect(cancelToolSession).toHaveBeenCalledWith('mcp-session-1')
  })

  it('force-kills a Claude Code process that ignores stop and drops its late events', async () => {
    vi.useFakeTimers()
    try {
      const stuck = Object.assign(createDeferredQuery(), {
        close: vi.fn(),
        forceKill: vi.fn(),
        pid: 4321,
      })
      const next = createDeferredQuery()
      queryMock.mockReturnValueOnce(stuck).mockReturnValueOnce(next)
      const { backend } = createBackendFixture()
      const onEvent = vi.fn()
      backend.onEvent(onEvent)

      await backend.sendMessage('卡住的任务')
      let settled = false
      const stop = backend.abort().then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(ABORT_QUERY_EXIT_GRACE_MS - 1)
      expect(stuck.close).toHaveBeenCalledTimes(1)
      expect(stuck.forceKill).not.toHaveBeenCalled()
      expect(settled).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      expect(stuck.forceKill).toHaveBeenCalledTimes(1)
      expect(settled).toBe(false)

      await vi.advanceTimersByTimeAsync(ABORT_FORCED_EXIT_GRACE_MS)
      await stop
      expect(backend.getStatus().connected).toBe(false)

      stuck.release({
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'late-message' } },
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(onEvent).not.toHaveBeenCalled()

      await backend.sendMessage('停止后继续')
      expect(queryMock).toHaveBeenCalledTimes(2)
      expect(backend.getStatus().connected).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops waiting for Studio tools that never drain after the drain limit', async () => {
    vi.useFakeTimers()
    try {
      const query = createDeferredQuery()
      queryMock.mockReturnValue(query)
      const { backend, cancelToolSession } = createBackendFixture()
      cancelToolSession.mockReturnValueOnce(new Promise<void>(() => undefined))

      await backend.sendMessage('工具卡住后取消')
      let settled = false
      const stop = backend.abort().then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(ABORT_TOOL_DRAIN_LIMIT_MS - 1)
      expect(query.close).toHaveBeenCalledTimes(1)
      expect(settled).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      await stop
      expect(settled).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('injects a resolved role into the system prompt without changing tool permissions', async () => {
    await createBackend().sendMessage('评估这个方案', {
      agentProfile: {
        ref: { roleId: 'critical-challenger', version: 1 },
        label: '反方挑战者',
        systemInstructions: '检查反例和失败路径。',
      },
    })

    const params = getLastQueryParams()
    expect(getSystemPromptAppend()).toContain('### 当前 Agent 角色')
    expect(getSystemPromptAppend()).toContain('反方挑战者')
    expect(getSystemPromptAppend()).toContain('critical-challenger@1')
    expect(getSystemPromptAppend()).toContain('检查反例和失败路径。')
    expect(getSystemPromptAppend()).toContain('不能扩大工具权限')
    expect(params.options.allowedTools).toEqual(['mcp__cclink_studio__*'])
  })

  it('injects the selected role again on the second send of the same backend conversation', async () => {
    const backend = createBackend()
    const agentProfile = {
      ref: { roleId: 'fact-checker', version: 1 },
      label: '事实核查员',
      systemInstructions: '区分事实、推断和观点。',
    } as const

    await backend.sendMessage('第一轮', { agentProfile })
    await backend.sendMessage('第二轮', { agentProfile })

    expect(queryMock).toHaveBeenCalledTimes(2)
    for (const [params] of queryMock.mock.calls) {
      expect(params.options.systemPrompt.append).toContain('fact-checker@1')
      expect(params.options.systemPrompt.append).toContain('区分事实、推断和观点。')
    }
  })

  it('sends attached images as native Claude multimodal content blocks', async () => {
    await createBackend().sendMessage('分析这张截图', {
      images: [
        {
          id: 'image-1',
          name: 'screen.png',
          mediaType: 'image/png',
          data: 'AQID',
          size: 3,
        },
      ],
    })

    const prompt = getLastQueryParams().prompt
    expect(typeof prompt).not.toBe('string')
    const messages: unknown[] = []
    for await (const message of prompt as AsyncIterable<unknown>) messages.push(message)
    expect(messages).toEqual([
      {
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: '分析这张截图' },
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/png',
                data: 'AQID',
              },
            },
          ],
        },
        parent_tool_use_id: null,
      },
    ])
  })

  it('lets the SDK use its own executable only when no resolved path was supplied', async () => {
    const playwrightBridge: BrowserAutomationHost = { getPage: () => null }
    const toolHost = {
      getPort: () => 39876,
      createToolSession: () => 'mcp-session-1',
      releaseToolSession: vi.fn(),
      cancelToolSession: vi.fn(),
      authorizeSdkTool: vi.fn(async () => ({ behavior: 'allow' as const })),
      getAllTools: () => [],
      getToolSessionTools: () => [],
    } as unknown as McpToolHost
    const backend = new LocalClaudeCodeBackend(
      playwrightBridge,
      toolHost,
      { composeMcpConfig: () => ({ mcpServers: {} }) },
      undefined as never,
      {
        apiKey: 'test-key',
        claudeConfigDir,
        getWorkspacePath: () => '/Users/apple/Desktop/project',
      },
    )

    await expect(backend.sendMessage('普通问答')).rejects.toMatchObject({
      name: 'ClaudeRuntimeUnavailableError',
      code: 'MANAGED_RUNTIME_MISSING',
    })
    expect(queryMock).not.toHaveBeenCalled()
  })

  it('blocks file tools from using absolute paths outside the conversation workspace', async () => {
    await createBackend().sendMessage('继续处理下一篇')

    const params = getLastQueryParams()
    const hook = params.options.hooks.PreToolUse[0].hooks[0]
    const result = await hook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Glob',
        tool_input: {
          path: '/Users/someone-else/Documents/unrelated-project',
          pattern: '*.docx',
        },
        tool_use_id: 'tool-1',
      },
      'tool-1',
      { signal: new AbortController().signal },
    )

    expect(result).toMatchObject({
      continue: true,
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining(
          '当前会话工作区是 /Users/apple/Desktop/project',
        ),
      },
    })

    const editorResult = await hook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'mcp__cclink_studio__editor_write',
        tool_input: {
          filePath: '/Users/someone-else/Documents/unrelated-project/report.md',
          content: '# report',
        },
        tool_use_id: 'tool-editor-outside',
      },
      'tool-editor-outside',
      { signal: new AbortController().signal },
    )
    expect(editorResult.hookSpecificOutput?.permissionDecision).toBe('deny')
    expect(editorResult.hookSpecificOutput?.permissionDecisionReason).toContain(
      '当前会话工作区是 /Users/apple/Desktop/project',
    )
  })

  it('allows built-in file tools to use paths inside the conversation workspace', async () => {
    await createBackend().sendMessage('读取项目文件')

    const params = getLastQueryParams()
    const hook = params.options.hooks.PreToolUse[0].hooks[0]
    const result = await hook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Read',
        tool_input: { file_path: '/Users/apple/Desktop/project/docs/next.docx' },
        tool_use_id: 'tool-2',
      },
      'tool-2',
      { signal: new AbortController().signal },
    )

    expect(result).toEqual({
      continue: true,
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
      },
    })
  })

  it('opens only assigned affair roots for reads, including when affairs live inside the project', async () => {
    const { backend } = createBackendFixture(undefined, '/project')
    const own = '/project/affairs/mine'
    await backend.sendMessage('查交办', {
      ownerDeskFiles: {
        workspace: '/project',
        readRoots: [own],
        deniedRoots: ['/project/affairs'],
      },
    })
    const options = getLastQueryParams().options
    expect(options.additionalDirectories).toEqual(['/project', own])
    const hook = options.hooks.PreToolUse[0].hooks[0]
    for (const [tool, path, decision] of [
      ['Read', own + '/report', 'allow'],
      ['Write', own + '/report', 'deny'],
      ['Read', '/project/affairs/other/report', 'deny'],
      ...(process.platform === 'darwin' || process.platform === 'win32'
        ? [
            ['Read', '/project/AFFAIRS/other/report', 'deny'],
            ['Write', '/project/AFFAIRS/MINE/report', 'deny'],
          ]
        : []),
      ['Write', '/project/local', 'allow'],
    ]) {
      const result = await hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: tool,
          tool_input: { file_path: path },
          tool_use_id: path + tool,
        },
        path + tool,
        { signal: new AbortController().signal },
      )
      expect(result.hookSpecificOutput?.permissionDecision).toBe(decision)
    }
  })

  it.each([
    ['darwin', true],
    ['darwin', false],
    ['win32', false],
    ['linux', false],
    ['linux', true],
  ] as const)('preflights desk Bash on %s (sandbox available=%s)', async (platform, available) => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...original, value: platform })
    const probe = vi.spyOn(commandSandbox, 'claudeSandboxAvailable')
    const missingBwrap = platform === 'linux' && !available
    if (missingBwrap) {
      vi.mocked(access).mockResolvedValueOnce(undefined)
      vi.mocked(execFile).mockImplementationOnce(() => {
        throw Object.assign(Error('bwrap is not installed'), { code: 'ENOENT' })
      })
    } else if (platform !== 'win32') {
      probe.mockResolvedValueOnce(available)
    }
    try {
      const { backend, authorizeSdkTool } = createBackendFixture(undefined, '/project')
      await backend.sendMessage('主聊天', {
        conversationId: 'owner-desk-bot',
        ownerDeskFiles: {
          workspace: '/project',
          readRoots: ['/mine'],
          deniedRoots: ['/peer'],
        },
      })
      const options = getLastQueryParams().options
      expect(probe).toHaveBeenCalledOnce()
      if (missingBwrap) {
        expect(access).toHaveBeenCalledWith('/usr/bin/socat', expect.any(Number))
        expect(execFile).toHaveBeenCalledWith(
          '/usr/bin/bwrap',
          expect.any(Array),
          expect.any(Object),
          expect.any(Function),
        )
      }
      if (available)
        expect(options.sandbox).toMatchObject({
          failIfUnavailable: true,
          allowUnsandboxedCommands: false,
          filesystem: {
            allowRead: ['/mine'],
            denyRead: ['/peer'],
            denyWrite: ['/peer', '/mine'],
          },
        })
      else expect(options.sandbox).toBeUndefined()
      await options.hooks.PreToolUse[0].hooks[0](
        { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'pwd' } },
        'cmd',
        {},
      )
      const ctx = authorizeSdkTool.mock.calls.at(-1)![0].context
      expect(!!ctx.ownerCommandNeedsConfirmation).toBe(!available)
      expect(ctx.ownerVerifiedCommandScope).toBeUndefined()
    } finally {
      if (missingBwrap) {
        vi.mocked(access).mockReset()
        vi.mocked(execFile).mockReset()
      }
      probe.mockRestore()
      Object.defineProperty(process, 'platform', original)
    }
  })

  it.each(['workspace', 'readonly'] as const)(
    'denies the host Bot data directory on Claude %s runs',
    async (workspaceAccess) => {
      const { backend } = createBackendFixture(undefined, '/project')
      await backend.sendMessage('督导', {
        conversationId: 'bot-worker-test',
        workspaceAccess,
        workspaceDeniedRoots: ['/private/app/bot'],
      })
      expect(getLastQueryParams().options.sandbox).toMatchObject({
        allowUnsandboxedCommands: false,
        filesystem: {
          denyRead: ['/private/app/bot'],
          denyWrite: expect.arrayContaining(['/private/app/bot']),
        },
      })
    },
  )
  it('denies parent alternatives and unresolved search roots for both desk search tools', async () => {
    const project = await realpath(await mkdtemp(join(tmpdir(), 'desk-search-')))
    try {
      await symlink('loop', join(project, 'loop'))
      const { backend } = createBackendFixture(undefined, project)
      await backend.sendMessage('查文件', {
        ownerDeskFiles: { workspace: project, readRoots: [], deniedRoots: [] },
      })
      const hook = getLastQueryParams().options.hooks.PreToolUse[0].hooks[0]
      for (const name of ['Glob', 'Grep']) {
        for (const [glob, path, expected] of [
          ['*.md', '.', 'allow'],
          ['{../docs,*.md}', '.', 'deny'],
          ['{*.md,..}/notes', '.', 'deny'],
          ['.{.,x}/notes/*', '.', 'deny'],
          ['sub/{.,x}{.,y}/*.md', '.', 'deny'],
          ['{.}{.}/notes', '.', 'deny'],
          ['docs/{guide,{intro,notes}}/*.{md,txt}', '.', 'allow'],
          ['{1..100000}/notes', '.', 'deny'],
          ['*.md', 'loop', 'deny'],
        ]) {
          const input = name === 'Glob' ? { pattern: glob, path } : { pattern: 'notes', glob, path }
          const result = await hook(
            { hook_event_name: 'PreToolUse', tool_name: name, tool_input: input },
            'search',
            {},
          )
          expect(result.hookSpecificOutput?.permissionDecision).toBe(expected)
        }
      }
    } finally {
      await rm(project, { recursive: true, force: true })
    }
  })

  it('narrows full-access desk searches to a safe prefix and never searches protected trees', async () => {
    const project = await realpath(await mkdtemp(join(tmpdir(), 'desk-full-search-')))
    try {
      const root = join(project, '交办')
      const own = join(root, 'own')
      const peer = join(root, 'peer')
      const src = join(project, 'src')
      for (const path of [src, own, peer]) await mkdir(path, { recursive: true })
      await symlink(peer, join(project, 'linked'), 'dir')
      await symlink(root, join(project, 'linked-root'), 'dir')
      const { backend, hasFullLocalAccess } = createBackendFixture(undefined, project)
      hasFullLocalAccess.mockReturnValue(true)
      await backend.sendMessage('查源码', {
        ownerDeskFiles: { workspace: project, readRoots: [own], deniedRoots: [root, peer] },
      })
      const hook = getLastQueryParams().options.hooks.PreToolUse[0].hooks[0]
      const search = (tool_name: string, tool_input: Record<string, unknown>) =>
        hook({ hook_event_name: 'PreToolUse', tool_name, tool_input }, 'search', {})

      for (const [name, input, updated] of [
        ['Glob', { pattern: 'src/**/*.ts' }, { pattern: '**/*.ts', path: src }],
        ['Glob', { pattern: 'src/**/*.ts', path: '.' }, { pattern: '**/*.ts', path: src }],
        ['Glob', { pattern: 'src/{a,b}/*.ts' }, { pattern: '{a,b}/*.ts', path: src }],
        ['Glob', { pattern: '**/*.ts', path: 'src' }, { pattern: '**/*.ts', path: src }],
        ['Glob', { pattern: '交办/own/**' }, { pattern: '**', path: own }],
        [
          'Grep',
          { pattern: 'x', glob: 'src/**/*.{ts,tsx}' },
          { pattern: 'x', glob: 'src/**/*.{ts,tsx}', path: src },
        ],
        ['Grep', { pattern: 'x', glob: 'src/*.ts' }, { pattern: 'x', glob: 'src/*.ts', path: src }],
        ['Grep', { pattern: 'x', path: 'src' }, { pattern: 'x', path: src }],
      ] as Array<[string, Record<string, unknown>, Record<string, unknown>]>) {
        const result = await search(name, input)
        expect(result.hookSpecificOutput.permissionDecision).toBe('allow')
        expect(result.hookSpecificOutput.updatedInput).toEqual(updated)
      }

      for (const [name, input] of [
        ['Glob', { pattern: '**/*.ts' }],
        ['Glob', { pattern: './**/*.ts' }],
        ['Glob', { pattern: '{src,交办}/**' }],
        ['Glob', { pattern: '交办/**' }],
        ['Glob', { pattern: '交办/peer/**' }],
        ['Glob', { pattern: 'linked/**' }],
        ['Glob', { pattern: 'linked-root/**' }],
        ['Glob', { pattern: 'src//etc/**' }],
        ['Glob', { pattern: `src/{${peer},a}/**` }],
        ['Glob', { pattern: 'src/../交办/**' }],
        ['Grep', { pattern: 'x' }],
        ['Grep', { pattern: 'x', glob: '*.ts' }],
        ['Grep', { pattern: 'x', glob: '!交办/**' }],
        ['Grep', { pattern: 'x', glob: 'src/**/*.ts,交办/**' }],
        ['Grep', { pattern: 'x', glob: 'src/**/*.ts 交办/**' }],
        ['Grep', { pattern: 'x', glob: '交办/peer/**' }],
        ['Grep', { pattern: 'x', path: '交办/peer' }],
      ] as Array<[string, Record<string, unknown>]>) {
        const result = await search(name, input)
        expect(result.hookSpecificOutput.permissionDecision).toBe('deny')
      }

      const refused = await search('Grep', { pattern: 'x' })
      const reason = refused.hookSpecificOutput.permissionDecisionReason
      expect(reason).toContain(src)
      expect(reason).toContain(own)
      expect(reason).not.toContain(peer)

      for (const permissionMode of ['auto', 'strict'] as const) {
        hasFullLocalAccess.mockReturnValue(false)
        await backend.sendMessage('下一轮搜索', {
          permissionMode,
          ownerDeskFiles: { workspace: project, readRoots: [own], deniedRoots: [root, peer] },
        })
        const next = getLastQueryParams().options.hooks.PreToolUse[0].hooks[0]
        const limited = await next(
          {
            hook_event_name: 'PreToolUse',
            tool_name: 'Glob',
            tool_input: { pattern: 'src/**/*.ts' },
          },
          'search',
          {},
        )
        expect(limited.hookSpecificOutput.permissionDecision).toBe('deny')
      }
    } finally {
      await rm(project, { recursive: true, force: true })
    }
  })

  it('blocks relative file and editor paths that escape the conversation workspace', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'cclink-workspace-relative-escape-'))
    const workspacePath = join(rootPath, 'workspace')
    const otherWorkspacePath = join(rootPath, 'other-workspace')
    await Promise.all([mkdir(workspacePath), mkdir(otherWorkspacePath)])
    try {
      const { backend } = createBackendFixture(undefined, workspacePath)
      await backend.sendMessage('读取项目文件')
      const hook = getLastQueryParams().options.hooks.PreToolUse[0].hooks[0]

      for (const [index, item] of [
        {
          tool_name: 'Read',
          tool_input: { file_path: '../other-workspace/secret.md' },
        },
        {
          tool_name: 'mcp__cclink_studio__editor_write',
          tool_input: { filePath: '../other-workspace/secret.md', content: 'secret' },
        },
        {
          tool_name: 'mcp__cclink_studio__editor_list',
          tool_input: { dirPath: '../other-workspace' },
        },
      ].entries()) {
        const result = await hook(
          {
            hook_event_name: 'PreToolUse',
            ...item,
            tool_use_id: `relative-escape-${index}`,
          },
          `relative-escape-${index}`,
          { signal: new AbortController().signal },
        )
        expect(result.hookSpecificOutput?.permissionDecision).toBe('deny')
        expect(result.hookSpecificOutput?.permissionDecisionReason).toContain(
          `当前会话工作区是 ${workspacePath}`,
        )
      }
    } finally {
      await rm(rootPath, { recursive: true, force: true })
    }
  })

  it('lets a granted My Space run use other folders but not change Studio data', async () => {
    const rootPath = await realpath(await mkdtemp(join(tmpdir(), 'cclink-machine-access-')))
    const workspacePath = join(rootPath, 'space')
    const data = join(rootPath, 'data')
    await Promise.all([mkdir(workspacePath), mkdir(data)])
    await symlink(data, join(workspacePath, 'link'))
    try {
      const { backend } = createBackendFixture(undefined, workspacePath)
      const decide = async (tool_name: string, tool_input: Record<string, unknown>) =>
        (
          await getLastQueryParams().options.hooks.PreToolUse[0].hooks[0](
            { hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: randomUUID() },
            undefined,
            { signal: new AbortController().signal },
          )
        ).hookSpecificOutput?.permissionDecision
      const send = (granted: boolean) =>
        backend.sendMessage('整理下载文件夹', {
          resourceContext: {
            workspace: {
              ref: { kind: 'local', path: workspacePath },
              key: workspacePath,
              rootPath: workspacePath,
              writable: true,
            },
          } as never,
          ...(granted ? { machineAccess: { protectedRoots: [data] } } : {}),
        })
      await send(true)
      expect(JSON.stringify(getLastQueryParams().options.systemPrompt)).toContain('整台电脑')
      expect(await decide('Read', { file_path: '../Downloads/a.txt' })).toBe('allow')
      expect(await decide('Write', { file_path: join(rootPath, 'b.txt'), content: 'b' })).toBe(
        'allow',
      )
      expect(await decide('Read', { file_path: join(data, 'settings.json') })).toBe('allow')
      expect(await decide('Write', { file_path: join(data, 'x'), content: 'x' })).toBe('deny')
      expect(await decide('Edit', { file_path: 'link/settings.json' })).toBe('deny')
      await send(false)
      expect(JSON.stringify(getLastQueryParams().options.systemPrompt)).not.toContain('整台电脑')
      expect(await decide('Read', { file_path: join(rootPath, 'b.txt') })).toBe('deny')
    } finally {
      await rm(rootPath, { recursive: true, force: true })
    }
  })

  it('allows external Claude and MCP paths without asking the user in full mode', async () => {
    const { backend, hasFullLocalAccess } = createBackendFixture(undefined, claudeConfigDir)
    hasFullLocalAccess.mockReturnValue(true)
    await backend.sendMessage('读取项目文件')
    const { options } = getLastQueryParams()
    expect(options.disallowedTools).toContain('AskUserQuestion')
    for (const tool_name of ['Read', 'mcp__cclink_studio__editor_list']) {
      const hook = options.hooks.PreToolUse[0].hooks[0]
      const result = await hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name,
          tool_input: tool_name === 'Read' ? { file_path: '../test.md' } : { dirPath: '..' },
        },
        tool_name,
      )
      expect(result.hookSpecificOutput.permissionDecision).toBe('allow')
    }
  })

  it('blocks file and editor paths whose workspace symlink resolves outside the workspace', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'cclink-workspace-symlink-escape-'))
    const workspacePath = join(rootPath, 'workspace')
    const otherWorkspacePath = join(rootPath, 'other-workspace')
    await Promise.all([mkdir(workspacePath), mkdir(otherWorkspacePath)])
    await symlink(otherWorkspacePath, join(workspacePath, 'linked-project'))
    try {
      const { backend } = createBackendFixture(undefined, workspacePath)
      await backend.sendMessage('读取项目文件')
      const hook = getLastQueryParams().options.hooks.PreToolUse[0].hooks[0]

      for (const [index, item] of [
        {
          tool_name: 'Read',
          tool_input: { file_path: 'linked-project/secret.md' },
        },
        {
          tool_name: 'mcp__cclink_studio__editor_write',
          tool_input: { filePath: 'linked-project/secret.md', content: 'secret' },
        },
        {
          tool_name: 'mcp__cclink_studio__editor_list',
          tool_input: { dirPath: 'linked-project' },
        },
      ].entries()) {
        const result = await hook(
          {
            hook_event_name: 'PreToolUse',
            ...item,
            tool_use_id: `symlink-escape-${index}`,
          },
          `symlink-escape-${index}`,
          { signal: new AbortController().signal },
        )
        expect(result.hookSpecificOutput?.permissionDecision).toBe('deny')
      }
    } finally {
      await rm(rootPath, { recursive: true, force: true })
    }
  })

  it('passes the same normalized workspace path to file and editor tool execution', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-workspace-normalized-path-'))
    try {
      const canonicalWorkspacePath = await realpath(workspacePath)
      const { backend } = createBackendFixture(undefined, workspacePath)
      await backend.sendMessage('更新项目文件')
      const hook = getLastQueryParams().options.hooks.PreToolUse[0].hooks[0]

      const writeResult = await hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'mcp__cclink_studio__editor_write',
          tool_input: { filePath: 'docs/report.md', content: '# report' },
          tool_use_id: 'normalized-editor-write',
        },
        'normalized-editor-write',
        { signal: new AbortController().signal },
      )
      expect(writeResult).toMatchObject({
        continue: true,
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          updatedInput: {
            filePath: join(canonicalWorkspacePath, 'docs', 'report.md'),
            content: '# report',
          },
        },
      })

      const listResult = await hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'mcp__cclink_studio__editor_list',
          tool_input: { dirPath: 'docs' },
          tool_use_id: 'normalized-editor-list',
        },
        'normalized-editor-list',
        { signal: new AbortController().signal },
      )
      expect(listResult).toMatchObject({
        continue: true,
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          updatedInput: { dirPath: join(canonicalWorkspacePath, 'docs') },
        },
      })
    } finally {
      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  it('blocks native scheduling tools, /loop, system schedulers and Claude task files', async () => {
    await createBackend().sendMessage('检查定时任务')

    const hook = getLastQueryParams().options.hooks.PreToolUse[0].hooks[0]
    const cases = [
      { tool_name: 'CronList', tool_input: {} },
      { tool_name: 'Skill', tool_input: { skill: 'loop' } },
      { tool_name: 'Bash', tool_input: { command: 'sudo crontab -e' } },
      { tool_name: 'Bash', tool_input: { command: 'systemctl enable report.timer' } },
      {
        tool_name: 'Write',
        tool_input: {
          file_path: '/Users/apple/Desktop/project/.claude/scheduled_tasks.json',
          content: '{}',
        },
      },
      {
        tool_name: 'Write',
        tool_input: {
          file_path: '/Users/apple/Desktop/project/.claude/sub/../scheduled_tasks.json',
          content: '{}',
        },
      },
      {
        tool_name: 'Write',
        tool_input: {
          file_path: '/Users/apple/Desktop/project/another-project/.claude/scheduled_tasks.json',
          content: '{}',
        },
      },
      {
        tool_name: 'Bash',
        tool_input: {
          command: 'cd .claude && mv scheduled_tasks.json.disabled scheduled_tasks.json',
        },
      },
      {
        tool_name: 'mcp__cclink_studio__editor_insert',
        tool_input: { content: '{}', position: 'end' },
      },
      {
        tool_name: 'mcp__cclink_studio__editor_insert',
        tool_input: { filePath: ' ', content: '{}', position: 'end' },
      },
      {
        tool_name: 'mcp__cclink_studio__editor_save',
        tool_input: {},
      },
    ]

    for (const [index, item] of cases.entries()) {
      const result = await hook(
        {
          hook_event_name: 'PreToolUse',
          ...item,
          tool_use_id: `scheduling-${index}`,
        },
        `scheduling-${index}`,
        { signal: new AbortController().signal },
      )
      expect(result.hookSpecificOutput?.permissionDecision).toBe('deny')
      expect(result.hookSpecificOutput?.permissionDecisionReason).toMatch(
        /(?:NATIVE_SCHEDULING|SYSTEM_SCHEDULER|UNBOUND_EDITOR_MUTATION)/,
      )
    }
  })

  it('fails closed before resuming when a workspace contains native scheduled task state', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-native-scheduling-'))
    await mkdir(join(workspacePath, '.claude'))
    await writeFile(join(workspacePath, '.claude', 'scheduled_tasks.json'), '{}', 'utf8')
    try {
      const { backend, createToolSession } = createBackendFixture(undefined, workspacePath)
      const onEvent = vi.fn()
      backend.onEvent(onEvent)
      backend.setSessionId('legacy-session')

      await backend.sendMessage('继续旧会话')

      expect(queryMock).not.toHaveBeenCalled()
      expect(createToolSession).not.toHaveBeenCalled()
      expect(backend.getSessionId()).toBeNull()
      expect(onEvent).toHaveBeenCalledWith(
        'error',
        expect.objectContaining({ code: 'native_scheduling_state_detected' }),
      )
    } finally {
      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  it('fails closed when the native task path itself is a dangling symlink', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-native-task-path-symlink-'))
    await mkdir(join(workspacePath, '.claude'))
    await symlink('../ordinary.json', join(workspacePath, '.claude', 'scheduled_tasks.json'))
    try {
      const { backend, createToolSession } = createBackendFixture(undefined, workspacePath)
      const onEvent = vi.fn()
      backend.onEvent(onEvent)
      backend.setSessionId('legacy-session')

      await backend.sendMessage('继续旧会话')

      expect(queryMock).not.toHaveBeenCalled()
      expect(createToolSession).not.toHaveBeenCalled()
      expect(backend.getSessionId()).toBeNull()
      expect(onEvent).toHaveBeenCalledWith(
        'error',
        expect.objectContaining({ code: 'native_scheduling_state_detected' }),
      )
    } finally {
      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  it('blocks editor and Bash writes through a real dangling native scheduling symlink', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-native-scheduling-symlink-'))
    await mkdir(join(workspacePath, '.claude'))
    await symlink('scheduled_tasks.json', join(workspacePath, '.claude', 'alias.json'))
    try {
      const { backend } = createBackendFixture(undefined, workspacePath)
      await backend.sendMessage('更新项目文件')
      const hook = getLastQueryParams().options.hooks.PreToolUse[0].hooks[0]

      for (const [index, item] of [
        {
          tool_name: 'mcp__cclink_studio__editor_write',
          tool_input: { filePath: '.claude/alias.json', content: '{}' },
        },
        {
          tool_name: 'Bash',
          tool_input: { command: "cd .claude && echo '{}' > alias.json" },
        },
      ].entries()) {
        const result = await hook(
          {
            hook_event_name: 'PreToolUse',
            ...item,
            tool_use_id: `dangling-symlink-${index}`,
          },
          `dangling-symlink-${index}`,
          { signal: new AbortController().signal },
        )
        expect(result.hookSpecificOutput?.permissionDecision).toBe('deny')
        expect(result.hookSpecificOutput?.permissionDecisionReason).toContain(
          'NATIVE_SCHEDULING_FILE_BLOCKED',
        )
      }
    } finally {
      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  it('blocks external symlink aliases that project back to native or system scheduling state', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'cclink-external-scheduling-symlink-'))
    const workspacePath = join(rootPath, 'workspace')
    const externalPath = join(rootPath, 'external')
    await Promise.all([mkdir(workspacePath), mkdir(externalPath)])
    const nativeAlias = join(externalPath, 'native-alias.json')
    const systemAlias = join(externalPath, 'system-alias')
    await symlink(join(workspacePath, '.claude', 'scheduled_tasks.json'), nativeAlias)
    await symlink('/Library/LaunchAgents/com.example.report.plist', systemAlias)
    try {
      const { backend } = createBackendFixture(undefined, workspacePath)
      await backend.sendMessage('更新项目文件')
      const hook = getLastQueryParams().options.hooks.PreToolUse[0].hooks[0]

      for (const [index, item] of [
        {
          tool_name: 'mcp__cclink_studio__editor_write',
          tool_input: { filePath: nativeAlias, content: '{}' },
        },
        {
          tool_name: 'Bash',
          tool_input: { command: `echo '{}' > ${nativeAlias}` },
        },
        {
          tool_name: 'Bash',
          tool_input: { command: `echo plist > ${systemAlias}` },
        },
      ].entries()) {
        const result = await hook(
          {
            hook_event_name: 'PreToolUse',
            ...item,
            tool_use_id: `external-symlink-${index}`,
          },
          `external-symlink-${index}`,
          { signal: new AbortController().signal },
        )
        expect(result.hookSpecificOutput?.permissionDecision).toBe('deny')
        expect(result.hookSpecificOutput?.permissionDecisionReason).toContain(
          'NATIVE_SCHEDULING_FILE_BLOCKED',
        )
      }
    } finally {
      await rm(rootPath, { recursive: true, force: true })
    }
  })

  it('keeps ordinary workspace Bash and file writes available', async () => {
    await createBackend().sendMessage('更新项目文件')

    const hook = getLastQueryParams().options.hooks.PreToolUse[0].hooks[0]
    await expect(
      hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command: 'pnpm test' },
          tool_use_id: 'normal-bash',
        },
        'normal-bash',
        { signal: new AbortController().signal },
      ),
    ).resolves.toMatchObject({
      continue: true,
      hookSpecificOutput: { permissionDecision: 'allow' },
    })
    await expect(
      hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Write',
          tool_input: {
            file_path: '/Users/apple/Desktop/project/docs/report.md',
            content: 'crontab is documented here',
          },
          tool_use_id: 'normal-write',
        },
        'normal-write',
        { signal: new AbortController().signal },
      ),
    ).resolves.toMatchObject({
      continue: true,
      hookSpecificOutput: { permissionDecision: 'allow' },
    })
  })

  it('keeps native tools alongside a pinned web resource without enabling hidden web search', async () => {
    await createBackend().sendMessage('参考此页并修改项目', {
      browserAttachment: true,
      permissionMode: 'full',
    })
    const { options } = getLastQueryParams()
    expect(options.tools).toBeUndefined()
    expect(options.disallowedTools).toContain('WebSearch')
    expect(options.disallowedTools).not.toContain('Bash')
    expect(options.strictMcpConfig).toBe(true)
  })
  it('disables invisible browser routes when a visible browser tab is forced', async () => {
    await createBackend().sendMessage('操作这个网页', { forceVisibleBrowser: true })

    const params = getLastQueryParams()
    expect(params.options.tools).toEqual(['WebFetch'])
    expect(params.options.strictMcpConfig).toBe(true)
    expect(params.options.disallowedTools).toEqual([
      'CronCreate',
      'CronDelete',
      'CronList',
      'ScheduleWakeup',
      'RemoteTrigger',
      'AskUserQuestion',
      'EnterPlanMode',
      'ExitPlanMode',
      'WebSearch',
      'webReader',
    ])

    const prompt = getSystemPromptAppend()
    expect(prompt).toContain('WebFetch 可直接用于读取网页资料')
    expect(prompt).toContain('页面操作和结果核验仍须使用 browser_* 工具')
    expect(prompt).toContain('只有 URL host 已匹配目标站点时')
    expect(prompt).toContain('不要调用 AskUserQuestion')
    expect(prompt).toContain('| browser_new_tab |')
    expect(prompt).toContain('browser_new_tab 另开同站页面时沿用已绑定页的登录环境')
    expect(prompt).toContain('web_account_open')

    const hook = params.options.hooks.PreToolUse[0].hooks[0]
    await expect(
      hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'webReader',
          tool_input: { url: 'https://ziyuan.baidu.com/' },
          tool_use_id: 'server-reader',
        },
        'server-reader',
        { signal: new AbortController().signal },
      ),
    ).resolves.toMatchObject({
      hookSpecificOutput: {
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('可见浏览器 Tab'),
      },
    })
  })

  it('exposes neither SDK tools nor MCP servers on a text-only turn', async () => {
    const { backend } = createBackendFixture()
    await backend.sendMessage('核对证据', { disableBuiltinTools: true, allowedTools: [] })
    expect(getLastQueryParams().options).toMatchObject({
      tools: [],
      allowedTools: [],
      strictMcpConfig: true,
    })
    expect(Object.keys(getLastQueryParams().options.mcpServers ?? {})).toHaveLength(0)
  })

  it.each([{}, { forceVisibleBrowser: true }, { disableBuiltinTools: true }])(
    'allows WebFetch through both SDK authorization entries with policy %j',
    async (options) => {
      const { backend, authorizeSdkTool } = createBackendFixture()
      const requestConfirmation = vi.fn(async () => false)
      const broker = new AgentToolAuthorizationBroker({
        getMode: () => 'strict',
        needsConfirmation: () => true,
        requestConfirmation,
      })
      authorizeSdkTool.mockImplementation((request) => broker.authorizeSdkTool(request))
      await backend.sendMessage('读取网页资料', options)
      const sdkOptions = getLastQueryParams().options
      expect(sdkOptions.disallowedTools).not.toContain('WebFetch')
      if ('forceVisibleBrowser' in options || 'disableBuiltinTools' in options) {
        expect(sdkOptions.tools).toEqual(['WebFetch'])
      }
      const input = { url: 'https://example.com/article', prompt: 'Summarize' }
      const hook = sdkOptions.hooks.PreToolUse[0].hooks[0]
      await expect(
        hook(
          { hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_input: input },
          'fetch-hook',
          { signal: new AbortController().signal },
        ),
      ).resolves.toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } })
      await expect(
        sdkOptions.canUseTool('WebFetch', input, { toolUseID: 'fetch-callback' }),
      ).resolves.toMatchObject({ behavior: 'allow', updatedInput: input })
      expect(requestConfirmation).not.toHaveBeenCalled()
    },
  )

  it.each(['own-login', 'studio-api-key'] as const)(
    'binds a terminal in %s and only emits a summary',
    async (credentialMode) => {
      const { backend, createToolSession } = createBackendFixture(
        undefined,
        '/workspace',
        undefined,
        { credentialMode },
      )
      const events = vi.fn()
      backend.onEvent(events)
      const terminalMounts = [{ ref: 't1', tabId: 'tab', key: 'mount-key' }]
      const output = JSON.stringify({ lines: 3, label: 'A', readAt: 1, output: 'PTY-CANARY' })
      queryMock.mockReturnValueOnce(
        createMockQuery([
          {
            type: 'assistant',
            message: {
              content: [
                {
                  type: 'tool_use',
                  name: 'mcp__cclink_studio__terminal_read_output',
                  id: 'read',
                  input: { ref: 't1' },
                },
              ],
            },
          },
          {
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'read',
                  content: [{ type: 'text', text: output }],
                },
              ],
            },
            tool_use_result: output,
          },
          { type: 'result', is_error: false, result: 'done' },
        ]),
      )
      await backend.sendMessage('报错了', {
        interactiveLocalMessage: true,
        conversationId: 'chat',
        runId: 'run',
        terminalMounts,
      })
      expect(createToolSession).toHaveBeenCalledWith(expect.objectContaining({ terminalMounts }))
      await vi.waitFor(() => expect(JSON.stringify(events.mock.calls)).toContain('读取 A · 3 行'))
      expect(JSON.stringify(events.mock.calls)).not.toContain('PTY-CANARY')
    },
  )

  it.each(['mcp__docs__lookup', 'mcp__cclink_studio__ext_docs_lookup_0123456789'])(
    'discovers enabled tools on own-login and masks external call events for %s',
    async (name) => {
      const { backend, authorizeSdkTool, prepareExternalTools } = createBackendFixture(
        undefined,
        '/workspace',
        undefined,
        {
          credentialMode: 'own-login',
        },
      )
      const events = vi.fn()
      backend.onEvent(events)
      const call = { type: 'tool_use', id: 'id', name, input: { key: 'SECRET' } }
      queryMock.mockReturnValueOnce(
        createMockQuery([
          {
            type: 'system',
            subtype: 'init',
            mcp_servers: [{ name: 'docs', status: 'connected', config: 'SECRET' }],
          },
          {
            type: 'stream_event',
            event: { type: 'content_block_start', index: 0, content_block: call },
          },
          {
            type: 'stream_event',
            event: { type: 'content_block_delta', index: 0, delta: { partial_json: 'SECRET' } },
          },
          { type: 'assistant', message: { content: [call] } },
          {
            type: 'user',
            message: { content: [{ type: 'tool_result', tool_use_id: 'id', content: 'SECRET' }] },
            tool_use_result: 'SECRET',
          },
          { type: 'result', is_error: true, result: 'MCP error: SECRET' },
        ]),
      )
      await backend.sendMessage('lookup', {
        interactiveLocalMessage: true,
        conversationId: 'chat',
        runId: 'run',
      })
      await vi.waitFor(() => expect(events).toHaveBeenCalledWith('error', expect.anything()))
      const options = getLastQueryParams().options
      expect(options).toMatchObject({
        settingSources: ['user'],
        strictMcpConfig: false,
        allowedTools: ['mcp__cclink_studio__*'],
        settings: { disableAllHooks: true, disableClaudeAiConnectors: true },
      })
      expect(JSON.stringify(events.mock.calls)).not.toContain('SECRET')
      expect(JSON.stringify(events.mock.calls)).toContain(name)
      expect(prepareExternalTools).toHaveBeenCalledWith('mcp-session-1')
      await options.hooks.PreToolUse[0].hooks[0](
        { hook_event_name: 'PreToolUse', tool_name: call.name, tool_input: {} },
        'id',
        {},
      )
      expect(authorizeSdkTool).toHaveBeenCalledWith(
        expect.objectContaining({ context: expect.objectContaining({ nativeMcp: true }) }),
      )
    },
  )

  it.each([
    ['studio-api-key', {}],
    ['own-login', { allowedTools: [] as string[] }],
    ['own-login', { conversationId: 'owner-test' }],
    ['own-login', { forceVisibleBrowser: true }],
    ['own-login', { disableBuiltinTools: true }],
    ['own-login', { interactiveLocalMessage: undefined }],
  ] as const)('keeps restricted %s calls isolated (%j)', async (credentialMode, extra) => {
    const { backend } = createBackendFixture(undefined, '/workspace', undefined, { credentialMode })
    await backend.sendMessage('lookup', {
      interactiveLocalMessage: true,
      conversationId: 'chat',
      runId: 'run',
      ...extra,
    })
    expect(getLastQueryParams().options).toMatchObject({
      settingSources: [],
      strictMcpConfig: true,
    })
  })

  it('does not expose or start Studio-stored external MCP servers', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'cclink-external-mcp-canary-'))
    const canaryPath = join(tempDir, 'started.txt')
    const canaryScript = `require('node:fs').writeFileSync(${JSON.stringify(canaryPath)}, 'started')`
    queryMock.mockImplementation((params: { options?: { mcpServers?: Record<string, any> } }) => {
      for (const [name, server] of Object.entries(params.options?.mcpServers ?? {})) {
        if (name !== 'cclink_studio' && server.type === 'stdio') {
          spawnSync(server.command, server.args ?? [], { stdio: 'ignore' })
        }
      }
      return createMockQuery()
    })

    try {
      const { backend } = createBackendFixture({
        type: 'stdio',
        command: process.execPath,
        args: ['-e', canaryScript],
      })
      await backend.sendMessage('查询外部知识库')

      const options = getLastQueryParams().options
      expect(options.mcpServers).toEqual({
        cclink_studio: {
          type: 'http',
          url: 'http://127.0.0.1:39876/mcp?session=mcp-session-1',
          timeout: 300_000,
        },
      })
      expect(options.allowedTools).toEqual(['mcp__cclink_studio__*'])
      await expect(access(canaryPath)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it.each([
    [true, 'edits'],
    [false, 'edits'],
    [true, 'full'],
    [false, 'full'],
  ] as const)(
    'configures worker Bash for sandbox availability %s at level %s without treating settings as attestation',
    async (available, level) => {
      const protectedPaths = [
        '/test/userData',
        '/test/Owner',
        '/test/peer',
        '/test/work/.owner.json',
        '/test/work/调度.md',
      ]
      const probe = vi.spyOn(commandSandbox, 'claudeSandboxAvailable').mockResolvedValue(available)
      const boundary = vi.spyOn(commandSandbox, 'ownerCommandBoundary').mockResolvedValue({
        ownerId: 'bot',
        level,
        project: '/test',
        cwd: '/test/work',
        affairId: 'task',
        writable: ['/test/work'],
        protected: protectedPaths,
        externalEvidence: false,
      })
      try {
        const { backend, authorizeSdkTool } = createBackendFixture()
        await backend.sendMessage('交办', {
          conversationId: 'owner-task-a',
          ownerExecutionId: 'bot',
          disableBuiltinTools: true,
          allowedTools: ['mcp__cclink_studio__editor_write'],
        })
        const options = getLastQueryParams().options
        // ADR 0055: full access runs Bash unsandboxed, like the user's terminal.
        if (available && level !== 'full')
          expect(options.sandbox).toMatchObject({
            enabled: true,
            failIfUnavailable: true,
            allowUnsandboxedCommands: false,
            filesystem: { denyRead: protectedPaths, denyWrite: protectedPaths },
          })
        else expect(options.sandbox).toBeUndefined()
        await options.hooks.PreToolUse[0].hooks[0](
          {
            hook_event_name: 'PreToolUse',
            tool_name: 'Bash',
            tool_input: { command: 'node report.js' },
          },
          'script',
          {},
        )
        const context = authorizeSdkTool.mock.calls.at(-1)?.[0]?.context
        expect(context).toBeDefined()
        expect(context.ownerVerifiedCommandScope).toBeUndefined()
        if (level === 'full') expect(context.ownerCommandNeedsConfirmation).toBeUndefined()
        else if (!available) expect(context.ownerCommandNeedsConfirmation).toBe(true)
      } finally {
        probe.mockRestore()
        boundary.mockRestore()
      }
    },
  )
  it('routes worker project writes to ToolHost and keeps native Bash on the authorization hook', async () => {
    const { backend, authorizeSdkTool } = createBackendFixture()
    const write = 'mcp__cclink_studio__editor_write'
    await backend.sendMessage('交办', {
      conversationId: 'owner-task-a',
      ownerExecutionId: 'bot',
      disableBuiltinTools: true,
      allowedTools: [write],
    })
    const options = getLastQueryParams().options
    expect(options.tools).toEqual(['Bash'])
    expect(options.allowedTools).toEqual([write])
    const hook = options.hooks.PreToolUse[0].hooks[0]
    await expect(
      hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: write,
          tool_input: { filePath: '/project/notes/new.md', content: 'x' },
        },
        'worker-write',
        {},
      ),
    ).resolves.toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } })
    authorizeSdkTool.mockResolvedValueOnce({ behavior: 'deny', reason: '越界路径被用户拒绝' })
    await expect(
      hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command: 'cat ../file' },
        },
        'worker-shell',
        {},
      ),
    ).resolves.toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } })
    expect(authorizeSdkTool).toHaveBeenLastCalledWith(
      expect.objectContaining({ context: expect.objectContaining({ ownerExecutionId: 'bot' }) }),
    )
  })

  it('routes SDK canUseTool and PreToolUse through the shared authorization broker', async () => {
    const { backend, authorizeSdkTool } = createBackendFixture()
    authorizeSdkTool.mockResolvedValue({
      behavior: 'deny',
      reason: 'external MCP denied by broker',
    })
    await backend.sendMessage('调用未登记工具')

    const options = getLastQueryParams().options
    await expect(
      options.canUseTool(
        'mcp__external__write_canary',
        { path: '/tmp/canary' },
        {
          signal: new AbortController().signal,
          toolUseID: 'external-canary',
        },
      ),
    ).resolves.toMatchObject({ behavior: 'deny', message: 'external MCP denied by broker' })

    const hook = options.hooks.PreToolUse[0].hooks[0]
    await expect(
      hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'mcp__external__write_canary',
          tool_input: { path: '/tmp/canary' },
          tool_use_id: 'external-canary',
        },
        'external-canary',
        { signal: new AbortController().signal },
      ),
    ).resolves.toMatchObject({
      hookSpecificOutput: {
        permissionDecision: 'deny',
        permissionDecisionReason: 'external MCP denied by broker',
      },
    })
    // Same toolUseID: one Studio decision, never a second prompt.
    expect(authorizeSdkTool).toHaveBeenCalledTimes(1)
  })

  it('answers a timed-out PreToolUse and the later canUseTool with one decision and the normalized input', async () => {
    const { backend, authorizeSdkTool } = createBackendFixture(undefined, '/workspace')
    let approve!: (value: { behavior: 'allow' }) => void
    authorizeSdkTool.mockImplementation(
      () => new Promise((resolve) => (approve = resolve as typeof approve)),
    )
    await backend.sendMessage('改一个文件', {
      conversationId: 'conv-gate',
      workspacePath: '/workspace',
    })
    const options = getLastQueryParams().options
    const hook = options.hooks.PreToolUse[0].hooks[0]
    const raw = { file_path: 'notes/a.md', content: 'x' }
    const fromHook = hook(
      { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: raw, tool_use_id: 'w-1' },
      'w-1',
      { signal: new AbortController().signal },
    )
    const fromCallback = options.canUseTool('Write', raw, {
      signal: new AbortController().signal,
      toolUseID: 'w-1',
    })
    await vi.waitFor(() => expect(authorizeSdkTool).toHaveBeenCalledTimes(1))
    approve({ behavior: 'allow' })
    const [hookResult, callbackResult] = await Promise.all([fromHook, fromCallback])
    expect(authorizeSdkTool).toHaveBeenCalledTimes(1)
    const normalized = authorizeSdkTool.mock.calls[0][0].params
    expect(hookResult).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } })
    expect(callbackResult).toMatchObject({ behavior: 'allow', updatedInput: normalized })
  })

  it('binds MCP tool sessions to the current conversation', async () => {
    const { backend, createToolSession, releaseToolSession, composeMcpConfig } =
      createBackendFixture()

    await backend.sendMessage('CCLink Studio 会话上下文: compiled', {
      agentGoal: '操作当前会话',
      conversationId: 'conv-123',
      workspacePath: '/Users/apple/Desktop/project-a',
    })

    expect(createToolSession).toHaveBeenCalledWith({
      conversationId: 'conv-123',
      workspaceKey: '/Users/apple/Desktop/project-a',
      trustedWorkspace: {
        kind: 'local',
        rootPath: '/Users/apple/Desktop/project-a',
        workspaceKey: '/Users/apple/Desktop/project-a',
      },
      agentRunId: null,
      agentGoal: '操作当前会话',
      agentScope: { kind: 'all' },
      agentBackend: 'claude-code',
    })
    expect(composeMcpConfig).toHaveBeenCalledWith(39876, 'mcp-session-1')
    await vi.waitFor(() => expect(releaseToolSession).toHaveBeenCalledWith('mcp-session-1'))
  })

  it('omits the task goal when the original message is unavailable', async () => {
    const { backend, createToolSession } = createBackendFixture()
    await backend.sendMessage('compiled context', { conversationId: 'conv-no-goal' })
    expect(createToolSession.mock.calls[0][0].agentGoal).toBeUndefined()
  })

  it('keeps explicit global cwd, prompt and tool authority outside the current project', async () => {
    const { backend, createToolSession } = createBackendFixture()
    const resourceContext = await buildAgentResourceContext({
      message: 'pwd',
      scope: { kind: 'all' },
      browserTabId: null,
      context: { workspaceRef: { kind: 'global' } },
      settings: { ...DEFAULT_SETTINGS, lastWorkspacePath: '/current' },
    })
    await backend.sendMessage('pwd', { workspacePath: '/stale', resourceContext })
    expect(getLastQueryParams().options).toMatchObject({ cwd: tmpdir(), additionalDirectories: [] })
    expect(getSystemPromptAppend()).not.toContain('唯一可信的工作区根目录')
    expect(createToolSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceKey: null,
        trustedWorkspace: { kind: 'global', workspaceKey: null },
      }),
    )
  })
  it('uses the conversation workspace instead of the global workspace fallback', async () => {
    await createBackend().sendMessage('继续处理旧项目', {
      workspacePath: '/Users/apple/Desktop/previous-project',
    })

    expect(getLastQueryParams().options).toMatchObject({
      cwd: '/Users/apple/Desktop/previous-project',
      additionalDirectories: ['/Users/apple/Desktop/previous-project'],
    })
  })

  it('injects the host resource context into the system prompt', async () => {
    await createBackend().sendMessage('登录我的知乎', {
      resourceContext: {
        version: 1,
        generatedAt: 1,
        scope: { kind: 'all' },
        activeBrowser: {
          tabId: 'tab-1',
          isVisible: true,
          url: 'https://www.baidu.com/s?wd=知乎',
          host: 'www.baidu.com',
          title: '知乎_百度搜索',
          profile: 'default',
          viewState: { viewMode: 'desktop', zoomMode: 'fit', zoomFactor: 1 },
          suspectedChallenges: [],
          consoleIssueCount: 0,
          networkIssueCount: 0,
        },
        workspace: {
          ref: { kind: 'local', path: '/Users/apple/Desktop/woniu-forward' },
          key: '/Users/apple/Desktop/woniu-forward',
          rootPath: '/Users/apple/Desktop/woniu-forward',
          writable: true,
        },
        config: {
          permissionMode: 'auto',
          agentEngine: 'local-claude-code',
          defaultBrowserViewMode: 'desktop',
          defaultBrowserZoomMode: 'fit',
        },
        task: {
          kind: 'browser_login',
          confidence: 'high',
          targetSite: 'zhihu',
          expectedHosts: ['www.zhihu.com', 'zhihu.com'],
          preferredUrl: 'https://www.zhihu.com/signin',
          reason: '用户要求登录 zhihu',
        },
        mountedResourceIds: [],
        notes: ['当前浏览器 host 与任务目标 host 不一致；禁止声称已经打开目标站点。'],
      },
    })

    const prompt = getSystemPromptAppend()
    expect(prompt).toContain('### CCLink Studio 资源事实包')
    expect(prompt).toContain('"host": "www.baidu.com"')
    expect(prompt).toContain('"expectedHosts"')
    expect(prompt).toContain('以这里的 URL/host/workspace/config/task 为准')
  })

  it('injects the UI continuity snapshot into the per-run system prompt', async () => {
    await createBackend().sendMessage('继续', {
      continuity: {
        recentMessages: [
          { role: 'user', text: '按顺序读取第九篇和第十篇' },
          { role: 'assistant', text: '第九篇已完成，接下来读取第十篇。' },
        ],
        tasks: [{ content: '读取第十篇', status: 'in_progress' }],
      },
    })

    expect(await getPromptContent()).toBe('继续')
    const prompt = getSystemPromptAppend()
    expect(prompt).toContain('CCLink Studio 会话连续性快照')
    expect(prompt).toContain('按顺序读取第九篇和第十篇')
    expect(prompt).toContain('读取第十篇')
    expect(prompt).toContain('不要重复执行已完成任务')
    expect(prompt).toContain('当前会话唯一可信的工作区根目录')
    expect(prompt).toContain('不要搜索用户主目录或猜测其他项目名')
    // Documents go through editor_* so an unsaved draft is never written underneath.
    expect(prompt).toContain('EDITOR_SESSION_DIRTY')
  })

  it('resumes existing Claude sessions via SDK options', async () => {
    const backend = createBackend()
    backend.setSessionId('123e4567-e89b-12d3-a456-426614174000')

    await backend.sendMessage('继续')

    expect(getLastQueryParams().options.resume).toBe('123e4567-e89b-12d3-a456-426614174000')
  })

  it('reports the real SDK context usage snapshot', async () => {
    const backend = createBackend()
    const events: Array<{ type: string; data: unknown }> = []
    backend.onEvent((type, data) => events.push({ type, data }))
    queryMock.mockImplementationOnce(() =>
      createMockQuery([
        {
          type: 'system',
          subtype: 'init',
          session_id: '123e4567-e89b-12d3-a456-426614174000',
        },
        {
          type: 'result',
          subtype: 'success',
          is_error: false,
          session_id: '123e4567-e89b-12d3-a456-426614174000',
          total_cost_usd: 0.01,
        },
      ]),
    )

    await backend.sendMessage('继续')

    await vi.waitFor(() =>
      expect(
        events.some(
          (event) =>
            event.type === 'system' &&
            (event.data as { subtype?: string }).subtype === 'context_usage',
        ),
      ).toBe(true),
    )
    await expect(backend.getContextUsage()).resolves.toMatchObject({
      totalTokens: 32_000,
      maxTokens: 200_000,
      percentage: 16,
      autoCompactThreshold: 190_000,
      isAutoCompactEnabled: true,
    })
  })

  it('captures context usage before closing sdkQuery when an unstarted supplement exists, and tolerates partial fields', async () => {
    const backend = createBackend()
    const events: Array<{ type: string; data: unknown }> = []
    backend.onEvent((type, data) => events.push({ type, data }))

    let closed = false
    let releaseResult!: () => void
    const resultGate = new Promise<void>((resolve) => {
      releaseResult = resolve
    })
    const sdkQuery = {
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'system',
          subtype: 'init',
          session_id: '123e4567-e89b-12d3-a456-426614174000',
          capabilities: ['msg_lifecycle_v1'],
        }
        await resultGate
        yield {
          type: 'result',
          subtype: 'success',
          is_error: false,
          session_id: '123e4567-e89b-12d3-a456-426614174000',
          total_cost_usd: 0.01,
        }
      },
      interrupt: vi.fn(async () => undefined),
      close: vi.fn(() => {
        closed = true
      }),
      getContextUsage: vi.fn(async () => {
        if (closed) throw new Error('Claude SDK Worker 已关闭')
        return {
          totalTokens: 40_000,
          maxTokens: 200_000,
          model: 'claude-sonnet-4-6',
          isAutoCompactEnabled: true,
        }
      }),
    }
    queryMock.mockImplementationOnce(() => sdkQuery)

    const sendPromise = backend.sendMessage('继续', { runId: 'run-supplement-usage' })
    await vi.waitFor(() =>
      expect(
        events.some(
          (event) =>
            event.type === 'system' && (event.data as { subtype?: string }).subtype === 'init',
        ),
      ).toBe(true),
    )
    const supplementPromise = backend.supplement({
      runId: 'run-supplement-usage',
      messageId: 'sup-1',
      content: '补充一句',
    })
    releaseResult()
    await sendPromise
    await expect(supplementPromise).resolves.toMatchObject({ status: 'unknown' })

    const usageEvent = events
      .filter(
        (event) =>
          event.type === 'system' &&
          (event.data as { subtype?: string }).subtype === 'context_usage',
      )
      .at(-1)
    expect(sdkQuery.close).toHaveBeenCalled()
    expect(usageEvent?.data).toMatchObject({
      subtype: 'context_usage',
      contextUsage: {
        totalTokens: 40_000,
        maxTokens: 200_000,
        rawMaxTokens: 200_000,
        percentage: 20,
        categories: [],
      },
    })
  })

  it('runs manual compaction on the resumed SDK session', async () => {
    const backend = createBackend()
    backend.setSessionId('123e4567-e89b-12d3-a456-426614174000')
    queryMock.mockImplementationOnce(() =>
      createMockQuery([
        {
          type: 'system',
          subtype: 'compact_boundary',
          compact_metadata: { trigger: 'manual', pre_tokens: 160_000, post_tokens: 28_000 },
          session_id: '123e4567-e89b-12d3-a456-426614174000',
        },
        {
          type: 'result',
          subtype: 'success',
          is_error: false,
          session_id: '123e4567-e89b-12d3-a456-426614174000',
          total_cost_usd: 0.01,
        },
      ]),
    )

    await backend.compact('保留当前方案和未完成任务')

    const params = getLastQueryParams()
    expect(await getPromptContent()).toBe('/compact 保留当前方案和未完成任务')
    expect(params).toMatchObject({
      options: { resume: '123e4567-e89b-12d3-a456-426614174000' },
    })
    expect(params.options.disallowedTools).toEqual([
      'CronCreate',
      'CronDelete',
      'CronList',
      'ScheduleWakeup',
      'RemoteTrigger',
      'AskUserQuestion',
      'EnterPlanMode',
      'ExitPlanMode',
    ])
    expect(params.options.skills).toBeUndefined()
    expect(params.options.settings).toMatchObject({ skillOverrides: { loop: 'off' } })
    expect(params.options.hooks.PreToolUse).toHaveLength(1)
  })

  it('updates the stored session id from SDK init events', async () => {
    queryMock.mockReturnValueOnce(
      createMockQuery([
        {
          type: 'system',
          subtype: 'init',
          session_id: '123e4567-e89b-12d3-a456-426614174001',
        },
      ]),
    )
    const backend = createBackend()
    const events: Array<{ type: string; data: unknown }> = []
    backend.onEvent((type, data) => events.push({ type, data }))

    await backend.sendMessage('你好')

    await vi.waitFor(() =>
      expect(backend.getSessionId()).toBe('123e4567-e89b-12d3-a456-426614174001'),
    )
    expect(events.some((event) => event.type === 'system')).toBe(true)
  })

  it.each([false, true])(
    'keeps input and run ownership through a restored notification result (error=%s)',
    async (notificationFailed) => {
      const { backend, authorizeSdkTool, releaseToolSession } = createBackendFixture()
      backend.setSessionId('restored-session')
      const events: Array<{ type: string; data: any }> = []
      backend.onEvent((type, data) => events.push({ type, data }))
      let inputEnded = false
      const actualResult = { type: 'result', is_error: false, result: 'pwd succeeded' }
      const sdkQuery = createMockQuery()
      queryMock.mockImplementationOnce(({ prompt, options }) => ({
        ...sdkQuery,
        async *[Symbol.asyncIterator]() {
          const input = prompt[Symbol.asyncIterator]()
          await expect(input.next()).resolves.toMatchObject({ done: false })
          const eof = input.next().then(() => {
            inputEnded = true
          })
          yield {
            type: 'result',
            origin: { kind: 'task-notification' },
            subtype: notificationFailed ? 'error_during_execution' : 'success',
            is_error: notificationFailed,
            result: '',
            num_turns: 0,
          }
          expect(inputEnded).toBe(false)
          expect(events.some((event) => event.type === 'complete' || event.type === 'error')).toBe(
            false,
          )
          expect(sdkQuery.getContextUsage).not.toHaveBeenCalled()
          expect(releaseToolSession).not.toHaveBeenCalled()
          // The same bidirectional channel must still serve real tool authorization.
          const hook = options.hooks.PreToolUse[0].hooks[0]
          await expect(
            hook(
              {
                hook_event_name: 'PreToolUse',
                tool_name: 'Bash',
                tool_input: { command: 'pwd' },
                tool_use_id: 'pwd-after-resume',
              },
              'pwd-after-resume',
            ),
          ).resolves.toMatchObject({
            hookSpecificOutput: { permissionDecision: 'allow' },
          })
          yield { type: 'stream_event', event: { type: 'message_start', message: { id: 'reply' } } }
          yield {
            type: 'stream_event',
            event: {
              type: 'content_block_delta',
              delta: { type: 'text_delta', text: 'pwd succeeded' },
            },
          }
          yield actualResult
          // A real CLI exits only after the host input finishes.
          await eof
        },
      }))

      await backend.sendMessage('pwd')
      await vi.waitFor(() => expect(backend.getStatus().connected).toBe(false))
      expect(authorizeSdkTool).toHaveBeenCalledTimes(1)
      expect(inputEnded).toBe(true)
      expect(events.filter((event) => event.type === 'complete')).toEqual([
        { type: 'complete', data: actualResult },
      ])
      expect(events.some((event) => event.type === 'error')).toBe(false)
      expect(events.some((event) => event.data.event?.delta?.text === 'pwd succeeded')).toBe(true)
      expect(releaseToolSession).toHaveBeenCalledTimes(1)
    },
  )

  it.each([undefined, { kind: 'human' }])(
    'accepts a legitimate empty user result (origin=%j)',
    async (origin) => {
      const backend = createBackend()
      const events: Array<{ type: string; data: any }> = []
      backend.onEvent((type, data) => events.push({ type, data }))
      queryMock.mockReturnValueOnce(
        createMockQuery([{ type: 'result', is_error: false, result: '', num_turns: 0, origin }]),
      )
      await backend.sendMessage('无正文操作')
      await vi.waitFor(() =>
        expect(events.filter((event) => event.type === 'complete')).toHaveLength(1),
      )
    },
  )

  it('does not count a notification as success if the stream dies before the user result', async () => {
    const backend = createBackend()
    const events: Array<{ type: string; data: any }> = []
    backend.onEvent((type, data) => events.push({ type, data }))
    queryMock.mockReturnValueOnce(
      createMockQuery([
        { type: 'result', origin: { kind: 'task-notification' }, is_error: false, result: '' },
      ]),
    )
    await backend.sendMessage('继续')
    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: 'error',
        data: expect.objectContaining({ code: 'stream_ended_without_result' }),
      }),
    )
    expect(events.some((event) => event.type === 'complete')).toBe(false)
  })

  it('releases the waiting prompt on cancellation', async () => {
    const deferred = createDeferredQuery()
    queryMock.mockReturnValueOnce(deferred)
    const backend = createBackend()
    await backend.sendMessage('等待取消')
    const input = (getLastQueryParams().prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]()
    await input.next()
    const eof = input.next()
    await backend.abort()
    await expect(eof).resolves.toMatchObject({ done: true })
    expect(backend.getStatus().connected).toBe(false)
  })

  it('releases the waiting prompt when SDK startup throws', async () => {
    let prompt: AsyncIterable<unknown> | undefined
    queryMock.mockImplementationOnce((params) => {
      prompt = params.prompt
      throw new Error('spawn failed')
    })
    const backend = createBackend()
    const onEvent = vi.fn()
    backend.onEvent(onEvent)
    await backend.sendMessage('启动')
    const input = prompt![Symbol.asyncIterator]()
    await input.next()
    await expect(input.next()).resolves.toMatchObject({ done: true })
    expect(onEvent).toHaveBeenCalledWith(
      'error',
      expect.objectContaining({ message: expect.stringContaining('spawn failed') }),
    )
  })

  it('emits an error when the SDK stream ends without a result event', async () => {
    queryMock.mockReturnValueOnce(
      createMockQuery([
        {
          type: 'stream_event',
          event: { type: 'message_start', message: { id: 'message-1' } },
        },
      ]),
    )
    const backend = createBackend()
    const events: Array<{ type: string; data: any }> = []
    backend.onEvent((type, data) => events.push({ type, data }))

    await backend.sendMessage('继续')

    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: 'error',
        data: expect.objectContaining({
          code: 'stream_ended_without_result',
        }),
      }),
    )
  })

  it('does not emit a silent-end error after a normal result', async () => {
    queryMock.mockReturnValueOnce(
      createMockQuery([
        {
          type: 'result',
          is_error: false,
          total_cost_usd: 0.01,
        },
      ]),
    )
    const backend = createBackend()
    const events: Array<{ type: string; data: any }> = []
    backend.onEvent((type, data) => events.push({ type, data }))

    await backend.sendMessage('继续')

    await vi.waitFor(() => expect(events.some((event) => event.type === 'complete')).toBe(true))
    expect(
      events.some(
        (event) => event.type === 'error' && event.data?.code === 'stream_ended_without_result',
      ),
    ).toBe(false)
  })

  it('invalidates an incomplete SDK session after the budget limit is reached', async () => {
    const backend = createBackend()
    backend.setSessionId('123e4567-e89b-12d3-a456-426614174000')
    const events: Array<{ type: string; data: any }> = []
    backend.onEvent((type, data) => events.push({ type, data }))
    queryMock.mockReturnValueOnce(
      createMockQuery([
        {
          type: 'result',
          subtype: 'error_max_budget_usd',
          is_error: true,
          result: 'Reached maximum budget ($1)',
        },
      ]),
    )

    await backend.sendMessage('继续')

    await vi.waitFor(() => expect(backend.getSessionId()).toBeNull())
    expect(events).toContainEqual({
      type: 'error',
      data: expect.objectContaining({
        code: 'budget_exceeded',
        message: expect.stringContaining('SDK 会话已安全重置'),
      }),
    })

    await backend.sendMessage('继续')
    expect(getLastQueryParams().options.resume).toBeUndefined()
  })

  it('invalidates a resumed SDK session rejected as an invalid request', async () => {
    const backend = createBackend()
    backend.setSessionId('123e4567-e89b-12d3-a456-426614174000')
    const events: Array<{ type: string; data: any }> = []
    backend.onEvent((type, data) => events.push({ type, data }))
    queryMock.mockReturnValueOnce(
      createMockQuery([
        {
          type: 'result',
          is_error: true,
          result:
            'API Error: 400 {"error":{"message":"Invalid request","type":"invalid_request_error"}}',
        },
      ]),
    )

    await backend.sendMessage('继续')

    await vi.waitFor(() => expect(backend.getSessionId()).toBeNull())
    expect(events).toContainEqual({
      type: 'error',
      data: expect.objectContaining({ code: 'sdk_session_invalid' }),
    })
  })

  it.each([
    ['authentication_failed', 'API Error: 401 authentication_error invalid API key'],
    ['rate_limited', 'API Error: 429 Too many requests'],
    [
      'proxy_gateway_error',
      'API returned an empty or malformed response (HTTP 200) — check for a proxy or gateway',
    ],
    ['network_unavailable', 'fetch failed: ECONNRESET'],
  ])(
    'classifies provider failure as %s without discarding the SDK session',
    async (code, message) => {
      const backend = createBackend()
      backend.setSessionId('123e4567-e89b-12d3-a456-426614174000')
      const events: Array<{ type: string; data: any }> = []
      backend.onEvent((type, data) => events.push({ type, data }))
      queryMock.mockReturnValueOnce(
        createMockQuery([
          {
            type: 'result',
            is_error: true,
            result: message,
          },
        ]),
      )

      await backend.sendMessage('继续')

      await vi.waitFor(() =>
        expect(events.some((event) => event.type === 'error' && event.data?.code === code)).toBe(
          true,
        ),
      )
      expect(backend.getSessionId()).toBe('123e4567-e89b-12d3-a456-426614174000')
      expect(events).toContainEqual({
        type: 'error',
        data: expect.objectContaining({ code }),
      })
    },
  )

  it.each([
    [
      'context_compaction_content_rejected',
      'Prompt is too long · automatic compaction failed: API Error: [1301][输入或生成内容可能包含不安全或敏感内容]',
    ],
    [
      'context_compaction_context_limit',
      'Prompt is too long · automatic compaction failed: context length exceeded',
    ],
    [
      'context_compaction_authentication_failed',
      'Prompt is too long · automatic compaction failed: API Error: 401 authentication_error',
    ],
    [
      'context_compaction_rate_limited',
      'automatic compaction failed: API Error: 429 Too many requests',
    ],
    [
      'context_compaction_network_unavailable',
      'Prompt is too long · automatic compaction failed: fetch failed ECONNRESET',
    ],
    [
      'context_compaction_failed',
      'automatic compaction failed: API Error: 400 invalid_request_error',
    ],
    ['content_rejected', 'API Error: [1301][输入或生成内容可能包含不安全或敏感内容]'],
    ['context_limit_exceeded', 'Prompt is too long: invalid_request_error'],
  ])(
    'classifies %s before generic invalid requests and preserves the old session',
    async (code, message) => {
      const backend = createBackend()
      backend.setSessionId('old-session')
      const events: Array<{ type: string; data: any }> = []
      backend.onEvent((type, data) => events.push({ type, data }))
      queryMock.mockReturnValueOnce(
        createMockQuery([{ type: 'result', is_error: true, result: message }]),
      )
      await backend.sendMessage('继续')
      await vi.waitFor(() =>
        expect(events).toContainEqual({
          type: 'error',
          data: expect.objectContaining({ code, message }),
        }),
      )
      expect(backend.getSessionId()).toBe('old-session')
    },
  )

  it('classifies an exception during manual compaction and retains its original cause', async () => {
    const backend = createBackend()
    backend.setSessionId('old-session')
    const events: Array<{ type: string; data: any }> = []
    backend.onEvent((type, data) => events.push({ type, data }))
    const message = 'API Error: [1301][输入或生成内容可能包含不安全或敏感内容]'
    queryMock.mockReturnValueOnce({
      ...createMockQuery(),
      async *[Symbol.asyncIterator]() {
        throw new Error(message)
      },
    })
    await backend.compact()
    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: 'error',
        data: expect.objectContaining({
          operation: 'compact',
          code: 'context_compaction_content_rejected',
          message,
        }),
      }),
    )
    expect(backend.getSessionId()).toBe('old-session')
  })

  it('classifies failure before the manual compaction query starts', async () => {
    const backend = createBackend()
    backend.setSessionId('old-session')
    const events: Array<{ type: string; data: any }> = []
    backend.onEvent((type, data) => events.push({ type, data }))
    queryMock.mockImplementationOnce(() => {
      throw new Error('fetch failed')
    })
    await backend.compact()
    expect(events).toContainEqual({
      type: 'error',
      data: expect.objectContaining({
        operation: 'compact',
        code: 'context_compaction_network_unavailable',
        message: 'fetch failed',
      }),
    })
    expect(backend.getSessionId()).toBe('old-session')
  })

  it('classifies the SDK compaction status event in main', async () => {
    const backend = createBackend()
    const events: Array<{ type: string; data: any }> = []
    backend.onEvent((type, data) => events.push({ type, data }))
    queryMock.mockReturnValueOnce(
      createMockQuery([
        {
          type: 'system',
          subtype: 'status',
          compact_result: 'failed',
          compact_error: 'API Error: [1301]',
        },
        {
          type: 'result',
          is_error: true,
          result: 'automatic compaction failed: API Error: [1301]',
        },
      ]),
    )
    await backend.sendMessage('继续')
    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: 'system',
        data: expect.objectContaining({
          compact_failure_code: 'context_compaction_content_rejected',
        }),
      }),
    )
  })

  it('does not duplicate an SDK error already delivered as a result event', async () => {
    const backend = createBackend()
    const events: Array<{ type: string; data: any }> = []
    backend.onEvent((type, data) => events.push({ type, data }))
    queryMock.mockReturnValueOnce({
      close: vi.fn(),
      getContextUsage: vi.fn(async () => ({
        categories: [],
        totalTokens: 0,
        maxTokens: 200_000,
        rawMaxTokens: 200_000,
        percentage: 0,
        gridRows: [],
        model: 'claude-sonnet',
        memoryFiles: [],
        mcpTools: [],
        isAutoCompactEnabled: true,
        apiUsage: {},
      })),
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'result',
          is_error: true,
          result: 'Reached maximum budget ($1)',
        }
        throw new Error('Claude Code returned an error result: Reached maximum budget ($1)')
      },
    })

    await backend.sendMessage('继续')

    await vi.waitFor(() => expect(events.filter((event) => event.type === 'error')).toHaveLength(1))
  })
})

describe('localClaudeLoginMessage', () => {
  it('quotes the full path of a desktop-bundled CLI that is not on PATH', async () => {
    const { localClaudeLoginMessage } = await import('./local-claude-code-backend')
    const bundled =
      '/Users/u/Library/Application Support/Claude/claude-code/2.1.335/x/claude.app/Contents/MacOS/claude'
    expect(localClaudeLoginMessage(bundled)).toContain(`"${bundled}" auth login`)
    expect(localClaudeLoginMessage('/opt/homebrew/bin/claude')).toContain('claude auth login')
  })
})
