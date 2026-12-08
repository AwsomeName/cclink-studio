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
          roleRef: { roleId: 'default-assistant', version: 1 },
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
          roleRef: { roleId: 'default-assistant', version: 1 },
          revision: 1,
        }),
      },
    ])
  })

  it('defers non-local Bot desks to the upgrade while still restoring local desks and ordinary global sessions', () => {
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
    expect(ids.sort()).toEqual(['ordinary-global', 'owner-desk-local'])
    expect(state.conversations['owner-desk-global'].sessionId).toBe('native-owner-desk-global')
  })

  it('does not restore a legacy session that has no compatibility provenance', () => {
    const conversationId = useAgentStore.getState().activeConversationId
    useAgentStore.getState().setSessionId('legacy-session', conversationId)

    const state = useAgentStore.getState()
    expect(collectRestorableAgentSessions(state.conversations, state.conversationOrder)).toEqual([])
  })
})
