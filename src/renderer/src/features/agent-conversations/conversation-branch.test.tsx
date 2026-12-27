import { expect, it, vi } from 'vitest'
import { createBranch } from './conversation-branch'

const { state, ref, persist } = vi.hoisted(() => ({
  state: vi.fn(),
  ref: { kind: 'local', path: '/project' },
  persist: vi.fn(),
}))
vi.mock('../../stores/agent-store', () => ({
  useAgentStore: { getState: state },
  persistConversationWorkspaceByKey: persist,
}))
vi.mock('../../stores/workspace-store', () => ({
  useWorkspaceStore: { getState: () => ({ activeWorkspaceRef: ref }) },
  captureActiveWorkspaceTarget: () => ref,
  isWorkspaceTargetCurrent: () => true,
}))
vi.mock('../../stores/tab-store', () => ({ useTabStore: { getState: () => ({}) } }))
vi.mock('../../components/common/Toast', () => ({}))
vi.mock('./conversation-workbench', () => ({}))
vi.mock('./handoff-images', () => ({}))
vi.mock('./project-conversations', () => ({}))

it('drops the inherited draft before asking main to release it when project persistence fails', async () => {
  const source = {
    id: 'agent-1-source',
    title: 'source',
    runtime: { location: 'local', workspaceRef: ref },
    runtimeBinding: { kind: 'codex' },
    sessionId: 's1',
    sessionCompatibilityFingerprint: 'fp',
    messages: [{ id: 'm', role: 'assistant' }],
    branchPoints: [{ messageId: 'm', runId: 'r1' }],
  }
  const child = 'agent-2-child'
  const conversations: Record<string, unknown> = { [source.id]: source }
  state.mockReturnValue({
    conversations,
    pendingConfirmations: [],
    createConversation({ id, branchSeed }: { id: string; branchSeed: object }) {
      conversations[id] = branchSeed
      return id
    },
    closeConversation(id: string) {
      delete conversations[id]
    },
  })
  persist.mockImplementation(async () => {
    expect(conversations[child]).toBeDefined()
    throw Error('disk full')
  })
  const closeConversation = vi.fn(async () => {
    expect(conversations).toEqual({ [source.id]: source })
  })
  vi.stubGlobal('window', {
    cclinkStudio: {
      agent: {
        branchConversation: async () => ({ success: true, conversationId: child, sessionId: 's2' }),
        closeConversation,
      },
    },
  })
  try {
    await expect(createBranch(source.id, 'm', 'side')).rejects.toThrow('disk full')
    expect(persist).toHaveBeenCalledWith(ref.path)
    expect(closeConversation).toHaveBeenCalledExactlyOnceWith(child)
  } finally {
    vi.unstubAllGlobals()
  }
})
