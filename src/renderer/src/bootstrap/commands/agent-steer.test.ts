// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useCommandStore } from '../../stores/command-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCodexHostSessionStore as host } from '../../features/codexhost-workspace/codexhost-session-store'
import { composerCommandTarget } from '../../features/shortcuts/use-shortcut-router'
import { AGENT_FOLLOW_UP } from '../../features/agent-conversations/follow-up-actions'
import { applyAgentStreamEventToStore } from '../use-agent-stream-events'
import { createAgentCommands } from './agent-commands'

const command = AGENT_FOLLOW_UP.supplement.id
const composer = document.createElement('textarea')
const press = () =>
  useCommandStore
    .getState()
    .executeCommand(command, { source: 'shortcut', target: composerCommandTarget(composer) })
beforeEach(() => {
  useCommandStore.getState().registerCommands(createAgentCommands())
  for (const k of Object.keys(composer.dataset)) delete composer.dataset[k]
  composer.dataset.agentLandmark = 'composer'
})
afterEach(() => {
  useCommandStore.setState(useCommandStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  host.setState(host.getInitialState(), true)
  vi.unstubAllGlobals()
})
function local(kind: 'codex' | 'claude-code' | 'claude-local', viaRestart = false) {
  const api = {
    supplement: vi.fn().mockResolvedValue({ status: 'received' }),
    abort: vi.fn().mockResolvedValue({ accepted: true }),
    sendMessage: vi.fn(),
  }
  vi.stubGlobal('cclinkStudio', { agent: api })
  const state = useAgentStore.getState()
  const id = state.createConversation({ id: 'chat', runtimeBinding: { kind } })
  const runId = state.beginRun(id)
  state.applyRuntimeRunStatus({
    conversationId: id,
    runId,
    status: 'running',
    workspaceKey: null,
    startedAt: 1,
    updatedAt: 1,
    completedAt: null,
  })
  state.setInput('B', id)
  state.enqueueMessage('B', id)
  state.setInput('change', id)
  Object.assign(composer.dataset, { agentCommandConversation: id, agentCommandRun: runId })
  applyAgentStreamEventToStore({
    type: 'system',
    conversationId: id,
    runId,
    session_id: 's',
    subtype: 'init',
    supplementSupported: !viaRestart,
    supplementViaRestart: viaRestart,
  })
  return { api, runId, current: () => useAgentStore.getState().conversations[id] }
}
it.each(['codex', 'claude-code', 'claude-local'] as const)(
  'uses the same focused command for %s and leaves pending work intact',
  async (kind) => {
    const { api, runId, current } = local(kind)
    expect(
      useCommandStore.getState().commands.find((c) => c.id === command)?.shortcutPolicy,
    ).toMatchObject({
      scope: 'agent',
      defaultBindings: [{ code: 'Enter', modifiers: ['primary'] }],
    })
    useAgentStore.getState().createConversation({ activate: true, id: 'other' })
    expect(await press()).toMatchObject({ ok: true })
    expect(api.supplement).toHaveBeenCalledWith(
      'chat',
      expect.objectContaining({ runId, content: 'change' }),
    )
    expect(api.abort).not.toHaveBeenCalled()
    expect(current().queuedMessages?.map((m) => m.content)).toEqual(['B'])
    expect(current().messages.at(-1)?.supplement?.status).toBe('received')
    composer.dataset.agentCommandRun = 'stale'
    useAgentStore.getState().setInput('keep', 'chat')
    expect((await press()).ok).toBe(false)
    expect(current().input).toBe('keep')
    expect(api.supplement).toHaveBeenCalledTimes(1)
  },
)
it('keeps a stale composer draft after switching workspaces', async () => {
  const { api, current } = local('codex')
  useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/another' } })
  expect((await press()).ok).toBe(false)
  expect(api.supplement).not.toHaveBeenCalled()
  expect(current().input).toBe('change')
})
it('only uses stop-then-send when explicitly offered, waiting for cancellation', async () => {
  const { api, runId, current } = local('claude-local', true)
  expect(await press()).toMatchObject({ ok: true })
  expect(api.supplement).not.toHaveBeenCalled()
  expect(api.abort).toHaveBeenCalledWith('chat', runId)
  expect(current().queuedMessages?.[0].afterCancellation?.phase).toBe('waiting')
  expect(api.sendMessage).not.toHaveBeenCalled()
})
it.each(['received', 'replacement', 'unknown', 'rejected'] as const)(
  'routes a host turn to its own store with %s receipt',
  async (status) => {
    const ref = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'machine',
      path: '/w',
      workspaceId: '/w',
    } as const
    const key = workspaceRefKey(ref)!
    const session = {
      id: 's',
      machineId: 'machine',
      workspacePath: '/w',
      title: 'test',
      createdAt: 1,
      updatedAt: 1,
      harness: 'codex',
    }
    const view = {
      session,
      epoch: 'e',
      link: 'online' as const,
      activeTurnId: 't',
      turns: [],
      interactions: [],
    }
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    host.setState({
      views: { s: view },
      workspaces: {
        [key]: {
          selectedSessionId: 's',
          data: { link: 'online', machineName: 'Mac', chatEnabled: true, sessions: [session] },
        },
      },
      links: { machine: 'online' },
      drafts: { s: { text: 'change', images: [] } },
      outboxes: {
        s: { turnId: 't', epoch: 'e', items: [{ id: 'b', content: 'B', pendingImages: [] }] },
      },
    })
    Object.assign(composer.dataset, {
      agentCommandConversation: 's',
      agentCommandRun: 't',
      agentCommandWorkspace: key,
      agentCommandHost: 'codexhost',
      agentCommandEpoch: 'e',
    })
    const steer = vi.fn().mockResolvedValue({
      success: true,
      value:
        status === 'replacement' ? { status: 'received', replacementTurnId: 'next' } : { status },
    })
    vi.stubGlobal('cclinkStudio', {
      codexHostWorkspace: {
        steer,
        readSession: vi.fn().mockResolvedValue({ success: true, value: view }),
      },
    })
    const sending = press()
    expect(host.getState().drafts.s).toBeUndefined()
    if (status !== 'rejected')
      host.getState().updateDraft('s', () => ({ text: 'later', images: [] }))
    expect((await press()).ok).toBe(false)
    await sending
    expect(steer).toHaveBeenCalledTimes(1)
    expect(steer).toHaveBeenCalledWith(
      expect.objectContaining({ ref, sessionId: 's', epoch: 'e', turnId: 't', content: 'change' }),
    )
    expect(host.getState().drafts.s.text).toBe(status === 'rejected' ? 'change' : 'later')
    expect(host.getState().outboxes.s.items[0].content).toBe('B')
    expect(Boolean(host.getState().outboxes.s.pauseReason)).toBe(
      status === 'replacement' || status === 'unknown',
    )
    composer.dataset.agentCommandEpoch = 'stale'
    expect((await press()).ok).toBe(false)
  },
)
