import { createConversationRuntimeForWorkspace } from '../features/agent-conversations/view-model'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { beforeEach, describe, expect, it } from 'vitest'
import { useAgentStore } from '../stores/agent-store'
import { collectRestorableAgentSessions } from './use-agent-conversation-restore'

describe('collectRestorableAgentSessions', () => {
  const sessionCompatibilityFingerprint = 'a'.repeat(64)

  beforeEach(() => {
    useAgentStore.setState(useAgentStore.getInitialState(), true)
  })

  it('restores active sessions from both assistant panel and workbench tabs', () => {
    const assistantId = useAgentStore.getState().activeConversationId
    useAgentStore
      .getState()
      .setSessionId('assistant-session', assistantId, sessionCompatibilityFingerprint)
    const workbenchId = useAgentStore.getState().createConversation({
      surface: 'workbench-tab',
      activate: false,
    })
    useAgentStore
      .getState()
      .setSessionId('workbench-session', workbenchId, sessionCompatibilityFingerprint)

    const state = useAgentStore.getState()
    expect(collectRestorableAgentSessions(state.conversations, state.conversationOrder)).toEqual([
      {
        conversationId: assistantId,
        runtimeBinding: { kind: 'codex' },
        sessionId: 'assistant-session',
        sessionCompatibilityFingerprint,
        skills: [],
        configuration: expect.objectContaining({
          revision: 1,
        }),
      },
      {
        conversationId: workbenchId,
        runtimeBinding: { kind: 'codex' },
        sessionId: 'workbench-session',
        sessionCompatibilityFingerprint,
        skills: [],
        configuration: expect.objectContaining({
          revision: 1,
        }),
      },
    ])
  })

  it('skips all retired Bot sessions while restoring ordinary global sessions', () => {
    const store = useAgentStore.getState()
    const remote = remoteWorkspaceRef({ endpointId: 'host', workspaceId: 'ws', path: '/remote' })
    for (const [id, ref] of [
      ['owner-desk-global', { kind: 'global' }],
      ['owner-desk-remote', remote],
      ['owner-desk-unbound', undefined],
      ['owner-desk-local', { kind: 'local', path: '/biology' }],
      ['owner-old-chat', { kind: 'global' }],
      ['owner-old-b', { kind: 'global' }],
      ['ordinary-global', { kind: 'global' }],
    ] as const) {
      store.createConversation({ id, runtime: ref && createConversationRuntimeForWorkspace(ref) })
      store.setSessionId('native-' + id, id, sessionCompatibilityFingerprint)
    }
    const state = useAgentStore.getState()
    const ids = collectRestorableAgentSessions(state.conversations, state.conversationOrder).map(
      (s) => s.conversationId,
    )
    expect(ids.sort()).toEqual(['ordinary-global'])
    expect(state.conversations['owner-desk-global'].sessionId).toBe('native-owner-desk-global')
  })

  it('restores local history after an agy handoff without resuming a native session or importing remote sessions', () => {
    const store = useAgentStore.getState()
    const local = { kind: 'local', path: '/workspace' } as const
    const remote = remoteWorkspaceRef({ endpointId: 'host', workspaceId: 'ws', path: '/remote' })
    const id = store.createConversation({
      id: 'agent-123-agy',
      runtime: createConversationRuntimeForWorkspace(local),
      runtimeBinding: { kind: 'acp', implementationId: 'agy' },
    })
    const chat = useAgentStore.getState().conversations[id]
    expect(collectRestorableAgentSessions({ [id]: chat }, [id])).toEqual([])
    const history = { ...chat, messages: [{ ...chat.messages[0], id: 'reply' }] }
    expect(collectRestorableAgentSessions({ [id]: history }, [id])).toMatchObject([
      {
        conversationId: id,
        sessionId: null,
        sessionCompatibilityFingerprint: null,
        runtimeBinding: { kind: 'acp', implementationId: 'agy' },
        workspaceRef: local,
      },
    ])
    for (const patch of [
      { loading: true },
      { runtimeBinding: { kind: 'acp', implementationId: 'opencode' } as const },
      {
        runtime: createConversationRuntimeForWorkspace(remote),
        sessionId: 'remote',
        sessionCompatibilityFingerprint,
      },
    ])
      expect(collectRestorableAgentSessions({ [id]: { ...history, ...patch } }, [id])).toEqual([])
  })

  it('does not restore a legacy session that has no compatibility provenance', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    useAgentStore.getState().setSessionId('legacy-session', conversationId)

    const state = useAgentStore.getState()
    expect(collectRestorableAgentSessions(state.conversations, state.conversationOrder)).toEqual([])
  })
})
