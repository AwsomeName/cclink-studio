import { describe, expect, it, vi } from 'vitest'
import { CclinkRemoteService } from './cclink-remote-service'
import { PermissionManager } from '../mcp/permission'
import { AgentToolAuthorizationBroker } from '../agent-core/tools/agent-tool-authorization-broker'
import {
  createCclinkEnvelope,
  type CclinkAgentToolMessage,
  type CclinkProtocolMessage,
} from '../../shared/cclink'
import type { PermissionMode } from '../../shared/settings-constants'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'

vi.mock('electron', () => ({
  Notification: { isSupported: () => false },
  shell: { beep: vi.fn() },
}))

const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'cclink',
  endpointId: 'agent',
  workspaceId: 'workspace',
  path: '/srv/project',
}

const defaultRef = ref
async function setup(
  mode: PermissionMode = 'auto',
  terminal = false,
  ref: RemoteWorkspaceRef = defaultRef,
) {
  const permissions = new PermissionManager({ isDestroyed: () => true } as never)
  permissions.setMode(mode)
  const broker = new AgentToolAuthorizationBroker(permissions)
  const service = new CclinkRemoteService({} as never, null, {
    load: async () => ({
      version: 1,
      messages: {},
      sessions: [
        {
          id: 'session',
          name: '测试',
          serverId: 'agent',
          workspaceId: ref.workspaceId,
          workspacePath: ref.path,
          status: 'idle',
          createdAt: 1,
          updatedAt: 1,
          messageCount: 0,
          contextUsage: 0,
        },
      ],
    }),
    save: async () => {},
  } as never)
  service.setToolAuthorizationHost({
    getPermissionMode: () => permissions.getMode(),
    authorizeClassifiedTool: (req) => broker.authorizeClassifiedTool(req),
    planRemoteToolAuthorization: (input) => broker.planRemoteTool(input),
  })
  await service.initialize()
  vi.spyOn(service, 'connect').mockResolvedValue({ state: 'online' })
  vi.spyOn(service, 'getStatus').mockResolvedValue({
    ref,
    state: 'online',
    compatibility: 'compatible',
    workspacePath: ref.path,
    capabilities: {
      file: { tree: true, read: true, write: true, create: true, rename: true, delete: true },
      shell: { pty: terminal, terminalRead: terminal },
      agent: { session: true, stream: true },
    },
  })
  const send = vi.spyOn(service.getRequestRouter(), 'send').mockResolvedValue(undefined)
  const request = vi
    .spyOn(service.getRequestRouter(), 'request')
    .mockImplementation(async (_server, message) => ({
      ...createCclinkEnvelope('tool_approval_ack'),
      session_id: 'session',
      tool_use_id: (message as { tool_use_id: string }).tool_use_id,
      approved: (message as { approved: boolean }).approved,
      status: 'accepted',
    }))
  const realtime = vi.fn()
  service.onRealtimeEvent(realtime)
  const remote = vi.fn(() => ({ terminal_id: 'pty', after_seq: 0 }))
  if (terminal) service.terminalMounts = { remote } as never
  await service.sendAgentMessage(
    ref,
    'session',
    '在这个工作空间完成常规开发任务',
    [],
    undefined,
    terminal ? ['mount'] : undefined,
  )
  expect(realtime).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'sessions',
      sessions: [
        expect.objectContaining({ id: 'session', status: 'active', permissionMode: mode }),
      ],
    }),
  )
  const runId = send.mock.calls[0][1].request_id!
  const handle = (event: CclinkProtocolMessage, server = 'agent') =>
    (
      service as unknown as {
        handleProtocolMessage(server: string, event: CclinkProtocolMessage): Promise<void>
      }
    ).handleProtocolMessage(server, event)
  const event = (extra: Partial<CclinkAgentToolMessage> = {}): CclinkAgentToolMessage => ({
    ...createCclinkEnvelope('agent_tool', { request_id: runId, trace_id: runId }),
    session_id: 'session',
    msg_id: 'message',
    tool_use_id: 'tool',
    tool: 'Bash',
    input: { command: 'pnpm test', cwd: ref.path },
    state: 'pending',
    requires_approval: true,
    ...extra,
  })
  const tool = (id = 'tool') =>
    service
      .listMessages('session')
      .find((message) => message.type === 'agentTool' && message.tool.id === id)
  return { service, permissions, request, handle, event, tool, runId, send, remote }
}

