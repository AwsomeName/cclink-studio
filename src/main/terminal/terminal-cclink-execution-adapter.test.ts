import { describe, expect, it, vi } from 'vitest'
import { createCclinkEnvelope, type CclinkProtocolMessage } from '../../shared/cclink'
import { CclinkTerminalExecutionAdapter } from './terminal-cclink-execution-adapter'

describe('CclinkTerminalExecutionAdapter', () => {
  it.each([
    ['node_pty_external_not_installed', '未安装独立的 node-pty 依赖', false],
    ['node_pty_probe_pending', '稍后重试启动 Terminal', true],
  ])('保留 PTY 不可用原因 %s，且不发送 open 请求', async (reason, message, retryable) => {
    const ref = {
      kind: 'remote' as const,
      transport: 'cclink' as const,
      endpointId: 'agent-1',
      workspaceId: 'workspace-1',
      path: '/srv/project',
    }
    const client = {
      onProtocolEvent: vi.fn(() => () => undefined),
      request: vi.fn(),
    }
    const service = {
      getRealtimeStatus: vi.fn(() => ({ state: 'online' })),
      onServerPresence: vi.fn(),
      onStatus: vi.fn(() => () => undefined),
      recordDiagnostic: vi.fn(),
      getStatus: vi.fn(async () => ({
        ref,
        state: 'online',
        capabilities: { shell: { pty: false } },
        capabilityProbe: {
          response: {
            ...createCclinkEnvelope('capability_probe_response'),
            terminal_workspace_pty_status: 'unavailable',
            terminal_workspace_pty_reason: reason,
          },
        },
      })),
    }
    const adapter = new CclinkTerminalExecutionAdapter(service as never, client as never)

    await expect(
      adapter.start({
        sessionId: 'local-session',
        runtime: {
          location: 'remote',
          transport: 'cclink',
          backend: 'remote-shell',
          endpointId: ref.endpointId,
          workspaceRef: ref,
          cwd: ref.path,
        },
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining(message),
      executionError: { code: 'TERMINAL_PTY_UNAVAILABLE', retryable },
      remoteError: { context: { reason } },
    })
    expect(client.request).not.toHaveBeenCalled()
    expect(service.recordDiagnostic).toHaveBeenCalledWith(
      'terminal.capability',
      ref.endpointId,
      expect.objectContaining({
        remoteError: expect.objectContaining({ context: expect.objectContaining({ reason }) }),
      }),
    )
  })

  it('校验工作区绑定并把远程输出定向到本地 Terminal session', async () => {
    const protocolListeners: Array<
      (event: { serverId: string; message: CclinkProtocolMessage }) => void
    > = []
    const client = {
      onProtocolEvent: vi.fn((listener) => {
        protocolListeners.push(listener)
        return () => undefined
      }),
      request: vi.fn(async (_serverId, message) => ({
        ...createCclinkEnvelope('terminal_pty_open_response', { trace_id: message.trace_id }),
        status: 'ok',
        terminal_id: (message as { terminal_id: string }).terminal_id,
        agent_id: 'agent-1',
        workspace_id: 'workspace-1',
        workspace_path: '/srv/project',
        pty_protocol_version: 1,
        terminal_seq: 0,
      })),
      send: vi.fn(async () => undefined),
    }
    const service = {
      getRealtimeStatus: vi.fn(() => ({ state: 'online' })),
      onServerPresence: vi.fn(),
      onStatus: vi.fn(() => () => undefined),
      getStatus: vi.fn(async () => ({
        state: 'online',
        capabilities: { shell: { pty: true } },
      })),
    }
    const adapter = new CclinkTerminalExecutionAdapter(service as never, client as never)
    const events: unknown[] = []
    adapter.onEvent((event) => events.push(event))
    const ref = {
      kind: 'remote' as const,
      transport: 'cclink' as const,
      endpointId: 'agent-1',
      workspaceId: 'workspace-1',
      path: '/srv/project',
    }
    const result = await adapter.start({
      sessionId: 'local-session',
      runtime: {
        location: 'remote',
        transport: 'cclink',
        backend: 'remote-shell',
        endpointId: 'agent-1',
        workspaceRef: ref,
        cwd: ref.path,
      },
    })
    const repeated = await adapter.start({
      sessionId: 'local-session',
      runtime: {
        location: 'remote',
        transport: 'cclink',
        backend: 'remote-shell',
        endpointId: 'agent-1',
        workspaceRef: ref,
        cwd: ref.path,
      },
    })
    const open = client.request.mock.calls[0]![1] as unknown as {
      terminal_id: string
      trace_id: string
    }
    protocolListeners[0]!({
      serverId: 'agent-1',
      message: {
        ...createCclinkEnvelope('terminal_pty_output', { trace_id: open.trace_id }),
        terminal_id: open.terminal_id,
        workspace_id: 'workspace-1',
        workspace_path: '/srv/project',
        terminal_seq: 1,
        data: '/srv/project\r\n',
      },
    })
    expect(result.processId).toContain('cclink:agent-1:')
    expect(repeated.processId).toBe(result.processId)
    expect(client.request).toHaveBeenCalledTimes(1)
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'output',
        sessionId: 'local-session',
        data: '/srv/project\r\n',
      }),
    )
  })

  it.each(['控制端', '被控机'])(
    '%s 恢复 · 实时连接恢复后 attach 原 PTY 并从断点继续',
    async (source) => {
      const statusListeners: Array<(status: { state: string }) => void> = []
      const client = {
        onProtocolEvent: vi.fn(() => () => undefined),
        request: vi.fn(async (_serverId, message: CclinkProtocolMessage) => {
          const request = message as CclinkProtocolMessage & {
            terminal_id: string
            workspace_id?: string
            workspace_path?: string
          }
          if (request.cc_type === 'terminal_pty_open') {
            return {
              ...createCclinkEnvelope('terminal_pty_open_response', {
                trace_id: request.trace_id,
              }),
              status: 'ok',
              terminal_id: request.terminal_id,
              agent_id: 'agent-1',
              workspace_id: request.workspace_id,
              workspace_path: request.workspace_path,
              pty_protocol_version: 1,
              terminal_seq: 7,
            }
          }
          return {
            ...createCclinkEnvelope('terminal_pty_attach_response', {
              trace_id: request.trace_id,
            }),
            status: 'ok',
            terminal_id: request.terminal_id,
            workspace_id: 'workspace-1',
            workspace_path: '/srv/project',
            terminal_seq: 7,
          }
        }),
        send: vi.fn(async () => undefined),
      }
      const service = {
        getRealtimeStatus: vi.fn(() => ({ state: 'online' })),
        onServerPresence: vi.fn(),
        onStatus: vi.fn((listener) => {
          statusListeners.push(listener)
          return () => undefined
        }),
        getStatus: vi.fn(async () => ({
          state: 'online',
          capabilities: { shell: { pty: true } },
        })),
      }
      const adapter = new CclinkTerminalExecutionAdapter(service as never, client as never)
      const events: unknown[] = []
      adapter.onEvent((event) => events.push(event))
      const ref = {
        kind: 'remote' as const,
        transport: 'cclink' as const,
        endpointId: 'agent-1',
        workspaceId: 'workspace-1',
        path: '/srv/project',
      }
      await adapter.start({
        sessionId: 'local-session',
        runtime: {
          location: 'remote',
          transport: 'cclink',
          backend: 'remote-shell',
          endpointId: 'agent-1',
          workspaceRef: ref,
          cwd: ref.path,
        },
      })

      if (source === '被控机') {
        const presence = service.onServerPresence.mock.calls[0]![0]
        presence('agent-1', false)
        presence('agent-2', true)
        expect(client.request).toHaveBeenCalledTimes(1)
        presence('agent-1', true)
      } else {
        statusListeners[0]!({ state: 'offline' })
        statusListeners[0]!({ state: 'online' })
      }
      await vi.waitFor(() => expect(client.request).toHaveBeenCalledTimes(2))

      expect(client.request.mock.calls[1]![1]).toEqual(
        expect.objectContaining({
          cc_type: 'terminal_pty_attach',
          last_terminal_seq: 7,
        }),
      )
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: 'output',
          data: '\r\n[远程 Terminal 重连成功]\r\n',
        }),
      )
    },
  )

  it.each(['控制端', '被控机'])(
    '%s 恢复 · Agent 确认原 PTY 不存在后结束旧 session 而不是再次 open',
    async (source) => {
      const statusListeners: Array<(status: { state: string }) => void> = []
      const client = {
        onProtocolEvent: vi.fn(() => () => undefined),
        request: vi.fn(async (_serverId, message: CclinkProtocolMessage) => {
          const request = message as CclinkProtocolMessage & {
            terminal_id: string
            workspace_id?: string
            workspace_path?: string
          }
          if (request.cc_type === 'terminal_pty_open') {
            return {
              ...createCclinkEnvelope('terminal_pty_open_response', {
                trace_id: request.trace_id,
              }),
              status: 'ok',
              terminal_id: request.terminal_id,
              agent_id: 'agent-1',
              workspace_id: request.workspace_id,
              workspace_path: request.workspace_path,
              pty_protocol_version: 1,
              terminal_seq: 0,
            }
          }
          return {
            ...createCclinkEnvelope('terminal_pty_attach_response', {
              trace_id: request.trace_id,
            }),
            status: 'error',
            terminal_id: request.terminal_id,
            code: 'TERMINAL_NOT_FOUND',
            message: 'Terminal was not found',
          }
        }),
        send: vi.fn(async () => undefined),
      }
      const service = {
        getRealtimeStatus: vi.fn(() => ({ state: 'online' })),
        onServerPresence: vi.fn(),
        onStatus: vi.fn((listener) => {
          statusListeners.push(listener)
          return () => undefined
        }),
        getStatus: vi.fn(async () => ({
          state: 'online',
          capabilities: { shell: { pty: true } },
        })),
        recordDiagnostic: vi.fn(),
      }
      const adapter = new CclinkTerminalExecutionAdapter(service as never, client as never)
      const events: unknown[] = []
      adapter.onEvent((event) => events.push(event))
      const ref = {
        kind: 'remote' as const,
        transport: 'cclink' as const,
        endpointId: 'agent-1',
        workspaceId: 'workspace-1',
        path: '/srv/project',
      }
      await adapter.start({
        sessionId: 'local-session',
        runtime: {
          location: 'remote',
          transport: 'cclink',
          backend: 'remote-shell',
          endpointId: 'agent-1',
          workspaceRef: ref,
          cwd: ref.path,
        },
      })

      if (source === '被控机') {
        const presence = service.onServerPresence.mock.calls[0]![0]
        presence('agent-1', false)
        presence('agent-2', true)
        expect(client.request).toHaveBeenCalledTimes(1)
        presence('agent-1', true)
      } else {
        statusListeners[0]!({ state: 'offline' })
        statusListeners[0]!({ state: 'online' })
      }
      await vi.waitFor(() =>
        expect(events).toContainEqual(
          expect.objectContaining({
            kind: 'error',
            message: '远程 Terminal 无法恢复：Terminal was not found',
            executionError: expect.objectContaining({
              code: 'TERMINAL_NOT_FOUND',
              retryable: false,
            }),
          }),
        ),
      )

      expect(client.request).toHaveBeenCalledTimes(2)
      await expect(
        adapter.write({ sessionId: 'local-session', data: '\r', actor: 'user' }),
      ).rejects.toThrow('远程 Terminal 不存在或已经退出')
    },
  )

  it('连续五次可重试 attach 失败后结束旧 session', async () => {
    vi.useFakeTimers()
    try {
      const statusListeners: Array<(status: { state: string }) => void> = []
      const client = {
        onProtocolEvent: vi.fn(() => () => undefined),
        request: vi.fn(async (_serverId, message: CclinkProtocolMessage) => {
          const request = message as CclinkProtocolMessage & {
            terminal_id: string
            workspace_id?: string
            workspace_path?: string
          }
          if (request.cc_type !== 'terminal_pty_open') throw new Error('request timeout')
          return {
            ...createCclinkEnvelope('terminal_pty_open_response', {
              trace_id: request.trace_id,
            }),
            status: 'ok',
            terminal_id: request.terminal_id,
            agent_id: 'agent-1',
            workspace_id: request.workspace_id,
            workspace_path: request.workspace_path,
            pty_protocol_version: 1,
            terminal_seq: 0,
          }
        }),
        send: vi.fn(async () => undefined),
      }
      const service = {
        getRealtimeStatus: vi.fn(() => ({ state: 'online' })),
        onServerPresence: vi.fn(),
        onStatus: vi.fn((listener) => {
          statusListeners.push(listener)
          return () => undefined
        }),
        getStatus: vi.fn(async () => ({
          state: 'online',
          capabilities: { shell: { pty: true } },
        })),
        recordDiagnostic: vi.fn(),
      }
      const adapter = new CclinkTerminalExecutionAdapter(service as never, client as never)
      const events: unknown[] = []
      adapter.onEvent((event) => events.push(event))
      const ref = {
        kind: 'remote' as const,
        transport: 'cclink' as const,
        endpointId: 'agent-1',
        workspaceId: 'workspace-1',
        path: '/srv/project',
      }
      await adapter.start({
        sessionId: 'local-session',
        runtime: {
          location: 'remote',
          transport: 'cclink',
          backend: 'remote-shell',
          endpointId: 'agent-1',
          workspaceRef: ref,
          cwd: ref.path,
        },
      })

      statusListeners[0]!({ state: 'offline' })
      statusListeners[0]!({ state: 'online' })
      await vi.runAllTimersAsync()

      expect(client.request).toHaveBeenCalledTimes(6)
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: 'error',
          message: '远程 Terminal 连续 5 次恢复失败：request timeout',
          executionError: expect.objectContaining({ retryable: false }),
        }),
      )
      await expect(
        adapter.write({ sessionId: 'local-session', data: '\r', actor: 'user' }),
      ).rejects.toThrow('远程 Terminal 不存在或已经退出')
    } finally {
      vi.useRealTimers()
    }
  })
})
