import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  destroy: vi.fn(async () => undefined),
  AgentBridge: vi.fn(function AgentBridge() {
    return { setRunBindings: vi.fn(), destroy: mocks.destroy, invalidateBrowserScope: vi.fn() }
  }),
  initializeRuntime: vi.fn(async () => ({
    source: 'system',
    executablePath: '/resolved/claude',
    claudeCodeVersion: '2.1.211',
    sdkVersion: '0.3.211',
    fingerprint: 'a'.repeat(64),
    integrity: 'filesystem-probe',
    probedAt: 1,
  })),
  startCclinkAgent: vi.fn(async () => ({
    baseUrl: 'http://127.0.0.1:17374',
    token: 'mock:test:runtime:run:/workspace',
    runtimeId: 'claude_code',
  })),
  stopCclinkAgent: vi.fn(async () => undefined),
}))

vi.mock('../agent/agent-bridge', () => ({ AgentBridge: mocks.AgentBridge }))
vi.mock('../agent/cclink-agent-service', () => ({
  CclinkAgentService: vi.fn(function CclinkAgentService() {
    return { start: mocks.startCclinkAgent, stop: mocks.stopCclinkAgent }
  }),
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/cclink-studio-test' },
}))

import { createRuntimeState } from './app-runtime'
import { getAgentCapabilities } from './agent-capabilities'
import { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import { bootstrapAgentRuntime, shutdownAgentRuntime } from './agent-runtime'

describe('bootstrapAgentRuntime', () => {
  beforeEach(() => {
    mocks.AgentBridge.mockClear()
    mocks.destroy.mockClear()
    mocks.initializeRuntime.mockClear()
    mocks.startCclinkAgent.mockClear()
    mocks.stopCclinkAgent.mockClear()
    delete process.env.CCLINK_STUDIO_EXPERIMENTAL_AGENT_BACKEND
  })

  it('does not wait for active Agent runs during explicit App shutdown', async () => {
    const runtime = createRuntimeState(true)
    runtime.agentBridge = { destroy: mocks.destroy } as never

    await shutdownAgentRuntime(runtime)

    expect(mocks.destroy).toHaveBeenCalledWith({ waitForActiveRuns: false })
    expect(runtime.agentBridge).toBeNull()
  })

  it('starts the local Agent with a resolved runtime when Playwright and ADB are unavailable', async () => {
    const runtime = createRuntimeState(true)
    const load = vi.fn(async () => {
      expect(runtime.agentRuntimeStateStore?.getSession('agent-default')).toBeNull()
      await Promise.resolve()
      expect(mocks.AgentBridge).not.toHaveBeenCalled()
    })
    runtime.sessionOpenCoordinator = new SessionOpenCoordinator({
      getWindow: () => runtime.mainWindow,
      worktrees: { load } as never,
    })
    runtime.mainWindow = {} as never
    runtime.toolHost = {} as never
    runtime.permissionManager = {} as never
    runtime.mcpClientMgr = {} as never
    runtime.settingsService = {
      getRuntimeSettings: () => ({ agentEngine: 'local-claude-code', apiKey: 'test-key' }),
      getAll: () => ({ lastWorkspacePath: '' }),
    } as never
    runtime.capabilities.ready('mcp')
    runtime.claudeRuntimeManager = {
      initialize: mocks.initializeRuntime,
      getStatus: () => ({ state: 'ready' }),
    } as never

    await bootstrapAgentRuntime(runtime)

    expect(load).toHaveBeenCalledOnce()
    expect(mocks.AgentBridge).toHaveBeenCalledWith(
      runtime.mainWindow,
      null,
      runtime.toolHost,
      runtime.permissionManager,
      runtime.mcpClientMgr,
      null,
      expect.objectContaining({
        claudeCodePath: '/resolved/claude',
        runtimeProvenance: {
          source: 'system',
          sdkVersion: '0.3.211',
          claudeCodeVersion: '2.1.211',
        },
      }),
    )
    expect(mocks.initializeRuntime).toHaveBeenCalledWith({ source: 'system' })
    expect(runtime.capabilities.get('agent-backend').state).toBe('ready')
  })

  it('starts the explicit cclink-agent service without resolving Claude or requiring CCLink login', async () => {
    process.env.CCLINK_STUDIO_EXPERIMENTAL_AGENT_BACKEND = 'cclink-agent'
    const runtime = createRuntimeState(true)
    runtime.mainWindow = {} as never
    runtime.toolHost = {} as never
    runtime.permissionManager = {} as never
    runtime.mcpClientMgr = {} as never
    runtime.settingsService = {
      getRuntimeSettings: () => ({
        agentEngine: 'local-claude-code',
        lastWorkspacePath: '/workspace',
      }),
      getAll: () => ({ lastWorkspacePath: '/workspace' }),
    } as never
    runtime.capabilities.ready('mcp')

    await bootstrapAgentRuntime(runtime)

    expect(mocks.startCclinkAgent).toHaveBeenCalledTimes(1)
    expect(mocks.initializeRuntime).not.toHaveBeenCalled()
    expect(mocks.AgentBridge).toHaveBeenCalledWith(
      runtime.mainWindow,
      null,
      runtime.toolHost,
      runtime.permissionManager,
      runtime.mcpClientMgr,
      null,
      expect.objectContaining({
        experimentalCclinkAgent: expect.objectContaining({
          baseUrl: 'http://127.0.0.1:17374',
          runtimeId: 'claude_code',
        }),
      }),
    )
    expect(runtime.capabilities.get('agent-backend').state).toBe('ready')
  })

  it('reports an unreadable ledger without starting a backend or failing startup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-agent-bootstrap-'))
    try {
      const file = join(dir, 'state.json')
      await writeFile(file, '{"schemaVersion":2,"private-data":true}')
      const runtime = createRuntimeState(true)
      runtime.agentRuntimeStateStore = new AgentRuntimeStateStore(file)
      runtime.mainWindow = {} as never
      runtime.toolHost = {} as never
      runtime.permissionManager = {} as never
      runtime.mcpClientMgr = {} as never
      runtime.settingsService = {
        getRuntimeSettings: () => ({ agentEngine: 'local-claude-code', apiKey: 'test-key' }),
        getAll: () => ({ lastWorkspacePath: '' }),
      } as never
      runtime.capabilities.ready('mcp')
      runtime.claudeRuntimeManager = {
        initialize: mocks.initializeRuntime,
        getStatus: () => ({ state: 'ready' }),
      } as never
      const markRuntimeUnavailable = vi.fn(async () => {})
      const startRuntime = vi.fn(async () => {})
      runtime.scheduledTaskService = {
        markRuntimeUnavailable,
        startRuntime,
        getRuntimeStatus: () => ({ state: 'ready' }),
      } as never
      await runtime.agentRuntimeStateStore.load()
      await bootstrapAgentRuntime(runtime)
      const status = runtime.capabilities.get('agent-backend')
      expect(status.state).toBe('unavailable')
      expect(status.reason).toContain('agent-runtime/state.json')
      expect(status.reason).toContain('备份')
      expect(status.reason).toContain('重启')
      expect(status.reason).not.toContain('private-data')
      expect(markRuntimeUnavailable).toHaveBeenCalledWith(status.reason)
      expect(mocks.AgentBridge).not.toHaveBeenCalled()
      expect(startRuntime).not.toHaveBeenCalled()

      await writeFile(file, '{"private-data":')
      await bootstrapAgentRuntime(runtime)
      expect(mocks.AgentBridge).toHaveBeenCalledOnce()
      expect(startRuntime).toHaveBeenCalledOnce()
      expect(runtime.capabilities.get('agent-backend').state).toBe('ready')
      const diagnostic = () =>
        getAgentCapabilities(runtime).find((item) => item.name === 'agent-backend')
      expect(diagnostic()).toMatchObject({
        available: true,
        reason: expect.stringContaining(file + '.corrupt-'),
      })
      runtime.capabilities.unavailable('agent-backend', 'MCP 未就绪')
      expect(diagnostic()?.reason).toContain('MCP 未就绪')
      expect(diagnostic()?.reason).toContain(file + '.corrupt-')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps the Agent unavailable when the MCP host failed', async () => {
    const runtime = createRuntimeState(true)
    runtime.mainWindow = {} as never
    runtime.toolHost = {} as never
    runtime.permissionManager = {} as never
    runtime.mcpClientMgr = {} as never
    runtime.settingsService = {} as never
    runtime.capabilities.failed('mcp', new Error('listen failed'))

    await bootstrapAgentRuntime(runtime)

    expect(mocks.AgentBridge).not.toHaveBeenCalled()
    expect(runtime.agentRuntimeStateStore).not.toBeNull()
    expect(runtime.capabilities.get('agent-backend')).toMatchObject({
      state: 'unavailable',
      reason: 'Agent 核心依赖未就绪',
    })
  })

  it.each(['system', 'custom', 'bundled', 'managed'])(
    'keeps Codex available while blocking %s Claude subscription fallback',
    async (source) => {
      const runtime = createRuntimeState(true)
      runtime.mainWindow = {} as never
      runtime.toolHost = {} as never
      runtime.permissionManager = {} as never
      runtime.mcpClientMgr = {} as never
      runtime.settingsService = {
        getRuntimeSettings: () => ({
          agentEngine: 'local-claude-code',
          claudeRuntimeSource: source,
          claudeCodePath: '',
          apiKey: '',
        }),
        getAll: () => ({ lastWorkspacePath: '' }),
      } as never
      const reportFailure = vi.fn()
      runtime.claudeRuntimeManager = {
        initialize: vi.fn(async () => ({
          source,
          executablePath: '/bundle/claude',
          claudeCodeVersion: '2.1.211',
          fingerprint: 'b'.repeat(64),
          integrity: 'manifest-sha256',
          probedAt: 1,
        })),
        reportFailure,
        getStatus: () => ({ state: 'degraded' }),
      } as never
      runtime.capabilities.ready('mcp')

      await bootstrapAgentRuntime(runtime)

      expect(mocks.AgentBridge).toHaveBeenCalledWith(
        runtime.mainWindow,
        null,
        runtime.toolHost,
        runtime.permissionManager,
        runtime.mcpClientMgr,
        null,
        expect.objectContaining({
          apiKey: '',
          claudeRuntimeError: expect.stringContaining('不使用本机 Claude 的订阅登录'),
        }),
      )
      expect(runtime.agentRuntimeStateStore).not.toBeNull()
      expect(reportFailure).toHaveBeenCalledWith({
        code: 'AUTH_REQUIRED',
        message: expect.stringContaining('不使用本机 Claude 的订阅登录'),
      })
      expect(runtime.capabilities.get('agent-backend')).toMatchObject({
        state: 'ready',
      })
    },
  )
})