describe('remote tools use the Studio authorization broker', () => {
  it('preserves genuine questions in full mode and deduplicates replay', async () => {
    const { handle, request, runId, service } = await setup('full')
    const question = {
      ...createCclinkEnvelope('user_question', { request_id: runId, trace_id: runId }),
      session_id: 'session',
      msg_id: 'm1',
      tool_use_id: 'q1',
      questions: [{ id: 'choice', question: '采用哪个方案？' }],
    }
    await handle(question)
    await handle(question)
    expect(request).not.toHaveBeenCalled()
    const questions = service.listMessages('session').filter((m) => m.type === 'userQuestion')
    expect(questions).toHaveLength(1)
    expect(questions[0]?.answered).not.toBe(true)
  })

  it('does not restore a full grant when the same request returns after logout', async () => {
    const { service, request, handle, event, runId, tool } = await setup('full')
    await service.disconnect()
    await handle({
      ...createCclinkEnvelope('session_sync_response'),
      sessions: [
        {
          session_id: 'session',
          workspace_id: ref.workspaceId,
          workspace_path: ref.path,
          active_turn: { request_id: runId, status: 'running' },
        },
      ],
    } as CclinkProtocolMessage)
    await handle(event())
    expect(request).not.toHaveBeenCalled()
    expect(tool()).toMatchObject({ tool: { requiresApproval: false, managedApproval: true } })
  })

  it.each(['disconnect', 'stop', 'shutdown'] as const)(
    'rechecks full tool ownership after a pending capability check: %s',
    async (action) => {
      const { service, request, handle, event, tool } = await setup('full')
      const online = await service.getStatus(ref)
      vi.mocked(service.getStatus).mockImplementationOnce(async () => {
        if (action === 'disconnect') await service.disconnect()
        if (action === 'stop') service.stopTrackingAgentRun(ref, 'session')
        if (action === 'shutdown') service.setToolAuthorizationHost(null)
        return online
      })
      await handle(event())
      expect(request).not.toHaveBeenCalled()
      expect(tool()).toMatchObject({ tool: { requiresApproval: false } })
    },
  )

  it.each([
    'recover',
    'exhaust',
    'stop',
    'cancel',
    'replacement',
    'disconnect',
    'revoke',
    'permanent',
  ])(
    'recovers tool and file replies without another event and bounds cancellation (%s)',
    async (action) => {
      const { service, request, runId, handle, event, tool } = await setup('full')
      vi.useFakeTimers()
      try {
        const error = action === 'permanent' ? 'invalid response' : 'timeout'
        request.mockRejectedValueOnce(Error(error))
        const reply = vi
          .spyOn(service, 'respondPermission')
          .mockResolvedValueOnce({ success: false, error })
          .mockResolvedValue({ success: true })
        if (action === 'exhaust') {
          request.mockRejectedValue(Error(error))
          reply.mockResolvedValue({ success: false, error })
        }
        await handle(event())
        await handle({
          ...createCclinkEnvelope('permission_request', { request_id: 'file', trace_id: runId }),
          path: ref.path,
          operation: 'read',
        })
        expect(request).toHaveBeenCalledOnce()
        expect(reply).toHaveBeenCalledOnce()
        if (action === 'stop') service.stopTrackingAgentRun(ref, 'session')
        if (action === 'disconnect') await service.disconnect()
        if (action === 'revoke') service.setToolAuthorizationHost(null)
        if (action === 'cancel') {
          request.mockResolvedValueOnce({
            ...createCclinkEnvelope('cancel_generation_ack'),
            session_id: 'session',
            target_request_id: runId,
            status: 'accepted',
          })
          expect(await service.stopAgentRun(ref, 'session')).toEqual({ success: true })
          request.mockClear()
          await handle(event())
        }
        if (action === 'replacement')
          await handle({
            ...createCclinkEnvelope('session_sync_response'),
            sessions: [
              {
                session_id: 'session',
                workspace_id: ref.workspaceId,
                workspace_path: ref.path,
                active_turn: { request_id: 'other', status: 'running' },
              },
            ],
          } as CclinkProtocolMessage)
        await vi.advanceTimersByTimeAsync(30_000)
        const count = ['recover', 'exhaust'].includes(action) ? 2 : 1
        expect(request).toHaveBeenCalledTimes(action === 'cancel' ? 0 : count)
        expect(reply).toHaveBeenCalledTimes(count)
        if (action === 'recover')
          expect(tool()).toMatchObject({
            tool: { approvalResolved: true, requiresApproval: false },
          })
        if (action === 'exhaust')
          expect(
            service
              .listMessages('session')
              .some((m) => m.type === 'system' && m.content.includes('未确认')),
          ).toBe(true)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('cancels a stale file retry when the same request now refers to a new path', async () => {
    const { service, handle, runId } = await setup('full')
    vi.useFakeTimers()
    try {
      const reply = vi
        .spyOn(service, 'respondPermission')
        .mockResolvedValueOnce({ success: false, error: 'timeout' })
        .mockResolvedValue({ success: true })
      const ask = {
        ...createCclinkEnvelope('permission_request', { request_id: 'file', trace_id: runId }),
        operation: 'read',
      }
      await handle({ ...ask, path: ref.path + '/a' })
      await handle({ ...ask, path: ref.path + '/b' })
      await vi.advanceTimersByTimeAsync(30000)
      expect(reply).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not turn an unconfirmed file response into a manual card, deduplicates and retries on replay', async () => {
    const { service, handle, runId } = await setup('full')
    const reply = vi
      .spyOn(service, 'respondPermission')
      .mockResolvedValueOnce({ success: false, error: 'timeout' })
      .mockResolvedValue({ success: true })
    const events: string[] = []
    service.onRealtimeEvent((value) => events.push(value.type))
    const ask = {
      ...createCclinkEnvelope('permission_request', { request_id: 'file', trace_id: runId }),
      path: ref.path,
      operation: 'read',
    }
    await Promise.all([handle(ask), handle(ask)])
    expect(reply).toHaveBeenCalledOnce()
    await handle(ask)
    await handle(ask)
    expect(reply).toHaveBeenCalledTimes(2)
    expect(events).not.toContain('permission')
    expect(
      service
        .listMessages('session')
        .some((m) => m.type === 'system' && m.content.includes('未确认')),
    ).toBe(false)
  })

  it('bounds repeated file failures without emitting a manual permission', async () => {
    const { service, handle, runId } = await setup('full')
    const reply = vi
      .spyOn(service, 'respondPermission')
      .mockResolvedValue({ success: false, error: 'offline' })
    const realtime = vi.fn()
    service.onRealtimeEvent(realtime)
    for (let i = 0; i < 4; i++)
      await handle({
        ...createCclinkEnvelope('permission_request', { request_id: 'file', trace_id: runId }),
        path: ref.path,
        operation: 'read',
      })
    expect(reply).toHaveBeenCalledTimes(2)
    expect(realtime).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'permission' }))
  })

  it('does not mark the replacement as approved when a late ACK arrives', async () => {
    const { request, handle, event, tool } = await setup('full')
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    request.mockImplementationOnce(async () => {
      await gate
      return {
        ...createCclinkEnvelope('tool_approval_ack'),
        session_id: 'session',
        tool_use_id: 'tool',
        approved: true,
        status: 'accepted',
      }
    })
    const first = handle(event())
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    await handle(event({ input: { command: 'different' } }))
    release()
    await first
    expect(tool()).not.toMatchObject({ tool: { approvalResolved: true } })
    expect(tool()).toMatchObject({
      tool: { input: { command: 'different' }, requiresApproval: false },
    })
  })

  it('does not reuse a full decision after an ACK loss and input replacement', async () => {
    const { request, handle, event, tool } = await setup('full')
    request.mockRejectedValueOnce(Error('timeout'))
    await handle(event())
    await handle(event({ input: { command: 'different' } }))
    expect(request).toHaveBeenCalledOnce()
    expect(tool()).toMatchObject({
      tool: { requiresApproval: false, policyReason: '远端请求内容已变化，未复用原授权' },
    })
  })

  it.each(['full', 'strict'] as const)(
    'keeps file replies scoped if the host shuts down during %s',
    async (mode) => {
      const { service, handle, runId } = await setup(mode)
      const realtime = vi.fn()
      service.onRealtimeEvent(realtime)
      service.setToolAuthorizationHost(null)
      await handle({
        ...createCclinkEnvelope('permission_request', { request_id: 'file', trace_id: runId }),
        path: ref.path,
        operation: 'read',
      })
      if (mode === 'full') expect(realtime).not.toHaveBeenCalled()
      else
        expect(realtime).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'permission', sessionId: 'session' }),
        )
    },
  )

  it('keeps full history and realtime free of cards while awaiting ACK and on bounded replay', async () => {
    const { service, request, handle, event, tool, permissions } = await setup('full')
    const events: boolean[] = []
    service.onRealtimeEvent((v) => {
      if (v.message?.type === 'agentTool') events.push(!!v.message.tool.requiresApproval)
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    request
      .mockImplementationOnce(async () => {
        await gate
        throw Error('timeout')
      })
      .mockRejectedValueOnce(Error('timeout'))
    const pending = handle(event())
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    permissions.setMode('strict')
    expect(tool()).toMatchObject({ tool: { requiresApproval: false } })
    release()
    await pending
    await handle(event())
    await handle(event())
    expect(events).not.toContain(true)
    expect(request).toHaveBeenCalledTimes(2)
    expect(tool()).toMatchObject({ tool: { requiresApproval: false, policyReason: 'timeout' } })
    expect(tool()).not.toMatchObject({ tool: { approvalResolved: true } })
  })

  it('keeps full access only for a verified turn across a preference change and session sync', async () => {
    const { handle, service, permissions, runId } = await setup('full')
    const reply = vi.spyOn(service, 'respondPermission').mockResolvedValue({ success: true })
    permissions.setMode('strict')
    const sync = (request_id: string) =>
      handle({
        ...createCclinkEnvelope('session_sync_response'),
        sessions: [
          {
            session_id: 'session',
            workspace_id: ref.workspaceId,
            workspace_path: ref.path,
            active_turn: { request_id, status: 'running' },
          },
        ],
      } as CclinkProtocolMessage)
    const ask = (trace_id: string) =>
      handle({
        ...createCclinkEnvelope('permission_request', { request_id: 'ask', trace_id }),
        path: ref.path,
        operation: 'read',
      })
    await sync(runId)
    await ask(runId)
    expect(reply).toHaveBeenCalledOnce()
    await sync('other-device-turn')
    permissions.setMode('full')
    await ask('other-device-turn')
    await ask(runId)
    expect(reply).toHaveBeenCalledOnce()
  })

  it('approves active remote command requests without a card in full mode', async () => {
    const { handle, event, request } = await setup('full')
    await handle(event({ requires_explicit_approval: true, input: { command: 'rm test-file' } }))
    expect(request).toHaveBeenCalledWith(
      'agent',
      expect.objectContaining({ approved: true }),
      expect.anything(),
      expect.anything(),
    )
  })

  it.each<PermissionMode>(['auto'])(
    'continuously permits ordinary work in %s and truthfully marks app decisions',
    async (mode) => {
      const { handle, event, request, tool } = await setup(mode)
      const operations = [
        { tool: 'Read', input: { file_path: '/srv/project/a.ts' } },
        { tool: 'Write', input: { file_path: '/srv/project/b.ts', content: 'export {}' } },
        {
          tool: 'Edit',
          input: { file_path: '/srv/project/a.ts', old_string: 'a', new_string: 'b' },
        },
        { tool: 'Bash', input: { command: 'pnpm test', cwd: ref.path } },
      ]
      for (const [index, operation] of operations.entries()) {
        await handle(event({ ...operation, tool_use_id: `tool-${index}` }))
        expect(tool(`tool-${index}`)).toMatchObject({
          tool: { requiresApproval: false, approvalResolved: true },
        })
      }
      expect(request).toHaveBeenCalledTimes(4)
      for (const [, message] of request.mock.calls)
        expect(message).toMatchObject({ approved: true, explicit_user_decision: false })
    },
  )

  it.each<Partial<CclinkAgentToolMessage>>([
    { input: { command: 'rm -rf build' } },
    { input: { command: 'kill 12345' } },
    { input: { command: 'bash -c "$COMMAND"' } },
    {
      tool: 'Edit',
      tool_kind: 'delete',
      input: { file_path: '/srv/project/a', old_string: 'a', new_string: '' },
    },
    { tool: 'Write', input: { file_path: '/etc/config', content: 'x' } },
    { tool: 'Write', input: { file_path: '/srv/project/a' } },
    { tool: 'mcp__cclink_studio__browser_click' },
    { tool: 'UnknownTool' },
    { payload_truncated: true },
    { input: { command: 'pnpm test', command_truncated: true } },
    { requires_explicit_approval: true },
    { risk_level: 'high' },
    { input: { command: 'pnpm test', cwd: '../../' } },
    { input: { command: 'pwsh -Command Remove-Item canary' } },
    { tool: 'NotebookEdit', input: { notebook_path: '/srv/project/a.ipynb', edit_mode: 'delete' } },
  ])('retains a human decision for unsafe or incomplete evidence: %j', async (extra) => {
    const { handle, event, request, tool } = await setup('auto')
    await handle(event(extra))
    expect(request).not.toHaveBeenCalled()
    expect(tool()).toMatchObject({
      tool: { requiresApproval: true, policyReason: expect.any(String) },
    })
  })

  it('keeps manual refusal and approval one-shot with truthful source and no future delete grant', async () => {
    const { handle, event, request, tool, service, runId } = await setup()
    await handle(event({ input: { command: 'rm canary' } }))
    await service.resolveToolApproval({
      ref,
      sessionId: 'session',
      requestId: runId,
      toolUseId: 'tool',
      approved: false,
    })
    expect(request.mock.calls[0][1]).toMatchObject({
      approved: false,
      explicit_user_decision: true,
    })
    expect(tool()).toMatchObject({ tool: { state: 'denied', requiresApproval: false } })
    await handle(event({ tool_use_id: 'second-delete', input: { command: 'rm another-canary' } }))
    expect(tool('second-delete')).toMatchObject({ tool: { requiresApproval: true } })
    expect(request).toHaveBeenCalledOnce()
  })

  it('keeps strict approvals and subsequent calls in the active turn even after selecting full', async () => {
    const { handle, event, request, permissions, tool } = await setup('strict')
    await handle(event())
    await handle(event({ tool_use_id: 'delete', input: { command: 'rm canary' } }))
    expect(request).not.toHaveBeenCalled()
    permissions.setMode('full')
    await handle(event({ tool_use_id: 'later' }))
    for (const id of ['tool', 'delete', 'later'])
      expect(tool(id)).toMatchObject({ tool: { requiresApproval: true } })
    expect(request).not.toHaveBeenCalled()
  })

  it('asks for reads and writes in strict mode', async () => {
    const { handle, event, request, tool } = await setup('strict')
    await handle(event({ tool: 'Read', input: { file_path: '/srv/project/a' } }))
    await handle(
      event({
        tool: 'Write',
        tool_use_id: 'write',
        input: { file_path: '/srv/project/a', content: 'x' },
      }),
    )
    expect(request).not.toHaveBeenCalled()
    expect(tool('write')).toMatchObject({ tool: { requiresApproval: true } })
  })

  it.each(['Task', 'Agent', 'Skill', 'ExitPlanMode'])(
    'applies the existing SDK write policy to %s without an extra remote-only prompt',
    async (toolName) => {
      const { handle, event, request } = await setup('auto')
      await handle(event({ tool: toolName, input: { description: 'current workspace task' } }))
      expect(request).toHaveBeenCalledOnce()
      await handle(
        event({ tool: toolName, tool_use_id: 'explicit', requires_explicit_approval: true }),
      )
      expect(request).toHaveBeenCalledOnce()
    },
  )

  it('does not import a local Always grant into a remote workspace', async () => {
    const { permissions, handle, event, request } = await setup('strict')
    ;(permissions as unknown as { alwaysAllowed: Set<string> }).alwaysAllowed.add('Bash')
    await handle(event())
    expect(request).not.toHaveBeenCalled()
  })

  it.each(['foreign-run', 'expired', 'wrong-device', 'stopped', 'disconnect'] as const)(
    'never auto-approves stale or unrelated requests: %s',
    async (scenario) => {
      const { service, handle, event, request, permissions } = await setup('strict')
      if (scenario === 'stopped') service.stopTrackingAgentRun(ref, 'session')
      if (scenario === 'disconnect') {
        await handle(event())
        await service.disconnect()
      } else {
        await handle(
          event({
            ...(scenario === 'foreign-run' ? { request_id: 'foreign', trace_id: 'foreign' } : {}),
            ...(scenario === 'expired' ? { expires_at: Date.now() - 1_000 } : {}),
          }),
          scenario === 'wrong-device' ? 'other-device' : 'agent',
        )
      }
      permissions.setMode('auto')
      await Promise.resolve()
      expect(request).not.toHaveBeenCalled()
    },
  )

  it('retains the original automatic policy through async connection work', async () => {
    const { service, handle, event, permissions, request } = await setup()
    let connected!: () => void
    vi.mocked(service.connect).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          connected = () => resolve({ state: 'online' })
        }),
    )
    const pending = handle(event())
    permissions.setMode('strict')
    connected()
    await pending
    expect(request).toHaveBeenCalledOnce()
  })

  it('keeps a card on delivery failure and does not flood retries on duplicate events', async () => {
    const { handle, event, request, tool, service, runId } = await setup()
    request.mockRejectedValueOnce(new Error('network unavailable'))
    await handle(event())
    await handle(event())
    expect(request).toHaveBeenCalledOnce()
    expect(tool()).toMatchObject({ tool: { requiresApproval: true } })
    await service.resolveToolApproval({
      ref,
      sessionId: 'session',
      requestId: runId,
      toolUseId: 'tool',
      approved: true,
    })
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[1][1]).toMatchObject({ explicit_user_decision: true })
  })

  it('does not flash a manual card when progress races an automatic decision awaiting ACK', async () => {
    const { service, handle, event, request } = await setup()
    let acknowledge!: () => void
    request.mockImplementationOnce(
      async () =>
        new Promise((resolve) => {
          acknowledge = () =>
            resolve({
              ...createCclinkEnvelope('tool_approval_ack'),
              session_id: 'session',
              tool_use_id: 'tool',
              approved: true,
              status: 'accepted',
            })
        }),
    )
    const events: boolean[] = []
    service.onRealtimeEvent((value) => {
      if (value.message?.type === 'agentTool')
        events.push(value.message.tool.requiresApproval === true)
    })
    const initial = handle(event())
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    const progress = handle(
      event({ state: 'executing', requires_approval: undefined, input: undefined }),
    )
    await Promise.resolve()
    expect(events).not.toContain(true)
    acknowledge()
    await Promise.all([initial, progress])
    expect(events).not.toContain(true)
    expect(request).toHaveBeenCalledOnce()
  })

  it('keeps the remote confirmation usable when the shared policy host is unavailable', async () => {
    const { service, handle, event, request, tool } = await setup()
    service.setToolAuthorizationHost(null)
    await handle(event())
    expect(request).not.toHaveBeenCalled()
    expect(tool()).toMatchObject({
      tool: { requiresApproval: true, policyReason: expect.stringContaining('暂不可用') },
    })
  })
})

