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
