import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockIpcMain = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
    const foreground = [
      'terminal:submitCommand',
      'terminal:writePty',
      'terminal:startPty',
    ].includes(channel)
    mockIpcMain.handlers.set(
      channel,
      foreground ? (event, ...args) => handler(event, 7, ...args) : handler,
    )
  }),
}))

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
}))

import { remoteWorkspaceRef } from '../../shared/workspace-ref'
import { TerminalSessionRegistry } from '../terminal/terminal-session-registry'
import { registerTerminalIpc as registerProductionTerminalIpc } from './terminal-ipc'

const trustedRendererGuard = {
  workspaceActivation: () => ({
    workspacePath: '/workspace',
    ref: { kind: 'local', path: '/workspace' },
    generation: 7,
  }),
  assert: vi.fn(),
  isTrusted: vi.fn(() => true),
}

function registerTerminalIpc(...args: any[]): () => void {
  if (args[2]) args[2].mounts ??= { close: vi.fn(), dispose: vi.fn() }
  return (registerProductionTerminalIpc as (...values: any[]) => () => void)(
    args[0],
    trustedRendererGuard,
    ...args.slice(1),
  )
}

const terminalRuntime = {
  location: 'local',
  transport: 'local',
  backend: 'local-shell',
  workspaceRef: { kind: 'local', path: '/workspace' },
  cwd: '/workspace',
}

