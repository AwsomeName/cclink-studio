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
