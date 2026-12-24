import { withPastedText } from '../agent-conversations/pasted-text'
import { createDeskDrafts } from './use-desk-draft'
import { useAppPageStore } from '../../stores/app-page-store'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { ensureProjectConversation } from '../agent-conversations/project-conversations'
import { buildAgentSendPayload } from '../agent-conversations/payload'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
vi.mock('../workspace-open/workspace-open-controller', () => ({ openWorkspaceRef: vi.fn() }))
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { ownerDeskConversation, parseOwnerConversation } from '@shared/owner/profile'
import {
  affairTitle,
  cancelPendingDeskSelection,
  discussAffair,
  finishNewAffair,
  followAffairDesk,
  openOwnerAffair,
  openOwnerDesk,
  openOwnerHome,
  openOwnerSettings,
  openOwnerBoard,
  restoreAffairSelection,
  restoreStartupAffairSelection,
  fillAffairTabTitles,
} from './owner-workbench'
import { buildAgentConversationWorkspaceSnapshot, useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { useOwners } from './owner-store'
import { useOwnerProfiles } from './owner-profiles-store'
import type { OwnerProfile } from '@shared/owner/profile'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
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
  const owners = useOwners.getState()

  beforeEach(() => {
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn(),
      cclinkStudio: {
        ownerProfiles: { deskPath: async () => '/biology', deskRuntime: async () => 'local/codex' },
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
  })
  afterEach(() => {
    useAgentStore.setState(agentState, true)
    useTabStore.setState(tabState, true)
    useUIStore.setState(uiState, true)
    useWorkspaceStore.setState(workspaceState, true)
    useOwners.setState(owners, true)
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

  it('sends the next desk message without the retired native session after a successful role switch', async () => {
    const profile: OwnerProfile = {
      id: 'bot',
      name: '研究员',
      avatar: { glyph: '研', color: 'blue' },
      duty: '',
      level: 'ask',
      roleRef: null,
      status: 'active',
      workspaceHome: { kind: 'personal' },
      folder: '研究员',
      createdAt: 1,
      updatedAt: 1,
    }
    const roleRef = { roleId: 'fact-checker', version: 1 }
    window.cclinkStudio.ownerProfiles.update = vi.fn().mockResolvedValue({ ...profile, roleRef })
    const previous = useOwnerProfiles.getState()
    try {
      const id = ownerDeskConversation(profile.id)
      const agent = useAgentStore.getState()
      agent.createConversation({
        id,
        activate: false,
        runtime: createConversationRuntimeForWorkspace({ kind: 'local', path: '/biology' }),
      })
      agent.addUserMessage('可见历史', id)
      agent.setSessionId('retired-native', id, 'a'.repeat(64))
      useOwnerProfiles.setState({ items: [profile] })
      await previous.update(profile.id, { ...profile, roleRef })
      const desk = useAgentStore.getState().conversations[id]
      expect(desk.sessionId).toBeNull()
      expect(buildAgentSendPayload('继续', desk)).toMatchObject({
        sessionId: null,
        sessionCompatibilityFingerprint: null,
      })
      expect(desk.messages.map((m) => m.rawText)).toContain('可见历史')
    } finally {
      useOwnerProfiles.setState(previous, true)
    }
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

  it('returns to the selected ordinary conversation across desks and workspace saves', async () => {
    const workspace = { kind: 'local', path: '/biology' } as const
    useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
    const agent = useAgentStore.getState()
    const runtime = createConversationRuntimeForWorkspace(workspace)
    const first = agent.createConversation({ runtime })
    const second = agent.createConversation({ runtime })
    agent.switchConversation(first)
    agent.setInput('继续这里', first)
    await openOwnerDesk('one')
    await openOwnerDesk('two')
    const snapshot = buildAgentConversationWorkspaceSnapshot(
      useAgentStore.getState(),
      workspace.path,
    )
    expect(snapshot.activeConversationId).toBe(ownerDeskConversation('two'))
    expect(ensureProjectConversation(workspace)).toBe(first)
    expect(useAgentStore.getState()).toMatchObject({
      activeConversationId: first,
      input: '继续这里',
    })

    await openOwnerDesk('one')
    agent.closeConversation(first)
    expect(ensureProjectConversation(workspace)).toBe(second)
    expect(useAgentStore.getState().activeConversationId).toBe(second)
  })

  it('creates one ordinary chat when the project has only a Bot and ignores late desk opens', async () => {
    const workspace = { kind: 'local', path: '/biology' } as const
    useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
    await openOwnerDesk('one')
    expect(cancelPendingDeskSelection()).toBe(false)
    const opening = openOwnerDesk('two')
    expect(cancelPendingDeskSelection()).toBe(true)
    expect(cancelPendingDeskSelection()).toBe(false)
    const id = ensureProjectConversation(workspace)
    expect(await opening).toBeUndefined()
    expect(id).not.toMatch(/^owner-/)
    expect(useAgentStore.getState().activeConversationId).toBe(id)
    expect(ensureProjectConversation(workspace)).toBe(id)
    expect(useAgentStore.getState().conversations[id].runtime.workspaceRef).toEqual(workspace)
  })

  it('shares an in-flight cold desk binding between rapid requests for the same Bot', async () => {
    const ownerId = crypto.randomUUID()
    const desk = ownerDeskConversation(ownerId)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const lookup = vi.spyOn(window.cclinkStudio.ownerProfiles, 'deskRuntime')
    lookup.mockImplementationOnce(async () => {
      await gate
      return 'local/codex' as const
    })
    try {
      const first = openOwnerDesk(ownerId)
      await vi.waitFor(() => expect(lookup).toHaveBeenCalledOnce())
      const second = openOwnerDesk(ownerId)
      await Promise.resolve()
      release()
      expect(await Promise.all([first, second])).toEqual([undefined, desk])
      expect(lookup).toHaveBeenCalledOnce()
      expect(useAgentStore.getState().conversationOrder.filter((id) => id === desk)).toEqual([desk])
    } finally {
      release()
      lookup.mockRestore()
    }
  })

  it('keeps the original Bot draft in its workspace snapshot while switching affair drafts', async () => {
    const ownerId = crypto.randomUUID()
    const desk = ownerDeskConversation(ownerId)
    await openOwnerDesk(ownerId)
    const set = (text: string) => useAgentStore.getState().setInput(text, desk)
    const current = () => useAgentStore.getState().conversations[desk]
    set('普通草稿')
    const select = createDeskDrafts()
    await select(desk, '/biology', 'a')
    expect(current().input).toBe('')
    set('甲')
    await select(desk, '/biology', 'b')
    expect(current().input).toBe('')
    set('乙')
    const saved = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), '/biology')
      .conversations[desk]
    expect(saved.input).toBe('普通草稿')
    expect(saved.mountedResources).toEqual([])
    expect(saved.deskBaseDraft).toBeUndefined()
    await select(desk, '/biology', 'a')
    expect(current().input).toBe('甲')
    expect(current().mountedResources.map((r) => r.ref.affairId)).toEqual(['a'])
    await select(desk, '/biology')
    expect(current().input).toBe('普通草稿')
    expect(current().mountedResources).toEqual([])
    await select(desk, '/biology', 'b')
    expect(current().input).toBe('乙')
    expect(current().mountedResources.map((r) => r.ref.affairId)).toEqual(['b'])
    useAgentStore.getState().removeMountedResource('owner-affair:b', desk)
    await select(desk, '/biology', 'a')
    await select(desk, '/biology', 'b')
    expect(current().input).toBe('乙')
    expect(current().mountedResources).toEqual([])
  })
  it('targets the selected pending card without appending its follow-up to another affair', async () => {
    const before = useOwnerProfiles.getState()
    const ownerId = crypto.randomUUID()
    const home = { kind: 'local' as const, path: '/biology', projectId: null, label: 'biology' }
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: home.path } })
    useOwnerProfiles.setState({
      items: [{ id: ownerId, status: 'active', workspaceHome: home } as OwnerProfile],
    })
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()]
    useOwners.setState({
      items: [a, b].map(
        (id) =>
          ({
            id,
            ownerId,
            workspaceHome: home,
            goal: id,
            title: id,
            directory: { revision: 1 },
          }) as import('./affair').Affair,
      ),
    })
    const desk = ownerDeskConversation(ownerId)
    const chat = () => useAgentStore.getState().conversations[desk]
    try {
      await openOwnerDesk(ownerId)
      openOwnerAffair(a)
      useUIStore.getState().setAgentPanelMode('center', 'user')
      await discussAffair(a)
      expect(useUIStore.getState().agentPanelMode).toBe('right')
      const files = [{ id: 1, text: '甲的日志\r\n'.repeat(40) + '末行  ' }]
      useAgentStore.getState().setInput(withPastedText('甲的草稿', files), desk)
      await discussAffair(a, '补查甲')
      const draftA = withPastedText('甲的草稿\n补查甲', files)
      expect(chat().input).toBe(draftA)
      await discussAffair(b, '补查乙')
      expect(chat().input).toBe('补查乙')
      expect(chat().mountedResources.map((r) => r.ref.affairId)).toEqual([b])
      const { tabs, activeTabId } = useTabStore.getState()
      expect(tabs.find((t) => t.id === activeTabId)?.ownerAffair?.affairId).toBe(b)
      await discussAffair(a)
      expect(chat().input).toBe(draftA)
      expect(chat().mountedResources.map((r) => r.ref.affairId)).toEqual([a])
      const late = discussAffair(b, '过期追问')
      openOwnerHome('new')
      await late
      expect(chat().input).toBe(draftA)
    } finally {
      useOwnerProfiles.setState(before, true)
    }
  })

  it('drops late Bot resolution after selecting another tab and never follows a Bot to another project', async () => {
    const before = useOwnerProfiles.getState()
    const ownerId = crypto.randomUUID()
    const id = crypto.randomUUID()
    const home = { kind: 'local' as const, path: '/biology', projectId: null, label: 'biology' }
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: home.path } })
    useOwnerProfiles.setState({
      items: [{ id: ownerId, status: 'active', workspaceHome: home } as OwnerProfile],
    })
    useOwners.setState({
      items: [
        {
          id,
          ownerId,
          workspaceHome: home,
          title: '选型',
          goal: '选型',
        } as import('./affair').Affair,
      ],
    })
    const desk = ownerDeskConversation(ownerId)
    const path = vi.spyOn(window.cclinkStudio.ownerProfiles, 'deskPath')
    const opened = vi.mocked(openWorkspaceRef).mock.calls.length
    try {
      openOwnerAffair(id)
      const pending = followAffairDesk(id, ownerId)
      openOwnerHome('new')
      await pending
      expect(path).toHaveBeenCalledTimes(1)
      expect(useAgentStore.getState().conversations[desk]).toBeUndefined()
      openOwnerAffair(id)
      path.mockResolvedValueOnce('/another')
      await followAffairDesk(id, ownerId)
      expect(openWorkspaceRef).toHaveBeenCalledTimes(opened)
      expect(useAgentStore.getState().conversations[desk]).toBeUndefined()
      useWorkspaceStore.setState({ activeWorkspaceRef: remote })
      await followAffairDesk(id, ownerId)
      expect(path).toHaveBeenCalledTimes(2)
    } finally {
      path.mockRestore()
      useOwnerProfiles.setState(before, true)
    }
  })

  it('mounts the affair id on its desk without sending, copying its summary or replacing the draft', async () => {
    const id = crypto.randomUUID()
    const ownerId = crypto.randomUUID()
    useOwners.setState({
      items: [
        {
          id,
          ownerId,
          title: '芯片',
          goal: '芯片调研',
          sources: [],
          updated: 1,
          confirmed: false,
          attempt: null,
          run: null,
          issue: '',
          result: null,
          method: null,
        },
      ],
    })
    await openOwnerDesk(ownerId)
    const deskId = ownerDeskConversation(ownerId)
    useAgentStore.getState().setInput('未发送草稿', deskId)
    const before = useAgentStore.getState().conversations[deskId]
    await discussAffair(id)
    await discussAffair(id)
    const after = useAgentStore.getState().conversations[deskId]
    expect(useAgentStore.getState().activeConversationId).toBe(deskId)
    expect(after.messages).toEqual(before.messages)
    expect(after.input).toBe(before.input)
    expect(after.mountedResources).toEqual([
      {
        id: 'owner-affair:' + id,
        kind: 'owner-affair',
        label: '交办引用',
        ref: { type: 'owner-affair', affairId: id },
      },
    ])
  })

  it('consumes a global-only selection once, when the affair belongs to the opening project', async () => {
    const id = crypto.randomUUID()
    const legacy = 'owner-' + id + '-chat'
    let selection: string | null = legacy
    const api = window.cclinkStudio
    Object.assign(api, {
      ownerDirectories: {
        // The main process derives the home from where the affair folder is now (ADR 0053).
        get: async () => ({ id, workspaceHome: { kind: 'local', path: '/biology' } }),
      },
    })
    vi.spyOn(api.workspaceState, 'get').mockImplementation(async () => ({
      version: 1,
      workspaceId: 'global',
      ownerKey: null,
      workspaceKey: null,
      workspacePath: null,
      updatedAt: 1,
      sections: { agentConversations: { activeConversationId: selection } },
    }))
    const clear = vi
      .spyOn(api.workspaceState, 'setSection')
      .mockImplementation(async (_path, _section, _value, _key, options) => {
        if (options?.clearActiveConversationId === selection) selection = null
        return { success: true }
      })
    const tab = () => useTabStore.getState().tabs.find((t) => t.ownerAffair?.affairId === id)
    await restoreStartupAffairSelection('ordinary', { kind: 'local', path: '/robot' })
    expect(tab()).toBeUndefined()
    expect(selection).toBe(legacy)
    await restoreStartupAffairSelection('ordinary', { kind: 'local', path: '/biology' })
    expect(tab()?.title).toBe('交办')
    expect(selection).toBeNull()
    useTabStore.setState(tabState, true)
    await restoreStartupAffairSelection('ordinary', { kind: 'local', path: '/biology' })
    expect(tab()).toBeUndefined()
    expect(clear.mock.calls.filter((call) => call[4]?.clearActiveConversationId)).toHaveLength(1)
  })

  it('backfills only matching placeholder titles when the affair directory arrives', () => {
    const [first, other] = [crypto.randomUUID(), crypto.randomUUID()]
    openOwnerAffair(first)
    openOwnerAffair(other)
    const active = useTabStore.getState().activeTabId!
    useTabStore.getState().updateTabTitle(active, '保留已有标题')
    fillAffairTabTitles([
      { id: first, title: '芯片调研', goal: '新目标' },
      { id: other, title: '另一件事', goal: '旧目标' },
    ])
    expect(useTabStore.getState().tabs.find((t) => t.ownerAffair?.affairId === first)?.title).toBe(
      '芯片调研',
    )
    expect(useTabStore.getState().tabs.find((t) => t.id === active)?.title).toBe('保留已有标题')
    expect(useTabStore.getState().activeTabId).toBe(active)
  })

  it('moves a restored affair selection to its Tab and returns to a project conversation', () => {
    const affair = '2c1e7f4a-1111-4222-8333-444455556666'
    const id = 'owner-' + affair + '-b'
    useAgentStore.getState().createConversation({ id, activate: true })
    restoreAffairSelection(id, useWorkspaceStore.getState().activeWorkspaceRef)
    expect(useAgentStore.getState().activeConversationId).not.toBe(id)
    expect(
      useTabStore.getState().tabs.find((t) => t.id === useTabStore.getState().activeTabId)
        ?.ownerAffair,
    ).toEqual({ affairId: affair })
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
    useTabStore.getState().openTab({ type: 'preview', title: 'Preview', icon: 'P' })
  })
  afterEach(() => {
    useTabStore.setState(tabState, true)
    useUIStore.setState(uiState, true)
    useAgentStore.setState(agentState, true)
    vi.unstubAllGlobals()
  })

  const ownerTabs = () => useTabStore.getState().tabs.filter((t) => t.type === 'owner')

  it('opens global defaults outside the workbench and preserves the draft', () => {
    openOwnerHome('new')
    const draftId = useTabStore.getState().activeTabId
    openOwnerHome('settings')
    expect(useAppPageStore.getState()).toMatchObject({
      page: 'settings',
      settingsSection: 'owner-defaults',
    })
    openOwnerHome('list')
    expect(ownerTabs().map((t) => t.ownerAffair?.home)).toEqual(['new', 'list'])
    openOwnerHome('new')
    expect(useTabStore.getState().activeTabId).toBe(draftId)
    expect(ownerTabs()).toHaveLength(2)
  })

  it('reuses one homepage per Bot across board, management and settings', () => {
    openOwnerBoard('one')
    const boardId = useTabStore.getState().activeTabId
    openOwnerSettings('one', 'permissions')
    expect(useTabStore.getState().activeTabId).toBe(boardId)
    expect(ownerTabs()[0].ownerAffair?.settingsGroup).toBe('permissions')
    const id = useTabStore.getState().activeTabId
    openOwnerSettings('two')
    openOwnerSettings('one')
    expect(useTabStore.getState().activeTabId).toBe(id)
    expect(ownerTabs()).toHaveLength(2)
    openOwnerBoard('one', 'manage')
    expect(useTabStore.getState().activeTabId).toBe(boardId)
    expect(ownerTabs()[0].ownerAffair?.view).toBe('manage')
  })

  it('merges legacy board and settings on restore, keeping the active tab and distinct affairs', () => {
    openOwnerBoard('one')
    const board = ownerTabs()[0]
    const settings = {
      ...board,
      id: 'old',
      icon: '⚙',
      title: '小研 · 设置',
      ownerAffair: { ownerId: 'one', view: 'settings' },
    }
    const affair = { ...board, id: 'affair', ownerAffair: { affairId: 'one' } }
    for (const activeTabId of [board.id, settings.id]) {
      useTabStore
        .getState()
        .hydrateFromWorkspaceState({ tabs: [board, settings, affair], activeTabId })
      expect(ownerTabs().map((t) => t.id)).toEqual([activeTabId, affair.id])
      expect(ownerTabs()[0].icon).toBe('◉')
      expect(useTabStore.getState().activeTabId).toBe(activeTabId)
    }
  })

  it('restores old owner settings into Studio and keeps a live fallback Tab', () => {
    openOwnerHome('new')
    const form = ownerTabs()[0]
    const legacy = { ...form, id: 'legacy', title: 'Bot 设置', ownerAffair: { home: 'settings' } }
    useTabStore
      .getState()
      .hydrateFromWorkspaceState({ tabs: [legacy, form], activeTabId: 'legacy' })
    expect(useAppPageStore.getState()).toMatchObject({
      page: 'settings',
      settingsSection: 'owner-defaults',
    })
    expect(ownerTabs()).toEqual([expect.objectContaining({ id: form.id })])
    expect(useTabStore.getState().activeTabId).toBe(form.id)
    useAppPageStore.getState().showWorkbench()
  })

  it('turns the form Tab into the affair Tab at the same place without opening the Agent panel', () => {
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
    expect(useUIStore.getState().agentPanelMode).toBe('hidden')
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
