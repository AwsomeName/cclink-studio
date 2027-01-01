import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'
import type { WorkspaceStateSnapshot } from '@shared/ipc/workspace-state'
import { localWorkspaceRef, remoteWorkspaceRef } from '../../../shared/workspace-ref'
import { createConversationRuntimeForWorkspace } from '../features/agent-conversations/view-model'
import { useWorkbenchWindowStore } from '../stores/workbench-window-store'
import { useAgentStore, persistConversationWorkspaceByKey } from '../stores/agent-store'
import { useBrowserStore } from '../stores/browser-store'
import { useBrowserTaskStore } from '../stores/browser-task-store'
import { useEditorStore } from '../stores/editor-store'
import { useTabStore } from '../stores/tab-store'
import { useWorkspaceStore } from '../stores/workspace-store'
import {
  flushPendingWorkspaceStateWrites,
  getWorkspaceStateKey,
  setWorkspaceStateOwnerKey,
  setWorkspaceStatePath,
} from './workspace-state'
import {
  applyWorkspaceRuntimeTransition,
  beginWorkspaceRuntimeTransition,
  cancelWorkspaceRuntimeTransition,
  collectWorkspaceRuntimeResourceOwnership,
  prepareWorkspaceRuntimeTransition,
} from './workspace-transition'
import { registerMarkdownViewStateFlusher } from '../features/markdown/markdown-view-state-lifecycle'

import { useCustomNavigation } from '../features/personal-app/custom-navigation'
import { briefDrafts, setBriefDraft } from '../features/workspace-open/workspace-brief-draft'

function snapshot(
  workspaceKey: string | null,
  sections: Record<string, unknown>,
): WorkspaceStateSnapshot {
  return {
    version: 1,
    workspaceId: workspaceKey ?? 'global',
    ownerKey: 'local:owner-1',
    workspaceKey,
    workspacePath: workspaceKey,
    sections,
    updatedAt: Date.now(),
  }
}