it.each([
  ['full', 'denied', true],
  ['strict', 'denied', false],
  ['strict', 'approved', true],
  ['strict', 'timeout', false],
  ['strict', 'cancelled', false],
] as const)(
  'applies %s policy to a remote terminal read with %s decision',
  async (mode, decision, approved) => {
    const { handle, runId, send, permissions } = await setup(mode, true)
    const prompt = vi.spyOn(permissions, 'requestCommandDecision').mockResolvedValue(decision)
    const check = {
      ...createCclinkEnvelope('terminal_read_check', { request_id: runId }),
      session_id: 'session',
      workspace_id: ref.workspaceId,
      workspace_path: ref.path,
      ref: 't1',
      call_id: 'c'.repeat(36),
    }
    await handle(check)
    expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ approved })
    if (mode === 'strict')
      expect(prompt).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: expect.stringContaining('session'),
          allowAlways: false,
        }),
        expect.any(AbortSignal),
      )
    else expect(prompt).not.toHaveBeenCalled()
  },
)

it('checks live mount, device, request and unique read id before a remote output read', async () => {
  const { send, remote, handle, runId } = await setup('auto', true)
  expect(send.mock.calls[0][1]).toMatchObject({
    terminal_mounts: [{ terminal_id: 'pty', ref: 't1', after_seq: 0 }],
  })
  const check = {
    ...createCclinkEnvelope('terminal_read_check', { request_id: runId }),
    session_id: 'session',
    workspace_id: ref.workspaceId,
    workspace_path: ref.path,
    ref: 't1',
    call_id: 'a'.repeat(36),
  }
  await handle(check, 'other')
  await handle({ ...check, request_id: 'stale' })
  expect(send).toHaveBeenCalledTimes(1)
  await handle(check)
  expect(send.mock.calls.at(-1)?.[1]).toMatchObject({
    cc_type: 'terminal_read_decision',
    approved: true,
  })
  await handle(check)
  expect(send).toHaveBeenCalledTimes(2)
  remote.mockReturnValue(undefined as never)
  const nextCheck: typeof check = { ...check, call_id: 'b'.repeat(36) }
  await handle(nextCheck)
  expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ approved: false })
})

