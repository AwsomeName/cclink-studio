import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { createScheduledTaskTab } from '../features/scheduled-tasks/scheduled-task-view-model'
import { useUIStore } from '../stores/ui-store'
import {
  unparkDesktopTabs,
  useDesktopKeepAliveStore,
} from '../features/remote-desktop/desktop-keep-alive'
import {
  useDesktopSessionStore,
  type DesktopSessionView,
} from '../features/remote-desktop/desktop-session-store'
import { useAgentStore } from '../stores/agent-store'
import { useBrowserStore } from '../stores/browser-store'
import { useEditorStore } from '../stores/editor-store'
import { useTabStore } from '../stores/tab-store'
import { useWorkbenchWindowStore } from '../stores/workbench-window-store'
import {
  applyAgentCompleteToStore,
  applyAgentStreamEventToStore,
} from '../bootstrap/use-agent-stream-events'
import {
  hydrateRuntimeSections,
  persistRuntimeSections,
  reconcileAgentRuntimeStatuses,
  reconcileTerminalRuntimeStatuses,
} from './workspace-runtime'
import { flushPendingWorkbenchTabWrites } from './workbench-tab-model'
import { setWorkspaceStatePath } from './workspace-state'

beforeEach(() => {
  const workbenchProjection = {
    workspaceKey: '/workspace/a',
    ownerKey: null,
    revision: 0,
    tabs: [],
    activeTabId: null,
  }
  vi.stubGlobal('window', {
    cclinkStudio: {
      workspaceState: {
        setSection: vi.fn().mockResolvedValue({ success: true }),
      },
      workbenchTabs: {
        getProjection: vi.fn(async (input) => ({ ...workbenchProjection, ...input })),
        applyDelta: vi.fn(async (input) => {
          const tabs = input.orderedTabIds.map(
            (tabId: string) => input.upserts.find((tab: { id: string }) => tab.id === tabId)!,
          )
          return {
            success: true,
            projection: {
              workspaceKey: input.workspaceKey,
              ownerKey: input.ownerKey,
              revision: input.expectedRevision + 1,
              tabs,
              activeTabId: input.activeTabId,
            },
          }
        }),
        getBrowserProjection: vi.fn(async (input) => ({
          ...input,
          revision: 0,
          tabs: {},
        })),
        applyBrowserDelta: vi.fn(async (input) => ({
          success: true,
          projection: {
            workspaceKey: input.workspaceKey,
            ownerKey: input.ownerKey,
            revision: input.expectedRevision + 1,
            tabs: Object.fromEntries(
              input.upserts.map((item: { tabId: string; projection: unknown }) => [
                item.tabId,
                item.projection,
              ]),
            ),
          },
        })),
        getBookmarks: vi.fn(async (input) => ({
          ...input,
          revision: 0,
          bookmarks: [],
        })),
        replaceBookmarks: vi.fn(async (input) => ({
          success: true,
          projection: {
            workspaceKey: input.workspaceKey,
            ownerKey: input.ownerKey,
            revision: input.expectedRevision + 1,
            bookmarks: input.bookmarks,
          },
        })),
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
  useTabStore.setState(useTabStore.getInitialState(), true)
  useBrowserStore.setState(useBrowserStore.getInitialState(), true)
  useEditorStore.setState(useEditorStore.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkbenchWindowStore.setState({ placements: {} })
})

afterEach(() => {
  vi.unstubAllGlobals()
  setWorkspaceStatePath(null)
})

describe('workspace-runtime', () => {
  it('strips unsaved task text from project switch snapshots without mutating the draft', async () => {
    const path = '/workspace/a'
    setWorkspaceStatePath(path)
    const tab = { ...createScheduledTaskTab(path), id: 'draft-1' }
    tab.scheduledTask.prefill = {
      title: '检查',
      instruction: 'sample-note-archive',
      resourcePaths: 'foo',
      scheduleKind: 'weekly',
      weekdays: [1],
      time: '09:00',
      timezone: 'UTC',
    }
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
    await flushPendingWorkbenchTabWrites()
    const delta = vi.mocked(window.cclinkStudio.workbenchTabs.applyDelta)
    const ordinary = delta.mock.lastCall![0].upserts
    expect(ordinary).toMatchObject([
      { id: tab.id, scheduledTask: { draftKey: tab.scheduledTask.draftKey } },
    ])
    expect(ordinary[0].scheduledTask).not.toHaveProperty('prefill')
    delta.mockClear()
    await persistRuntimeSections(path, undefined, { skipDrafts: true })
    expect(delta.mock.lastCall![0].upserts).toEqual(ordinary)
    expect(useTabStore.getState().tabs[0].scheduledTask?.prefill?.instruction).toBe(
      'sample-note-archive',
    )
  })
  it('首次切入另一远程项目时同步恢复工作台布局，保留已连接的后台桌面', () => {
    const ref = remoteWorkspaceRef(
      { endpointId: 'mac', workspaceId: '/a', path: '/a' },
      'codexhost',
    )
    const previous = useUIStore.getState()
    const desktop = {
      id: 'desk',
      type: 'remote-desktop' as const,
      title: 'Mac',
      icon: '',
      workspaceRef: ref,
    }
    useTabStore.setState({ tabs: [desktop], activeTabId: desktop.id })
    useDesktopSessionStore
      .getState()
      .publish(desktop.id, { phase: 'connected' } as DesktopSessionView)
    try {
      hydrateRuntimeSections(null, { ...ref, workspaceId: '/b', path: '/b' })
      expect(useDesktopKeepAliveStore.getState().parked[desktop.id]).toBe(desktop)
      expect(useUIStore.getState().agentPanelMode).toBe('right')
      expect(useUIStore.getState().agentPanelModeSource).toBe('system')
    } finally {
      unparkDesktopTabs([desktop.id])
      useDesktopSessionStore.getState().publish(desktop.id, null)
      useUIStore.setState(previous, true)
    }
  })
  it('restores a Drive locator only in its local workspace', () => {
    const tab = {
      id: 'drive',
      type: 'cloud-storage',
      title: '云盘',
      icon: '☁',
      workspaceRef: { kind: 'local', path: '/workspace/a' },
      driveView: { scope: 'drive', folderId: 'shared' },
    }
    hydrateRuntimeSections(
      workspaceSnapshot('/workspace/a', { tabs: { tabs: [tab], activeTabId: 'drive' } }),
    )
    expect(useTabStore.getState().getActiveTab()?.driveView).toEqual(tab.driveView)
    hydrateRuntimeSections(workspaceSnapshot('/workspace/b', {}))
    expect(useTabStore.getState().getActiveTab()?.type).not.toBe('cloud-storage')
  })
  it('恢复旧会话时移除已关闭网页，保留尚未加载的标签及后台工作空间挂载', () => {
    const snapshot = legacyConversationSnapshot('旧会话', 10)
    const saved = snapshot.conversations as Record<string, Record<string, unknown>>
    saved['agent-default'].mountedResources = ['still-open', 'closed'].map((tabId) => ({
      id: 'browser:' + tabId,
      kind: 'browser',
      label: tabId,
      ref: { type: 'browser', tabId },
    }))
    hydrateRuntimeSections(
      workspaceSnapshot('/workspace/a', {
        tabs: {
          tabs: [
            {
              id: 'still-open',
              type: 'browser',
              title: '网页',
              icon: '🌐',
              workspaceRef: { kind: 'local', path: '/workspace/a' },
            },
          ],
          activeTabId: null,
        },
        agentConversations: snapshot,
      }),
    )
    const id = useAgentStore.getState().activeConversationId
    const mounts = () =>
      useAgentStore.getState().conversations[id].mountedResources.map((item) => item.ref.tabId)
    expect(mounts()).toEqual(['still-open'])
    hydrateRuntimeSections(workspaceSnapshot('/workspace/b', {}))
    expect(mounts()).toEqual(['still-open'])
  })

  it('保存和恢复工作空间运行态时，项目 Tab 与工作会话跟随工作空间快照切换', async () => {
    setWorkspaceStatePath('/workspace/a')
    const conversationId = useAgentStore.getState().createConversation({
      surface: 'workbench-tab',
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
      },
      activate: false,
    })
    useTabStore.getState().openTab({
      type: 'conversation',
      title: '工作会话',
      icon: '🤖',
      conversation: {
        surface: 'workbench-tab',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
        },
        sessionId: conversationId,
      },
    })

    await persistRuntimeSections('/workspace/a')

    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    const applyDelta = window.cclinkStudio.workbenchTabs.applyDelta as ReturnType<typeof vi.fn>
    const tabsPayload = applyDelta.mock.calls.at(-1)?.[0]
    const agentPayload = setSection.mock.calls.find((call) => call[1] === 'agentConversations')?.[2]

    expect(
      applyDelta.mock.calls.flatMap(([delta]) =>
        delta.upserts.map((tab: { type: string }) => tab.type),
      ),
    ).toEqual(expect.arrayContaining(['conversation']))
    expect(tabsPayload.workspaceKey).toBe('/workspace/a')
    expect(agentPayload.conversations[conversationId].surface).toBe('workbench-tab')

    hydrateRuntimeSections({
      version: 1,
      workspaceId: '/workspace/b',
      ownerKey: null,
      workspaceKey: '/workspace/b',
      workspacePath: '/workspace/b',
      sections: {
        tabs: {
          tabs: [
            {
              id: 'browser-b',
              type: 'browser',
              title: 'B',
              icon: '🌐',
              browserProfile: 'account-b-profile',
              webResourceRef: { accountId: 'account-b' },
              workspaceRef: { kind: 'local', path: '/workspace/b' },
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
      },
      updatedAt: Date.now(),
    })

    expect(useTabStore.getState().tabs.map((tab) => tab.type)).toEqual([
      'workspace-home',
      'browser',
    ])
    expect(useTabStore.getState().tabs.some((tab) => tab.id === 'browser-b')).toBe(true)
    expect(useTabStore.getState().activeTabId).toBe('browser-b')
  })

  it('hydrate 期间不触发 store 订阅持久化，避免恢复中间态写回', () => {
    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    const applyDelta = window.cclinkStudio.workbenchTabs.applyDelta as ReturnType<typeof vi.fn>
    setSection.mockClear()
    applyDelta.mockClear()

    hydrateRuntimeSections({
      version: 1,
      workspaceId: '/workspace/restored',
      ownerKey: null,
      workspaceKey: '/workspace/restored',
      workspacePath: '/workspace/restored',
      sections: {
        tabs: {
          tabs: [{ id: 'browser-restored', type: 'browser', title: 'Restored', icon: '🌐' }],
          activeTabId: 'browser-restored',
        },
        browserTabs: {
          tabs: {
            'browser-restored': {
              url: 'https://example.com',
              urlInput: 'https://example.com',
              viewMode: 'desktop',
              zoomMode: 'fit',
              zoomFactor: 1,
              history: ['https://example.com'],
              historyIndex: 0,
              ready: false,
            },
          },
        },
        editorDrafts: { files: {} },
        agentConversations: {
          conversations: {},
          conversationOrder: [],
          activeConversationId: null,
        },
      },
      updatedAt: Date.now(),
    })

    expect(setSection).not.toHaveBeenCalled()
    expect(applyDelta).not.toHaveBeenCalled()
  })

  it('切到其他项目再切回时，保留独立窗口中未存档的账号草稿 Tab', () => {
    const workspaceA = { kind: 'local' as const, path: '/workspace/a' }
    const workspaceB = { kind: 'local' as const, path: '/workspace/b' }
    useTabStore.setState({
      tabs: [
        {
          id: 'detached-draft-a',
          type: 'browser',
          title: '项目 A 未存档网页',
          icon: '🌐',
          workspaceRef: workspaceA,
          browserProfile: 'draft-profile-a',
          webResourceDraftRef: { draftId: 'draft-a' },
        },
      ],
      activeTabId: null,
    })
    useWorkbenchWindowStore.getState().applyPlacement({
      tabId: 'detached-draft-a',
      workspaceKey: '/workspace/a',
      windowId: 'aux-a',
      generation: 1,
      state: 'attached',
      active: true,
    })

    hydrateRuntimeSections(
      workspaceSnapshot('/workspace/b', {
        tabs: {
          tabs: [
            {
              id: 'file-b',
              type: 'editor',
              title: '项目 B',
              icon: '📄',
              filePath: '/workspace/b/README.md',
              workspaceRef: workspaceB,
            },
          ],
          activeTabId: 'file-b',
        },
      }),
    )

    expect(
      useTabStore.getState().tabs.map((tab) => (tab.type === 'workspace-home' ? tab.type : tab.id)),
    ).toEqual(['workspace-home', 'detached-draft-a', 'file-b'])
    expect(useTabStore.getState().activeTabId).toBe('file-b')

    hydrateRuntimeSections(workspaceSnapshot('/workspace/a', {}))

    expect(useTabStore.getState()).toMatchObject({
      activeTabId: useTabStore.getState().tabs[0].id,
      tabs: [
        { type: 'workspace-home', pinned: true, workspaceRef: workspaceA },
        {
          id: 'detached-draft-a',
          workspaceRef: workspaceA,
          browserProfile: 'draft-profile-a',
          webResourceDraftRef: { draftId: 'draft-a' },
        },
      ],
    })
  })

  it('runtime store 只通过主进程 owner 写状态，不再写全局 localStorage 镜像', async () => {
    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    const setLocalStorage = localStorage.setItem as ReturnType<typeof vi.fn>
    setSection.mockClear()
    setLocalStorage.mockClear()

    setWorkspaceStatePath('/workspace/a')
    useBrowserStore.getState().ensureTab('browser-a', 'https://example.com')
    useTabStore.getState().openTab({
      type: 'browser',
      title: '浏览器',
      icon: '🌐',
      browserProfile: 'account-a-profile',
      webResourceRef: { accountId: 'account-a' },
      workspaceRef: { kind: 'local', path: '/workspace/a' },
    })
    useEditorStore.getState().initVirtualFile('virtual:draft', 'draft')
    useAgentStore.getState().createConversation({ activate: true })
    await persistRuntimeSections('/workspace/a')

    expect(setSection.mock.calls.map((call) => call[1])).toEqual(
      expect.arrayContaining(['editorDrafts', 'agentConversations']),
    )
    expect(window.cclinkStudio.workbenchTabs.applyDelta).toHaveBeenCalled()
    expect(window.cclinkStudio.workbenchTabs.applyBrowserDelta).toHaveBeenCalled()
    expect(setLocalStorage).not.toHaveBeenCalled()
  })

  it('持久化项目快照时保留该项目的 Markdown 滚动位置', async () => {
    useEditorStore.setState({
      markdownViewStates: {
        '/workspace/a/README.md': { scrollTop: 640, updatedAt: 10 },
        '/workspace/b/README.md': { scrollTop: 320, updatedAt: 20 },
      },
    })
    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    setSection.mockClear()

    await persistRuntimeSections('/workspace/a')

    const editorDrafts = setSection.mock.calls.find((call) => call[1] === 'editorDrafts')?.[2]
    expect(editorDrafts).toEqual({
      files: {},
      markdownViewStates: {
        '/workspace/a/README.md': { scrollTop: 640, updatedAt: 10 },
      },
    })
  })

  it('持久化指定项目时过滤其他项目的 Tab 和浏览器状态', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-a',
          type: 'browser',
          title: 'A browser',
          icon: 'A',
          workspaceRef: { kind: 'local', path: '/workspace/a' },
        },
        {
          id: 'browser-b',
          type: 'browser',
          title: 'B browser',
          icon: 'B',
          workspaceRef: { kind: 'local', path: '/workspace/b' },
        },
      ],
      activeTabId: 'browser-b',
    })
    useBrowserStore.setState({
      tabs: {
        'browser-a': browserState('https://a.example'),
        'browser-b': browserState('https://b.example'),
      },
    })
    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    const applyDelta = window.cclinkStudio.workbenchTabs.applyDelta as ReturnType<typeof vi.fn>
    const applyBrowserDelta = window.cclinkStudio.workbenchTabs.applyBrowserDelta as ReturnType<
      typeof vi.fn
    >
    setSection.mockClear()
    applyDelta.mockClear()
    applyBrowserDelta.mockClear()

    await persistRuntimeSections('/workspace/a')

    const tabsPayload = applyDelta.mock.calls.at(-1)?.[0]
    const browserPayload = applyBrowserDelta.mock.calls.at(-1)?.[0]
    expect(tabsPayload).toMatchObject({
      upserts: [{ id: 'browser-a' }],
      orderedTabIds: ['browser-a'],
      activeTabId: 'browser-a',
    })
    expect(browserPayload.upserts.map((item: { tabId: string }) => item.tabId)).toEqual([
      'browser-a',
    ])
  })

  it('单个状态分区保存失败时记录具体分区并允许项目切换继续', async () => {
    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    setSection.mockImplementation(async (_workspaceKey: string, section: string) =>
      section === 'agentConversations'
        ? { success: false, error: '保存 agentConversations 失败：超过大小限制' }
        : { success: true },
    )
    setSection.mockClear()
    // Only conversations changed since the last confirmed save are sent.
    useAgentStore.getState().createConversation({
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: { kind: 'local', path: '/workspace/a' },
      },
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const result = await persistRuntimeSections('/workspace/a')

    expect(result).toEqual({
      success: false,
      failures: [
        {
          section: 'agentConversations',
          message: '保存 agentConversations 失败：超过大小限制',
        },
      ],
    })
    expect(setSection).toHaveBeenCalledTimes(2)
    expect(window.cclinkStudio.workbenchTabs.getProjection).toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith(
      '[WorkspaceRuntime] 工作台状态分区保存失败，项目切换继续:',
      expect.objectContaining({ section: 'agentConversations' }),
    )
  })

  it('切换项目时保留后台运行会话，并在切回后显示完整结果', async () => {
    const startedAt = Date.now() - 60_000
    const projectASnapshot = workspaceSnapshot('/workspace/a', {
      agentConversations: legacyConversationSnapshot('项目 A 会话', startedAt),
    })
    const projectBSnapshot = workspaceSnapshot('/workspace/b', {
      agentConversations: legacyConversationSnapshot('项目 B 会话', startedAt + 1_000),
    })

    hydrateRuntimeSections(projectASnapshot)
    const projectAConversationId = useAgentStore.getState().activeConversationId
    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId: projectAConversationId,
      event: {
        type: 'message_start',
        message: { id: 'project-a-result' },
      },
    })
    applyAgentStreamEventToStore({
      type: 'stream_event',
      conversationId: projectAConversationId,
      event: {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: '切换项目后完成的结果' },
      },
    })

    hydrateRuntimeSections(projectBSnapshot)
    const projectBConversationId = useAgentStore.getState().activeConversationId
    expect(projectBConversationId).not.toBe(projectAConversationId)
    expect(useAgentStore.getState().conversations[projectAConversationId]).toBeDefined()

    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    setSection.mockClear()
    applyAgentCompleteToStore({
      conversationId: projectAConversationId,
      total_cost_usd: 0.02,
    })

    await vi.waitFor(() => {
      expect(
        setSection.mock.calls.some(
          (call) =>
            call[0] === '/workspace/a' &&
            call[1] === 'agentConversations' &&
            call[2].conversations[projectAConversationId].messages
              .at(-1)
              ?.content.some(
                (block: { type?: string; text?: string }) =>
                  block.type === 'text' && block.text === '切换项目后完成的结果',
              ),
        ),
      ).toBe(true)
    })
    const projectAWrite = setSection.mock.calls
      .filter((call) => call[0] === '/workspace/a' && call[1] === 'agentConversations')
      .at(-1)
    expect(
      projectAWrite?.[2].conversations[projectAConversationId].messages
        .at(-1)
        .content.some(
          (block: { type?: string; text?: string }) =>
            block.type === 'text' && block.text === '切换项目后完成的结果',
        ),
    ).toBe(true)

    hydrateRuntimeSections(projectASnapshot)
    const restored = useAgentStore.getState().conversations[projectAConversationId]
    expect(useAgentStore.getState().activeConversationId).toBe(projectAConversationId)
    expect(restored.messages.at(-1)?.rawText).toBe('切换项目后完成的结果')
    expect(restored.loading).toBe(false)
    expect(restored.lastCost).toBe(0.02)
  })

  it('首个流事件到达前切换项目，也保留启动中的会话状态', () => {
    const startedAt = Date.now() - 60_000
    const projectASnapshot = workspaceSnapshot('/workspace/a', {
      agentConversations: legacyConversationSnapshot('项目 A 会话', startedAt),
    })
    const projectBSnapshot = workspaceSnapshot('/workspace/b', {
      agentConversations: legacyConversationSnapshot('项目 B 会话', startedAt + 1_000),
    })

    hydrateRuntimeSections(projectASnapshot)
    const projectAConversationId = useAgentStore.getState().activeConversationId
    useAgentStore.getState().addUserMessage('开始浏览器任务', projectAConversationId)
    useAgentStore.getState().beginRun(projectAConversationId)

    hydrateRuntimeSections(projectBSnapshot)
    expect(useAgentStore.getState().conversations[projectAConversationId]).toMatchObject({
      loading: true,
      backendState: 'connecting',
      runStatus: 'starting',
    })

    hydrateRuntimeSections(projectASnapshot)
    expect(useAgentStore.getState().activeConversationId).toBe(projectAConversationId)
    expect(useAgentStore.getState().conversations[projectAConversationId]).toMatchObject({
      loading: true,
      runStatus: 'starting',
    })
  })

  it('恢复后主进程仍在执行时继续接管原运行', async () => {
    hydrateRecoveringConversation()
    const getStatus = vi.fn().mockResolvedValue({
      connected: true,
      busy: true,
      ready: true,
      runId: 'run-before-reload',
      sessionId: 'session-1',
    })
    ;(window.cclinkStudio as unknown as { agent: { getStatus: typeof getStatus } }).agent = {
      getStatus,
    }

    await reconcileAgentRuntimeStatuses(null)

    expect(useAgentStore.getState().conversations.recovering).toMatchObject({
      loading: true,
      backendState: 'streaming',
      runStatus: 'running',
      activeRunId: 'run-before-reload',
      lastRunTerminalReason: null,
    })
  })

  it('恢复后主进程可用但运行已消失时标记为意外丢失', async () => {
    hydrateRecoveringConversation()
    const getStatus = vi.fn().mockResolvedValue({
      connected: false,
      busy: false,
      ready: true,
      runId: null,
      sessionId: 'session-1',
    })
    ;(window.cclinkStudio as unknown as { agent: { getStatus: typeof getStatus } }).agent = {
      getStatus,
    }

    await reconcileAgentRuntimeStatuses(null)

    expect(useAgentStore.getState().conversations.recovering).toMatchObject({
      loading: false,
      backendState: 'connected',
      runStatus: 'interrupted',
      activeRunId: null,
      streamingMessageId: null,
      lastRunTerminalReason: 'runtime-lost',
    })
  })

  it('恢复后按 runId 查到已取消终态，不猜测为意外丢失', async () => {
    hydrateRecoveringConversation()
    const getStatus = vi.fn().mockResolvedValue({
      connected: false,
      busy: false,
      ready: true,
      runId: null,
      sessionId: 'session-1',
    })
    const getRunStatus = vi.fn().mockResolvedValue({
      conversationId: 'recovering',
      runId: 'run-before-reload',
      status: 'cancelled',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 2,
      completedAt: 2,
    })
    ;(
      window.cclinkStudio as unknown as {
        agent: { getStatus: typeof getStatus; getRunStatus: typeof getRunStatus }
      }
    ).agent = { getStatus, getRunStatus }

    await reconcileAgentRuntimeStatuses(null)

    expect(useAgentStore.getState().conversations.recovering).toMatchObject({
      loading: false,
      backendState: 'connected',
      runStatus: 'cancelled',
      activeRunId: null,
      lastRunTerminalReason: 'cancelled',
    })
    expect(getRunStatus).toHaveBeenCalledWith('recovering', 'run-before-reload')
  })

  it('主进程状态查询失败时记录运行时不可用，而不是用户取消', async () => {
    hydrateRecoveringConversation()
    const getStatus = vi.fn().mockRejectedValue(new Error('ipc unavailable'))
    ;(window.cclinkStudio as unknown as { agent: { getStatus: typeof getStatus } }).agent = {
      getStatus,
    }

    await reconcileAgentRuntimeStatuses(null)

    expect(useAgentStore.getState().conversations.recovering).toMatchObject({
      loading: false,
      backendState: 'disconnected',
      runStatus: 'interrupted',
      lastRunTerminalReason: 'runtime-unavailable',
    })
  })

  it('过期的 Runtime 查询失败不能中断后来开始的压缩', async () => {
    hydrateRecoveringConversation()
    let rejectStatus!: (error: Error) => void
    const getStatus = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectStatus = reject
        }),
    )
    Object.assign(window.cclinkStudio, { agent: { getStatus } })
    const pending = reconcileAgentRuntimeStatuses(null)
    const runId = useAgentStore.getState().beginContextCompaction('recovering')
    rejectStatus(new Error('old query failed'))
    await pending
    expect(useAgentStore.getState().conversations.recovering).toMatchObject({
      activeRunId: runId,
      runStatus: 'running',
      contextCompaction: { status: 'compacting' },
    })
  })

  it('状态查询期间收到完成事件时忽略过期的 busy 回复', async () => {
    hydrateRecoveringConversation()
    let resolveStatus!: (value: {
      connected: boolean
      busy: boolean
      ready: boolean
      runId: string
      sessionId: string
    }) => void
    const getStatus = vi.fn().mockReturnValue(
      new Promise((resolve) => {
        resolveStatus = resolve
      }),
    )
    ;(window.cclinkStudio as unknown as { agent: { getStatus: typeof getStatus } }).agent = {
      getStatus,
    }

    const reconciliation = reconcileAgentRuntimeStatuses(null)
    useAgentStore.getState().finishStreamingMessage('recovering', 'run-before-reload')
    resolveStatus({
      connected: true,
      busy: true,
      ready: true,
      runId: 'run-before-reload',
      sessionId: 'session-1',
    })
    await reconciliation

    expect(useAgentStore.getState().conversations.recovering).toMatchObject({
      loading: false,
      runStatus: 'completed',
      activeRunId: null,
      lastRunTerminalReason: 'completed',
    })
  })

  it('saves lightweight live terminals, restores read-only records and reconciles fresh output', async () => {
    const path = '/workspace/terminal-snapshot'
    setWorkspaceStatePath(path)
    const tab = terminalTab('live', path, 'pty')
    const record = {
      sessionId: 'pty',
      runtime: tab.terminal.runtime,
      status: 'running' as const,
      createdAt: 1,
      updatedAt: 2,
      outputBuffer: [{ id: 'line', kind: 'stdout' as const, text: 'old output', timestamp: 2 }],
      commandHistory: [{ id: 'cmd', command: 'pwd', actor: 'user' as const, timestamp: 1 }],
    }
    const live = { ...tab, terminalRecord: record }
    const history = {
      id: 'history',
      type: 'terminal-record' as const,
      title: 'Terminal 记录',
      icon: 'terminal',
      workspaceRef: tab.workspaceRef,
      terminalRecord: record,
    }
    useTabStore.setState({ tabs: [live, history], activeTabId: tab.id })
    await flushPendingWorkbenchTabWrites()
    const delta = vi.mocked(window.cclinkStudio.workbenchTabs.applyDelta)
    const ordinary = delta.mock.lastCall![0].upserts
    expect(ordinary[0].terminal).toEqual(tab.terminal)
    expect(ordinary[0]).not.toHaveProperty('terminalRecord')
    expect(ordinary[1].terminalRecord).toEqual(record)
    expect(useTabStore.getState().getActiveTab()?.terminalRecord).toBe(record)
    delta.mockClear()
    await persistRuntimeSections(path, undefined, { skipDrafts: true })
    expect(delta.mock.lastCall![0].upserts).toEqual(ordinary)

    // Even an old, unpruned workspace snapshot must not supply live output.
    hydrateRuntimeSections(
      workspaceSnapshot(path, { tabs: { tabs: [live, history], activeTabId: tab.id } }),
    )
    expect(useTabStore.getState().getActiveTab()?.terminalRecord).toBeUndefined()
    const fresh = { ...record, outputBuffer: [{ ...record.outputBuffer[0], text: 'fresh output' }] }
    vi.mocked(window.cclinkStudio.terminal.listSessions).mockResolvedValueOnce([fresh])
    await reconcileTerminalRuntimeStatuses(path)
    expect(useTabStore.getState().getActiveTab()?.terminalRecord).toEqual(fresh)
    expect(
      useTabStore.getState().tabs.find((item) => item.id === history.id)?.terminalRecord,
    ).toEqual(record)
    await flushPendingWorkbenchTabWrites()
  })

  it('切回项目时用主进程 Terminal session 修正 Tab 的陈旧运行状态', async () => {
    setWorkspaceStatePath('/workspace/a')
    useTabStore.setState({
      tabs: [
        terminalTab('terminal-a', '/workspace/a', 'terminal-session-a'),
        terminalTab('terminal-b', '/workspace/b', 'terminal-session-b'),
      ],
      activeTabId: 'terminal-a',
    })
    const listSessions = window.cclinkStudio.terminal.listSessions as ReturnType<typeof vi.fn>
    listSessions.mockResolvedValueOnce([
      {
        sessionId: 'terminal-session-a',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'local-shell',
          workspaceRef: { kind: 'local', path: '/workspace/a' },
        },
        status: 'exited',
        createdAt: 1,
        updatedAt: 2,
        exitCode: 0,
        exitedAt: 2,
        attachable: false,
      },
    ])

    await reconcileTerminalRuntimeStatuses('/workspace/a')

    const [terminalA, terminalB] = useTabStore.getState().tabs
    expect(terminalA.terminal).toMatchObject({ status: 'exited', processId: undefined })
    expect(terminalA.terminalRecord).toMatchObject({
      sessionId: 'terminal-session-a',
      status: 'exited',
      exitCode: 0,
    })
    expect(terminalB.terminal?.status).toBe('running')
  })

  it('ignores a late running result after exit and refuses another runtime on the same root', async () => {
    setWorkspaceStatePath('/workspace/a')
    const tab = terminalTab('a', '/workspace/a', 'same')
    const current = { ...tab.terminal, status: 'exited' as const }
    useTabStore.setState({ tabs: [{ ...tab, terminal: current }], activeTabId: 'a' })
    const snapshot = {
      sessionId: 'same',
      runtime: current.runtime,
      status: 'running' as const,
      createdAt: 1,
      updatedAt: 2,
    }
    for (const result of [
      snapshot,
      { ...snapshot, status: 'exited' as const, runtime: { ...current.runtime, hostId: 'other' } },
    ]) {
      vi.mocked(window.cclinkStudio.terminal.listSessions).mockResolvedValueOnce([result])
      await reconcileTerminalRuntimeStatuses('/workspace/a')
      expect(useTabStore.getState().getActiveTab()?.terminalRecord).toBeUndefined()
      expect(useTabStore.getState().getActiveTab()?.terminal?.status).toBe('exited')
    }
  })

  it('ignores a same-id terminal status from a different project', async () => {
    setWorkspaceStatePath('/workspace/a')
    const tab = terminalTab('a', '/workspace/a', 'same')
    useTabStore.setState({ tabs: [tab], activeTabId: 'a' })
    vi.mocked(window.cclinkStudio.terminal.listSessions).mockResolvedValueOnce([
      {
        sessionId: 'same',
        runtime: {
          ...tab.terminal!.runtime,
          workspaceRef: { kind: 'local', path: '/workspace/b' },
        },
        status: 'exited',
        createdAt: 1,
        updatedAt: 2,
      },
    ])
    await reconcileTerminalRuntimeStatuses('/workspace/a')
    expect(useTabStore.getState().tabs[0]?.terminal?.status).toBe('running')
  })

  it('Terminal 状态查询返回时项目已切换则丢弃过期结果', async () => {
    setWorkspaceStatePath('/workspace/a')
    useTabStore.setState({
      tabs: [terminalTab('terminal-a', '/workspace/a', 'terminal-session-a')],
      activeTabId: 'terminal-a',
    })
    let resolveSessions!: (
      value: Awaited<ReturnType<typeof window.cclinkStudio.terminal.listSessions>>,
    ) => void
    const listSessions = window.cclinkStudio.terminal.listSessions as ReturnType<typeof vi.fn>
    listSessions.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSessions = resolve
      }),
    )

    const reconciliation = reconcileTerminalRuntimeStatuses('/workspace/a')
    setWorkspaceStatePath('/workspace/b')
    resolveSessions([
      {
        sessionId: 'terminal-session-a',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'local-shell',
          workspaceRef: { kind: 'local', path: '/workspace/a' },
        },
        status: 'exited',
        createdAt: 1,
        updatedAt: 2,
      },
    ])
    await reconciliation

    expect(useTabStore.getState().tabs[0].terminal?.status).toBe('running')
  })
})

