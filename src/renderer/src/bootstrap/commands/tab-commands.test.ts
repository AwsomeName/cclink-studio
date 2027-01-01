import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useCommandStore } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { createTabCommands } from './tab-commands'

describe('createTabCommands', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      cclinkStudio: {
        webResources: {
          beginDraft: vi.fn().mockResolvedValue({
            success: true,
            data: { draftId: 'draft-1', browserProfileId: 'profile-draft-1' },
          }),
        },
        workspaceState: {},
      },
    })
    const localRef = localWorkspaceRef('/workspace/project')
    useWorkspaceStore.setState({
      activeWorkspaceRef: localRef,
      generation: 1,
      settingsSnapshot: null,
    })
    useTabStore.setState({
      tabs: [],
      activeTabId: null,
      addressFocusRequestTabId: null,
    })
    useCommandStore.setState({ commands: [] })
    useCommandStore.getState().registerCommands(createTabCommands())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('workbench.newTab opens a new browser tab to the right and requests address focus when active tab is browser', async () => {
    const localRef = localWorkspaceRef('/workspace/project')
    useTabStore.setState({
      tabs: [
        {
          id: 'web-1',
          type: 'browser',
          title: '博客园',
          icon: '🌐',
          workspaceRef: localRef,
          browserProfile: 'profile-0',
          webResourceDraftRef: { draftId: 'draft-0' },
        },
        {
          id: 'doc-1',
          type: 'editor',
          title: '笔记.md',
          icon: '📄',
          workspaceRef: localRef,
        },
      ],
      activeTabId: 'web-1',
      addressFocusRequestTabId: null,
    })

    const result = await useCommandStore
      .getState()
      .executeCommand('workbench.newTab', { source: 'shortcut' })
    expect(result.ok).toBe(true)

    const state = useTabStore.getState()
    expect(state.tabs.map((tab) => tab.type)).toEqual(['browser', 'browser', 'editor'])
    expect(state.activeTabId).toBe(state.tabs[1].id)
    expect(state.addressFocusRequestTabId).toBe(state.tabs[1].id)
  })

  it('workbench.newTab opens a Markdown draft when active tab is not a browser tab', async () => {
    const localRef = localWorkspaceRef('/workspace/project')
    useTabStore.setState({
      tabs: [
        {
          id: 'doc-1',
          type: 'editor',
          title: '笔记.md',
          icon: '📄',
          workspaceRef: localRef,
        },
      ],
      activeTabId: 'doc-1',
      addressFocusRequestTabId: null,
    })

    const result = await useCommandStore
      .getState()
      .executeCommand('workbench.newTab', { source: 'shortcut' })
    expect(result.ok).toBe(true)

    const state = useTabStore.getState()
    expect(state.tabs).toHaveLength(2)
    expect(state.tabs[1]).toMatchObject({ type: 'editor', title: '未命名.md' })
    expect(state.activeTabId).toBe(state.tabs[1].id)
    expect(state.addressFocusRequestTabId).toBeNull()
  })

  it('editor.newMarkdown always opens a Markdown draft even when active tab is browser', async () => {
    const localRef = localWorkspaceRef('/workspace/project')
    useTabStore.setState({
      tabs: [
        {
          id: 'web-1',
          type: 'browser',
          title: '博客园',
          icon: '🌐',
          workspaceRef: localRef,
          browserProfile: 'profile-0',
          webResourceDraftRef: { draftId: 'draft-0' },
        },
      ],
      activeTabId: 'web-1',
      addressFocusRequestTabId: null,
    })

    const result = await useCommandStore
      .getState()
      .executeCommand('editor.newMarkdown', { source: 'toolbar' })
    expect(result.ok).toBe(true)

    const state = useTabStore.getState()
    expect(state.tabs.map((tab) => tab.type)).toEqual(['browser', 'editor'])
    expect(state.tabs[1].title).toBe('未命名.md')
    expect(state.activeTabId).toBe(state.tabs[1].id)
    expect(state.addressFocusRequestTabId).toBeNull()
  })

  it('browser.newTab opens a browser tab and requests address focus', async () => {
    const result = await useCommandStore
      .getState()
      .executeCommand('browser.newTab', { source: 'toolbar' })
    expect(result.ok).toBe(true)

    const state = useTabStore.getState()
    expect(state.tabs).toHaveLength(1)
    expect(state.tabs[0].type).toBe('browser')
    expect(state.addressFocusRequestTabId).toBe(state.tabs[0].id)
  })

  it('enables terminal.newTab under CodexHost by capability and explains refusals', () => {
    const setShell = (shell: { pty: boolean; unavailableReason?: string }) =>
      useWorkspaceStore.setState({
        remoteStatus: {
          state: 'online',
          compatibility: 'compatible',
          capabilities: {
            file: {
              tree: true,
              read: true,
              write: false,
              create: false,
              rename: false,
              delete: false,
            },
            shell,
            agent: { session: true, stream: true },
          },
        },
      })
    const enabled = () =>
      useCommandStore
        .getState()
        .commands.find((candidate) => candidate.id === 'terminal.newTab')
        ?.enabled?.({ source: 'toolbar' })
    useWorkspaceStore.setState({
      activeWorkspaceRef: remoteWorkspaceRef(
        { endpointId: 'host-1', workspaceId: 'ws-1', path: '/remote/repo' },
        'codexhost',
      ),
      remoteStatus: undefined,
    })
    try {
      expect(enabled()).toEqual({ enabled: false, reason: '正在检查设备能力' })
      setShell({ pty: true })
      expect(enabled()).toBe(true)
      setShell({ pty: false, unavailableReason: '当前中转线路不支持终端' })
      expect(enabled()).toEqual({ enabled: false, reason: '当前中转线路不支持终端' })
      setShell({ pty: false })
      expect(enabled()).toEqual({ enabled: false, reason: '当前连接未提供远程终端（PTY）' })
    } finally {
      useWorkspaceStore.setState({ remoteStatus: undefined })
    }
  })
})

it('desktop.newTab reuses the desktop while desktop.connectOther always opens an unbound form', async () => {
  const local = localWorkspaceRef('/workspace/project')
  useWorkspaceStore.setState({ activeWorkspaceRef: local })
  useTabStore.setState({ tabs: [], activeTabId: null, tabScope: undefined })
  const commands = createTabCommands()
  const invoke = (id: string) => commands.find((command) => command.id === id)!.action()
  await invoke('desktop.newTab')
  const id = useTabStore.getState().activeTabId
  await invoke('desktop.connectOther')
  expect(useTabStore.getState().getActiveTab()?.desktopMode).toBe('vnc')
  expect(useTabStore.getState().getActiveTab()?.desktopTarget).toBeUndefined()
  await invoke('desktop.newTab')
  expect(useTabStore.getState().activeTabId).toBe(id)
  expect(useTabStore.getState().tabs).toHaveLength(2)
})