describe('registerTerminalIpc', () => {
  beforeEach(() => {
    mockIpcMain.handlers.clear()
    mockIpcMain.handle.mockClear()
    trustedRendererGuard.assert.mockReset()
    trustedRendererGuard.isTrusted.mockReset()
    trustedRendererGuard.isTrusted.mockReturnValue(true)
  })

  it('rejects oversized commands and terminal controls rather than truncating executable input', async () => {
    const submitCommand = vi.fn()
    registerTerminalIpc(null, undefined, undefined, { submitCommand } as never)
    const handler = mockIpcMain.handlers.get('terminal:submitCommand')!
    for (const command of ['echo ' + 'a'.repeat(4000), 'echo ok\u001b[2J', 'pwd\rtouch other']) {
      await expect(
        handler(
          {},
          {
            terminalSessionId: 'code',
            command,
            actor: 'user',
            permissionPolicy: { mode: 'ask-risky-command', requireConfirmationFor: [] },
          },
        ),
      ).resolves.toMatchObject({ success: false, status: 'rejected' })
    }
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('rejects an untrusted sender before resolving confirmations', () => {
    const terminalConfirmationService = {
      resolveConfirmation: vi.fn(() => true),
    } as any
    trustedRendererGuard.assert.mockImplementationOnce(() => {
      throw new Error('untrusted')
    })
    registerTerminalIpc(terminalConfirmationService)

    const handler = mockIpcMain.handlers.get('terminal:resolveCommandConfirmation')
    expect(() => handler?.({ sender: {} }, 'confirmation-1', true)).toThrow('untrusted')
    expect(terminalConfirmationService.resolveConfirmation).not.toHaveBeenCalled()
  })

  it('registers command confirmation resolver', () => {
    const terminalConfirmationService = {
      resolveConfirmation: vi.fn(() => true),
    } as any

    registerTerminalIpc(terminalConfirmationService)

    expect(mockIpcMain.handle).toHaveBeenCalledWith(
      'terminal:resolveCommandConfirmation',
      expect.any(Function),
    )

    const handler = mockIpcMain.handlers.get('terminal:resolveCommandConfirmation')
    expect(handler?.({}, 'confirmation-1', true)).toEqual({ success: true })
    expect(terminalConfirmationService.resolveConfirmation).toHaveBeenCalledWith(
      'confirmation-1',
      true,
    )
  })

  it('returns success false when no pending confirmation exists', () => {
    const terminalConfirmationService = {
      resolveConfirmation: vi.fn(() => false),
    } as any

    registerTerminalIpc(terminalConfirmationService)

    const handler = mockIpcMain.handlers.get('terminal:resolveCommandConfirmation')
    expect(handler?.({}, 'missing', false)).toEqual({ success: false })
  })

  it('does not subscribe to execution events when handler registration fails', () => {
    const onEvent = vi.fn(() => vi.fn())
    const failingGuard = {
      assert: vi.fn(),
      isTrusted: vi.fn(() => true),
      ipcRegistrations: {
        handle: vi.fn(() => {
          throw new Error('handler registration failed')
        }),
      },
    }

    expect(() =>
      registerProductionTerminalIpc(null, failingGuard as never, undefined, undefined, undefined, {
        onEvent,
      } as never),
    ).toThrow('handler registration failed')
    expect(onEvent).not.toHaveBeenCalled()
  })

  it('returns an idempotent execution event disposer after all handlers register', () => {
    const unsubscribe = vi.fn()
    const onEvent = vi.fn(() => unsubscribe)

    const dispose = registerTerminalIpc(null, undefined, undefined, undefined, { onEvent } as never)

    expect(mockIpcMain.handle).toHaveBeenCalledTimes(13)
    expect(onEvent).toHaveBeenCalledOnce()
    dispose()
    dispose()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('lists terminal audit events with a normalized filter', async () => {
    const terminalConfirmationService = {
      resolveConfirmation: vi.fn(() => true),
    } as any
    const terminalAuditStore = {
      listEvents: vi.fn(async () => [{ id: 'audit-1' }]),
      clearSession: vi.fn(),
      clearAll: vi.fn(),
    } as any

    registerTerminalIpc(terminalConfirmationService, terminalAuditStore)

    const handler = mockIpcMain.handlers.get('terminal:listAuditEvents')
    await expect(
      handler?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          workspaceKey: 123,
          limit: 2.8,
        },
      ),
    ).resolves.toEqual([{ id: 'audit-1' }])
    expect(terminalAuditStore.listEvents).toHaveBeenCalledWith({
      terminalSessionId: 'terminal-1',
      workspaceKey: null,
      limit: 2,
    })
  })

  it('lists terminal session snapshots from the registry', async () => {
    const terminalSessionRegistry = {
      list: vi.fn(() => [
        {
          sessionId: 'terminal-1',
          runtime: terminalRuntime,
          status: 'running',
          createdAt: 100,
          updatedAt: 200,
          processId: 42,
          lastCommand: 'pwd',
        },
      ]),
    } as any

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      { listEvents: vi.fn() } as any,
      terminalSessionRegistry,
    )

    const handler = mockIpcMain.handlers.get('terminal:listSessions')
    await expect(handler?.({})).resolves.toEqual([
      {
        sessionId: 'terminal-1',
        runtime: terminalRuntime,
        status: 'running',
        createdAt: 100,
        updatedAt: 200,
        processId: 42,
        exitCode: undefined,
        signal: undefined,
        exitedAt: undefined,
        errorMessage: undefined,
        lastCommand: 'pwd',
        workspaceKey: '/workspace',
        permissionPolicy: undefined,
        closePolicy: undefined,
        attachable: true,
        outputBuffer: [],
        commandHistory: [],
      },
    ])
  })

  it('degrades terminal session listing when registry is unavailable', async () => {
    registerTerminalIpc({ resolveConfirmation: vi.fn() } as any, { listEvents: vi.fn() } as any)

    await expect(mockIpcMain.handlers.get('terminal:listSessions')?.({})).resolves.toEqual([])
  })

  it('uses the approved parser-first priority for malformed PTY starts', async () => {
    registerTerminalIpc(null)

    await expect(
      mockIpcMain.handlers.get('terminal:startPty')?.({}, { terminalSessionId: '' }),
    ).resolves.toEqual({ success: false, error: 'Terminal PTY 启动参数无效' })
  })

  it('rejects malformed PTY starts before calling an available adapter', async () => {
    const terminalExecutionAdapter = {
      onEvent: vi.fn(() => vi.fn()),
      start: vi.fn(),
    } as any
    const terminalSessionRegistry = { get: vi.fn() } as any

    registerTerminalIpc(
      null,
      undefined,
      terminalSessionRegistry,
      undefined,
      terminalExecutionAdapter,
    )

    await expect(
      mockIpcMain.handlers.get('terminal:startPty')?.({}, { terminalSessionId: '' }),
    ).resolves.toEqual({ success: false, error: 'Terminal PTY 启动参数无效' })
    expect(terminalExecutionAdapter.start).not.toHaveBeenCalled()
  })

  it('lets main resolve a host terminal and never trusts a command from the renderer', async () => {
    const hostId = '11111111-1111-4111-8111-111111111111'
    const start = vi.fn(async (_input: unknown) => ({ processId: 1 }))
    const hostLaunch = vi.fn(() => ({
      command: '/usr/bin/ssh',
      args: ['lab'],
      env: { SSHPASS: 'secret' },
    }))
    const registerWith = (launch?: typeof hostLaunch) =>
      registerTerminalIpc(
        null,
        undefined,
        new TerminalSessionRegistry(),
        undefined,
        { start, onEvent: () => () => {} } as never,
        undefined,
        undefined,
        launch,
      )
    registerWith(hostLaunch)
    let session = 0
    const request = (runtime: object, extra: object = {}) =>
      mockIpcMain.handlers.get('terminal:startPty')!(
        {},
        {
          terminalSessionId: `host-terminal-${++session}`,
          runtime: { ...terminalRuntime, ...runtime },
          ...extra,
        },
      )
    expect(await request({ hostId }, { launch: { command: 'evil', args: [] } })).toMatchObject({
      success: false,
    })
    expect(start).not.toHaveBeenCalled()
    const result = await request({ hostId })
    expect(result).toMatchObject({ success: true })
    expect(JSON.stringify(result)).not.toContain('secret')
    expect(hostLaunch).toHaveBeenCalledWith(hostId)
    expect(start).toHaveBeenLastCalledWith(
      expect.objectContaining({
        env: { SSHPASS: 'secret' },
        launch: { command: '/usr/bin/ssh', args: ['lab'] },
      }),
    )

    expect(await request({ hostId: '-oProxyCommand=x' })).toMatchObject({ success: false })
    expect(await request({ hostId: 'colab:--help' })).toMatchObject({ success: false })
    expect(await request({ hostId: 'colab:ep-test' })).toMatchObject({ success: true })
    expect(hostLaunch).toHaveBeenCalledWith('colab:ep-test')
    expect(await request({ hostId: 'android:-oEvil' })).toMatchObject({ success: false })
    expect(await request({ hostId: 'android:192.168.31.104:41927' })).toMatchObject({
      success: true,
    })
    expect(hostLaunch).toHaveBeenCalledWith('android:192.168.31.104:41927')
    await request({})
    expect(start.mock.calls.at(-1)![0]).not.toHaveProperty('launch')

    start.mockClear()
    registerWith()
    expect(await request({ hostId })).toMatchObject({
      success: false,
      error: expect.stringContaining('主机服务未就绪'),
    })
    expect(start).not.toHaveBeenCalled()
  })

  it('reports an unavailable PTY backend for a valid start request', async () => {
    registerTerminalIpc(null)

    await expect(
      mockIpcMain.handlers.get('terminal:startPty')?.(
        {},
        { terminalSessionId: 'terminal-1', runtime: terminalRuntime },
      ),
    ).resolves.toEqual({ success: false, error: 'Terminal PTY 执行后端未就绪' })
  })

  it('updates the authoritative terminal registry before publishing execution events', () => {
    const order: string[] = []
    let executionListener: ((event: any) => void) | undefined
    const terminalSessionRegistry = {
      get: vi.fn(() => ({ sessionId: 'terminal-1', status: 'running' })),
      transition: vi.fn(() => order.push('registry')),
    } as any
    const terminalExecutionAdapter = {
      onEvent: vi.fn((listener) => {
        executionListener = listener
      }),
    } as any
    const webContents = {
      send: vi.fn(() => order.push('renderer')),
    } as any
    const terminalSessionStore = {
      appendExecutionEvent: vi.fn(async () => undefined),
    } as any

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      { recordEvent: vi.fn(async () => undefined) } as any,
      terminalSessionRegistry,
      undefined,
      terminalExecutionAdapter,
      webContents,
      terminalSessionStore,
    )
    executionListener?.({
      kind: 'exit',
      sessionId: 'terminal-1',
      timestamp: 200,
      exitCode: 0,
    })

    expect(order).toEqual(['registry', 'renderer'])
    expect(terminalSessionRegistry.transition).toHaveBeenCalledWith('terminal-1', 'exited', {
      now: 200,
      exitCode: 0,
      errorMessage: undefined,
    })
    expect(webContents.send).toHaveBeenCalledWith(
      'terminal:executionEvent',
      expect.objectContaining({ kind: 'exit', sessionId: 'terminal-1' }),
    )
  })

  it('submits terminal commands through the orchestrator with normalized input', async () => {
    const terminalCommandOrchestrator = {
      submitCommand: vi.fn(async () => ({
        success: true,
        status: 'accepted',
        risk: 'read',
        execution: 'not-started',
        message: 'ok',
      })),
    } as any
    const terminalSessionStore = {
      appendCommand: vi.fn(async () => undefined),
    } as any

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      { listEvents: vi.fn() } as any,
      undefined,
      terminalCommandOrchestrator,
      undefined,
      undefined,
      terminalSessionStore,
    )

    const handler = mockIpcMain.handlers.get('terminal:submitCommand')
    await expect(
      handler?.(
        {},
        {
          terminalSessionId: ' terminal-1 ',
          command: '  pwd  ',
          actor: 'user',
          workspaceKey: 123,
          permissionPolicy: {
            mode: 'ask-risky-command',
            requireConfirmationFor: ['write', 'write', 'not-risk'],
            allowlist: [' pwd ', ''],
            denylist: [' rm -rf   dist '],
          },
        },
      ),
    ).resolves.toEqual({
      success: true,
      status: 'accepted',
      risk: 'read',
      execution: 'not-started',
      message: 'ok',
    })

    expect(terminalCommandOrchestrator.submitCommand).toHaveBeenCalledWith(
      {
        terminalSessionId: 'terminal-1',
        command: 'pwd',
        actor: 'user',
        workspaceKey: null,
        permissionPolicy: {
          mode: 'ask-risky-command',
          requireConfirmationFor: ['write'],
          allowlist: ['pwd'],
          denylist: ['rm -rf dist'],
        },
      },
      expect.any(Function),
    )
    expect(terminalSessionStore.appendCommand).toHaveBeenCalledWith('terminal-1', 'pwd', 'user')
  })

  it('rejects a fresh id with the active ref but another project cwd', async () => {
    const services = createTerminalPriorityServices()
    registerTerminalIpc(
      services.confirmation,
      services.audit,
      services.registry,
      services.orchestrator,
      services.execution,
      undefined,
      services.sessionStore,
    )
    const input = { terminalSessionId: 'fresh', runtime: { ...terminalRuntime, cwd: '/other' } }
    for (const [method, args] of [
      ['startPty', input],
      ['recordLifecycleEvent', { ...input, kind: 'created' }],
    ] as const) {
      expect(await mockIpcMain.handlers.get('terminal:' + method)!({}, args)).toMatchObject({
        success: false,
      })
    }
    expect(services.execution.start).not.toHaveBeenCalled()
    expect(services.sessionStore.upsertSession).not.toHaveBeenCalled()
  })

  it('rejects input, reattachment and re-registration of an id owned by another project', async () => {
    const services = createTerminalPriorityServices()
    const other = {
      ...terminalRuntime,
      workspaceRef: { kind: 'local', path: '/other' },
      cwd: '/other',
    }
    services.registry.get.mockReturnValue({
      runtime: other,
      sessionId: 'terminal-1',
      status: 'running',
    })
    registerTerminalIpc(
      services.confirmation,
      services.audit,
      services.registry,
      services.orchestrator,
      services.execution,
      undefined,
      services.sessionStore,
    )
    for (const [method, args] of [
      ['writePty', { data: 'pwd\r' }],
      ['startPty', { runtime: terminalRuntime }],
      ['recordLifecycleEvent', { runtime: terminalRuntime, kind: 'created' }],
      ['recordLifecycleEvent', { runtime: terminalRuntime, kind: 'terminated' }],
    ] as const) {
      expect(
        await mockIpcMain.handlers.get('terminal:' + method)!(
          {},
          { ...args, terminalSessionId: 'terminal-1' },
        ),
      ).toMatchObject({ success: false })
    }
    expect(services.execution.start).not.toHaveBeenCalled()
    expect(services.execution.write).not.toHaveBeenCalled()
    expect(services.execution.terminate).not.toHaveBeenCalled()
    expect(services.sessionStore.upsertSession).not.toHaveBeenCalled()
  })

  it('throttles useful Colab PTY output separately from user input and exit', async () => {
    const registry = new TerminalSessionRegistry()
    const input = vi.fn(),
      exit = vi.fn()
    let emit!: (event: unknown) => void
    const adapter = {
      start: vi.fn(async () => ({ processId: 1 })),
      onEvent: (listener: typeof emit) => {
        emit = listener
        return () => {}
      },
    }
    const hostId = 'colab:ep1',
      sessionId = 'terminal-1'
    const start = () =>
      mockIpcMain.handlers.get('terminal:startPty')!(
        {},
        { terminalSessionId: sessionId, runtime: { ...terminalRuntime, hostId } },
      )
    const launch = vi.fn(async () => ({ command: 'colab', args: ['ssh', '-s', 'dev'], env: {} }))
    registerTerminalIpc(
      null,
      undefined,
      registry,
      undefined,
      adapter,
      undefined,
      undefined,
      launch,
      input,
      exit,
    )
    expect(await start()).toMatchObject({ success: true })
    expect(input).not.toHaveBeenCalled()
    emit({ kind: 'started', sessionId, timestamp: 1 })
    const now = vi.spyOn(performance, 'now').mockReturnValue(100)
    const output = (data: string, id = sessionId) =>
      emit({ kind: 'output', sessionId: id, timestamp: 1, data, stream: 'stdout' })
    try {
      for (const data of ['', '\0\0', '\r\n\t', '\x1b[0m\x07']) output(data)
      expect(input.mock.calls).toEqual([[hostId]])
      for (let i = 0; i < 100; i++) output('training progress')
      now.mockReturnValue(1099)
      output('1%')
      expect(input).toHaveBeenCalledTimes(2)
      now.mockReturnValue(1100)
      output('2%')
      registry.register({
        sessionId: 'other',
        runtime: { ...registry.get(sessionId)!.runtime, hostId: 'colab:ep2' },
      })
      output('epoch 1', 'other')
      registry.register({
        sessionId: 'local',
        runtime: { ...registry.get(sessionId)!.runtime, hostId: undefined },
      })
      output('local', 'local')
      expect(input.mock.calls).toEqual([
        [hostId],
        [hostId, 'output'],
        [hostId, 'output'],
        ['colab:ep2', 'output'],
      ])
    } finally {
      now.mockRestore()
    }
    emit({ kind: 'exit', sessionId, timestamp: 2 })
    expect(exit.mock.calls).toEqual([[hostId]])
    expect(registry.get(sessionId)?.status).toBe('exited')
    registry.remove(sessionId)
    launch.mockImplementationOnce(async () => {
      registry.remove(sessionId)
      return { command: 'colab', args: [], env: {} }
    })
    expect(await start()).toMatchObject({ success: false })
    expect(adapter.start).toHaveBeenCalledTimes(1)
  })
  it('reports only a Colab endpoint after accepted PTY input', async () => {
    const input = vi.fn()
    const write = vi.fn().mockRejectedValueOnce(Error('closed')).mockResolvedValue(undefined)
    registerTerminalIpc(
      null,
      undefined,
      { get: () => ({ runtime: { ...terminalRuntime, hostId: 'colab:ep1' } }) },
      undefined,
      { write, onEvent: () => () => {} },
      undefined,
      undefined,
      undefined,
      input,
    )
    const send = () =>
      mockIpcMain.handlers.get('terminal:writePty')!(
        {},
        { terminalSessionId: 'terminal-1', data: 'private keystrokes' },
      )
    expect(await send()).toMatchObject({ success: false })
    expect(input).not.toHaveBeenCalled()
    expect(await send()).toMatchObject({ success: true })
    expect(input.mock.calls).toEqual([['colab:ep1']])
  })
  it('does not persist raw PTY input such as passwords', async () => {
    const terminalExecutionAdapter = {
      onEvent: vi.fn(),
      write: vi.fn(async () => undefined),
    } as any
    const terminalSessionStore = {
      appendInput: vi.fn(),
    } as any

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      { listEvents: vi.fn() } as any,
      { get: () => ({ runtime: terminalRuntime }) },
      undefined,
      terminalExecutionAdapter,
      undefined,
      terminalSessionStore,
    )

    await expect(
      mockIpcMain.handlers.get('terminal:writePty')?.(
        {},
        { terminalSessionId: 'terminal-1', data: 'secret-password\r' },
      ),
    ).resolves.toEqual({ success: true })
    expect(terminalExecutionAdapter.write).toHaveBeenCalledWith({
      sessionId: 'terminal-1',
      data: 'secret-password\r',
      actor: 'user',
    })
    expect(terminalSessionStore.appendInput).not.toHaveBeenCalled()
  })

  it.each(['exited', 'error'] as const)(
    'does not restart a terminal session after it reaches %s',
    async (status) => {
      const terminalSessionRegistry = {
        get: vi.fn(() => ({ sessionId: 'terminal-1', status })),
        register: vi.fn(),
        transition: vi.fn(),
      } as any
      const terminalExecutionAdapter = {
        onEvent: vi.fn(),
        start: vi.fn(),
      } as any
      const terminalSessionStore = {
        getSession: vi.fn(async () => ({ sessionId: 'terminal-1', status })),
        upsertSession: vi.fn(),
      } as any

      registerTerminalIpc(
        { resolveConfirmation: vi.fn() } as any,
        { listEvents: vi.fn() } as any,
        terminalSessionRegistry,
        undefined,
        terminalExecutionAdapter,
        undefined,
        terminalSessionStore,
      )

      await expect(
        mockIpcMain.handlers.get('terminal:startPty')?.(
          {},
          {
            terminalSessionId: 'terminal-1',
            runtime: terminalRuntime,
            size: { columns: 120, rows: 32 },
          },
        ),
      ).resolves.toEqual({
        success: false,
        error: 'Terminal session 已结束；请创建新的 Terminal session',
      })
      expect(terminalExecutionAdapter.start).not.toHaveBeenCalled()
      expect(terminalSessionStore.upsertSession).not.toHaveBeenCalled()
    },
  )

  it('does not register a persisted terminal session that already exited', async () => {
    const terminalSessionRegistry = {
      get: vi.fn(() => null),
      register: vi.fn(),
      transition: vi.fn(),
    } as any
    const terminalExecutionAdapter = {
      onEvent: vi.fn(),
      start: vi.fn(),
    } as any
    const terminalSessionStore = {
      getSession: vi.fn(async () => ({ sessionId: 'terminal-1', status: 'exited' })),
      upsertSession: vi.fn(),
    } as any

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      { listEvents: vi.fn() } as any,
      terminalSessionRegistry,
      undefined,
      terminalExecutionAdapter,
      undefined,
      terminalSessionStore,
    )

    await expect(
      mockIpcMain.handlers.get('terminal:startPty')?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          runtime: terminalRuntime,
          size: { columns: 120, rows: 32 },
        },
      ),
    ).resolves.toEqual({
      success: false,
      error: 'Terminal session 已结束；请创建新的 Terminal session',
    })
    expect(terminalSessionRegistry.register).not.toHaveBeenCalled()
    expect(terminalExecutionAdapter.start).not.toHaveBeenCalled()
  })

  it.each(['running', 'exited'])(
    'rechecks the live PTY after a concurrent change to %s',
    async (status) => {
      const { confirmation, audit, registry, orchestrator, execution, sessionStore } =
        createTerminalPriorityServices()
      let current = 'idle'
      registry.get.mockImplementation(() => ({
        runtime: terminalRuntime,
        sessionId: 'terminal-1',
        status: current,
      }))
      sessionStore.upsertSession.mockImplementation(async () => {
        current = status
      })
      registerTerminalIpc(
        confirmation,
        audit,
        registry,
        orchestrator,
        execution,
        undefined,
        sessionStore,
      )
      const result = await mockIpcMain.handlers.get('terminal:startPty')!(
        {},
        { terminalSessionId: 'terminal-1', runtime: terminalRuntime },
      )
      expect(registry.transition).not.toHaveBeenCalled()
      expect(result.success).toBe(status === 'running')
      expect(execution.start).toHaveBeenCalledTimes(status === 'running' ? 1 : 0)
    },
  )

  it('records a PTY start failure as a terminal session final state', async () => {
    let session: any = null
    const terminalSessionRegistry = {
      get: vi.fn(() => session),
      register: vi.fn((input) => {
        session = { ...input, status: 'idle' }
      }),
      transition: vi.fn((_sessionId, status, patch = {}) => {
        session = { ...session, ...patch, status }
        return session
      }),
    } as any
    const terminalExecutionAdapter = {
      onEvent: vi.fn(),
      start: vi.fn(async () => {
        throw new Error('remote open failed')
      }),
    } as any
    const terminalSessionStore = {
      getSession: vi.fn(async () => null),
      upsertSession: vi.fn(async () => undefined),
      patchSession: vi.fn(async () => undefined),
    } as any

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      { listEvents: vi.fn() } as any,
      terminalSessionRegistry,
      undefined,
      terminalExecutionAdapter,
      undefined,
      terminalSessionStore,
    )

    await expect(
      mockIpcMain.handlers.get('terminal:startPty')?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          runtime: terminalRuntime,
          size: { columns: 120, rows: 32 },
        },
      ),
    ).resolves.toEqual({ success: false, error: 'remote open failed' })
    expect(terminalSessionRegistry.transition).toHaveBeenNthCalledWith(1, 'terminal-1', 'starting')
    expect(terminalSessionRegistry.transition).toHaveBeenNthCalledWith(2, 'terminal-1', 'error', {
      errorMessage: 'remote open failed',
    })
    expect(terminalSessionStore.patchSession).toHaveBeenCalledWith({
      sessionId: 'terminal-1',
      status: 'error',
      attachable: false,
      errorMessage: 'remote open failed',
    })
  })

  it('publishes a CodexHost start failure once for views that were unmounted', async () => {
    const workspaceRef = remoteWorkspaceRef(
      { endpointId: 'host-1', workspaceId: '/srv/demo', path: '/srv/demo' },
      'codexhost',
    )
    const activation = vi
      .spyOn(trustedRendererGuard, 'workspaceActivation')
      .mockReturnValue({ workspacePath: null, ref: workspaceRef, generation: 7 } as any)
    const runtime = {
      location: 'remote',
      transport: 'codexhost',
      backend: 'remote-shell',
      endpointId: 'host-1',
      workspaceRef,
      cwd: '/srv/demo',
    }
    let session: any = { sessionId: 'terminal-1', runtime, status: 'idle' }
    const registry = {
      get: () => session,
      transition: (_id: string, status: string) => (session = { ...session, status }),
    }
    const execution = {
      onEvent: vi.fn(),
      start: vi.fn(async () => {
        throw new Error('remote open failed')
      }),
    }
    const webContents = { send: vi.fn() }
    registerTerminalIpc(null, undefined, registry, undefined, execution, webContents)

    try {
      const start = mockIpcMain.handlers.get('terminal:startPty')!
      const input = { terminalSessionId: 'terminal-1', runtime }
      const results = await Promise.all([start({}, input), start({}, input)])
      expect(results.map((result) => result.success)).toEqual([false, false])
      expect(execution.start).toHaveBeenCalled()
      expect(webContents.send).toHaveBeenCalledOnce()
      expect(webContents.send).toHaveBeenCalledWith(
        'terminal:executionEvent',
        expect.objectContaining({
          kind: 'error',
          sessionId: 'terminal-1',
          message: 'remote open failed',
        }),
      )
    } finally {
      activation.mockRestore()
    }
  })

  it('rejects terminal command submission when orchestrator is unavailable', async () => {
    registerTerminalIpc({ resolveConfirmation: vi.fn() } as any, { listEvents: vi.fn() } as any)

    await expect(
      mockIpcMain.handlers.get('terminal:submitCommand')?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          command: 'pwd',
          actor: 'user',
          permissionPolicy: {
            mode: 'ask-risky-command',
            requireConfirmationFor: ['write'],
          },
        },
      ),
    ).resolves.toEqual({
      success: false,
      status: 'rejected',
      error: 'Terminal 命令编排器未就绪',
    })
  })

  it('rejects confirmation resolution when the confirmation service is unavailable', async () => {
    registerTerminalIpc(null, { listEvents: vi.fn() } as any)

    expect(
      mockIpcMain.handlers.get('terminal:resolveCommandConfirmation')?.({}, 'confirm-1', true),
    ).toEqual({
      success: false,
      error: 'Terminal 确认服务未就绪',
    })
  })

  it('rejects invalid terminal command submission input', async () => {
    const terminalCommandOrchestrator = {
      submitCommand: vi.fn(),
    } as any

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      { listEvents: vi.fn() } as any,
      undefined,
      terminalCommandOrchestrator,
    )

    await expect(
      mockIpcMain.handlers.get('terminal:submitCommand')?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          command: '   ',
          actor: 'robot',
          permissionPolicy: {
            mode: 'unknown-mode',
            requireConfirmationFor: ['write'],
          },
        },
      ),
    ).resolves.toEqual({
      success: false,
      status: 'rejected',
      error: 'Terminal 命令提交参数无效',
    })
    expect(terminalCommandOrchestrator.submitCommand).not.toHaveBeenCalled()
  })

  it('returns parser errors before unavailable Terminal services for structured inputs', async () => {
    registerTerminalIpc(null)

    await expect(
      mockIpcMain.handlers.get('terminal:submitCommand')?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          command: 'pwd',
          actor: 'robot',
          permissionPolicy: {
            mode: 'ask-risky-command',
            requireConfirmationFor: ['write'],
          },
        },
      ),
    ).resolves.toEqual({
      success: false,
      status: 'rejected',
      error: 'Terminal 命令提交参数无效',
    })
    await expect(
      mockIpcMain.handlers.get('terminal:recordLifecycleEvent')?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          kind: 'command-submitted',
        },
      ),
    ).resolves.toEqual({
      success: false,
      error: 'Terminal 生命周期审计事件无效',
    })
  })

  it.each([
    {
      channel: 'terminal:resolveCommandConfirmation',
      operation: 'resolveConfirmation',
      validArgs: ['confirmation-1', true],
      invalidArgs: ['', true],
      invalidResult: { success: false },
      unavailableResult: { success: false, error: 'Terminal 确认服务未就绪' },
    },
    {
      channel: 'terminal:recordLifecycleEvent',
      operation: 'recordEvent',
      validArgs: [{ terminalSessionId: 'terminal-1', kind: 'created' }],
      invalidArgs: [{ terminalSessionId: '', kind: 'created' }],
      invalidResult: { success: false, error: 'Terminal 生命周期审计事件无效' },
      unavailableResult: { success: false, error: 'Terminal 审计存储未就绪' },
    },
    {
      channel: 'terminal:submitCommand',
      operation: 'submitCommand',
      validArgs: [
        {
          terminalSessionId: 'terminal-1',
          command: 'pwd',
          actor: 'user',
          permissionPolicy: { mode: 'ask-risky-command', requireConfirmationFor: ['write'] },
        },
      ],
      invalidArgs: [
        {
          terminalSessionId: 'terminal-1',
          command: 'pwd',
          actor: 'robot',
          permissionPolicy: { mode: 'ask-risky-command', requireConfirmationFor: ['write'] },
        },
      ],
      invalidResult: {
        success: false,
        status: 'rejected',
        error: 'Terminal 命令提交参数无效',
      },
      unavailableResult: {
        success: false,
        status: 'rejected',
        error: 'Terminal 命令编排器未就绪',
      },
    },
    {
      channel: 'terminal:startPty',
      operation: 'start',
      validArgs: [{ terminalSessionId: 'terminal-1', runtime: terminalRuntime }],
      invalidArgs: [{ terminalSessionId: '', runtime: terminalRuntime }],
      invalidResult: { success: false, error: 'Terminal PTY 启动参数无效' },
      unavailableResult: { success: false, error: 'Terminal PTY 执行后端未就绪' },
    },
    {
      channel: 'terminal:writePty',
      operation: 'write',
      validArgs: [{ terminalSessionId: 'terminal-1', data: 'pwd\r' }],
      invalidArgs: [{ terminalSessionId: 'terminal-1', data: '' }],
      invalidResult: { success: false, error: 'Terminal PTY 写入参数无效' },
      unavailableResult: { success: false, error: 'Terminal PTY 执行后端未就绪' },
    },
    {
      channel: 'terminal:resizePty',
      operation: 'resize',
      validArgs: [{ terminalSessionId: 'terminal-1', size: { columns: 120, rows: 32 } }],
      invalidArgs: [{ terminalSessionId: 'terminal-1', size: { columns: 1, rows: 32 } }],
      invalidResult: { success: false, error: 'Terminal PTY resize 参数无效' },
      unavailableResult: { success: false, error: 'Terminal PTY 执行后端未就绪' },
    },
    {
      channel: 'terminal:terminatePty',
      operation: 'terminate',
      validArgs: ['terminal-1'],
      invalidArgs: [''],
      invalidResult: { success: false, error: 'terminalSessionId 不能为空' },
      unavailableResult: { success: false, error: 'Terminal PTY 执行后端未就绪' },
    },
    {
      channel: 'terminal:clearAuditSession',
      operation: 'clearSession',
      validArgs: ['terminal-1'],
      invalidArgs: [''],
      invalidResult: { success: false, error: 'terminalSessionId 不能为空' },
      unavailableResult: { success: false, error: 'Terminal 审计存储未就绪' },
    },
  ] as const)(
    'freezes parser and service priority for $channel',
    async ({ channel, operation, validArgs, invalidArgs, invalidResult, unavailableResult }) => {
      const services = createTerminalPriorityServices()
      registerTerminalIpc(
        services.confirmation,
        services.audit,
        services.registry,
        services.orchestrator,
        services.execution,
        undefined,
        services.sessionStore,
      )
      const availableHandler = mockIpcMain.handlers.get(channel)
      const operationSpy = services.operations[operation]

      await expect(Promise.resolve(availableHandler?.({}, ...invalidArgs))).resolves.toEqual(
        invalidResult,
      )
      expect(operationSpy).not.toHaveBeenCalled()
      await expect(Promise.resolve(availableHandler?.({}, ...validArgs))).resolves.toMatchObject({
        success: true,
      })
      expect(operationSpy).toHaveBeenCalledOnce()

      registerTerminalIpc(null)
      const unavailableHandler = mockIpcMain.handlers.get(channel)
      await expect(Promise.resolve(unavailableHandler?.({}, ...invalidArgs))).resolves.toEqual(
        invalidResult,
      )
      await expect(Promise.resolve(unavailableHandler?.({}, ...validArgs))).resolves.toEqual(
        unavailableResult,
      )
    },
  )

  it('freezes legacy Terminal argument and service behavior', async () => {
    const services = createTerminalPriorityServices()
    registerTerminalIpc(
      services.confirmation,
      services.audit,
      services.registry,
      services.orchestrator,
      services.execution,
      undefined,
      services.sessionStore,
    )

    await expect(mockIpcMain.handlers.get('terminal:listAuditEvents')?.({}, {})).resolves.toEqual(
      [],
    )
    await expect(mockIpcMain.handlers.get('terminal:listSessions')?.({})).resolves.toEqual([])
    await expect(mockIpcMain.handlers.get('terminal:clearAuditEvents')?.({})).resolves.toEqual({
      success: true,
    })
    expect(() =>
      mockIpcMain.handlers.get('terminal:listAuditEvents')?.({}, { nested: 'x'.repeat(100_001) }),
    ).toThrow()
    expect(() =>
      mockIpcMain.handlers.get('terminal:listSessions')?.({}, 'x'.repeat(100_001)),
    ).toThrow()
    expect(() =>
      mockIpcMain.handlers.get('terminal:clearAuditEvents')?.({}, 'x'.repeat(100_001)),
    ).toThrow()

    registerTerminalIpc(null)
    await expect(mockIpcMain.handlers.get('terminal:listAuditEvents')?.({}, {})).resolves.toEqual(
      [],
    )
    await expect(mockIpcMain.handlers.get('terminal:listSessions')?.({})).resolves.toEqual([])
    await expect(mockIpcMain.handlers.get('terminal:clearAuditEvents')?.({})).resolves.toEqual({
      success: false,
      error: 'Terminal 审计存储未就绪',
    })
  })

  it('rejects untrusted senders for every Terminal channel before parsing or services', () => {
    const services = createTerminalPriorityServices()
    trustedRendererGuard.assert.mockImplementation(() => {
      throw new Error('untrusted')
    })
    registerTerminalIpc(
      services.confirmation,
      services.audit,
      services.registry,
      services.orchestrator,
      services.execution,
      undefined,
      services.sessionStore,
    )
    const validArgsByChannel = new Map<string, readonly unknown[]>([
      ['terminal:resolveCommandConfirmation', ['confirmation-1', true]],
      ['terminal:recordLifecycleEvent', [{ terminalSessionId: 'terminal-1', kind: 'created' }]],
      ['terminal:listAuditEvents', [{}]],
      ['terminal:listSessions', []],
      [
        'terminal:submitCommand',
        [
          {
            terminalSessionId: 'terminal-1',
            command: 'pwd',
            actor: 'user',
            permissionPolicy: { mode: 'ask-risky-command', requireConfirmationFor: ['write'] },
          },
        ],
      ],
      ['terminal:startPty', [{ terminalSessionId: 'terminal-1', runtime: terminalRuntime }]],
      ['terminal:writePty', [{ terminalSessionId: 'terminal-1', data: 'pwd\r' }]],
      [
        'terminal:resizePty',
        [{ terminalSessionId: 'terminal-1', size: { columns: 120, rows: 32 } }],
      ],
      ['terminal:terminatePty', ['terminal-1']],
      ['terminal:clearAuditSession', ['terminal-1']],
      ['terminal:clearAuditEvents', []],
    ])

    for (const [channel, args] of validArgsByChannel) {
      expect(() => mockIpcMain.handlers.get(channel)?.({}, ...args)).toThrow('untrusted')
    }
    for (const operation of Object.values(services.operations)) {
      expect(operation).not.toHaveBeenCalled()
    }
  })

  it('records terminal lifecycle audit events with sanitized input', async () => {
    const terminalAuditStore = {
      recordEvent: vi.fn(async () => undefined),
    } as any

    registerTerminalIpc({ resolveConfirmation: vi.fn() } as any, terminalAuditStore)

    const handler = mockIpcMain.handlers.get('terminal:recordLifecycleEvent')
    await expect(
      handler?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          workspaceKey: 123,
          kind: 'created',
          message: 'x'.repeat(600),
        },
      ),
    ).resolves.toEqual({ success: true })
    expect(terminalAuditStore.recordEvent).toHaveBeenCalledWith({
      terminalSessionId: 'terminal-1',
      workspaceKey: null,
      kind: 'created',
      message: 'x'.repeat(500),
    })
  })

  it('registers terminal sessions on created lifecycle events', async () => {
    const terminalAuditStore = {
      recordEvent: vi.fn(async () => undefined),
    } as any
    const terminalSessionRegistry = {
      get: vi.fn(() => null),
      register: vi.fn(),
      remove: vi.fn(),
      transition: vi.fn(),
    } as any
    const terminalSessionStore = {
      upsertSession: vi.fn(async () => undefined),
    } as any
    const permissionPolicy = {
      mode: 'ask-risky-command',
      requireConfirmationFor: ['write'],
    }

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      terminalAuditStore,
      terminalSessionRegistry,
      undefined,
      undefined,
      undefined,
      terminalSessionStore,
    )

    const handler = mockIpcMain.handlers.get('terminal:recordLifecycleEvent')
    await expect(
      handler?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          workspaceKey: '/workspace',
          kind: 'created',
          runtime: terminalRuntime,
          permissionPolicy,
          closePolicy: 'keep-running',
        },
      ),
    ).resolves.toEqual({ success: true })

    expect(terminalSessionRegistry.register).toHaveBeenCalledWith({
      sessionId: 'terminal-1',
      runtime: terminalRuntime,
    })
    expect(terminalSessionStore.upsertSession).toHaveBeenCalledWith({
      sessionId: 'terminal-1',
      runtime: terminalRuntime,
      status: 'idle',
      permissionPolicy,
      closePolicy: 'keep-running',
      attachable: false,
    })
    expect(terminalAuditStore.recordEvent).toHaveBeenCalledWith({
      terminalSessionId: 'terminal-1',
      workspaceKey: '/workspace',
      kind: 'created',
      message: undefined,
    })
  })

  it('does not register created sessions when runtime is missing', async () => {
    const terminalAuditStore = {
      recordEvent: vi.fn(async () => undefined),
    } as any
    const terminalSessionRegistry = {
      get: vi.fn(() => null),
      register: vi.fn(),
      remove: vi.fn(),
      transition: vi.fn(),
    } as any

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      terminalAuditStore,
      terminalSessionRegistry,
    )

    const handler = mockIpcMain.handlers.get('terminal:recordLifecycleEvent')
    await expect(
      handler?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          kind: 'created',
        },
      ),
    ).resolves.toEqual({ success: true })

    expect(terminalSessionRegistry.register).not.toHaveBeenCalled()
    expect(terminalAuditStore.recordEvent).toHaveBeenCalled()
  })

  it('removes terminal sessions on closed lifecycle events', async () => {
    const terminalAuditStore = {
      recordEvent: vi.fn(async () => undefined),
    } as any
    const terminalSessionRegistry = {
      get: vi.fn(),
      register: vi.fn(),
      remove: vi.fn(),
      transition: vi.fn(),
    } as any

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      terminalAuditStore,
      terminalSessionRegistry,
    )

    const handler = mockIpcMain.handlers.get('terminal:recordLifecycleEvent')
    await expect(
      handler?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          kind: 'closed',
        },
      ),
    ).resolves.toEqual({ success: true })

    expect(terminalSessionRegistry.remove).toHaveBeenCalledWith('terminal-1')
  })

  it('transitions active terminal sessions to exited before terminated removal', async () => {
    const terminalAuditStore = {
      recordEvent: vi.fn(async () => undefined),
    } as any
    const terminalSessionRegistry = {
      get: vi.fn(() => ({ sessionId: 'terminal-1', status: 'running' })),
      register: vi.fn(),
      remove: vi.fn(),
      transition: vi.fn(),
    } as any

    registerTerminalIpc(
      { resolveConfirmation: vi.fn() } as any,
      terminalAuditStore,
      terminalSessionRegistry,
    )

    const handler = mockIpcMain.handlers.get('terminal:recordLifecycleEvent')
    await expect(
      handler?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          kind: 'terminated',
        },
      ),
    ).resolves.toEqual({ success: true })

    expect(terminalSessionRegistry.transition).toHaveBeenCalledWith('terminal-1', 'exited', {
      exitCode: undefined,
      errorMessage: 'Terminal 关闭时请求结束进程',
    })
    expect(terminalSessionRegistry.remove).toHaveBeenCalledWith('terminal-1')
  })

  it('rejects invalid terminal lifecycle audit events', async () => {
    const terminalAuditStore = {
      recordEvent: vi.fn(),
    } as any

    registerTerminalIpc({ resolveConfirmation: vi.fn() } as any, terminalAuditStore)

    const handler = mockIpcMain.handlers.get('terminal:recordLifecycleEvent')
    await expect(
      handler?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          kind: 'command-submitted',
        },
      ),
    ).resolves.toEqual({
      success: false,
      error: 'Terminal 生命周期审计事件无效',
    })
    expect(terminalAuditStore.recordEvent).not.toHaveBeenCalled()
  })

  it('clears one terminal audit session', async () => {
    const terminalAuditStore = {
      listEvents: vi.fn(),
      clearSession: vi.fn(async () => undefined),
      clearAll: vi.fn(),
    } as any

    registerTerminalIpc({ resolveConfirmation: vi.fn() } as any, terminalAuditStore)

    const handler = mockIpcMain.handlers.get('terminal:clearAuditSession')
    await expect(handler?.({}, 'terminal-1')).resolves.toEqual({ success: true })
    expect(terminalAuditStore.clearSession).toHaveBeenCalledWith('terminal-1')
  })

  it('rejects clearing an empty terminal audit session id', async () => {
    const terminalAuditStore = {
      clearSession: vi.fn(),
    } as any

    registerTerminalIpc({ resolveConfirmation: vi.fn() } as any, terminalAuditStore)

    const handler = mockIpcMain.handlers.get('terminal:clearAuditSession')
    await expect(handler?.({}, '')).resolves.toEqual({
      success: false,
      error: 'terminalSessionId 不能为空',
    })
    expect(terminalAuditStore.clearSession).not.toHaveBeenCalled()
  })

  it('clears all terminal audit events', async () => {
    const terminalAuditStore = {
      clearAll: vi.fn(async () => undefined),
    } as any

    registerTerminalIpc({ resolveConfirmation: vi.fn() } as any, terminalAuditStore)

    const handler = mockIpcMain.handlers.get('terminal:clearAuditEvents')
    await expect(handler?.({})).resolves.toEqual({ success: true })
    expect(terminalAuditStore.clearAll).toHaveBeenCalled()
  })

  it('degrades audit operations when audit store is unavailable', async () => {
    registerTerminalIpc({ resolveConfirmation: vi.fn() } as any)

    await expect(
      mockIpcMain.handlers.get('terminal:recordLifecycleEvent')?.(
        {},
        {
          terminalSessionId: 'terminal-1',
          kind: 'created',
        },
      ),
    ).resolves.toEqual({
      success: false,
      error: 'Terminal 审计存储未就绪',
    })
    await expect(mockIpcMain.handlers.get('terminal:listAuditEvents')?.({}, {})).resolves.toEqual(
      [],
    )
    await expect(mockIpcMain.handlers.get('terminal:clearAuditEvents')?.({})).resolves.toEqual({
      success: false,
      error: 'Terminal 审计存储未就绪',
    })
  })
})