beforeEach(() => {
  vi.stubGlobal('window', {
    cclinkStudio: {
      workspaceState: {
        setActiveLocalWorkspace: vi.fn(async (workspacePath: string | null) => ({
          success: true,
          activeWorkspace: { workspacePath, generation: 1 },
        })),
        get: vi.fn().mockResolvedValue(
          snapshot('/workspace/b', {
            tabs: {
              tabs: [
                {
                  id: 'browser-b',
                  type: 'browser',
                  title: 'B',
                  icon: '🌐',
                  browserProfile: 'v2ex',
                  webResourceRef: { accountId: 'account-v2ex' },
                  workspaceRef: localWorkspaceRef('/workspace/b'),
                },
              ],
              activeTabId: 'browser-b',
            },
            browserTabs: { tabs: {} },
            editorDrafts: { files: {} },
            agentConversations: {
              conversations: {},
              conversationOrder: [],
              activeConversationId: null,
            },
          }),
        ),
        setSection: vi.fn().mockResolvedValue({ success: true }),
      },
      browser: {
        reconcileViews: vi.fn().mockResolvedValue(undefined),
      },
      terminal: {
        listSessions: vi.fn().mockResolvedValue([]),
      },
    },
  })
  vi.stubGlobal('localStorage', {
    getItem: vi.fn().mockReturnValue(null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
  })
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useBrowserStore.setState(useBrowserStore.getInitialState(), true)
  useBrowserTaskStore.setState(useBrowserTaskStore.getInitialState(), true)
  useEditorStore.setState(useEditorStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useTabStore.setState(
    {
      ...useTabStore.getInitialState(),
      tabs: [
        {
          id: 'browser-a',
          type: 'browser',
          title: 'A',
          icon: '🌐',
          browserProfile: 'account-a-profile',
          webResourceRef: { accountId: 'account-a' },
          workspaceRef: localWorkspaceRef('/workspace/a'),
        },
      ],
      activeTabId: 'browser-a',
    },
    true,
  )
  useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef('/workspace/a'))
  setWorkspaceStateOwnerKey('local:owner-1')
})

afterEach(() => {
  briefDrafts.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setWorkspaceStatePath(null)
  setWorkspaceStateOwnerKey(null)
})

describe('workspace-transition', () => {
  it('rejects a stale owner and a foreign detached Tab before main can activate', async () => {
    const b = localWorkspaceRef('/workspace/b')
    const transition = await prepareWorkspaceRuntimeTransition(b)
    setWorkspaceStateOwnerKey('other')
    await expect(applyWorkspaceRuntimeTransition(transition)).rejects.toThrow('所有者')
    setWorkspaceStateOwnerKey('local:owner-1')
    const next = await prepareWorkspaceRuntimeTransition(b)
    next.snapshot!.sections.tabs = { tabs: [{ id: 'browser-a', type: 'browser', workspaceRef: b }] }
    useWorkbenchWindowStore.setState({
      placements: {
        'browser-a': {
          tabId: 'browser-a',
          generation: 1,
          workspaceKey: '/workspace/a',
          state: 'attached',
          windowId: 'aux',
          active: true,
        },
      },
    })
    try {
      await expect(applyWorkspaceRuntimeTransition(next)).rejects.toThrow('窗口')
      expect(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).not.toHaveBeenCalled()
    } finally {
      useWorkbenchWindowStore.setState({ placements: {} })
    }
  })

  it('refuses to overwrite a live conversation before activating a conflicting snapshot', async () => {
    const a = localWorkspaceRef('/workspace/a'),
      b = localWorkspaceRef('/workspace/b')
    const id = useAgentStore
      .getState()
      .createConversation({ id: 'collision', runtime: createConversationRuntimeForWorkspace(a) })
    const transition = await prepareWorkspaceRuntimeTransition(b)
    const sections = transition.snapshot!.sections
    sections.agentConversations = {
      conversations: { [id]: { id, runtime: createConversationRuntimeForWorkspace(b) } },
      conversationOrder: [id],
      activeConversationId: id,
    }
    await expect(applyWorkspaceRuntimeTransition(transition)).rejects.toThrow('冲突')
    expect(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).not.toHaveBeenCalled()
    expect(useAgentStore.getState().conversations[id]?.runtime.workspaceRef).toEqual(a)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(a)
  })

  it('reserves incoming conversation ids until the commit settles', async () => {
    const ref = localWorkspaceRef('/workspace/b')
    const transition = await prepareWorkspaceRuntimeTransition(ref)
    const id = 'pending'
    transition.snapshot!.sections.agentConversations = {
      conversations: { [id]: { id, runtime: createConversationRuntimeForWorkspace(ref) } },
      conversationOrder: [id],
      activeConversationId: id,
    }
    const activate = vi.mocked(window.cclinkStudio.workspaceState.setActiveLocalWorkspace)
    const during = vi.fn()
    activate.mockImplementationOnce(async () => {
      try {
        useAgentStore.getState().createConversation({ id })
      } catch (error) {
        during(error)
      }
      return { success: false, error: 'cancelled' }
    })
    await expect(applyWorkspaceRuntimeTransition(transition)).resolves.toBe(false)
    expect(during).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('正在恢复') }),
    )
    expect(useAgentStore.getState().createConversation({ id })).toBe(id)
  })

  it('can switch away during a stalled layout save without writing unchanged drafts', async () => {
    let release!: () => void
    const stalled = new Promise<void>((resolve) => {
      release = resolve
    })
    const write = vi.mocked(window.cclinkStudio.workspaceState.setSection)
    write.mockImplementation(async (key, section) => {
      if (key === '/workspace/a' && section === 'layout') await stalled
      return { success: true }
    })
    write.mockClear()
    try {
      const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))
      expect(await applyWorkspaceRuntimeTransition(transition)).toBe(true)
      expect(
        write.mock.calls.some(([key, section]) => key === '/workspace/a' && section === 'layout'),
      ).toBe(true)
      expect(write.mock.calls.some(([, section]) => section === 'editorDrafts')).toBe(false)
    } finally {
      release()
    }
  })

  it('shares the pending draft save, includes late edits and does not write it a third time', async () => {
    const write = vi.mocked(window.cclinkStudio.workspaceState.setSection)
    let release!: () => void
    const stalled = new Promise<void>((resolve) => {
      release = resolve
    })
    write.mockImplementation(async (_key, section) => {
      if (section === 'editorDrafts') await stalled
      return { success: true }
    })
    write.mockClear()
    const editor = useEditorStore.getState()
    editor.initVirtualFile('virtual:note', 'first')
    const preparing = prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))
    try {
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(window.cclinkStudio.workspaceState.get).not.toHaveBeenCalled()
      editor.updateContent('virtual:note', 'final')
    } finally {
      release()
    }
    expect(await applyWorkspaceRuntimeTransition(await preparing)).toBe(true)
    const drafts = write.mock.calls.filter(([, section]) => section === 'editorDrafts')
    expect(drafts).toHaveLength(2)
    expect(drafts.at(-1)?.[2]).toMatchObject({
      files: { 'virtual:note': { currentContent: 'final' } },
    })
  })

  it('keeps edits when reopening the current workspace while it is being activated', async () => {
    vi.mocked(window.cclinkStudio.workspaceState.get).mockResolvedValueOnce(
      snapshot('/workspace/a', {}),
    )
    const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/a'))
    useEditorStore.getState().initVirtualFile('virtual:note', 'late')
    await applyWorkspaceRuntimeTransition(transition)
    expect(useEditorStore.getState().files['virtual:note'].currentContent).toBe('late')
  })

  it('retains the current workspace and dirty content when draft persistence fails', async () => {
    const setSection = vi.mocked(window.cclinkStudio.workspaceState.setSection)
    setSection.mockResolvedValue({ success: false, error: '磁盘已满' })
    useEditorStore.setState({
      files: {
        '/workspace/a/note.md': {
          currentContent: '# Keep me',
          savedContent: '# Old',
          dirty: true,
          loading: false,
        },
      },
    })
    await expect(
      prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b')),
    ).rejects.toThrow('草稿未能保存')
    expect(useEditorStore.getState().files['/workspace/a/note.md'].currentContent).toBe('# Keep me')
    expect(getWorkspaceStateKey()).toBe('/workspace/a')
    expect(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).not.toHaveBeenCalled()
    setSection.mockResolvedValue({ success: true })
    const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))
    await applyWorkspaceRuntimeTransition(transition)
    expect(getWorkspaceStateKey()).toBe('/workspace/b')
  })

  it('keeps a brief edited after preparation when the user cancels the switch', async () => {
    const root = '/workspace/a'
    const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))
    setBriefDraft(root, {
      value: { version: 1, summary: 'late edit', facts: [] },
      expectedGitMode: 'non-git',
      revision: null,
      tracked: false,
      dirty: true,
    })
    window.confirm = vi.fn(() => false)
    await expect(applyWorkspaceRuntimeTransition(transition)).rejects.toThrow('已取消切换')
    expect(getWorkspaceStateKey()).toBe(root)
    expect(briefDrafts.get(root)?.value.summary).toBe('late edit')
    expect(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).not.toHaveBeenCalled()
    expect(window.cclinkStudio.browser.reconcileViews).not.toHaveBeenCalled()
  })

  it('checks edits made after preparation and restores activation when the final draft write fails', async () => {
    const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))
    const setSection = vi.mocked(window.cclinkStudio.workspaceState.setSection)
    setSection.mockResolvedValue({ success: false, error: '写入失败' })
    useEditorStore.setState({
      files: {
        '/workspace/a/note.md': {
          currentContent: '# Late edit',
          savedContent: '# Old',
          dirty: true,
          loading: false,
        },
      },
    })
    await expect(applyWorkspaceRuntimeTransition(transition)).rejects.toThrow('草稿未能保存')
    expect(getWorkspaceStateKey()).toBe('/workspace/a')
    expect(useEditorStore.getState().files['/workspace/a/note.md'].currentContent).toBe(
      '# Late edit',
    )
    expect(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).not.toHaveBeenCalled()
    expect(window.cclinkStudio.browser.reconcileViews).not.toHaveBeenCalled()
    setSection.mockResolvedValue({ success: true })
  })
  it('persists the current workspace before loading and applying the next runtime snapshot', async () => {
    const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))
    const getSnapshot = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>

    expect(getSnapshot).toHaveBeenCalledWith('/workspace/b', 'local:owner-1')
    expect(setSection.mock.calls.some((call) => call[0] === '/workspace/a')).toBe(true)

    setSection.mockClear()
    await applyWorkspaceRuntimeTransition(transition)
    const request = vi
      .mocked(window.cclinkStudio.workspaceState.setActiveLocalWorkspace)
      .mock.calls.at(-1)?.[2]
    expect(Object.keys(request!.expected).sort()).toEqual(['generation', 'ref'])

    expect(getWorkspaceStateKey()).toBe('/workspace/b')
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(
      localWorkspaceRef('/workspace/b'),
    )
    expect(useTabStore.getState().activeTabId).toBe('browser-b')
    expect(window.cclinkStudio.browser.reconcileViews).toHaveBeenCalledWith({
      workspaceKey: '/workspace/b',
      generation: 1,
      views: [{ tabId: 'browser-b', profileId: 'v2ex', accountId: 'account-v2ex' }],
      activeTabId: null,
    })
    expect(
      setSection.mock.calls.every(
        (call) =>
          call[0] === '/workspace/b' || (call[0] === '/workspace/a' && call[1] === 'editorDrafts'),
      ),
    ).toBe(true)
  })

  it('切换项目前强制采样尚在防抖期的 Markdown 滚动位置', async () => {
    const unregister = registerMarkdownViewStateFlusher(() => {
      useEditorStore.getState().updateMarkdownViewState('/workspace/a/README.md', 880)
    })

    try {
      await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))
    } finally {
      unregister()
    }

    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    const editorDrafts = setSection.mock.calls.find(
      (call) => call[0] === '/workspace/a' && call[1] === 'editorDrafts',
    )?.[2]
    expect(editorDrafts.markdownViewStates).toEqual({
      '/workspace/a/README.md': expect.objectContaining({ scrollTop: 880 }),
    })
  })

  it('drops a completed transition when a newer project switch has already started', async () => {
    const staleGeneration = beginWorkspaceRuntimeTransition()
    const currentGeneration = beginWorkspaceRuntimeTransition()

    const staleApplied = await applyWorkspaceRuntimeTransition({
      ref: localWorkspaceRef('/workspace/b'),
      key: '/workspace/b',
      snapshot: snapshot('/workspace/b', {}),
      generation: staleGeneration,
      outgoingOwnership: collectWorkspaceRuntimeResourceOwnership('/workspace/a'),
    })
    const currentApplied = await applyWorkspaceRuntimeTransition({
      ref: localWorkspaceRef('/workspace/c'),
      key: '/workspace/c',
      snapshot: snapshot('/workspace/c', {}),
      generation: currentGeneration,
      outgoingOwnership: collectWorkspaceRuntimeResourceOwnership('/workspace/a'),
    })

    expect(staleApplied).toBe(false)
    expect(currentApplied).toBe(true)
    expect(getWorkspaceStateKey()).toBe('/workspace/c')
  })

  it('invalidates an in-flight project switch when the user cancels it', async () => {
    const generation = beginWorkspaceRuntimeTransition()

    expect(cancelWorkspaceRuntimeTransition(generation)).toBe(true)
    expect(cancelWorkspaceRuntimeTransition(generation)).toBe(false)
    await expect(
      applyWorkspaceRuntimeTransition({
        ref: localWorkspaceRef('/workspace/b'),
        key: '/workspace/b',
        snapshot: snapshot('/workspace/b', {}),
        generation,
        outgoingOwnership: collectWorkspaceRuntimeResourceOwnership('/workspace/a'),
      }),
    ).resolves.toBe(false)
    expect(getWorkspaceStateKey()).toBe('/workspace/a')
  })

  it('does not partially commit identity or tabs when a transition becomes stale during prepare', async () => {
    let resolveSessions!: (sessions: TerminalSessionSnapshot[]) => void
    const listSessions = window.cclinkStudio.terminal.listSessions as ReturnType<typeof vi.fn>
    listSessions.mockReturnValueOnce(
      new Promise<TerminalSessionSnapshot[]>((resolve) => {
        resolveSessions = resolve
      }),
    )
    const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))

    const applying = applyWorkspaceRuntimeTransition(transition)
    await Promise.resolve()
    expect(getWorkspaceStateKey()).toBe('/workspace/a')
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(
      localWorkspaceRef('/workspace/a'),
    )
    expect(useTabStore.getState().activeTabId).toBe('browser-a')

    beginWorkspaceRuntimeTransition()
    resolveSessions([])

    await expect(applying).resolves.toBe(false)
    expect(getWorkspaceStateKey()).toBe('/workspace/a')
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(
      localWorkspaceRef('/workspace/a'),
    )
    expect(useTabStore.getState().activeTabId).toBe('browser-a')
  })

  it('aborts a project switch when the target snapshot cannot be read', async () => {
    const getSnapshot = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getSnapshot.mockRejectedValueOnce(new Error('state unavailable'))

    await expect(
      prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b')),
    ).rejects.toThrow('state unavailable')
    expect(getWorkspaceStateKey()).toBe('/workspace/a')
  })

  it('continues preparing a project switch when an outgoing state section cannot be saved', async () => {
    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    setSection.mockImplementation(async (_workspaceKey: string, section: string) =>
      section === 'agentConversations'
        ? { success: false, error: '保存 agentConversations 失败：超过大小限制' }
        : { success: true },
    )
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(
      prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b')),
    ).resolves.toMatchObject({ key: '/workspace/b' })
    expect(window.cclinkStudio.workspaceState.get).toHaveBeenCalledWith(
      '/workspace/b',
      'local:owner-1',
    )
  })

  it('uses the shared transition for remote refs and keeps their projection isolated', async () => {
    const remoteRef = remoteWorkspaceRef({
      endpointId: 'agent-1',
      workspaceId: 'workspace-1',
      path: '/srv/project',
    })
    ;(window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      snapshot('cclink://agent-1/workspace-1', {
        tabs: { tabs: [], activeTabId: null },
        browserTabs: { tabs: {} },
        editorDrafts: { files: {} },
        agentConversations: {
          conversations: {},
          conversationOrder: [],
          activeConversationId: null,
        },
      }),
    )
    const remoteTransition = await prepareWorkspaceRuntimeTransition(remoteRef)
    await applyWorkspaceRuntimeTransition(remoteTransition)

    expect(useTabStore.getState().tabs).toMatchObject([
      { type: 'workspace-home', pinned: true, workspaceRef: remoteRef },
    ])
    expect(
      Object.values(useAgentStore.getState().conversations).some(
        (conversation) => conversation.runtime.workspaceRef?.kind === 'remote',
      ),
    ).toBe(false)

    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    setSection.mockClear()
    await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))

    expect(getWorkspaceStateKey()).toBe('cclink://agent-1/workspace-1')
    expect(setSection.mock.calls.some((call) => call[0] === 'cclink://agent-1/workspace-1')).toBe(
      true,
    )
    expect(window.cclinkStudio.workspaceState.get).toHaveBeenLastCalledWith(
      '/workspace/b',
      'local:owner-1',
    )
  })

  it('unbinds visible resources without terminating background agent or terminal runtimes', async () => {
    const workspaceA = localWorkspaceRef('/workspace/a')
    const workspaceB = localWorkspaceRef('/workspace/b')
    const agentA = useAgentStore.getState().createConversation({
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: workspaceA,
      },
    })
    const runA = useAgentStore.getState().beginRun(agentA)
    useBrowserTaskStore.getState().upsertTask({
      id: 'browser-task-a',
      tabId: 'browser-a',
      goal: 'continue in workspace A',
      status: 'running',
      startedAt: 1,
      downloadIds: [],
    })
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-a',
          type: 'browser',
          title: 'Browser A',
          icon: 'browser',
          workspaceRef: workspaceA,
        },
        {
          id: 'terminal-a',
          type: 'terminal',
          title: 'Terminal A',
          icon: 'terminal',
          workspaceRef: workspaceA,
          terminal: {
            runtime: {
              location: 'local',
              transport: 'local',
              backend: 'local-shell',
              workspaceRef: workspaceA,
            },
            permissionPolicy: { mode: 'ask-risky-command', requireConfirmationFor: [] },
            status: 'running',
            closePolicy: 'keep-running',
            sessionId: 'terminal-session-a',
          },
        },
      ],
      activeTabId: 'browser-a',
    })

    const conversationA = useAgentStore.getState().conversations[agentA]!
    const conversationB = {
      ...conversationA,
      id: 'agent-b',
      title: 'Agent B',
      runtime: { ...conversationA.runtime, workspaceRef: workspaceB },
      loading: false,
      runStatus: 'idle' as const,
      activeRunId: null,
      lastRunEventAt: null,
    }
    const targetSnapshot = snapshot('/workspace/b', {
      tabs: {
        tabs: [
          {
            id: 'browser-b',
            type: 'browser',
            title: 'Browser B',
            icon: 'browser',
            browserProfile: 'account-b-profile',
            webResourceRef: { accountId: 'account-b' },
            workspaceRef: workspaceB,
          },
          {
            id: 'terminal-b',
            type: 'terminal',
            title: 'Terminal B',
            icon: 'terminal',
            workspaceRef: workspaceB,
            terminal: {
              runtime: {
                location: 'local',
                transport: 'local',
                backend: 'local-shell',
                workspaceRef: workspaceB,
              },
              permissionPolicy: { mode: 'ask-risky-command', requireConfirmationFor: [] },
              status: 'running',
              closePolicy: 'keep-running',
              sessionId: 'terminal-session-b',
            },
          },
        ],
        activeTabId: 'terminal-b',
      },
      browserTabs: { tabs: {} },
      editorDrafts: { files: {} },
      agentConversations: {
        conversations: { 'agent-b': conversationB },
        conversationOrder: ['agent-b'],
        activeConversationId: 'agent-b',
      },
    })
    const getSnapshot = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getSnapshot.mockResolvedValueOnce(targetSnapshot)
    const listSessions = window.cclinkStudio.terminal.listSessions as ReturnType<typeof vi.fn>
    listSessions.mockResolvedValueOnce([
      {
        sessionId: 'terminal-session-b',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'local-shell',
          workspaceRef: workspaceB,
        },
        status: 'exited',
        createdAt: 1,
        updatedAt: 2,
        exitCode: 0,
        exitedAt: 2,
        attachable: false,
      },
    ])

    const transition = await prepareWorkspaceRuntimeTransition(workspaceB)
    expect(transition.outgoingOwnership).toMatchObject({
      workspaceKey: '/workspace/a',
      browserTabIds: ['browser-a'],
      browserTaskIds: ['browser-task-a'],
      activeBrowserTabId: 'browser-a',
      agentConversationIds: [agentA],
      activeAgentConversationId: agentA,
      terminalSessionIds: ['terminal-session-a'],
    })

    await expect(applyWorkspaceRuntimeTransition(transition)).resolves.toBe(true)

    expect(window.cclinkStudio.browser.reconcileViews).toHaveBeenLastCalledWith({
      workspaceKey: '/workspace/b',
      generation: 1,
      views: [{ tabId: 'browser-b', profileId: 'account-b-profile', accountId: 'account-b' }],
      activeTabId: null,
    })
    expect(
      useTabStore.getState().tabs.map((tab) => (tab.type === 'workspace-home' ? tab.type : tab.id)),
    ).toEqual(['workspace-home', 'browser-b', 'terminal-b'])
    expect(useTabStore.getState().tabs.find((tab) => tab.id === 'terminal-b')).toMatchObject({
      terminal: { status: 'exited', processId: undefined },
      terminalRecord: { status: 'exited', exitCode: 0, attachable: false },
    })
    expect(useAgentStore.getState().activeConversationId).toBe('agent-b')
    expect(useAgentStore.getState().conversations[agentA]).toMatchObject({
      activeRunId: runA,
      loading: true,
      runStatus: 'starting',
    })
    expect(useBrowserTaskStore.getState().tasks['browser-task-a']).toMatchObject({
      tabId: 'browser-a',
      status: 'running',
    })
    expect(collectWorkspaceRuntimeResourceOwnership('/workspace/b')).toMatchObject({
      browserTabIds: ['browser-b'],
      browserTaskIds: [],
      agentConversationIds: ['agent-b'],
      activeAgentConversationId: 'agent-b',
      terminalSessionIds: ['terminal-session-b'],
    })
  })

  it('continues switching when the optional browser runtime cannot reconcile ownership', async () => {
    const reconcileViews = window.cclinkStudio.browser.reconcileViews as ReturnType<typeof vi.fn>
    reconcileViews.mockRejectedValueOnce(new Error('browser unavailable'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))

    await expect(applyWorkspaceRuntimeTransition(transition)).resolves.toBe(true)

    expect(getWorkspaceStateKey()).toBe('/workspace/b')
    expect(warn).toHaveBeenCalledWith(
      '[WorkspaceTransition] Browser runtime ownership update failed:',
      expect.any(Error),
    )
  })

  it('continues switching when terminal status reconciliation is unavailable', async () => {
    const listSessions = window.cclinkStudio.terminal.listSessions as ReturnType<typeof vi.fn>
    listSessions.mockRejectedValueOnce(new Error('terminal unavailable'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))

    await expect(applyWorkspaceRuntimeTransition(transition)).resolves.toBe(true)

    expect(getWorkspaceStateKey()).toBe('/workspace/b')
    expect(warn).toHaveBeenCalledWith(
      '[WorkspaceRuntime] Terminal session reconciliation failed:',
      expect.any(Error),
    )
  })

  it('bounds optional runtime reconciliation so a hung adapter cannot block project switching', async () => {
    vi.useFakeTimers()
    const reconcileViews = window.cclinkStudio.browser.reconcileViews as ReturnType<typeof vi.fn>
    const listSessions = window.cclinkStudio.terminal.listSessions as ReturnType<typeof vi.fn>
    reconcileViews.mockReturnValueOnce(new Promise(() => {}))
    listSessions.mockReturnValueOnce(new Promise(() => {}))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))

    const applying = applyWorkspaceRuntimeTransition(transition)
    await vi.advanceTimersByTimeAsync(3_000)

    await expect(applying).resolves.toBe(true)
    expect(getWorkspaceStateKey()).toBe('/workspace/b')
    expect(warn).toHaveBeenCalledWith(
      '[WorkspaceTransition] Browser runtime reconciliation timed out',
    )
    expect(warn).toHaveBeenCalledWith(
      '[WorkspaceTransition] Terminal runtime reconciliation timed out',
    )
  })
})