it('awaits wake suspension before stopping any Agent', async () => {
  const runtime = createRuntimeState(true)
  let release!: () => void
  const suspend = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      }),
  )
  const stop = vi.fn()
  runtime.sessionOpenCoordinator = { wake: { suspend } } as never
  runtime.botSupervisor = { stop } as never
  runtime.scheduledTaskService = { stopRuntime: stop } as never
  runtime.agentBridge = { destroy: stop } as never
  const closing = shutdownAgentRuntime(runtime)
  expect(suspend).toHaveBeenCalledOnce()
  expect(stop).not.toHaveBeenCalled()
  release()
  await closing
  expect(stop).toHaveBeenCalledTimes(3)
})

describe('shutdownAgentRuntime', () => {
  const steps = ['wake', 'bot', 'scheduler', 'bridge', 'claude']
  it.each([...steps.map((step) => [step]), steps].map((failures) => ({ failures })))(
    'finishes every step in order and reports failures in $failures',
    async ({ failures }) => {
      const runtime = createRuntimeState(true)
      const calls: string[] = []
      const step = (name: string) => () => {
        calls.push(name)
        if (failures.includes(name)) throw new Error(name)
      }
      runtime.sessionOpenCoordinator = { wake: { suspend: step('wake') } } as never
      runtime.botSupervisor = { stop: step('bot') } as never
      runtime.scheduledTaskService = { stopRuntime: async () => step('scheduler')() } as never
      runtime.agentBridge = { destroy: async () => step('bridge')() } as never
      runtime.claudeRuntimeManager = { dispose: step('claude') } as never

      const failure = await shutdownAgentRuntime(runtime).catch((error: unknown) => error)
      expect(calls).toEqual(steps)
      expect(runtime.agentBridge).toBeNull()
      expect(failure).toBeInstanceOf(AggregateError)
      expect((failure as AggregateError).errors.map((error) => error.cause.message)).toEqual(
        failures,
      )
    },
  )
})
