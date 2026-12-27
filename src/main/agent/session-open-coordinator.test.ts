import { expect, it, vi } from 'vitest'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'
import { SessionOpenCoordinator } from './session-open-coordinator'
import type { AgentOpenSessionRequest } from '../../shared/ipc/agent-session-open'

it('submits only the main-issued id in the active source run’s workspace', async () => {
  const state = new AgentRuntimeStateStore()
  const sourceConversationId = 'agent-1-parent'
  const workspaceKey = '/project/A'
  await state.beginRun({ conversationId: sourceConversationId, runId: 'r', workspaceKey })
  const startStudioRun = vi.fn(async () => ({ runId: 'child' }))
  let override: string | undefined = undefined
  const coordinator = new SessionOpenCoordinator({
    state: () => state,
    bridge: () => ({ startStudioRun }) as never,
    getWindow: () =>
      ({
        isDestroyed: () => false,
        webContents: {
          send: (_name: string, { requestId }: AgentOpenSessionRequest) => {
            coordinator.resolveOpenSession({
              requestId,
              ok: true,
              mode: 'draft',
              sessionId: override ?? 'agent-' + requestId,
            })
          },
        },
      }) as never,
  })
  const request = {
    workspaceKind: 'local',
    workspaceKey,
    sourceConversationId,
    send: true,
    focus: false,
    prompt: '检查',
    harness: 'codex',
  } as const
  const result = await coordinator.requestOpenSession(request)
  expect(result.mode).toBe('started')
  expect(startStudioRun).toHaveBeenCalledWith(
    expect.objectContaining({
      origin: 'session-delegation',
      source: { kind: 'new-session', from: sourceConversationId },
      conversationId: result.sessionId,
      context: expect.objectContaining({
        workspaceRef: { kind: 'local', path: workspaceKey },
        runtimeBinding: { kind: 'codex' },
      }),
    }),
  )
  expect(
    (await coordinator.requestOpenSession({ ...request, workspaceKey: '/project/B' })).ok,
  ).toBe(false)
  override = 'agent-2-foreign'
  expect((await coordinator.requestOpenSession(request)).ok).toBe(false)
  expect(startStudioRun).toHaveBeenCalledTimes(1)
})

it('rejects unavailable, timed out and disposed list requests without inventing empty results', async () => {
  const getWindow = vi.fn(() => null as never)
  const open = new SessionOpenCoordinator({ getWindow, timeoutMs: 10 })
  await expect(open.list('/demo')).rejects.toThrow('不可用')
  const send = vi.fn()
  getWindow.mockReturnValue({ isDestroyed: () => false, webContents: { send } } as never)
  await expect(open.list('/demo')).rejects.toThrow('超时')
  const list = open.list('/demo')
  expect(send.mock.calls[1]).toEqual([
    'agent:sessionListRequest',
    { workspacePath: '/demo', requestId: expect.any(String) },
  ])
  open.dispose()
  await expect(list).rejects.toThrow('窗口')
})

it.each(['disable', 'next-turn'])(
  'rechecks the source after asynchronous access issuance on %s',
  async (reason) => {
    const state = new AgentRuntimeStateStore()
    const sourceConversationId = 'agent-1-parent',
      workspaceKey = '/a'
    await state.beginRun({ conversationId: sourceConversationId, runId: 'first', workspaceKey })
    const startStudioRun = vi.fn()
    const open: SessionOpenCoordinator = new SessionOpenCoordinator({
      getWindow: () =>
        ({
          isDestroyed: () => false,
          webContents: {
            send: (_: string, { requestId }: AgentOpenSessionRequest) =>
              open.resolveOpenSession({ requestId, ok: true, sessionId: 'agent-' + requestId }),
          },
        }) as never,
      state: () => state,
      bridge: () => ({ startStudioRun }) as never,
      issueAccess: async () => {
        if (reason === 'disable') open.disableLocal()
        else {
          await state.finishRun(sourceConversationId, 'first', 'succeeded')
          await state.beginRun({
            conversationId: sourceConversationId,
            runId: 'next',
            workspaceKey,
          })
        }
        return undefined
      },
    })
    const result = await open.requestOpenSession({
      workspaceKind: 'local',
      workspaceKey,
      sourceConversationId,
      send: true,
      focus: false,
      prompt: '检查',
      harness: 'codex',
    })
    expect(result.ok).toBe(false)
    expect(startStudioRun).not.toHaveBeenCalled()
    open.dispose()
  },
)

it('runs prepare with the issued session and turn before launch and propagates an admission refusal', async () => {
  const { fixture } = await import('../session-delegation/local-test-fixture')
  const { DelegationRefusal } = await import('../session-delegation/delegation')
  const { open, c, startStudioRun } = await fixture()
  const request = {
    workspaceKind: 'local',
    workspaceKey: c.path,
    sourceConversationId: c.id,
    send: true,
    focus: false,
    prompt: '检查',
    harness: 'codex',
  } as const
  const prepare = vi.fn(async (id: string, turn: string) => {
    expect(id).toMatch(/^agent-/)
    expect(turn).toBe('new')
    expect(startStudioRun).not.toHaveBeenCalled()
  })
  const delegation = { runId: 'new', prepare, check: vi.fn() }
  try {
    prepare.mockRejectedValueOnce(new DelegationRefusal('cycle', '循环等待'))
    await expect(open.requestOpenSession(request, delegation)).rejects.toMatchObject({
      reason: 'cycle',
    })
    expect(startStudioRun).not.toHaveBeenCalled()
    const result = await open.requestOpenSession(request, delegation)
    expect(result.mode).toBe('started')
    expect(prepare).toHaveBeenLastCalledWith(result.sessionId, 'new')
    expect(startStudioRun).toHaveBeenCalledOnce()
    expect(delegation.check).toHaveBeenCalled()
  } finally {
    open.dispose()
  }
})