it('preserves a background open arriving after the target snapshot was read', async () => {
  const ref = localWorkspaceRef('/workspace/b')
  const transition = await prepareWorkspaceRuntimeTransition(ref)
  const stored = { id: 'b', type: 'editor', title: 'B', icon: 'B', workspaceRef: ref }
  const initial = {
    workspaceKey: ref.path,
    ownerKey: 'local:owner-1',
    revision: 1,
    tabs: [stored],
    activeTabId: stored.id,
  }
  const getProjection = vi.fn().mockResolvedValue(initial)
  const applyDelta = vi.fn(async (delta) => {
    const projection = {
      ...initial,
      revision: 2,
      tabs: [stored, ...delta.upserts],
      activeTabId: delta.activeTabId,
    }
    getProjection.mockResolvedValue(projection)
    return { success: true, projection }
  })
  Object.assign(window.cclinkStudio, {
    workbenchTabs: {
      getProjection,
      applyDelta,
      getBrowserProjection: vi.fn().mockResolvedValue({ tabs: {} }),
    },
  })
  const { openAgentFileTab } = await import('../stores/tab-store')
  openAgentFileTab(
    { type: 'model', title: 'late.step', icon: 'M', filePath: ref.path + '/late.step' },
    ref.path,
  )
  expect(useTabStore.getState().activeTabId).toBe('browser-a')
  expect(await applyWorkspaceRuntimeTransition(transition, { flush: false })).toBe(true)
  expect(useTabStore.getState().getActiveTab()).toMatchObject({
    title: 'late.step',
    workspaceRef: ref,
  })
  expect(useTabStore.getState().tabs).toContainEqual(stored)
})

