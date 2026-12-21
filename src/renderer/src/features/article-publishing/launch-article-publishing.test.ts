import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { launchArticlePublishing } from './launch-article-publishing'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'

const a = localWorkspaceRef('/workspace/a')
const b = localWorkspaceRef('/workspace/b')
beforeEach(() => {
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useWorkspaceStore.getState().commitActiveWorkspace(a)
})
afterEach(() => {
  vi.unstubAllGlobals()
})
it.each(['switch', 'return', 'other selection', 'wrong receipt'])(
  'keeps a late publishing receipt on the originating conversation on %s',
  async (fault) => {
    const affair = {
      id: 'test',
      workspaceRef: a,
      title: 'demo',
      articlePublishing: { adapterId: 'csdn', execution: { status: 'draft' } },
    }
    const id = 'article-publishing-test'
    const startTask = vi.fn(async () => {
      const store = useWorkspaceStore.getState()
      if (fault === 'switch' || fault === 'return') store.commitActiveWorkspace(b)
      if (fault === 'return') store.commitActiveWorkspace(a)
      const ref = useWorkspaceStore.getState().activeWorkspaceRef
      useAgentStore.getState().createConversation({
        id: 'new',
        runtime: createConversationRuntimeForWorkspace(ref),
        input: 'preserve',
      })
      return {
        success: true,
        data: {
          affair,
          conversationId: fault === 'wrong receipt' ? 'new' : id,
          browserTabId: 'page-a',
        },
      }
    })
    vi.stubGlobal('window', { cclinkStudio: { articlePublishing: { startTask } } })
    const launch = launchArticlePublishing(a, affair as never)
    if (fault === 'wrong receipt') await expect(launch).rejects.toThrow('来源不匹配')
    else await launch
    expect(startTask).toHaveBeenCalledOnce()
    const state = useAgentStore.getState()
    expect(state.activeConversationId).toBe('new')
    expect(state.conversations.new).toMatchObject({ input: 'preserve', mountedResources: [] })
    expect(state.conversations[id]?.mountedResources).toHaveLength(
      fault === 'wrong receipt' ? 0 : 1,
    )
  },
)
it('rejects an old intent and an explicit foreign conversation even after coming back', () => {
  const intent = captureWorkbenchIntent(a)
  const agent = useAgentStore.getState()
  const id = agent.createConversation({
    id: 'same',
    runtime: createConversationRuntimeForWorkspace(a),
  })
  useWorkspaceStore.getState().commitActiveWorkspace(b)
  const other = agent.createConversation({ runtime: createConversationRuntimeForWorkspace(b) })
  agent.switchConversation(id)
  expect(useAgentStore.getState().activeConversationId).toBe(other)
  expect(() =>
    agent.createConversation({ id, runtime: createConversationRuntimeForWorkspace(b) }),
  ).toThrow('其他工作空间')
  useWorkspaceStore.getState().commitActiveWorkspace(a)
  agent.switchConversation(id)
  expect(intent.current()).toBe(false)
})
