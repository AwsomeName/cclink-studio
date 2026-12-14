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

  it('disables terminal.newTab with explanation under CodexHost remote workspace', () => {
    useWorkspaceStore.setState({
      activeWorkspaceRef: remoteWorkspaceRef(
        {
          endpointId: 'host-1',
          workspaceId: 'ws-1',
          path: '/remote/repo',
        },
        'codexhost',
      ),
    })
    const command = useCommandStore
      .getState()
      .commands.find((candidate) => candidate.id === 'terminal.newTab')
    expect(command?.enabled?.({ source: 'toolbar' })).toEqual({
      enabled: false,
      reason: 'CodexHost 不提供终端，请在会话里让 AI 执行命令',
    })
  })
})