it.each(['rejected', 'preference', 'superseded', 'lost reply'] as const)(
  'aligns authority, tree, renderer and browser when activation is %s',
  async (fault) => {
    const target = localWorkspaceRef('/workspace/b')
    const transition = await prepareWorkspaceRuntimeTransition(target)
    let main = '/workspace/a'
    let tree = main
    let browser = main
    const api = window.cclinkStudio.workspaceState
    vi.mocked(window.cclinkStudio.browser.reconcileViews).mockImplementation(
      async ({ workspaceKey }) => {
        expect(main).toBe(workspaceKey)
        browser = workspaceKey!
      },
    )
    vi.mocked(api.setActiveLocalWorkspace).mockImplementationOnce(async (path, _, request) => {
      expect(browser).toBe(main)
      if (fault === 'rejected') return { success: false, error: 'denied' }
      main = path!
      if (fault === 'superseded')
        cancelWorkspaceRuntimeTransition(beginWorkspaceRuntimeTransition())
      if (fault === 'lost reply') {
        api.getActivation = vi.fn(async () => ({
          ref: target,
          generation: 17,
          requestId: request!.requestId,
        }))
        throw Error('lost')
      }
      return {
        success: true,
        activeWorkspace: { workspacePath: path, generation: 17 },
        preferencePending: fault === 'preference',
      }
    })
    const applied = await applyWorkspaceRuntimeTransition(transition, {
      commitProjection: () => {
        tree = target.path
      },
    })
    expect(applied).toBe(fault !== 'rejected')
    expect(main).toBe(applied ? target.path : '/workspace/a')
    expect([tree, getWorkspaceStateKey(), browser]).toEqual([main, main, main])
    expect(api.setActiveLocalWorkspace).toHaveBeenCalledOnce()
    if (applied) expect(useWorkspaceStore.getState().generation).toBe(17)
  },
)

