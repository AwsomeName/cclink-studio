import { useAppPageStore } from '../../stores/app-page-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { localWorkspaceRef, remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useTabStore } from '../../stores/tab-store'
import { createAgentConversationState } from './conversation-state'
import {
  CONVERSATION_DRAG_TYPE,
  hasConversationDragData,
  openConversationInWorkbench,
  openRemoteConversationInWorkbench,
  readConversationDragData,
  readRemoteConversationDragData,
  writeConversationDragData,
  writeRemoteConversationDragData,
} from './conversation-workbench'

const workspaceRef = localWorkspaceRef('/workspace/a')

beforeEach(() => {
  useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  vi.stubGlobal('localStorage', {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
  })
  const conversation = createAgentConversationState('thread-1', { workspaceRef })
  conversation.title = '拖到中间'
  useAgentStore.setState({
    conversations: { 'thread-1': conversation },
    conversationOrder: ['thread-1'],
    activeConversationId: 'thread-1',
  })
  useTabStore.setState({ tabs: [], activeTabId: null })
  useCclinkStore.setState({ sessions: [] })
})

describe('conversation workbench view', () => {
  it('opens the same thread in one deduplicated Workbench Tab without moving its state', () => {
    expect(openConversationInWorkbench('thread-1')).toBe(true)
    expect(openConversationInWorkbench('thread-1')).toBe(true)

    const agentState = useAgentStore.getState()
    const tabState = useTabStore.getState()
    expect(agentState.conversations['thread-1'].surface).toBe('assistant-panel')
    expect(agentState.activeConversationId).toBe('thread-1')
    expect(tabState.tabs).toHaveLength(1)
    expect(tabState.tabs[0]).toMatchObject({
      type: 'conversation',
      title: '拖到中间',
      workspaceRef,
      conversation: {
        surface: 'workbench-tab',
        sessionId: 'thread-1',
      },
    })
    expect(tabState.activeTabId).toBe(tabState.tabs[0].id)

    useTabStore.getState().closeTab(tabState.tabs[0].id)
    expect(useAgentStore.getState().conversations['thread-1']).toBeDefined()
  })

  it.each(['owner-desk-test', 'owner-task-main', 'owner-task-a'])(
    'rejects opening %s as an ordinary Tab',
    (id) => {
      const conversation = createAgentConversationState(id, { workspaceRef })
      useAgentStore.setState({ conversations: { [id]: conversation } })
      expect(openConversationInWorkbench(id)).toBe(false)
      expect(useTabStore.getState().tabs).toEqual([])
    },
  )

  it('opens a project management thread only within its own tab scope', () => {
    const spaces = useFixedSpacesStore.getState().spaces
    const app = useAppPageStore.getState()
    const tabs = useTabStore.getState()
    try {
      useFixedSpacesStore.setState({
        spaces: {
          ...spaces,
          hub: { workspacePath: workspaceRef.path, projectId: 'hub' },
        } as NonNullable<typeof spaces>,
      })
      useAppPageStore.setState({ page: 'project-hub', hubSource: 'repo/a' })
      useAgentStore.getState().conversations['thread-1'].hubSource = 'repo/a'
      tabs.selectScope('hub:a')
      expect(openConversationInWorkbench('thread-1')).toBe(true)
      expect(useTabStore.getState().getActiveTab()?.tabScope).toBe('hub:a')
      useAppPageStore.setState({ hubSource: 'repo/b' })
      tabs.selectScope('hub:b')
      expect(openConversationInWorkbench('thread-1')).toBe(false)
      expect(useTabStore.getState().getActiveTab()?.conversation).toBeUndefined()
    } finally {
      tabs.selectScope()
      useFixedSpacesStore.setState({ spaces })
      useAppPageStore.setState(app)
    }
  })

  it('rejects missing or archived threads', () => {
    useAgentStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        'thread-1': { ...state.conversations['thread-1'], archivedAt: Date.now() },
      },
    }))

    expect(openConversationInWorkbench('missing')).toBe(false)
    expect(openConversationInWorkbench('thread-1')).toBe(false)
    expect(useTabStore.getState().tabs).toEqual([])
  })

  it('writes and reads the bounded conversation drag payload', () => {
    const payload = new Map<string, string>()
    const dataTransfer = {
      effectAllowed: 'uninitialized',
      types: [CONVERSATION_DRAG_TYPE],
      setData: (type: string, value: string) => payload.set(type, value),
      getData: (type: string) => payload.get(type) ?? '',
    } as unknown as DataTransfer

    writeConversationDragData(dataTransfer, 'thread-1')

    expect(dataTransfer.effectAllowed).toBe('copy')
    expect(hasConversationDragData(dataTransfer)).toBe(true)
    expect(readConversationDragData(dataTransfer)).toBe('thread-1')
    useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef('/other'))
    useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
    expect(readConversationDragData(dataTransfer)).toBeNull()
  })

  it('opens a remote session in one deduplicated Workbench Tab', () => {
    const remoteRef = remoteWorkspaceRef({
      endpointId: 'agent-1',
      workspaceId: 'workspace-1',
      path: '/srv/project',
    })
    useWorkspaceStore.getState().commitActiveWorkspace(remoteRef)
    useCclinkStore.setState({
      sessions: [
        {
          id: 'remote-1',
          name: '远程会话',
          workspaceId: remoteRef.workspaceId,
          workspacePath: remoteRef.path,
          serverId: remoteRef.endpointId,
          status: 'idle',
          createdAt: 1,
          updatedAt: 2,
          messageCount: 0,
          contextUsage: 0,
        },
      ],
    })

    expect(openRemoteConversationInWorkbench('remote-1', remoteRef)).toBe(true)
    expect(openRemoteConversationInWorkbench('remote-1', remoteRef)).toBe(true)
    expect(useTabStore.getState().tabs).toHaveLength(1)
    expect(useTabStore.getState().tabs[0]).toMatchObject({
      type: 'remote-conversation',
      title: '远程会话',
      workspaceRef: remoteRef,
      remoteConversation: { sessionId: 'remote-1' },
    })
    const rebound = { ...remoteRef, path: '/rebound' }
    useWorkspaceStore.getState().commitActiveWorkspace(rebound)
    expect(openRemoteConversationInWorkbench('remote-1', remoteRef)).toBe(false)
    expect(openRemoteConversationInWorkbench('remote-1', rebound)).toBe(false)
  })

  it.each(['codexhost', 'cclink'] as const)(
    'promotes only the matching %s draft without changing focus',
    (transport) => {
      const ref = remoteWorkspaceRef(
        { endpointId: 'machine', workspaceId: 'w', path: '/project' },
        transport,
      )
      useWorkspaceStore.getState().commitActiveWorkspace(ref)
      useCodexHostSessionStore.setState({
        workspaces: { [workspaceRefKey(ref)!]: { selectedSessionId: null } },
      })
      expect(openRemoteConversationInWorkbench(null, ref)).toBe(true)
      expect(openRemoteConversationInWorkbench(null, ref)).toBe(true)
      const tabs = useTabStore.getState
      expect(tabs().tabs).toHaveLength(1)
      const draftId = tabs().activeTabId
      tabs().openTab({ type: 'workspace-home', title: '首页', icon: 'home' })
      const active = tabs().activeTabId
      tabs().bindRemoteDraft({ ...ref, path: '/unrelated' }, 'wrong')
      expect(tabs().tabs.find((t) => t.id === draftId)?.remoteConversation?.sessionId).toBeNull()
      tabs().bindRemoteDraft(ref, 'created', '测试')
      expect(tabs().activeTabId).toBe(active)
      expect(tabs().tabs.find((t) => t.id === draftId)).toMatchObject({
        title: '测试',
        remoteConversation: { sessionId: 'created' },
      })
      tabs().closeTab(draftId!)
      tabs().bindRemoteDraft(ref, 'late')
      expect(tabs().tabs.some((tab) => tab.remoteConversation)).toBe(false)
    },
  )

  it('keeps CodexHost pinned to the original session and rejects another machine or directory', () => {
    const ref = remoteWorkspaceRef(
      { endpointId: 'machine', workspaceId: 'w', path: '/project' },
      'codexhost',
    )
    useWorkspaceStore.getState().commitActiveWorkspace(ref)
    const session = {
      id: 'a',
      title: '当前',
      machineId: ref.endpointId,
      workspacePath: ref.path,
      harness: 'codex' as const,
      createdAt: 1,
      updatedAt: 1,
    }
    const host = useCodexHostSessionStore
    host.setState({
      workspaces: { [workspaceRefKey(ref)!]: { selectedSessionId: 'b' } },
      views: { a: { session, link: 'offline', turns: [], interactions: [] } },
    })
    expect(openRemoteConversationInWorkbench('a', ref)).toBe(true)
    expect(openRemoteConversationInWorkbench('a', ref)).toBe(true)
    expect(host.getState().workspaces[workspaceRefKey(ref)!].selectedSessionId).toBe('b')
    expect(useTabStore.getState().tabs).toHaveLength(1)
    expect(openRemoteConversationInWorkbench(null, ref)).toBe(false)
    for (const other of [
      { ...ref, path: '/other' },
      { ...ref, endpointId: 'other' },
    ]) {
      useWorkspaceStore.getState().commitActiveWorkspace(other)
      expect(openRemoteConversationInWorkbench('a', other)).toBe(false)
    }
  })

  it('writes and validates a workspace-scoped remote conversation drag payload', () => {
    const remoteRef = remoteWorkspaceRef({
      endpointId: 'agent-1',
      workspaceId: 'workspace-1',
      path: '/srv/project',
    })
    const payload = new Map<string, string>()
    const dataTransfer = {
      effectAllowed: 'uninitialized',
      types: [],
      setData: (type: string, value: string) => {
        payload.set(type, value)
        ;(dataTransfer.types as string[]).push(type)
      },
      getData: (type: string) => payload.get(type) ?? '',
    } as unknown as DataTransfer

    useWorkspaceStore.getState().commitActiveWorkspace(remoteRef)
    writeRemoteConversationDragData(dataTransfer, 'remote-1', remoteRef)

    expect(dataTransfer.effectAllowed).toBe('copy')
    expect(hasConversationDragData(dataTransfer)).toBe(true)
    expect(readRemoteConversationDragData(dataTransfer)).toEqual({
      sessionId: 'remote-1',
      workspaceKey: 'cclink://agent-1/workspace-1',
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: { ...remoteRef, path: '/rebound' } })
    expect(readRemoteConversationDragData(dataTransfer)).toBeNull()
  })
})
