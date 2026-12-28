import { join } from 'node:path'
import { SessionWorktreeRegistry } from './session-worktrees'
import { vi } from 'vitest'
import { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import type { AgentOpenSessionRequest } from '../../shared/ipc/agent-session-open'
import { agentIpcEvents } from '../../shared/ipc/agent'
import { createDefaultAgentConversationConfiguration } from '../../shared/agent-conversation'
import { LocalDelegation } from './local'

export async function fixture(recordsFile?: string, path = '/workspace/demo', home?: string) {
  const notify = vi.fn()
  const notifyRemoteWaiting = vi.fn()
  let sequence = 0
  const c = { id: 'agent-1-source', runId: 'run-1', path }
  const state = new AgentRuntimeStateStore()
  await state.beginRun({ conversationId: c.id, runId: c.runId, workspaceKey: c.path })
  const startStudioRun = vi.fn(async ({ conversationId, context }) => {
    const { runId = 'wake-' + ++sequence, workspaceRef } = context
    await state.beginRun({ conversationId, runId, workspaceKey: workspaceRef.path })
    return { runId }
  })
  const abort = vi.fn(async (id, runId) => ({
    accepted: true,
    run: await state.finishRun(id, runId, 'cancelled'),
  }))
  const bridge = () =>
    ({ startStudioRun, abort, getStatus: () => ({ runtimeBinding: { kind: 'codex' } }) }) as never
  const indexed = new Set<string>()
  const worktrees = home
    ? new SessionWorktreeRegistry(join(home, 'data'), state, { parent: join(home, 'trees') })
    : undefined
  const open = new SessionOpenCoordinator({
    worktrees,
    indexed: async (_, ids) => new Set(ids.filter((id) => indexed.has(id))),
    state: () => state,
    notify,
    notifyRemoteWaiting,
    recordsFile,
    bridge,
    getWindow: () =>
      ({
        isDestroyed: () => false,
        webContents: {
          send: (channel: string, { requestId }: AgentOpenSessionRequest) => {
            if (channel === agentIpcEvents.sessionListRequest)
              open.resolveSessionList({
                requestId,
                sessions: [
                  {
                    sessionId: c.id,
                    title: '本机',
                    runtimeBinding: { kind: 'codex' },
                    busy: true,
                    updatedAt: 1,
                  },
                ],
              })
            if (channel === agentIpcEvents.openSessionRequest)
              open.resolveOpenSession({ requestId, ok: true, sessionId: 'agent-' + requestId })
          },
        },
      }) as never,
  })
  const inspect = vi.spyOn(open, 'inspect').mockImplementation(async (id) => ({
    busy: state.hasActiveRuns(id),
    configuration: createDefaultAgentConversationConfiguration(),
    runtimeBinding: { kind: 'codex' },
    reply: '结果',
    turnCount: 1,
    lastRunId: state.latestRunId(id),
  }))
  const service = new LocalDelegation(open.records, state, open, bridge)
  return {
    c,
    open,
    indexed,
    service,
    state,
    inspect,
    startStudioRun,
    abort,
    notify,
    notifyRemoteWaiting,
  }
}