it('keeps managed forms and browser ownership intact when the user returns to editing', async () => {
  const root = '/workspace/a'
  const old = { root, instance: 'instance', generation: useWorkspaceStore.getState().generation }
  useCustomNavigation.setState({ current: old as never })
  try {
    Object.assign(window.cclinkStudio, {
      personalApp: { workspace: vi.fn(async () => ({ dirty: true })) },
      dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
    })
    const prepared = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))
    await expect(applyWorkspaceRuntimeTransition(prepared)).rejects.toThrow('保留空间表单')
    expect(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).not.toHaveBeenCalled()
    expect(window.cclinkStudio.browser.reconcileViews).not.toHaveBeenCalled()
    expect(useCustomNavigation.getState().current).toBe(old)
    expect(getWorkspaceStateKey()).toBe(root)
  } finally {
    useCustomNavigation.setState({ current: undefined })
  }
})

it('defers a confirmed draft discard until the authority actually accepts the target', async () => {
  const root = '/workspace/a'
  setBriefDraft(root, {
    value: { version: 1, summary: 'keep', facts: [] },
    expectedGitMode: 'non-git',
    revision: null,
    tracked: false,
    dirty: true,
  })
  window.confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
  const prepared = await prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/b'))
  vi.mocked(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).mockResolvedValueOnce({
    success: false,
  })
  expect(await applyWorkspaceRuntimeTransition(prepared)).toBe(false)
  expect(briefDrafts.get(root)?.value.summary).toBe('keep')
})

