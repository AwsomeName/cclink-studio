import { describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import type { TerminalPermissionPolicy, TerminalRuntimeRef } from '../../shared/terminal'
import { TerminalSessionRegistry } from './terminal-session-registry'
import {
  TerminalCommandOrchestrator,
  type TerminalCommandOrchestratorOptions,
} from './terminal-command-orchestrator'
import { NoopTerminalExecutionAdapter } from './terminal-noop-execution-adapter'
import type { TerminalExecutionAdapter } from './terminal-execution-adapter'

const runtime: TerminalRuntimeRef = {
  location: 'local',
  transport: 'local',
  backend: 'local-shell',
  workspaceRef: {
    kind: 'local',
    path: '/workspace',
  },
  cwd: '/workspace',
}

const askRiskyPolicy: TerminalPermissionPolicy = {
  mode: 'ask-risky-command',
  requireConfirmationFor: ['write', 'network', 'destructive', 'privileged', 'unknown'],
}

const readOnlyPolicy: TerminalPermissionPolicy = {
  mode: 'read-only',
  requireConfirmationFor: [],
}

function createOrchestrator(
  options: {
    assertWorkspaceOrigin?: (path: string) => Promise<void>
    activeRun?: TerminalCommandOrchestratorOptions['activeRun']
    registry?: TerminalSessionRegistry
    requestConfirmation?: ReturnType<typeof vi.fn>
    recordEvent?: ReturnType<typeof vi.fn>
    executionAdapter?: Pick<TerminalExecutionAdapter, 'start' | 'write'>
  } = {},
): {
  registry: TerminalSessionRegistry
  requestConfirmation: ReturnType<typeof vi.fn>
  recordEvent: ReturnType<typeof vi.fn>
  orchestrator: TerminalCommandOrchestrator
} {
  const registry = options.registry ?? new TerminalSessionRegistry()
  const requestConfirmation = options.requestConfirmation ?? vi.fn(async () => true)
  const recordEvent = options.recordEvent ?? vi.fn(async () => undefined)
  const orchestrator = new TerminalCommandOrchestrator({
    sessionRegistry: registry,
    assertWorkspaceOrigin: options.assertWorkspaceOrigin,
    activeRun: options.activeRun,
    confirmationService: { requestConfirmation },
    executionAdapter: options.executionAdapter,
    auditStore: { recordEvent },
    now: () => 1000,
    idFactory: () => 'audit-1',
  })

  return { registry, requestConfirmation, recordEvent, orchestrator }
}

describe('TerminalCommandOrchestrator', () => {
  it('deduplicates code-block submissions and keeps confirmation despite a supplied trusted policy', async () => {
    let approve!: (value: boolean) => void
    const requestConfirmation = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          approve = resolve
        }),
    )
    const adapter = {
      start: vi.fn(async () => ({ sessionId: 'code', status: 'running' as const })),
      write: vi.fn(async () => {}),
    }
    const { registry, orchestrator } = createOrchestrator({
      requestConfirmation,
      executionAdapter: adapter,
    })
    registry.register({
      sessionId: 'code',
      runtime: { ...runtime, cwd: tmpdir(), workspaceRef: { kind: 'local', path: tmpdir() } },
      codeBlockSource: { conversationId: 'chat', messageId: 'msg', contentIndex: 0, line: 0 },
    })
    const input = {
      terminalSessionId: 'code',
      command: 'sudo example',
      actor: 'user' as const,
      permissionPolicy: { mode: 'trusted-session' as const, requireConfirmationFor: [] },
    }
    const first = orchestrator.submitCommand(input)
    await expect(orchestrator.submitCommand(input)).resolves.toMatchObject({
      success: false,
      status: 'rejected',
    })
    expect(adapter.start).not.toHaveBeenCalled()
    expect(requestConfirmation).toHaveBeenCalledTimes(1)
    approve(true)
    await expect(first).resolves.toMatchObject({ execution: 'started' })
    expect(adapter.start).toHaveBeenCalledTimes(1)
    expect(adapter.write).toHaveBeenCalledTimes(1)
    await expect(orchestrator.submitCommand(input)).resolves.toMatchObject({ success: false })
  })

  it('does not launch a code block when its workspace disappears', async () => {
    const adapter = { start: vi.fn(), write: vi.fn() }
    const { registry, orchestrator } = createOrchestrator({ executionAdapter: adapter })
    registry.register({
      sessionId: 'missing',
      runtime: {
        ...runtime,
        workspaceRef: { kind: 'local', path: '/missing-studio-code-block-workspace' },
        cwd: '/missing-studio-code-block-workspace',
      },
      codeBlockSource: { conversationId: 'chat', messageId: 'msg', contentIndex: 0, line: 0 },
    })
    await expect(
      orchestrator.submitCommand({
        terminalSessionId: 'missing',
        command: 'pwd',
        actor: 'user',
        permissionPolicy: askRiskyPolicy,
      }),
    ).resolves.toMatchObject({ execution: 'not-started' })
    expect(adapter.start).not.toHaveBeenCalled()
    expect(adapter.write).not.toHaveBeenCalled()
    expect(registry.get('missing')?.status).toBe('error')
  })

  it('reports lost project identity to the original idle terminal after approval', async () => {
    const adapter = { start: vi.fn(), write: vi.fn() }
    const { registry, orchestrator, recordEvent } = createOrchestrator({
      executionAdapter: adapter,
      assertWorkspaceOrigin: vi.fn().mockRejectedValue(Error('项目目录已被替换')),
    })
    registry.register({ sessionId: 'original', runtime })
    await expect(
      orchestrator.submitCommand({
        terminalSessionId: 'original',
        actor: 'user',
        command: 'pwd',
        permissionPolicy: { mode: 'ask-every-command', requireConfirmationFor: [] },
      }),
    ).resolves.toMatchObject({ success: false, status: 'rejected' })
    expect(registry.get('original')).toMatchObject({
      status: 'error',
      errorMessage: '项目目录已被替换',
    })
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', workspaceKey: '/workspace' }),
    )
    expect(adapter.start).not.toHaveBeenCalled()
    expect(adapter.write).not.toHaveBeenCalled()
  })

  it.each(['confirmation', 'audit', 'start', 'replace', 'foreign'] as const)(
    'rejects a stale command at %s without writing to a different session',
    async (step) => {
      let current = true
      const registry = new TerminalSessionRegistry()
      registry.register({ sessionId: 'same', runtime })
      const write = vi.fn()
      const start = vi.fn(async () => {
        if (step === 'start') current = false
        return { processId: 1, sessionId: 'same', status: 'running' as const }
      })
      const { orchestrator } = createOrchestrator({
        registry,
        executionAdapter: { start, write },
        requestConfirmation: vi.fn(async () => {
          if (step === 'confirmation') current = false
          if (step === 'replace') {
            registry.remove('same')
            registry.register({
              sessionId: 'same',
              runtime: { ...runtime, workspaceRef: { kind: 'local', path: '/b' } },
            })
          }
          return true
        }),
        recordEvent: vi.fn(async () => {
          if (step === 'audit') current = false
        }),
      })
      const result = await orchestrator.submitCommand(
        {
          terminalSessionId: 'same',
          command: 'echo test',
          actor: 'user',
          permissionPolicy: { mode: 'ask-every-command', requireConfirmationFor: [] },
          workspaceKey: step === 'foreign' ? '/b' : '/workspace',
        },
        () => current,
      )
      expect(result).toMatchObject({ success: false, status: 'rejected' })
      expect(write).not.toHaveBeenCalled()
      if (step !== 'start') expect(start).not.toHaveBeenCalled()
      if (step === 'replace')
        expect(registry.get('same')).toMatchObject({
          status: 'idle',
          runtime: { workspaceRef: { path: '/b' } },
        })
    },
  )

  it('accepts low-risk commands without confirmation but does not execute them', async () => {
    const { registry, requestConfirmation, recordEvent, orchestrator } = createOrchestrator()
    registry.register({ sessionId: 'terminal-1', runtime, now: 100 })

    await expect(
      orchestrator.submitCommand({
        terminalSessionId: 'terminal-1',
        command: 'pwd',
        actor: 'user',
        permissionPolicy: askRiskyPolicy,
      }),
    ).resolves.toEqual({
      success: true,
      status: 'accepted',
      risk: 'read',
      execution: 'not-started',
      message: 'Terminal 命令已通过权限检查；真实执行尚未接入',
    })

    expect(requestConfirmation).not.toHaveBeenCalled()
    expect(recordEvent).toHaveBeenCalledWith({
      id: 'audit-1',
      terminalSessionId: 'terminal-1',
      workspaceKey: '/workspace',
      timestamp: 1000,
      kind: 'command-submitted',
      actor: 'user',
      command: 'pwd',
      risk: 'read',
      approved: true,
      message: 'Terminal 命令已通过权限检查，准备提交到执行后端',
    })
    expect(registry.get('terminal-1')).toMatchObject({
      status: 'idle',
      lastCommand: 'pwd',
    })
  })

  it.each(['strict', 'auto', 'full'] as const)(
    'binds agent commands to the %s run through preference changes',
    async (permissionMode) => {
      const adapter = { start: vi.fn(), write: vi.fn() }
      const activeRun = vi.fn(() => ({
        runId: 'r',
        permissionMode,
        status: 'running' as const,
        workspaceKey: '/workspace',
      }))
      const { registry, orchestrator, requestConfirmation } = createOrchestrator({
        activeRun,
        executionAdapter: adapter,
      })
      registry.register({ sessionId: 'terminal-1', runtime })
      const input = {
        terminalSessionId: 'terminal-1',
        command: 'rm test-file',
        actor: 'agent' as const,
        permissionPolicy: askRiskyPolicy,
        permissionMode: permissionMode === 'full' ? 'strict' : 'full',
      }
      const result = await orchestrator.submitCommand(input, undefined, {
        conversationId: 'c',
        runId: 'r',
      })
      expect(result.success).toBe(true)
      expect(activeRun).toHaveBeenCalledWith('c')
      expect(adapter.write).toHaveBeenCalledOnce()
      expect(requestConfirmation).toHaveBeenCalledTimes(permissionMode === 'full' ? 0 : 1)
    },
  )

  it.each(['unbound', 'foreign', 'replaced', 'readonly'] as const)(
    'does not borrow a full terminal grant: %s',
    async (scenario) => {
      let runId = 'r'
      const adapter = { start: vi.fn(), write: vi.fn() }
      const { registry, orchestrator, requestConfirmation } = createOrchestrator({
        activeRun: () => ({
          runId,
          status: 'running',
          permissionMode: 'full',
          workspaceKey: scenario === 'foreign' ? '/other' : '/workspace',
        }),
        recordEvent: vi.fn(async () => {
          runId = 'other'
        }),
        executionAdapter: adapter,
      })
      registry.register({ sessionId: 'terminal-1', runtime })
      const result = await orchestrator.submitCommand(
        {
          terminalSessionId: 'terminal-1',
          command: 'rm test-file',
          actor: 'agent',
          permissionPolicy: scenario === 'readonly' ? readOnlyPolicy : askRiskyPolicy,
        },
        undefined,
        scenario === 'unbound' ? undefined : { conversationId: 'c', runId: 'r' },
      )
      expect(result.success).toBe(false)
      expect(adapter.write).not.toHaveBeenCalled()
      expect(requestConfirmation).not.toHaveBeenCalled()
    },
  )

  it('blocks active sessions while waiting for risky command confirmation', async () => {
    let approveCommand = (_approved: boolean): void => {
      throw new Error('确认回调尚未就绪')
    }
    const requestConfirmation = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          approveCommand = resolve
        }),
    )
    const { registry, recordEvent, orchestrator } = createOrchestrator({ requestConfirmation })
    registry.register({ sessionId: 'terminal-1', runtime, now: 100 })
    registry.transition('terminal-1', 'starting', { now: 110 })
    registry.transition('terminal-1', 'running', { now: 120, processId: 42 })

    const resultPromise = orchestrator.submitCommand({
      terminalSessionId: 'terminal-1',
      command: 'rm -rf dist',
      actor: 'user',
      permissionPolicy: askRiskyPolicy,
    })

    expect(registry.get('terminal-1')).toMatchObject({
      status: 'blocked',
      lastCommand: 'rm -rf dist',
      processId: 42,
    })
    expect(requestConfirmation).toHaveBeenCalledWith({
      terminalSessionId: 'terminal-1',
      workspaceKey: '/workspace',
      command: 'rm -rf dist',
      actor: 'user',
      risk: 'destructive',
      reason: '命令风险需要确认',
      cwd: '/workspace',
      runtime,
    })

    approveCommand(true)
    await expect(resultPromise).resolves.toMatchObject({
      success: true,
      status: 'accepted',
      risk: 'destructive',
      execution: 'not-started',
    })
    expect(registry.get('terminal-1')).toMatchObject({
      status: 'running',
      lastCommand: 'rm -rf dist',
      processId: 42,
    })
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'command-submitted',
        command: 'rm -rf dist',
        approved: true,
      }),
    )
  })

  it('restores state and does not submit commands when confirmation is denied', async () => {
    const { registry, recordEvent, orchestrator } = createOrchestrator({
      requestConfirmation: vi.fn(async () => false),
    })
    registry.register({ sessionId: 'terminal-1', runtime, now: 100 })
    registry.transition('terminal-1', 'starting', { now: 110 })
    registry.transition('terminal-1', 'running', { now: 120 })

    await expect(
      orchestrator.submitCommand({
        terminalSessionId: 'terminal-1',
        command: 'pnpm install',
        actor: 'user',
        permissionPolicy: askRiskyPolicy,
      }),
    ).resolves.toEqual({
      success: false,
      status: 'denied',
      risk: 'write',
      error: 'Terminal 命令未获确认，真实执行未启动',
    })

    expect(registry.get('terminal-1')).toMatchObject({
      status: 'running',
      lastCommand: 'pnpm install',
    })
    expect(recordEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'command-submitted' }),
    )
  })

  it('records denied commands without requesting confirmation', async () => {
    const { registry, requestConfirmation, recordEvent, orchestrator } = createOrchestrator()
    registry.register({ sessionId: 'terminal-1', runtime, now: 100 })

    await expect(
      orchestrator.submitCommand({
        terminalSessionId: 'terminal-1',
        command: 'touch a.txt',
        actor: 'user',
        permissionPolicy: readOnlyPolicy,
      }),
    ).resolves.toEqual({
      success: false,
      status: 'denied',
      risk: 'write',
      error: '当前 Terminal 为只读模式',
    })

    expect(requestConfirmation).not.toHaveBeenCalled()
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'command-denied',
        command: 'touch a.txt',
        risk: 'write',
        approved: false,
        message: '当前 Terminal 为只读模式',
      }),
    )
  })

  it('dispatches accepted idle commands to the execution adapter and audits unavailable backend errors', async () => {
    const executionAdapter = new NoopTerminalExecutionAdapter({
      backend: 'local-shell',
      now: () => 2000,
    })
    const { registry, recordEvent, orchestrator } = createOrchestrator({ executionAdapter })
    registry.register({ sessionId: 'terminal-1', runtime, now: 100 })

    await expect(
      orchestrator.submitCommand({
        terminalSessionId: 'terminal-1',
        command: 'pwd',
        actor: 'user',
        permissionPolicy: askRiskyPolicy,
      }),
    ).resolves.toMatchObject({
      success: true,
      status: 'accepted',
      execution: 'not-started',
    })

    expect(recordEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        kind: 'error',
        terminalSessionId: 'terminal-1',
        workspaceKey: '/workspace',
        actor: 'user',
        command: 'pwd',
        message: 'Terminal 执行适配器尚未接入真实 shell',
        executionError: {
          layer: 'execution-backend',
          code: 'EXECUTION_BACKEND_UNAVAILABLE',
          message: 'Terminal 执行适配器尚未接入真实 shell',
          retryable: false,
          context: {
            backend: 'local-shell',
            operation: 'terminal.start',
            sessionId: 'terminal-1',
          },
        },
      }),
    )
  })

  it('writes user commands to a running interactive terminal and audits generic failures', async () => {
    const executionAdapter = {
      start: vi.fn(async () => ({ sessionId: 'terminal-1', status: 'running' as const })),
      write: vi.fn(async () => {
        throw new Error('write failed')
      }),
    }
    const { registry, recordEvent, orchestrator } = createOrchestrator({ executionAdapter })
    registry.register({ sessionId: 'terminal-1', runtime, now: 100 })
    registry.transition('terminal-1', 'starting', { now: 110 })
    registry.transition('terminal-1', 'running', { now: 120 })

    await expect(
      orchestrator.submitCommand({
        terminalSessionId: 'terminal-1',
        command: 'git status --short',
        actor: 'user',
        permissionPolicy: askRiskyPolicy,
      }),
    ).resolves.toMatchObject({
      success: true,
      status: 'accepted',
      execution: 'not-started',
    })

    expect(executionAdapter.start).not.toHaveBeenCalled()
    expect(executionAdapter.write).toHaveBeenCalledWith({
      sessionId: 'terminal-1',
      data: 'git status --short\n',
      actor: 'user',
    })
    expect(recordEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        kind: 'error',
        actor: 'user',
        command: 'git status --short',
        message: 'write failed',
        executionError: undefined,
      }),
    )
  })

  it('rejects automatic command injection into a running interactive terminal', async () => {
    const executionAdapter = {
      start: vi.fn(),
      write: vi.fn(),
    }
    const { registry, requestConfirmation, recordEvent, orchestrator } = createOrchestrator({
      executionAdapter,
    })
    registry.register({ sessionId: 'terminal-1', runtime, now: 100 })
    registry.transition('terminal-1', 'starting', { now: 110 })
    registry.transition('terminal-1', 'running', { now: 120 })

    await expect(
      orchestrator.submitCommand({
        terminalSessionId: 'terminal-1',
        command: 'scp artifact server:/tmp/artifact',
        actor: 'agent',
        permissionPolicy: askRiskyPolicy,
      }),
    ).resolves.toEqual({
      success: false,
      status: 'rejected',
      error:
        'Terminal 正在运行交互式进程，无法安全注入自动命令；请等待前台命令结束，或在新 Terminal 中执行',
    })

    expect(requestConfirmation).not.toHaveBeenCalled()
    expect(recordEvent).not.toHaveBeenCalled()
    expect(executionAdapter.start).not.toHaveBeenCalled()
    expect(executionAdapter.write).not.toHaveBeenCalled()
  })

  it('rejects missing or busy sessions before permission evaluation', async () => {
    const { registry, requestConfirmation, recordEvent, orchestrator } = createOrchestrator()

    await expect(
      orchestrator.submitCommand({
        terminalSessionId: 'missing',
        command: 'pwd',
        actor: 'user',
        permissionPolicy: askRiskyPolicy,
      }),
    ).resolves.toEqual({
      success: false,
      status: 'rejected',
      error: 'Terminal session 不存在：missing',
    })

    registry.register({ sessionId: 'terminal-1', runtime, now: 100 })
    registry.transition('terminal-1', 'blocked', { now: 110 })

    await expect(
      orchestrator.submitCommand({
        terminalSessionId: 'terminal-1',
        command: 'pwd',
        actor: 'user',
        permissionPolicy: askRiskyPolicy,
      }),
    ).resolves.toEqual({
      success: false,
      status: 'rejected',
      error: 'Terminal session 当前状态不可提交命令：blocked',
    })

    expect(requestConfirmation).not.toHaveBeenCalled()
    expect(recordEvent).not.toHaveBeenCalled()
  })
})
