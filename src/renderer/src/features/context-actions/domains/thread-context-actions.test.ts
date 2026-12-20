import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useToastStore } from '../../../components/common/Toast'
import { useAgentStore } from '../../../stores/agent-store'
import { useTabStore } from '../../../stores/tab-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { createConversationRuntimeForWorkspace } from '../../agent-conversations/view-model'
import { openConversationInWorkbench } from '../../agent-conversations/conversation-workbench'
import { canStopThread, createThreadContextCommands } from './thread-context-actions'

const workspace = localWorkspaceRef('/sessions')
const archive = createThreadContextCommands().find((c) => c.id === 'agent.archiveConversation')!
const context = (conversationId: string) => ({
  source: 'context-menu' as const,
  target: {
    kind: 'thread' as const,
    surface: 'project-dock' as const,
    conversationId,
    workspaceKey: workspace.path,
  },
})
const create = () =>
  useAgentStore
    .getState()
    .createConversation({ runtime: createConversationRuntimeForWorkspace(workspace) })

beforeEach(() => {
  useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
  vi.stubGlobal('window', { dispatchEvent: vi.fn() })
})
afterEach(() => {
  vi.unstubAllGlobals()
  useToastStore.getState().dismiss()
  useTabStore.setState(useTabStore.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
})

describe('project dock thread actions', () => {
  it('never closes a tab or offers undo for a rejected archive write', async () => {
    const id = create()
    expect(openConversationInWorkbench(id)).toBe(true)
    useAgentStore.setState({
      archiveConversation: vi.fn().mockRejectedValue(new Error('写入失败')),
    })
    await expect(archive.action(context(id))).rejects.toThrow('写入失败')
    expect(useTabStore.getState().tabs.some((t) => t.conversation?.sessionId === id)).toBe(true)
    expect(useToastStore.getState().action).toBeNull()
  })

  it('rejects old undo after a workspace switch, even if the user switches back', async () => {
    const id = create()
    await archive.action(context(id))
    const action = useToastStore.getState().action!
    useWorkspaceStore.setState((s) => ({ generation: s.generation + 2 }))
    action.run()
    await vi.waitFor(() => expect(useToastStore.getState().message).toContain('项目已切换'))
    expect(useAgentStore.getState().conversations[id].archivedAt).toBeTruthy()
  })

  it('preserves order and selection on undo, rejecting an obsolete archive stamp', async () => {
    const id = create()
    const current = create()
    const store = useAgentStore.getState()
    const updatedAt = store.conversations[id].updatedAt
    await store.archiveConversation(id)
    const archivedAt = useAgentStore.getState().conversations[id].archivedAt!
    await expect(
      store.restoreArchivedConversation(id, {
        archivedAt: archivedAt - 1,
        updatedAt,
        activate: false,
      }),
    ).rejects.toThrow('归档记录已变化')
    await store.restoreArchivedConversation(id, { archivedAt, updatedAt, activate: false })
    expect(useAgentStore.getState().activeConversationId).toBe(current)
    expect(useAgentStore.getState().conversations[id]).toMatchObject({
      archivedAt: null,
      updatedAt,
    })
  })

  it('offers stop only for the exact live run', () => {
    const target = { ...context('thread').target, activeRunId: 'old' }
    expect(canStopThread(target, { loading: true, activeRunId: 'old' })).toBe(true)
    expect(canStopThread(target, { loading: false, activeRunId: 'old' })).toBe(false)
    expect(canStopThread(target, { loading: true, activeRunId: 'new' })).toBe(false)
    expect(canStopThread(context('thread').target, { loading: true })).toBe(false)
  })
})
