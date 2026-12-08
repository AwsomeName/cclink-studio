import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { buildAgentSendPayload } from '../agent-conversations/payload'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
vi.mock('../workspace-open/workspace-open-controller', () => ({ openWorkspaceRef: vi.fn() }))
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { ownerDeskConversation } from '@shared/owner/profile'
import {
  affairTitle,
  finishNewAffair,
  openOwnerAffair,
  openOwnerDesk,
  openOwnerHome,
  parseOwnerConversation,
  showOwnerConversation,
  showAllAffairs,
} from './owner-workbench'
import { buildAgentConversationWorkspaceSnapshot, useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { useOwnerView } from './owner-view-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  claimPinnedNow,
  clearClaimOverRemote,
  useClaimOverRemote,
} from '../../components/agent-panel/agent-panel-surfaces'

describe('Owner in the workbench', () => {
  it('opens all affairs from another panel or Studio settings for this workspace visit', () => {
    const app = useAppPageStore.getState()
    const ui = useUIStore.getState()
    try {
      app.openSettings()
      ui.showPanel('bots')
      showAllAffairs()
      expect(useAppPageStore.getState().page).toBe('workbench')
      expect(useUIStore.getState()).toMatchObject({ activePanel: 'handoffs', sidebarVisible: true })
      expect(useOwnerView.getState().allAffairsGeneration).toBe(
        useWorkspaceStore.getState().generation,
      )
    } finally {
      useAppPageStore.setState(app, true)
      useUIStore.setState(ui, true)
      useOwnerView.getState().setAllAffairsGeneration(null)
    }
  })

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
    vi.stubGlobal('window', {
      cclinkStudio: {
        ownerProfiles: { deskPath: async () => '/biology' },
        agent: { resetSession: vi.fn(async () => {}) },
        workspaceState: {
          get: async () => ({ sections: {} }),
          setSection: async () => ({ success: true }),
        },
      },
    })
    vi.mocked(openWorkspaceRef).mockImplementation(async (ref) => {
      useWorkspaceStore.setState({ activeWorkspaceRef: ref })
      return ref
    })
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

  it('switches from a remote project before rebinding the old global desk, preserving visible history', async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: remote })
    const desk = ownerDeskConversation('bot-1')
    const agent = useAgentStore.getState()
    agent.createConversation({
      id: desk,
      activate: false,
      runtime: createConversationRuntimeForWorkspace({ kind: 'global' }),
    })
    agent.addUserMessage('旧记录', desk)
    agent.setSessionId('old-native', desk, 'a'.repeat(64))
    await openOwnerDesk('bot-1')
    expect(openWorkspaceRef).toHaveBeenCalledWith({ kind: 'local', path: '/biology' })
    const current = useAgentStore.getState().conversations[desk]
    expect(useAgentStore.getState().activeConversationId).toBe(desk)
    expect(current.sessionId).toBeNull()
    expect(current.sessionCompatibilityFingerprint).toBeNull()
    expect(current.runtime.workspaceRef).toEqual({ kind: 'local', path: '/biology' })
    expect(current.messages.map((m) => m.rawText)).toContain('旧记录')
    expect(buildAgentSendPayload('pwd', current).continuity).toBeUndefined()
    expect(window.cclinkStudio.agent.resetSession).toHaveBeenCalledWith(desk)
  })

  it('recovers a disk-only global desk and copies its history before removing the source', async () => {
    const id = ownerDeskConversation('disk-bot')
    const agent = useAgentStore.getState()
    agent.createConversation({
      id,
      activate: false,
      runtime: createConversationRuntimeForWorkspace({ kind: 'global' }),
    })
    agent.addUserMessage('磁盘中的旧记录', id)
    agent.setSessionId('previous-native', id, 'b'.repeat(64))
    const snapshot = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), null)
    useAgentStore.setState(agentState, true)
    const disk = window.cclinkStudio.workspaceState
    vi.spyOn(disk, 'get').mockResolvedValue({
      version: 1,
      workspaceId: 'global',
      ownerKey: null,
      workspaceKey: null,
      workspacePath: null,
      updatedAt: 1,
      sections: { agentConversations: snapshot },
    })
    const writes = vi.spyOn(disk, 'setSection')
    await openOwnerDesk('disk-bot')
    const restored = useAgentStore.getState().conversations[id]
    expect(restored.messages.map((m) => m.rawText)).toContain('磁盘中的旧记录')
    expect(restored.sessionId).toBeNull()
    const destinations = writes.mock.calls.map((args) => args[0])
    expect(destinations).toContain('/biology')
    const removed = writes.mock.calls.findIndex(
      ([key, , , , options]) =>
        key === null &&
        options?.conversationHistoryMutation?.type === 'delete-conversation' &&
        options.conversationHistoryMutation.conversationId === id,
    )
    expect(removed).toBeGreaterThan(destinations.indexOf('/biology'))
  })

  it('puts a focus-layout Tab back to standard so TabBar does not collapse the panel again', async () => {
    useTabStore.getState().openTab({ type: 'preview', title: 'Preview', icon: 'P' })
    const tabId = useTabStore.getState().activeTabId!
    useTabStore.getState().setTabLayout(tabId, 'focus')
    useUIStore.getState().setAgentPanelMode('hidden', 'user')

    await openOwnerDesk('bot-2')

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

describe('新建事务 becomes the affair Tab in place', () => {
  const affair = '2c1e7f4a-1111-4222-8333-444455556666'
  const tabState = useTabStore.getState()
  const uiState = useUIStore.getState()
  const agentState = useAgentStore.getState()

  beforeEach(() => {
    vi.stubGlobal('window', { cclinkStudio: preloadStub() })
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => fn())
    clearClaimOverRemote()
    useTabStore.getState().openTab({ type: 'preview', title: 'Preview', icon: 'P' })
  })
  afterEach(() => {
    useTabStore.setState(tabState, true)
    useUIStore.setState(uiState, true)
    useAgentStore.setState(agentState, true)
    clearClaimOverRemote()
    vi.unstubAllGlobals()
  })

  const ownerTabs = () => useTabStore.getState().tabs.filter((t) => t.type === 'owner')

  it('keeps 新建事务, 我的事务 and Bot 设置 as separate Tabs so a draft is not replaced', () => {
    openOwnerHome('new')
    const draftId = useTabStore.getState().activeTabId
    openOwnerHome('settings')
    openOwnerHome('list')
    expect(ownerTabs().map((t) => t.ownerAffair?.home)).toEqual(['new', 'settings', 'list'])
    openOwnerHome('new')
    expect(useTabStore.getState().activeTabId).toBe(draftId)
    expect(ownerTabs()).toHaveLength(3)
  })

  it('turns the form Tab into the affair Tab at the same place and shows its conversation', () => {
    openOwnerHome('new')
    const draftId = useTabStore.getState().activeTabId!
    useTabStore.getState().openTab({ type: 'preview', title: 'Later', icon: 'P', forceNew: true })
    const index = useTabStore.getState().tabs.findIndex((t) => t.id === draftId)
    useUIStore.getState().setAgentPanelMode('hidden', 'user')

    finishNewAffair(draftId, affair)

    const { tabs, activeTabId } = useTabStore.getState()
    expect(activeTabId).toBe(draftId)
    expect(tabs.findIndex((t) => t.id === draftId)).toBe(index)
    expect(tabs[index].ownerAffair).toEqual({ affairId: affair })
    expect(tabs[index].title).toBe('交办')
    expect(ownerTabs()).toHaveLength(1)
    expect(useUIStore.getState().agentPanelMode).toBe('right')
    // Opening the affair again finds this Tab.
    openOwnerAffair(affair)
    expect(ownerTabs()).toHaveLength(1)
  })

  it('opens the affair in its own Tab when the form Tab was closed while saving', () => {
    openOwnerHome('new')
    const draftId = useTabStore.getState().activeTabId!
    useTabStore.getState().closeTab(draftId)

    finishNewAffair(draftId, affair)

    expect(ownerTabs().map((t) => t.ownerAffair)).toEqual([{ affairId: affair }])
    expect(useTabStore.getState().activeTabId).toBe(ownerTabs()[0].id)
  })

  it('closes the form and goes to the affair Tab when one is already open', () => {
    openOwnerAffair(affair)
    const affairTab = useTabStore.getState().activeTabId
    openOwnerHome('new')
    const draftId = useTabStore.getState().activeTabId!

    finishNewAffair(draftId, affair)

    expect(ownerTabs().map((t) => t.id)).toEqual([affairTab])
    expect(useTabStore.getState().activeTabId).toBe(affairTab)
  })

  it('keeps the draft on the form Tab across Tab switches and reopening, and drops it on promotion', () => {
    openOwnerHome('new')
    const draftId = useTabStore.getState().activeTabId!
    const draft = { text: '帮我调研开源芯片', ownerId: 'bot-1', home: null }
    useTabStore.getState().setOwnerDraft(draftId, draft)
    openOwnerHome('settings')
    openOwnerHome('new')
    const form = () => useTabStore.getState().tabs.find((t) => t.id === draftId)
    expect(useTabStore.getState().activeTabId).toBe(draftId)
    expect(form()?.ownerDraft).toEqual(draft)

    finishNewAffair(draftId, affair)

    expect(form()?.ownerDraft).toBeUndefined()
    expect(form()?.ownerAffair).toEqual({ affairId: affair })
    useTabStore.getState().setOwnerDraft(draftId, draft)
    useTabStore.getState().setOwnerDraft(draftId, null)
    expect(form() && 'ownerDraft' in form()!).toBe(false)
  })

  it('leaves a Tab that is not the new-affair form alone', () => {
    openOwnerHome('list')
    const listId = useTabStore.getState().activeTabId!

    finishNewAffair(listId, affair)

    expect(ownerTabs().map((t) => t.ownerAffair)).toEqual([{ home: 'list' }, { affairId: affair }])
  })
})