it('waits for the accepted B projection even if C is prepared and cancelled while the ACK is pending', async () => {
  const api = window.cclinkStudio.workspaceState
  const target = localWorkspaceRef('/workspace/b')
  const transition = await prepareWorkspaceRuntimeTransition(target)
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.mocked(api.setActiveLocalWorkspace).mockImplementationOnce(async () => {
    await wait
    return { success: true, activeWorkspace: { workspacePath: target.path, generation: 2 } }
  })
  const applied = applyWorkspaceRuntimeTransition(transition, { flush: false })
  await vi.waitFor(() => expect(useWorkspaceStore.getState().committing).toBe(true))
  const intent = beginWorkspaceRuntimeTransition()
  const newer = prepareWorkspaceRuntimeTransition(localWorkspaceRef('/workspace/c'), {
    generation: intent,
  })
  cancelWorkspaceRuntimeTransition(intent)
  const cancelled = expect(newer).rejects.toThrow('工作空间已发生变化')
  expect(getWorkspaceStateKey()).toBe('/workspace/a')
  release()
  expect(await applied).toBe(true)
  await cancelled
  expect(api.setActiveLocalWorkspace).toHaveBeenCalledOnce()
  expect(api.get).toHaveBeenCalledOnce()
  expect(getWorkspaceStateKey()).toBe(target.path)
  expect(useWorkspaceStore.getState()).toMatchObject({ generation: 2, committing: false })
})