it('charges automatic windows before opening, exempts drafts, and preserves slots across takeover', async () => {
  const { fixture } = await import('../session-delegation/local-test-fixture')
  const { open, c, state, startStudioRun, notify } = await fixture()
  const opened = vi.spyOn(open, 'resolveOpenSession')
  const request = {
    workspaceKind: 'local',
    workspaceKey: c.path,
    sourceConversationId: c.id,
    send: true,
    prompt: '执行',
    focus: false,
    harness: 'codex',
  } as const
  try {
    const first = await open.requestOpenSession(request)
    const auto = { ...request, sourceConversationId: first.sessionId! }
    startStudioRun.mockRejectedValueOnce(Error('未启动'))
    expect(await open.requestOpenSession(auto)).toMatchObject({ ok: false })
    for (let i = 0; i < 4; i++)
      expect(await open.requestOpenSession(auto)).toMatchObject({ mode: 'started' })
    await expect(open.requestOpenSession(auto)).rejects.toMatchObject({ reason: 'burst' })
    expect(opened).toHaveBeenCalledTimes(6)
    await open.requestOpenSession({ ...auto, send: false })
    expect(opened).toHaveBeenCalledTimes(7)
    expect(startStudioRun).toHaveBeenCalledTimes(6)
    open.wake.takeover(c.id)
    for (let i = 0; i < 3; i++) await open.requestOpenSession(request)
    for (const req of [auto, request])
      await expect(open.requestOpenSession(req)).rejects.toMatchObject({ reason: 'fanout' })
    expect(notify).toHaveBeenCalledTimes(2)
    expect(opened).toHaveBeenCalledTimes(10)
    const id = first.sessionId!
    open.wake.run((await state.finishRun(id, state.latestRunId(id)!, 'succeeded'))!)
    expect(await open.requestOpenSession(request)).toMatchObject({ mode: 'started' })
  } finally {
    open.dispose()
  }
})

it('returns all reservations on synchronous window failure and timeout, ignoring a late response', async () => {
  const state = new AgentRuntimeStateStore()
  const request = {
    workspaceKind: 'local',
    workspaceKey: '/p',
    sourceConversationId: 'agent-1-parent',
    prompt: '任务',
    send: true,
    focus: false,
  } as const
  await state.beginRun({
    conversationId: request.sourceConversationId,
    runId: 'auto',
    workspaceKey: request.workspaceKey,
  })
  let id = ''
  const send = vi.fn((_: string, req: AgentOpenSessionRequest) => {
    id = req.requestId
  })
  const getWindow = vi.fn(() => ({ isDestroyed: () => false, webContents: { send } }) as never)
  const open = new SessionOpenCoordinator({ getWindow, state: () => state, timeoutMs: 5 })
  const guard = open.wake.guard
  guard.waking(request.sourceConversationId, 'auto')
  try {
    getWindow.mockImplementationOnce(() => {
      throw Error('窗口退出')
    })
    await expect(open.requestOpenSession(request)).rejects.toThrow('窗口退出')
    expect(await open.requestOpenSession(request)).toMatchObject({ ok: false, code: 'TIMEOUT' })
    open.resolveOpenSession({ requestId: id, sessionId: 'agent-' + id, ok: true })
    expect(guard['flights'].size).toBe(0)
    expect(guard['scopes'].get(request.sourceConversationId)?.created.size).toBe(0)
    expect(guard['scopes'].get(request.sourceConversationId)?.advances.size).toBe(0)
  } finally {
    open.dispose()
  }
})

it('reserves the main-issued id before binding and rechecks authorization before notifying the window', async () => {
  const { fixture } = await import('../session-delegation/local-test-fixture')
  const { randomUUID } = await import('node:crypto')
  const { open, c, startStudioRun } = await fixture()
  const opened = vi.spyOn(open, 'resolveOpenSession')
  const request = {
    workspaceKind: 'local',
    workspaceKey: c.path,
    sourceConversationId: c.id,
    send: true,
    focus: false,
    prompt: '检查',
    harness: 'codex',
  } as const
  const requestId = randomUUID()
  const prepare = vi.fn(async () => {})
  try {
    const result = await open.requestOpenSession(request, {
      requestId,
      runId: 'child',
      check: vi.fn(),
      prepare,
      withBinding: async (reserved, dispatch) => {
        expect(reserved).toBe(requestId)
        expect(opened).not.toHaveBeenCalled()
        return dispatch()
      },
    })
    expect(result).toMatchObject({ requestId, sessionId: 'agent-' + requestId, mode: 'started' })
    expect(prepare).toHaveBeenCalledWith('agent-' + requestId, 'child')
    await expect(
      open.requestOpenSession(request, {
        runId: 'next',
        check: vi.fn(),
        prepare,
        withBinding: async (_, dispatch) => {
          open.disableLocal()
          return dispatch()
        },
      }),
    ).rejects.toThrow()
    expect(opened).toHaveBeenCalledOnce()
    expect(startStudioRun).toHaveBeenCalledOnce()
  } finally {
    open.dispose()
  }
})