function createTerminalPriorityServices() {
  const confirmation = {
    resolveConfirmation: vi.fn(() => true),
  }
  const audit = {
    recordEvent: vi.fn(async () => undefined),
    listEvents: vi.fn(async () => []),
    clearSession: vi.fn(async () => undefined),
    clearAll: vi.fn(async () => undefined),
  }
  const registry = {
    get: vi.fn(() => ({ runtime: terminalRuntime, sessionId: 'terminal-1', status: 'running' })),
    list: vi.fn(() => []),
    register: vi.fn(),
    transition: vi.fn(),
    remove: vi.fn(),
  }
  const orchestrator = {
    submitCommand: vi.fn(async () => ({
      success: true,
      status: 'accepted',
      risk: 'read',
      execution: 'not-started',
      message: 'ok',
    })),
  }
  const execution = {
    onEvent: vi.fn(() => vi.fn()),
    start: vi.fn(async () => ({ processId: 42 })),
    write: vi.fn(async () => undefined),
    resize: vi.fn(async () => undefined),
    terminate: vi.fn(async () => undefined),
  }
  const sessionStore = {
    getSession: vi.fn(async () => null),
    listSessions: vi.fn(async () => []),
    upsertSession: vi.fn(async () => undefined),
    patchSession: vi.fn(async () => undefined),
    appendCommand: vi.fn(async () => undefined),
    clearSession: vi.fn(async () => undefined),
    clearAll: vi.fn(async () => undefined),
  }

  return {
    confirmation,
    audit,
    registry,
    orchestrator,
    execution,
    sessionStore,
    operations: {
      resolveConfirmation: confirmation.resolveConfirmation,
      recordEvent: audit.recordEvent,
      submitCommand: orchestrator.submitCommand,
      start: execution.start,
      write: execution.write,
      resize: execution.resize,
      terminate: execution.terminate,
      clearSession: audit.clearSession,
      listAuditEvents: audit.listEvents,
      listSessions: registry.list,
      listPersistedSessions: sessionStore.listSessions,
      clearAuditEvents: audit.clearAll,
    },
  }
}
