import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceStateSnapshot } from '@shared/ipc/workspace-state'
import { restoreWorkspaceState, type WorkspaceBootstrapDeps } from './workspace-bootstrap-core'
import {
  resetWorkspaceBootstrapForTests,
  runWorkspaceBootstrapOnce,
} from './use-workspace-bootstrap'
import { useAgentStore } from '../stores/agent-store'
import { useBrowserStore } from '../stores/browser-store'
import { useEditorStore } from '../stores/editor-store'
import { useTabStore } from '../stores/tab-store'
import { resolveConversationTab } from '../utils/conversation-tab'
import {
  getRendererDiagnosticLogSnapshot,
  resetRendererDiagnosticsForTest,
} from '../features/diagnostics/renderer-diagnostic-log'

function snapshot(
  workspacePath: string | null,
  sections: Record<string, unknown>,
): WorkspaceStateSnapshot {
  return {
    version: 1,
    workspaceId: workspacePath ?? 'global',
    ownerKey: null,
    workspaceKey: workspacePath,
    workspacePath,
    updatedAt: 1,
    sections,
  }
}

function createDeps(overrides: Partial<WorkspaceBootstrapDeps> = {}): WorkspaceBootstrapDeps {
  return {
    getSettings: vi
      .fn()
      .mockResolvedValue({ lastWorkspacePath: '', startupWorkspaceTarget: 'unfiled' } as any),
    ensureDefaultWorkspace: vi
      .fn()
      .mockResolvedValue({ success: true, workspacePath: '/workspace/default' }),
    reportWorkspaceError: vi.fn(),
    resolveWorkspacePath: vi.fn(async (workspacePath: string) => workspacePath),
    getWorkspaceState: vi.fn().mockResolvedValue(snapshot(null, {})),
    setWorkspacePath: vi.fn(),
    hydrateLayout: vi.fn(),
    hydrateBrowserTabs: vi.fn(),
    hydrateTabs: vi.fn(),
    hydrateEditorDrafts: vi.fn(),
    hydrateFileTree: vi.fn(),
    hydrateAgentConversations: vi.fn(),
    beginRestore: vi.fn(),
    endRestore: vi.fn(),
    initWorkspace: vi.fn(async (workspacePath: string | null) => workspacePath),
    refreshWorkspace: vi.fn().mockResolvedValue(undefined),
    warn: vi.fn(),
    ...overrides,
  }
}

