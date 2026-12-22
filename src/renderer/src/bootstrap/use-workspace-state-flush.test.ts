import { afterEach, describe, expect, it, vi } from 'vitest'
import { createConversationRunController } from '../features/agent-conversations/conversation-run-controller'
import { createAgentConversationState } from '../features/agent-conversations/conversation-state'
import { normalizeConversationSnapshot } from '../features/agent-conversations/conversation-workspace-state'
import { useAgentStore } from '../stores/agent-store'
import { useTabStore } from '../stores/tab-store'
import { inspectRendererUpdateImpacts } from './use-workspace-state-flush'

afterEach(() => {
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
})

describe('update readiness in the workbench', () => {
  it('does not turn a restored run projection into a second veto or discard unsaved edits', () => {
    const chat = createAgentConversationState('background', {
      workspaceRef: { kind: 'local', path: '/other' },
    })
    const snapshot = normalizeConversationSnapshot({
      conversations: { background: { ...chat, runStatus: 'running', activeRunId: 'previous' } },
      conversationOrder: ['background'],
      activeConversationId: 'background',
    })!
    expect(snapshot.conversations.background.backendState).toBe('connecting')
    useAgentStore.setState({ conversations: snapshot.conversations })
    useTabStore.setState({ tabs: [{ id: 'notes', title: 'notes.md', dirty: true } as never] })
    expect(inspectRendererUpdateImpacts()).toEqual([
      expect.objectContaining({ kind: 'editor', label: 'notes.md', severity: 'blocked' }),
    ])
    expect(useAgentStore.getState().conversations.background.activeRunId).toBe('previous')
  })

  it('protects sends that have not received an IPC receipt and releases them on failure', async () => {
    const conversationId = useAgentStore.getState().activeConversationId
    let reject!: (reason: Error) => void
    const sendMessage = vi.fn(
      () =>
        new Promise<never>((_, fail) => {
          reject = fail
        }),
    )
    const controller = createConversationRunController({
      conversationId,
      agentApi: { sendMessage } as never,
    })
    const pending = controller.send('测试')
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
    expect(inspectRendererUpdateImpacts()).toEqual([
      expect.objectContaining({
        kind: 'agent',
        severity: 'blocked',
        pendingSend: {
          conversationId,
          runId: useAgentStore.getState().conversations[conversationId].activeRunId,
        },
      }),
    ])
    reject(new Error('未发送'))
    await expect(pending).resolves.toMatchObject({ status: 'failed' })
    expect(inspectRendererUpdateImpacts()).toEqual([])
  })
})