function hydrateRecoveringConversation(): void {
  const now = Date.now()
  useAgentStore.getState().hydrateFromWorkspaceState({
    conversations: {
      recovering: {
        id: 'recovering',
        title: '恢复中的任务',
        messages: [
          {
            id: 'streaming-message',
            role: 'assistant',
            content: [{ type: 'text', text: '部分结果' }],
            rawText: '部分结果',
            timestamp: now,
            isStreaming: true,
          },
        ],
        input: '',
        loading: true,
        backendState: 'streaming',
        runStatus: 'running',
        activeRunId: 'run-before-reload',
        lastRunEventAt: now,
        lastRunTerminalReason: null,
        sessionId: 'session-1',
        streamingMessageId: 'streaming-message',
        lastCost: null,
        scope: { kind: 'all' },
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      },
    },
    conversationOrder: ['recovering'],
    activeConversationId: 'recovering',
  })
}

function workspaceSnapshot(
  workspaceKey: string,
  sections: Record<string, unknown>,
): Parameters<typeof hydrateRuntimeSections>[0] {
  return {
    version: 1,
    workspaceId: workspaceKey,
    ownerKey: null,
    workspaceKey,
    workspacePath: workspaceKey,
    sections: {
      tabs: { tabs: [], activeTabId: null },
      browserTabs: { tabs: {} },
      editorDrafts: { files: {} },
      ...sections,
    },
    updatedAt: Date.now(),
  }
}