describe('restoreWorkspaceState', () => {
  it('hydrates only the Finder target even when startup would select a different project', async () => {
    const deps = createDeps({
      externalWorkspace: '/b',
      getSettings: vi
        .fn()
        .mockResolvedValue({ startupWorkspaceTarget: 'default', lastWorkspacePath: '/a' }),
      getWorkspaceState: vi.fn().mockResolvedValue(snapshot('/b', {})),
    })
    await restoreWorkspaceState(deps)
    expect(deps.ensureDefaultWorkspace).not.toHaveBeenCalled()
    expect(deps.initWorkspace).toHaveBeenCalledOnce()
    expect(deps.getWorkspaceState).toHaveBeenCalledExactlyOnceWith('/b')
  })
  it('opens external files unfiled on first use without creating a project', async () => {
    const deps = createDeps({
      openUnfiled: true,
      getSettings: vi.fn().mockResolvedValue({ startupWorkspaceTarget: 'resume' }),
    })
    await restoreWorkspaceState(deps)
    expect(deps.ensureDefaultWorkspace).not.toHaveBeenCalled()
    expect(deps.getWorkspaceState).toHaveBeenCalledExactlyOnceWith(null)
  })
  it('uses personal default when resume has no remembered root, without reclassifying unfiled', async () => {
    const deps = createDeps({
      getSettings: vi
        .fn()
        .mockResolvedValue({ lastWorkspacePath: '', startupWorkspaceTarget: 'resume' }),
    })
    await restoreWorkspaceState(deps)
    expect(deps.ensureDefaultWorkspace).toHaveBeenCalledOnce()
    expect(deps.initWorkspace).toHaveBeenCalledWith('/workspace/default', expect.anything())
  })
  it('creates the default only for a first/default startup, without claiming global drafts', async () => {
    const deps = createDeps({
      getSettings: vi
        .fn()
        .mockResolvedValue({ lastWorkspacePath: '', startupWorkspaceTarget: 'default' }),
    })
    await restoreWorkspaceState(deps)
    expect(deps.ensureDefaultWorkspace).toHaveBeenCalledTimes(1)
    expect(deps.initWorkspace).toHaveBeenCalledWith('/workspace/default', expect.anything())
    expect(deps.getWorkspaceState).toHaveBeenCalledWith('/workspace/default')
  })

  it('does not replace an unavailable old root with a new default', async () => {
    const deps = createDeps({
      getSettings: vi.fn().mockResolvedValue({
        lastWorkspacePath: '/workspace/old',
        startupWorkspaceTarget: 'resume',
      }),
      resolveWorkspacePath: vi.fn().mockResolvedValue(null),
    })
    await restoreWorkspaceState(deps)
    expect(deps.ensureDefaultWorkspace).not.toHaveBeenCalled()
    expect(deps.initWorkspace).toHaveBeenCalledWith(null, expect.anything())
    expect(deps.reportWorkspaceError).toHaveBeenCalledWith(expect.stringContaining('未创建空目录'))
  })

  it('preserves an explicit unfiled choice even with a remembered local path', async () => {
    const deps = createDeps({
      getSettings: vi.fn().mockResolvedValue({
        lastWorkspacePath: '/workspace/old',
        startupWorkspaceTarget: 'unfiled',
      }),
    })
    await restoreWorkspaceState(deps)
    expect(deps.ensureDefaultWorkspace).not.toHaveBeenCalled()
    expect(deps.resolveWorkspacePath).not.toHaveBeenCalled()
    expect(deps.getWorkspaceState).toHaveBeenCalledWith(null)
  })

  it('keeps the workbench usable and reports a default initialization failure', async () => {
    const deps = createDeps({
      getSettings: vi
        .fn()
        .mockResolvedValue({ lastWorkspacePath: '', startupWorkspaceTarget: 'default' }),
      ensureDefaultWorkspace: vi
        .fn()
        .mockResolvedValue({ success: false, workspacePath: null, error: '目录已被占用' }),
    })
    await expect(restoreWorkspaceState(deps)).resolves.toMatchObject({ workspacePath: null })
    expect(deps.reportWorkspaceError).toHaveBeenCalledWith('目录已被占用')
  })
  afterEach(() => {
    resetWorkspaceBootstrapForTests()
    resetRendererDiagnosticsForTest()
  })

  it('启动恢复只运行一次，避免 StrictMode 双 effect 触发工作区竞态', async () => {
    resetWorkspaceBootstrapForTests()
    const deps = createDeps({
      getSettings: vi.fn().mockResolvedValue({ lastWorkspacePath: '/workspace/a' } as any),
      getWorkspaceState: vi.fn().mockResolvedValue(snapshot('/workspace/a', {})),
    })
    const depsFactory = vi.fn(() => deps)

    await Promise.all([
      runWorkspaceBootstrapOnce(depsFactory),
      runWorkspaceBootstrapOnce(depsFactory),
    ])

    expect(depsFactory).toHaveBeenCalledTimes(1)
    expect(deps.initWorkspace).toHaveBeenCalledTimes(1)
  })

  it('按 lastWorkspacePath 优先恢复对应工作区快照', async () => {
    const deps = createDeps({
      getSettings: vi.fn().mockResolvedValue({ lastWorkspacePath: '/workspace/a' } as any),
      getWorkspaceState: vi.fn().mockResolvedValue(
        snapshot('/workspace/a', {
          layout: { sidebarVisible: false },
          browserTabs: { tabs: {} },
          tabs: {
            tabs: [{ id: 'doc', type: 'editor', filePath: '/workspace/a/doc.md' }],
            activeTabId: 'doc',
          },
          editorDrafts: { files: {} },
          agentConversations: {
            conversations: {},
            conversationOrder: [],
            activeConversationId: null,
          },
        }),
      ),
    })

    await restoreWorkspaceState(deps)

    expect(deps.setWorkspacePath).toHaveBeenCalledWith('/workspace/a')
    expect(deps.resolveWorkspacePath).toHaveBeenCalledWith('/workspace/a')
    expect(deps.getWorkspaceState).toHaveBeenCalledWith('/workspace/a')
    expect(deps.hydrateLayout).toHaveBeenCalledWith({ sidebarVisible: false })
    expect(deps.hydrateTabs).toHaveBeenCalledWith(expect.objectContaining({ activeTabId: 'doc' }), {
      kind: 'local',
      path: '/workspace/a',
    })
    expect(deps.initWorkspace).toHaveBeenCalled()
  })

  it.each(['owner', 'path', 'corrupt'])(
    'rejects a mismatched or damaged startup snapshot before any restore: %s',
    async (fault) => {
      const data = snapshot('/workspace/a', {})
      if (fault === 'owner') data.ownerKey = 'other'
      if (fault === 'path') data.workspaceKey = '/workspace/b'
      if (fault === 'corrupt') data.sections.editorDrafts = { files: 42 }
      const deps = createDeps({
        getSettings: vi.fn().mockResolvedValue({ lastWorkspacePath: '/workspace/a' }),
        getWorkspaceState: vi.fn().mockResolvedValue(data),
        ownerKey: () => null,
      })
      expect((await restoreWorkspaceState(deps)).canPersistRuntime).toBe(false)
      expect(deps.hydrateTabs).not.toHaveBeenCalled()
      expect(deps.hydrateAgentConversations).not.toHaveBeenCalled()
      expect(deps.beginRestore).not.toHaveBeenCalled()
    },
  )

  it('uses only paths within the restored project for the tree and editor', async () => {
    const deps = createDeps({
      getSettings: vi.fn().mockResolvedValue({ lastWorkspacePath: '/a' }),
      getWorkspaceState: vi.fn().mockResolvedValue(
        snapshot('/a', {
          fileTree: { selectedPath: '/a/../b', expandedPaths: ['/a/sub', '/b', '/a/../b'] },
          editorDrafts: { files: { '/a/../b/doc': { text: 'foreign' }, '/a/doc': { text: 'ok' } } },
        }),
      ),
    })
    expect((await restoreWorkspaceState(deps)).canPersistRuntime).toBe(true)
    expect(deps.hydrateFileTree).toHaveBeenCalledWith({
      selectedPath: null,
      expandedPaths: ['/a/sub'],
    })
    expect(deps.hydrateEditorDrafts).toHaveBeenCalledWith(
      expect.objectContaining({ files: { '/a/doc': { text: 'ok' } } }),
    )
  })

  it('records redacted conversation counts before and after workspace scoping', async () => {
    const deps = createDeps({
      getSettings: vi.fn().mockResolvedValue({ lastWorkspacePath: '/workspace/a' } as any),
      getWorkspaceState: vi.fn().mockResolvedValue(
        snapshot('/workspace/a', {
          agentConversations: {
            activeConversationId: 'conversation-a',
            conversationOrder: ['conversation-a'],
            conversations: {
              'conversation-a': {
                id: 'conversation-a',
                runtime: { workspaceRef: { kind: 'local', path: '/workspace/a' } },
                messages: [{ role: 'user', rawText: 'private prompt' }],
              },
            },
          },
        }),
      ),
    })

    await restoreWorkspaceState(deps)

    const messages = getRendererDiagnosticLogSnapshot().entries.map((entry) => entry.message)
    expect(messages.some((message) => message.includes('snapshot-scoped'))).toBe(true)
    expect(messages.some((message) => message.includes('hydrate-applied'))).toBe(true)
    expect(messages.join('\n')).not.toContain('private prompt')
    expect(messages.join('\n')).not.toContain('conversation-a')
  })

  it('工作区快照为空时不回退到 global，避免未归档状态串入项目', async () => {
    const getWorkspaceState = vi
      .fn()
      .mockResolvedValueOnce(snapshot('/workspace/a', {}))
      .mockResolvedValueOnce(snapshot(null, { layout: { activePanel: 'files' } }))
    const deps = createDeps({
      getSettings: vi.fn().mockResolvedValue({ lastWorkspacePath: '/workspace/a' } as any),
      getWorkspaceState,
    })

    await restoreWorkspaceState(deps)

    expect(getWorkspaceState).toHaveBeenNthCalledWith(1, '/workspace/a')
    expect(getWorkspaceState).toHaveBeenCalledTimes(1)
    expect(deps.hydrateLayout).toHaveBeenCalledWith(undefined)
  })

  it('候选项目无效时只恢复 global，不读取失效项目快照', async () => {
    const deps = createDeps({
      getSettings: vi.fn().mockResolvedValue({ lastWorkspacePath: '/workspace/missing' } as any),
      resolveWorkspacePath: vi.fn().mockResolvedValue(null),
      initWorkspace: vi.fn().mockResolvedValue(null),
      getWorkspaceState: vi.fn().mockResolvedValue(snapshot(null, {})),
    })

    await restoreWorkspaceState(deps)

    expect(deps.initWorkspace).toHaveBeenCalledWith(null, expect.anything())
    expect(deps.getWorkspaceState).toHaveBeenCalledWith(null)
    expect(deps.getWorkspaceState).not.toHaveBeenCalledWith('/workspace/missing')
  })

  it('工作区快照为空时清空运行态，不保留上一个项目的内存种子', async () => {
    useBrowserStore.setState(
      {
        ...useBrowserStore.getInitialState(),
        tabs: {
          stale: {
            url: 'https://stale.example',
            urlInput: 'https://stale.example',
            viewMode: 'desktop',
            zoomMode: 'fit',
            zoomFactor: 1,
            history: ['https://stale.example'],
            historyIndex: 0,
            ready: false,
          },
        },
      },
      true,
    )
    useTabStore.setState(
      {
        ...useTabStore.getInitialState(),
        tabs: [{ id: 'stale-tab', type: 'browser', title: 'Stale', icon: '🌐' }],
        activeTabId: 'stale-tab',
      },
      true,
    )
    useEditorStore.setState(
      {
        ...useEditorStore.getInitialState(),
        files: {
          'virtual:stale': {
            savedContent: '',
            currentContent: 'stale draft',
            dirty: true,
            loading: false,
          },
        },
      },
      true,
    )
    useAgentStore.setState(useAgentStore.getInitialState(), true)
    const staleConversationId = useAgentStore.getState().createConversation({ activate: true })

    const deps = createDeps({
      getSettings: vi.fn().mockResolvedValue({ lastWorkspacePath: '/workspace/empty' } as any),
      getWorkspaceState: vi.fn().mockResolvedValue(snapshot('/workspace/empty', {})),
      hydrateBrowserTabs: (value) => useBrowserStore.getState().hydrateFromWorkspaceState(value),
      hydrateTabs: (value) => useTabStore.getState().hydrateFromWorkspaceState(value),
      hydrateEditorDrafts: (value) => useEditorStore.getState().hydrateFromWorkspaceState(value),
      hydrateAgentConversations: (value) =>
        useAgentStore.getState().hydrateFromWorkspaceState(value),
    })

    await restoreWorkspaceState(deps)

    expect(useBrowserStore.getState().tabs).toEqual({})
    expect(useTabStore.getState().tabs).toEqual([])
    expect(useEditorStore.getState().files).toEqual({})
    expect(useAgentStore.getState().activeConversationId).not.toBe(staleConversationId)
  })

  it('状态恢复失败时记录告警，但仍尝试恢复工作区', async () => {
    const deps = createDeps({
      getWorkspaceState: vi.fn().mockRejectedValue(new Error('state broken')),
    })

    const result = await restoreWorkspaceState(deps)

    expect(deps.warn).toHaveBeenCalledWith(
      '[WorkspaceBootstrap] 工作台状态读取失败:',
      expect.any(Error),
    )
    expect(deps.initWorkspace).toHaveBeenCalled()
    expect(deps.hydrateTabs).not.toHaveBeenCalled()
    expect(result.canPersistRuntime).toBe(false)
  })

  it('状态应用失败时禁止把部分恢复结果写回', async () => {
    const deps = createDeps({
      hydrateTabs: vi.fn(() => {
        throw new Error('invalid tabs')
      }),
    })

    const result = await restoreWorkspaceState(deps)

    expect(result.canPersistRuntime).toBe(false)
    expect(deps.warn).toHaveBeenCalledWith(
      '[WorkspaceBootstrap] 工作台状态应用失败:',
      expect.any(Error),
    )
  })

  it('工作区恢复失败时只记录告警，不抛出异常', async () => {
    const deps = createDeps({
      initWorkspace: vi.fn().mockRejectedValue(new Error('workspace missing')),
    })

    await expect(restoreWorkspaceState(deps)).resolves.toEqual({
      workspacePath: null,
      canPersistRuntime: true,
    })
    expect(deps.warn).toHaveBeenCalledWith(
      '[WorkspaceBootstrap] 工作区确认失败:',
      expect.any(Error),
    )
  })

  it('先确认并打开项目，再读取该项目自己的现场', async () => {
    const order: string[] = []
    const deps = createDeps({
      getSettings: vi.fn(async () => ({ lastWorkspacePath: '/workspace/a' }) as any),
      resolveWorkspacePath: vi.fn(async () => {
        order.push('resolve')
        return '/workspace/a'
      }),
      initWorkspace: vi.fn(async () => {
        order.push('open')
        return '/workspace/a'
      }),
      getWorkspaceState: vi.fn(async () => {
        order.push('read-state')
        return snapshot('/workspace/a', {})
      }),
    })

    await restoreWorkspaceState(deps)

    expect(order).toEqual(['resolve', 'open', 'read-state'])
  })

  it('重启后同时恢复工作会话 Tab 与对应会话数据', async () => {
    useTabStore.setState({ tabs: [], activeTabId: null })
    useAgentStore.setState(useAgentStore.getInitialState(), true)
    const now = Date.now()
    const conversationId = 'agent-work-restore'
    const workspacePath = '/workspace/cclink-studio'

    const deps = createDeps({
      getSettings: vi.fn().mockResolvedValue({ lastWorkspacePath: workspacePath } as any),
      getWorkspaceState: vi.fn().mockResolvedValue(
        snapshot(workspacePath, {
          tabs: {
            tabs: [
              {
                id: 'work-conversation-tab',
                type: 'conversation',
                title: '恢复后的工作会话',
                icon: '🤖',
                conversation: {
                  surface: 'workbench-tab',
                  runtime: {
                    location: 'local',
                    transport: 'local',
                    backend: 'cclink-studio-agent',
                    workspaceRef: {
                      kind: 'local',
                      path: workspacePath,
                    },
                  },
                  sessionId: conversationId,
                },
              },
            ],
            activeTabId: 'work-conversation-tab',
          },
          agentConversations: {
            conversations: {
              [conversationId]: {
                id: conversationId,
                title: '恢复后的工作会话',
                surface: 'workbench-tab',
                runtime: {
                  location: 'local',
                  transport: 'local',
                  backend: 'cclink-studio-agent',
                  workspaceRef: {
                    kind: 'local',
                    path: workspacePath,
                  },
                },
                messages: [
                  {
                    id: 'msg-restore',
                    role: 'user',
                    content: [{ type: 'text', text: '恢复这条工作消息' }],
                    rawText: '恢复这条工作消息',
                    timestamp: now,
                  },
                ],
                input: '未发送草稿不会恢复',
                loading: true,
                backendState: 'streaming',
                sessionId: 'runtime-session',
                streamingMessageId: 'streaming-message',
                lastCost: 0.2,
                scope: { kind: 'all' },
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
              },
            },
            conversationOrder: [conversationId],
            activeConversationId: conversationId,
          },
        }),
      ),
      hydrateTabs: (value) => useTabStore.getState().hydrateFromWorkspaceState(value),
      hydrateAgentConversations: (value) =>
        useAgentStore.getState().hydrateFromWorkspaceState(value),
    })

    await restoreWorkspaceState(deps)

    const tabState = useTabStore.getState()
    const agentState = useAgentStore.getState()
    const restoredTab = tabState.tabs[0]
    expect(tabState.activeTabId).toBe('work-conversation-tab')
    expect(resolveConversationTab(restoredTab)).toEqual({
      kind: 'local-agent',
      tabId: 'work-conversation-tab',
      conversationId,
    })
    expect(agentState.activeConversationId).toBe(conversationId)
    expect(agentState.conversations[conversationId].messages.at(-1)?.rawText).toBe(
      '恢复这条工作消息',
    )
    expect(agentState.conversations[conversationId].loading).toBe(true)
    expect(agentState.conversations[conversationId].backendState).toBe('connecting')
    expect(agentState.conversations[conversationId].streamingMessageId).toBe('streaming-message')
    expect(agentState.messages.at(-1)?.rawText).toBe('恢复这条工作消息')
  })
})