it('finishes the accepted projection without writing back a partial view if a tree listener throws', async () => {
  const target = localWorkspaceRef('/workspace/b')
  const transition = await prepareWorkspaceRuntimeTransition(target)
  expect(
    await applyWorkspaceRuntimeTransition(transition, {
      commitProjection: () => {
        throw Error('tree listener')
      },
    }),
  ).toBe(true)
  expect(getWorkspaceStateKey()).toBe(target.path)
  expect(useTabStore.getState().activeTabId).toBe('browser-b')
  expect(useWorkspaceStore.getState().committing).toBe(false)
  expect(window.cclinkStudio.workspaceState.setSection).not.toHaveBeenCalledWith(
    target.path,
    expect.anything(),
    expect.anything(),
    expect.anything(),
  )
})

it('合并快照读取后到达的网页和导航记录，保留选中项并排除旧身份', async () => {
  const ref = localWorkspaceRef('/workspace/b')
  const transition = await prepareWorkspaceRuntimeTransition(ref)
  const current = { id: 'original', type: 'browser', title: '原页', icon: 'B', workspaceRef: ref }
  const target = { workspaceKey: ref.path, ownerKey: 'local:owner-1' }
  const getProjection = vi
    .fn()
    .mockResolvedValue({ ...target, revision: 1, tabs: [current], activeTabId: current.id })
  const applyDelta = vi.fn(async (delta) => {
    const projection = {
      ...target,
      revision: 2,
      tabs: [current, ...delta.upserts],
      activeTabId: delta.activeTabId,
    }
    getProjection.mockResolvedValue(projection)
    return { success: true, projection }
  })
  const getBrowserProjection = vi.fn().mockResolvedValue({ ...target, revision: 1, tabs: {} })
  const applyBrowserDelta = vi.fn(async (delta) => {
    const projection = { ...target, revision: 2, tabs: { late: delta.upserts[0].projection } }
    getBrowserProjection.mockResolvedValue(projection)
    return { success: true, projection }
  })
  Object.assign(window.cclinkStudio, {
    workbenchTabs: { getProjection, applyDelta, getBrowserProjection, applyBrowserDelta },
  })
  const { openRequestedBrowserTab } = await import('../bootstrap/use-browser-open-requests')
  const { patchBackgroundBrowser } = await import('./workbench-browser-state')
  const request = {
    workspaceKey: ref.path,
    projectOwner: target.ownerKey,
    profileId: 'profile',
    draftId: 'draft',
    forceNew: true,
    newTabId: 'late',
  }
  await openRequestedBrowserTab({ ...request, projectOwner: 'old' })
  expect(applyDelta).not.toHaveBeenCalled()
  await openRequestedBrowserTab(request)
  const url = 'https://example.test/detail'
  patchBackgroundBrowser(ref.path, target.ownerKey, 'late', {
    url,
    urlInput: url,
    history: [url],
    historyIndex: 0,
  })
  expect(useTabStore.getState().activeTabId).toBe('browser-a')
  expect(await applyWorkspaceRuntimeTransition(transition, { flush: false })).toBe(true)
  expect(useTabStore.getState().activeTabId).toBe(current.id)
  expect(useTabStore.getState().tabs.find((t) => t.id === 'late')).toMatchObject({
    browserProfile: 'profile',
    workspaceRef: ref,
  })
  expect(useBrowserStore.getState().tabs.late).toMatchObject({ url, history: [url] })
})