function legacyConversationSnapshot(title: string, timestamp: number): Record<string, unknown> {
  return {
    conversations: {
      'agent-default': {
        id: 'agent-default',
        title,
        surface: 'assistant-panel',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
        },
        messages: [
          {
            id: 'welcome',
            role: 'assistant',
            content: [{ type: 'text', text: 'welcome' }],
            rawText: 'welcome',
            timestamp,
          },
        ],
        input: '',
        loading: false,
        backendState: 'connected',
        sessionId: null,
        streamingMessageId: null,
        lastCost: null,
        scope: { kind: 'all' },
        mountedResources: [],
        mountedSkills: [],
        createdAt: timestamp,
        updatedAt: timestamp,
        archivedAt: null,
      },
    },
    conversationOrder: ['agent-default'],
    activeConversationId: 'agent-default',
  }
}

function browserState(url: string) {
  return {
    url,
    urlInput: url,
    viewMode: 'desktop' as const,
    zoomMode: 'fit' as const,
    zoomFactor: 1,
    history: [url],
    historyIndex: 0,
    ready: false,
  }
}

function terminalTab(id: string, workspacePath: string, sessionId: string) {
  const workspaceRef = { kind: 'local' as const, path: workspacePath }
  return {
    id,
    type: 'terminal' as const,
    title: id,
    icon: 'terminal',
    workspaceRef,
    terminal: {
      runtime: {
        location: 'local' as const,
        transport: 'local' as const,
        backend: 'local-shell' as const,
        workspaceRef,
      },
      permissionPolicy: { mode: 'ask-risky-command' as const, requireConfirmationFor: [] },
      status: 'running' as const,
      closePolicy: 'keep-running' as const,
      sessionId,
      processId: 123,
    },
  }
}
