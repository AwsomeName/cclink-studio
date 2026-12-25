import { expect, it, vi } from 'vitest'
import { useAgentStore } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openProjectConversation } from './local-session-sidebar'
import { createConversationRuntimeForWorkspace } from './view-model'

it('项目管理下在设置页右栏切换研发会话，仍按原来源选中', async () => {
  const ref = { kind: 'local' as const, path: '/hub-settings' }
  const runtime = createConversationRuntimeForWorkspace(ref)
  useWorkspaceStore.setState({ activeWorkspaceRef: ref })
  const agent = useAgentStore.getState()
  const first = agent.createConversation({ runtime, hubSource: 'org/pm' })
  agent.createConversation({ runtime, hubSource: 'org/pm' })
  useAppPageStore.setState({ page: 'settings', hubSource: 'org/pm' })
  const reveal = vi.fn()
  try {
    await openProjectConversation(useAgentStore.getState().conversations[first], reveal)
    expect(reveal).toHaveBeenCalledOnce()
    expect(useAgentStore.getState().selectedHubConversationId).toBe(first)
  } finally {
    useAppPageStore.setState({ hubSource: undefined })
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'global' } })
  }
})