it('returns before a stalled save with the latest stream, tied timestamps, order and selected draft intact', async () => {
  const ref = localWorkspaceRef('/workspace/b')
  const runtime = createConversationRuntimeForWorkspace(ref)
  const agent = useAgentStore.getState()
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  const first = agent.createConversation({ id: 'z-first', runtime, activate: false })
  const last = agent.createConversation({ id: 'a-last', runtime, activate: true })
  agent.setInput('not on disk', last)
  agent.startStreamingMessage('tail', last, 'running')
  agent.appendStreamDelta('one', last)
  await persistConversationWorkspaceByKey(ref.path)
  useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef('/workspace/a'))
  agent.createConversation({ id: 'other', activate: true })
  await flushPendingWorkspaceStateWrites()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.mocked(window.cclinkStudio.workspaceState.setSection).mockImplementation(
    async (key, section) => {
      if (key === ref.path && section === 'agentConversations') await gate
      return { success: true }
    },
  )
  const get = vi.mocked(window.cclinkStudio.workspaceState.get)
  get.mockImplementation(async (key, owner, known, live) => {
    expect(live).toEqual([first, last])
    return {
      ...snapshot(ref.path, {
        agentConversations: {
          conversations: {},
          conversationOrder: [last, first],
          activeConversationId: first,
        },
      }),
      conversationFiles: { live: true, versions: [], reused: [] },
    }
  })
  Object.assign(window.cclinkStudio, {
    agent: {
      getStatus: async (id: string) => ({
        connected: true,
        busy: id === last,
        runId: id === last ? 'running' : null,
      }),
    },
  })
  const tied = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  agent.appendStreamDelta(' two', last)
  const save = persistConversationWorkspaceByKey(ref.path)
  try {
    const transition = await prepareWorkspaceRuntimeTransition(ref, { persistCurrent: false })
    agent.appendStreamDelta(' three', last)
    const before = useAgentStore.getState().conversations[last]!
    expect(await applyWorkspaceRuntimeTransition(transition, { flush: false })).toBe(true)
    const current = useAgentStore.getState()
    expect(current.activeConversationId).toBe(last)
    expect(current.input).toBe('not on disk')
    expect(current.conversationOrder.filter((id) => [first, last].includes(id))).toEqual([
      first,
      last,
    ])
    expect(current.messages.at(-1)?.rawText).toBe('one two three')
    expect(current.conversations[last]?.updatedAt).toBe(before.updatedAt)
    expect(current.conversations[last]?.loading).toBe(true)
    expect(current.conversations[last]?.activeRunId).toBe('running')
  } finally {
    tied.mockRestore()
    release()
    await save
    await flushPendingWorkspaceStateWrites()
  }
})

it.each(['delete', 'clear', 'archive', 'restore'] as const)(
  'does not read a stale project before a pending %s completes',
  async (action) => {
    const ref = localWorkspaceRef('/workspace/b')
    const agent = useAgentStore.getState()
    const runtime = createConversationRuntimeForWorkspace(ref)
    agent.createConversation({ id: 'keep', runtime, activate: false })
    const id = agent.createConversation({ id: 'history', runtime, activate: false })
    agent.addUserMessage('old body', id)
    if (action === 'restore') await agent.archiveConversation(id)
    await flushPendingWorkspaceStateWrites()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const write = vi.mocked(window.cclinkStudio.workspaceState.setSection)
    write.mockImplementationOnce(async () => {
      await gate
      return { success: true }
    })
    const get = vi.mocked(window.cclinkStudio.workspaceState.get)
    const operation = {
      delete: agent.deleteConversation,
      clear: agent.clearMessages,
      archive: agent.archiveConversation,
      restore: agent.restoreArchivedConversation,
    }[action](id)
    const returning = prepareWorkspaceRuntimeTransition(ref, { persistCurrent: false })
    try {
      await new Promise((resolve) => setTimeout(resolve, 15))
      expect(get).not.toHaveBeenCalled()
    } finally {
      release()
    }
    await operation
    const transition = await returning
    expect(await applyWorkspaceRuntimeTransition(transition, { flush: false })).toBe(true)
    const chat = useAgentStore.getState().conversations[id]
    if (action === 'delete') expect(chat).toBeUndefined()
    if (action === 'clear') expect(chat?.messages.some((m) => m.rawText === 'old body')).toBe(false)
    if (action === 'archive') expect(chat?.archivedAt).toBeTruthy()
    if (action === 'restore') expect(chat?.archivedAt).toBeNull()
    await flushPendingWorkspaceStateWrites()
  },
)
