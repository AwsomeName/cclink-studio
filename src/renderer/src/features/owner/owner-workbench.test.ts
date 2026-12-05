import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, globalWorkspaceRef } from '@shared/workspace-ref'
import { ownerDeskConversation } from '@shared/owner/profile'
import {
  affairTitle,
  openOwnerDesk,
  parseOwnerConversation,
  showOwnerConversation,
} from './owner-workbench'
import { useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  claimPinnedNow,
  clearClaimOverRemote,
  useClaimOverRemote,
} from '../../components/agent-panel/agent-panel-surfaces'

describe('Owner in the workbench', () => {
  it('reads the affair and session from an Owner conversation id', () => {
    const id = '2c1e7f4a-1111-4222-8333-444455556666'
    expect(parseOwnerConversation('owner-' + id + '-main')).toEqual({ affairId: id, mode: 'main' })
    expect(parseOwnerConversation('owner-' + id + '-chat')).toEqual({ affairId: id, mode: 'chat' })
    expect(parseOwnerConversation('owner-' + id + '-b')).toEqual({ affairId: id, mode: 'b' })
    expect(parseOwnerConversation('conv-123')).toBeNull()
    expect(parseOwnerConversation('owner-' + id + '-B')).toBeNull()
    expect(parseOwnerConversation(null)).toBeNull()
  })
  it('shortens a title copied from the goal to its first clause', () => {
    const goal = '帮我调研开源芯片项目，重点看 RISC-V 核心和流片记录'
    expect(affairTitle({ title: goal.slice(0, 60), goal })).toBe('帮我调研开源芯片项目')
    expect(affairTitle({ title: '芯片调研', goal })).toBe('芯片调研')
  })
})

// Any preload call made while stores persist resolves to nothing.
function preloadStub(): unknown {
  const call = (): Promise<undefined> => Promise.resolve(undefined)
  return new Proxy(call, { get: (_target, key) => (key === 'then' ? undefined : preloadStub()) })
}

describe('opening a Bot shows it in the Agent panel', () => {
  const remote = remoteWorkspaceRef({
    endpointId: 'mac-mini',
    workspaceId: 'ws-1',
    path: '/srv/project',
  })
  const agentState = useAgentStore.getState()
  const tabState = useTabStore.getState()
  const uiState = useUIStore.getState()
  const workspaceState = useWorkspaceStore.getState()

  beforeEach(() => {
    vi.stubGlobal('window', { cclinkStudio: preloadStub() })
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => fn())
    clearClaimOverRemote()
  })
  afterEach(() => {
    useAgentStore.setState(agentState, true)
    useTabStore.setState(tabState, true)
    useUIStore.setState(uiState, true)
    useWorkspaceStore.setState(workspaceState, true)
    clearClaimOverRemote()
    vi.unstubAllGlobals()
  })

  it('pins the main chat over a remote project until another conversation is chosen', () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: remote })
    openOwnerDesk('bot-1')
    const desk = ownerDeskConversation('bot-1')
    expect(useAgentStore.getState().activeConversationId).toBe(desk)
    expect(useClaimOverRemote.getState().pin).toEqual({
      workspaceKey: 'cclink://mac-mini/ws-1',
      conversationId: desk,
    })
    expect(claimPinnedNow()).toBe(true)

    // Back in another project, the remote conversation is not covered by the old pin.
    useWorkspaceStore.setState({ activeWorkspaceRef: globalWorkspaceRef() })
    expect(claimPinnedNow()).toBe(false)
    useWorkspaceStore.setState({ activeWorkspaceRef: remote })
    expect(claimPinnedNow()).toBe(true)

    // Choosing an ordinary conversation leaves the pin behind.
    useAgentStore.getState().createConversation({ id: 'plain', activate: true })
    expect(claimPinnedNow()).toBe(false)
  })

  it('puts a focus-layout Tab back to standard so TabBar does not collapse the panel again', () => {
    useTabStore.getState().openTab({ type: 'preview', title: 'Preview', icon: 'P' })
    const tabId = useTabStore.getState().activeTabId!
    useTabStore.getState().setTabLayout(tabId, 'focus')
    useUIStore.getState().setAgentPanelMode('hidden', 'user')

    openOwnerDesk('bot-2')

    const tab = useTabStore.getState().tabs.find((t) => t.id === tabId)
    expect(tab?.workbenchLayout).toBe('standard')
    expect(useUIStore.getState().agentPanelMode).toBe('right')
    expect(useUIStore.getState().agentContentMode).toBe('chat')
  })

  it('follows an affair whose conversation appears while pinned, without pinning on its own', () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: remote })
    const affair = '2c1e7f4a-1111-4222-8333-444455556666'
    // The Tab following its affair (reveal: false) does not cover the remote conversation.
    useAgentStore
      .getState()
      .createConversation({ id: 'owner-' + affair + '-main', activate: false })
    showOwnerConversation(affair, 'main', { reveal: false })
    expect(claimPinnedNow()).toBe(false)

    // Shown on request, then re-selected by the Tab: still shown.
    useAgentStore.getState().createConversation({ id: 'plain', activate: true })
    showOwnerConversation(affair, 'main')
    expect(claimPinnedNow()).toBe(true)
    useAgentStore.getState().createConversation({ id: 'owner-' + affair + '-b', activate: true })
    expect(claimPinnedNow()).toBe(false)
    useAgentStore.getState().switchConversation('owner-' + affair + '-main')
    useClaimOverRemote.setState({
      pin: { workspaceKey: 'cclink://mac-mini/ws-1', conversationId: 'owner-' + affair + '-main' },
    })
    showOwnerConversation(affair, 'b', { reveal: false })
    expect(useAgentStore.getState().activeConversationId).toBe('owner-' + affair + '-b')
    expect(claimPinnedNow()).toBe(true)
  })
})