// Opt in with a trusted standalone Agent checkout. No cloud account or model required.
if (process.env.CCLINK_AGENT_TEST_ROOT) {
  it(
    'reads a real Agent PTY across the paired protocol and MCP stdio',
    async () => {
      const script = '../../../scripts/smoke-remote-terminal-output.mjs'
      const { default: smoke } = await import(/* @vite-ignore */ script)
      await smoke(
        process.env.CCLINK_AGENT_TEST_ROOT,
        async (path: string, workspaceId: string, deny = false) => {
          const { service, request, send, handle, remote, permissions } = await setup(
            deny ? 'strict' : 'auto',
            true,
            {
              ...ref,
              path,
              workspaceId,
            },
          )
          const prompt = vi.spyOn(permissions, 'requestCommandDecision').mockResolvedValue('denied')
          return {
            message: send.mock.calls[0][1],
            async check(payload: Record<string, unknown>) {
              await handle({ ...createCclinkEnvelope('terminal_read_check'), ...payload })
              if (deny) expect(prompt).toHaveBeenCalled()
              expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ approved: !deny })
              return send.mock.calls.at(-1)?.[1]
            },
            async revoke(receive: (body: CclinkProtocolMessage) => Record<string, unknown>) {
              remote.mockReturnValue(undefined as never)
              request.mockImplementationOnce(async (_server, message) => ({
                ...createCclinkEnvelope('terminal_read_revoke_ack'),
                ...receive({ ...message, request_id: 'revoke-id' }),
              }))
              await service.revokeTerminalRead('mount', 'session')
            },
          }
        },
      )
    },
    process.env.CCLINK_TERMINAL_LIVE_REMOTE === '1' ? 490000 : 25000,
  )
}
