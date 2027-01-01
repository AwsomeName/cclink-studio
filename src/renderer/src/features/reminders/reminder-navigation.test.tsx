// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { useReminderNavigation } from './reminder-navigation'

function Navigation() {
  useReminderNavigation()
  return null
}
it('reports visible remote panel and scoped tab only, respecting center and wechat', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const reminder = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('cclinkStudio', { scheduledTasks: { reminder } })
  const root = createRoot(document.createElement('div'))
  const ref = remoteWorkspaceRef(
    { endpointId: 'machine', workspaceId: 'id', path: '/p' },
    'codexhost',
  )
  const workspaceKey = workspaceRefKey(ref)!
  const tab = {
    id: 'tab',
    type: 'remote-conversation' as const,
    remoteConversation: { sessionId: 't' },
    workspaceRef: ref,
    title: 'test',
    icon: '',
  }
  const report = (...ids: string[]) =>
    expect(reminder).toHaveBeenLastCalledWith({ action: 'viewing', workspaceKey, ids })
  const page = useAppPageStore.getState()
  const ui = useUIStore.getState()
  const workspace = useWorkspaceStore.getState()
  const tabs = useTabStore.getState()
  const cloud = useCclinkStore.getState()
  const host = useCodexHostSessionStore.getState()
  try {
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    useUIStore.setState({ agentPanelMode: 'right', agentContentMode: 'chat' })
    useAppPageStore.setState({ page: 'workbench' })
    useTabStore.setState({ tabs: [tab], activeTabId: 'tab' })
    useCodexHostSessionStore.setState({
      workspaces: { [workspaceKey]: { selectedSessionId: 'p' } },
    })
    await act(async () => root.render(<Navigation />))
    report('p', 't')
    await act(async () => useUIStore.setState({ agentPanelMode: 'center' }))
    report('p')
    await act(async () => useUIStore.setState({ agentPanelMode: 'hidden' }))
    report('t')
    await act(async () =>
      useTabStore.setState({ tabs: [{ ...tab, workspaceRef: { ...ref, path: '/other' } }] }),
    )
    report()
    await act(async () => useUIStore.setState({ agentPanelMode: 'right' }))
    report('p')
    await act(async () => useAppPageStore.setState({ page: 'wechat' }))
    report()
    const remote = remoteWorkspaceRef({ endpointId: 'machine', workspaceId: 'id', path: '/p' })
    await act(async () => {
      useAppPageStore.setState({ page: 'workbench' })
      useWorkspaceStore.setState({ activeWorkspaceRef: remote })
      useCclinkStore.setState({
        selectedSessionId: 'cloud',
        sessions: [
          {
            id: 'cloud',
            serverId: remote.endpointId,
            workspaceId: remote.workspaceId,
            workspacePath: remote.path,
            name: 'cloud',
            status: 'active',
            createdAt: 1,
            updatedAt: 1,
            messageCount: 0,
            contextUsage: 0,
          },
        ],
      })
    })
    expect(reminder).toHaveBeenLastCalledWith({
      action: 'viewing',
      workspaceKey: workspaceRefKey(remote),
      ids: ['cloud'],
    })
  } finally {
    await act(async () => root.unmount())
    useAppPageStore.setState(page, true)
    useUIStore.setState(ui, true)
    useWorkspaceStore.setState(workspace, true)
    useTabStore.setState(tabs, true)
    useCodexHostSessionStore.setState(host, true)
    useCclinkStore.setState(cloud, true)

    vi.unstubAllGlobals()
  }
})
