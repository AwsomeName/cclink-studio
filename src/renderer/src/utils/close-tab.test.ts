import { useCustomNavigation } from '../features/personal-app/custom-navigation'
import { useWorkspaceStore } from '../stores/workspace-store'
import { setWorkspaceStatePath } from './workspace-state'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '../stores/agent-store'
import { useEditorStore } from '../stores/editor-store'
import { useTabStore } from '../stores/tab-store'
import {
  closeTabWithDraftPolicy,
  confirmExternalEditorsOnQuit,
  dirtyExternalEditors,
} from './close-tab'
import { registerMediaProjectDraft } from '../features/media-production/media-project-draft-registry'
import { registerEditorSaveGuard } from '../features/editor-save-guard'

beforeEach(() => {
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  setWorkspaceStatePath(null)
  vi.restoreAllMocks()
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useEditorStore.setState(useEditorStore.getInitialState(), true)
  useTabStore.setState({
    tabs: [{ id: 'browser', type: 'browser', title: '浏览器', icon: '🌐' }],
    activeTabId: 'browser',
  })
  vi.stubGlobal('window', {
    cclinkStudio: {
      dialog: {
        showMessageBox: vi.fn().mockResolvedValue({ response: 0 }),
      },
      terminal: {
        recordLifecycleEvent: vi.fn().mockResolvedValue({ success: true }),
        terminatePty: vi.fn().mockResolvedValue({ success: true }),
        inspectActivity: vi.fn().mockResolvedValue({ state: 'idle' }),
      },
      webResources: {
        cancelDraft: vi.fn().mockResolvedValue({
          success: true,
          data: { draftId: 'draft-1', cleaned: true },
        }),
      },
    },
  })
})

describe('closeTabWithDraftPolicy editor conflicts', () => {
  it('keeps the tab and draft when save reports an external conflict', async () => {
    const filePath = '/workspace/notes.md'
    useEditorStore.setState({
      files: {
        [filePath]: {
          savedContent: '# Old',
          currentContent: '# Unsaved draft',
          dirty: true,
          loading: false,
        },
      },
      pendingUpdates: [],
    })
    useTabStore.setState({
      tabs: [
        {
          id: 'markdown-editor',
          type: 'editor',
          title: 'notes.md',
          icon: '📝',
          filePath,
        },
      ],
      activeTabId: 'markdown-editor',
    })
    const saveFile = vi
      .spyOn(useEditorStore.getState(), 'saveFile')
      .mockResolvedValueOnce('conflict')

    expect(await closeTabWithDraftPolicy('markdown-editor')).toBe(false)
    expect(saveFile).toHaveBeenCalledWith(filePath)
    expect(useTabStore.getState().tabs).toHaveLength(1)
    expect(useEditorStore.getState().files[filePath]?.currentContent).toBe('# Unsaved draft')
  })

  it('keeps edits made while save-and-close is in flight', async () => {
    const filePath = '/workspace/notes.md'
    useEditorStore.setState({
      files: {
        [filePath]: {
          savedContent: '# Old',
          currentContent: '# Saving snapshot',
          dirty: true,
          loading: false,
          versionHash: 'old-hash',
        },
      },
      pendingUpdates: [],
    })
    useTabStore.setState({
      tabs: [
        {
          id: 'markdown-editor',
          type: 'editor',
          title: 'notes.md',
          icon: '📝',
          filePath,
        },
      ],
      activeTabId: 'markdown-editor',
    })

    let finishSave!: (value: {
      status: 'saved'
      snapshot: {
        path: string
        content: string
        size: number
        modifiedAt: number
        hash: string
      }
    }) => void
    const saveTextDocument = vi.fn(
      () =>
        new Promise<Parameters<typeof finishSave>[0]>((resolve) => {
          finishSave = resolve
        }),
    )
    ;(
      window.cclinkStudio as unknown as {
        fs: { saveTextDocument: typeof saveTextDocument }
      }
    ).fs = { saveTextDocument }

    const closePromise = closeTabWithDraftPolicy('markdown-editor')
    await vi.waitFor(() => expect(saveTextDocument).toHaveBeenCalledOnce())
    useEditorStore.getState().updateContent(filePath, '# Edited while saving')
    finishSave({
      status: 'saved',
      snapshot: {
        path: filePath,
        content: '# Saving snapshot',
        size: 17,
        modifiedAt: Date.now(),
        hash: 'saved-hash',
      },
    })

    await expect(closePromise).resolves.toBe(false)
    expect(useTabStore.getState().tabs).toHaveLength(1)
    expect(useEditorStore.getState().files[filePath]).toMatchObject({
      savedContent: '# Saving snapshot',
      currentContent: '# Edited while saving',
      dirty: true,
    })
  })

  it('keeps the renamed tab and draft when the path moves during the save guard', async () => {
    const oldPath = '/workspace/notes.md'
    const newPath = '/workspace/renamed.md'
    useEditorStore.setState({
      files: {
        [oldPath]: {
          savedContent: '# Old',
          currentContent: '# Unsaved draft',
          dirty: true,
          loading: false,
          versionHash: 'base-hash',
        },
      },
      pendingUpdates: [],
    })
    useTabStore.setState({
      tabs: [
        {
          id: 'markdown-editor',
          type: 'editor',
          title: 'notes.md',
          icon: '📝',
          filePath: oldPath,
        },
      ],
      activeTabId: 'markdown-editor',
    })

    let finishGuard!: () => void
    const guard = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishGuard = resolve
        }),
    )
    const unregister = registerEditorSaveGuard(oldPath, guard)
    const saveTextDocument = vi.fn()
    ;(
      window.cclinkStudio as unknown as {
        fs: { saveTextDocument: typeof saveTextDocument }
      }
    ).fs = { saveTextDocument }

    try {
      const closing = closeTabWithDraftPolicy('markdown-editor')
      await vi.waitFor(() => expect(guard).toHaveBeenCalledOnce())
      useEditorStore.getState().rebaseFilePaths(oldPath, newPath)
      useTabStore.getState().rebaseFilePaths(oldPath, newPath)
      finishGuard()

      await expect(closing).resolves.toBe(false)
      expect(saveTextDocument).not.toHaveBeenCalled()
      expect(useTabStore.getState().tabs).toEqual([
        expect.objectContaining({ id: 'markdown-editor', filePath: newPath }),
      ])
      expect(useEditorStore.getState().files[oldPath]).toBeUndefined()
      expect(useEditorStore.getState().files[newPath]).toMatchObject({
        currentContent: '# Unsaved draft',
        dirty: true,
      })
    } finally {
      unregister()
    }
  })

  it('serializes repeated save-and-close requests so the newer draft is saved last', async () => {
    const filePath = '/workspace/notes.md'
    useEditorStore.setState({
      files: {
        [filePath]: {
          savedContent: '# Old',
          currentContent: '# First draft',
          dirty: true,
          loading: false,
          versionHash: 'base-hash',
        },
      },
      pendingUpdates: [],
    })
    useTabStore.setState({
      tabs: [
        {
          id: 'markdown-editor',
          type: 'editor',
          title: 'notes.md',
          icon: '📝',
          filePath,
        },
      ],
      activeTabId: 'markdown-editor',
    })

    type SavedResult = {
      status: 'saved'
      snapshot: {
        path: string
        content: string
        size: number
        modifiedAt: number
        hash: string
      }
    }
    let finishFirst!: (value: SavedResult) => void
    let finishSecond!: (value: SavedResult) => void
    const saveTextDocument = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<SavedResult>((resolve) => {
            finishFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<SavedResult>((resolve) => {
            finishSecond = resolve
          }),
      )
    ;(
      window.cclinkStudio as unknown as {
        fs: { saveTextDocument: typeof saveTextDocument }
      }
    ).fs = { saveTextDocument }

    const firstClose = closeTabWithDraftPolicy('markdown-editor')
    await vi.waitFor(() => expect(saveTextDocument).toHaveBeenCalledOnce())
    useEditorStore.getState().updateContent(filePath, '# Newer draft')
    const secondClose = closeTabWithDraftPolicy('markdown-editor')

    expect(saveTextDocument).toHaveBeenCalledOnce()
    finishFirst({
      status: 'saved',
      snapshot: {
        path: filePath,
        content: '# First draft',
        size: 13,
        modifiedAt: 2,
        hash: 'first-hash',
      },
    })
    await expect(firstClose).resolves.toBe(false)
    await vi.waitFor(() => expect(saveTextDocument).toHaveBeenCalledTimes(2))
    expect(saveTextDocument).toHaveBeenLastCalledWith({
      filePath,
      content: '# Newer draft',
      expectedHash: 'first-hash',
    })

    finishSecond({
      status: 'saved',
      snapshot: {
        path: filePath,
        content: '# Newer draft',
        size: 13,
        modifiedAt: 3,
        hash: 'second-hash',
      },
    })
    await expect(secondClose).resolves.toBe(true)

    expect(useTabStore.getState().tabs).toHaveLength(0)
    expect(useEditorStore.getState().files[filePath]).toBeUndefined()
  })
})

describe('closeTabWithDraftPolicy conversation lifecycle', () => {
  it('关闭本地工作会话 Tab 只关闭视图，不删除会话', async () => {
    const conversationId = useAgentStore.getState().createConversation({
      surface: 'workbench-tab',
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
      },
    })
    useAgentStore.getState().addUserMessage('保留这条消息', conversationId)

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
    const tabId = useTabStore.getState().activeTabId!

    await closeTabWithDraftPolicy(tabId)

    expect(useTabStore.getState().tabs.some((tab) => tab.id === tabId)).toBe(false)
    expect(useAgentStore.getState().conversations[conversationId]).toBeDefined()
    expect(useAgentStore.getState().conversations[conversationId].messages.at(-1)?.rawText).toBe(
      '保留这条消息',
    )
  })
})

describe('closeTabWithDraftPolicy terminal lifecycle', () => {
  beforeEach(() => setWorkspaceStatePath('/workspace'))
  it('关闭 idle Terminal Tab 不弹确认', async () => {
    const runtime = {
      location: 'local' as const,
      transport: 'local' as const,
      backend: 'local-shell' as const,
      workspaceRef: { kind: 'local' as const, path: '/workspace' },
      cwd: '/workspace',
    }

    useTabStore.getState().openTab({
      type: 'terminal',
      title: 'Terminal',
      icon: '⌨️',
      terminal: {
        runtime,
        permissionPolicy: {
          mode: 'ask-risky-command',
          requireConfirmationFor: ['write', 'destructive', 'privileged', 'unknown'],
        },
        status: 'idle',
        closePolicy: 'terminate-process',
        sessionId: 'terminal-idle',
      },
    })
    const tabId = useTabStore.getState().activeTabId!

    await closeTabWithDraftPolicy(tabId)

    expect(window.cclinkStudio.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(window.cclinkStudio.terminal.recordLifecycleEvent).toHaveBeenCalledWith({
      terminalSessionId: 'terminal-idle',
      workspaceKey: '/workspace',
      kind: 'closed',
      message: 'Terminal 视图已关闭',
      runtime,
      permissionPolicy: {
        mode: 'ask-risky-command',
        requireConfirmationFor: ['write', 'destructive', 'privileged', 'unknown'],
      },
      closePolicy: 'terminate-process',
    })
    expect(useTabStore.getState().tabs.some((tab) => tab.id === tabId)).toBe(false)
  })

  it.each([
    { activity: 'idle', response: null, ended: true, closed: true },
    { activity: 'busy', response: 0, ended: true, closed: true },
    { activity: 'busy', response: 2, ended: false, closed: false },
    { activity: 'unknown', response: 1, ended: false, closed: true },
  ])('关闭本地 Terminal：$activity / $response', async ({ activity, response, ended, closed }) => {
    vi.mocked(window.cclinkStudio.terminal.inspectActivity).mockResolvedValueOnce({
      state: activity as 'idle' | 'busy' | 'unknown',
      command: 'pnpm dev',
    })
    if (response !== null)
      vi.mocked(window.cclinkStudio.dialog.showMessageBox).mockResolvedValueOnce({
        response,
        checkboxChecked: false,
      })
    useTabStore.getState().openTab({
      type: 'terminal',
      title: 'Terminal',
      icon: '⌨️',
      forceNew: true,
      terminal: {
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'local-shell',
          workspaceRef: { kind: 'local', path: '/workspace' },
        },
        permissionPolicy: { mode: 'ask-every-command', requireConfirmationFor: [] },
        status: 'running',
        closePolicy: 'terminate-process',
        sessionId: 'local-1',
      },
    })
    const tabId = useTabStore.getState().activeTabId!
    expect(await closeTabWithDraftPolicy(tabId)).toBe(closed)
    expect(window.cclinkStudio.dialog.showMessageBox).toHaveBeenCalledTimes(
      response === null ? 0 : 1,
    )
    expect(window.cclinkStudio.terminal.terminatePty).toHaveBeenCalledTimes(ended ? 1 : 0)
    expect(useTabStore.getState().tabs.some((tab) => tab.id === tabId)).toBe(!closed)
  })

  it('有命令在跑时可以把本地 Terminal 留在后台', async () => {
    vi.mocked(window.cclinkStudio.terminal.inspectActivity).mockResolvedValueOnce({ state: 'busy' })
    vi.mocked(window.cclinkStudio.dialog.showMessageBox).mockResolvedValueOnce({
      response: 1,
      checkboxChecked: false,
    })
    const runtime = {
      location: 'local' as const,
      transport: 'local' as const,
      backend: 'local-shell' as const,
      workspaceRef: {
        kind: 'local' as const,
        path: '/workspace',
      },
      cwd: '/workspace',
    }

    useTabStore.getState().openTab({
      type: 'terminal',
      title: 'Terminal',
      icon: '⌨️',
      terminal: {
        runtime,
        permissionPolicy: {
          mode: 'ask-every-command',
          requireConfirmationFor: [
            'read',
            'write',
            'network',
            'destructive',
            'privileged',
            'unknown',
          ],
        },
        status: 'running',
        closePolicy: 'terminate-process',
        sessionId: 'terminal-running',
      },
    })
    const tabId = useTabStore.getState().activeTabId!

    await closeTabWithDraftPolicy(tabId)

    expect(window.cclinkStudio.terminal.terminatePty).not.toHaveBeenCalled()
    expect(window.cclinkStudio.terminal.recordLifecycleEvent).toHaveBeenCalledWith({
      terminalSessionId: 'terminal-running',
      workspaceKey: '/workspace',
      kind: 'closed',
      message: 'Terminal 视图已关闭，进程保留',
      runtime,
      permissionPolicy: {
        mode: 'ask-every-command',
        requireConfirmationFor: [
          'read',
          'write',
          'network',
          'destructive',
          'privileged',
          'unknown',
        ],
      },
      closePolicy: 'terminate-process',
    })
    expect(useTabStore.getState().tabs.some((tab) => tab.id === tabId)).toBe(false)
  })

  it('关闭 running 远程 Terminal 时可明确终止远程 PTY', async () => {
    const runtime = {
      location: 'remote' as const,
      transport: 'cclink' as const,
      backend: 'remote-shell' as const,
      workspaceRef: {
        kind: 'remote' as const,
        transport: 'cclink' as const,
        endpointId: 'agent-1',
        workspaceId: 'workspace-1',
        path: '/srv/project',
      },
      cwd: '/srv/project',
      endpointId: 'agent-1',
    }
    useWorkspaceStore.getState().commitActiveWorkspace(runtime.workspaceRef)
    useTabStore.getState().openTab({
      type: 'terminal',
      title: '远程 Terminal',
      icon: '⌨️',
      terminal: {
        runtime,
        permissionPolicy: {
          mode: 'ask-risky-command',
          requireConfirmationFor: ['write', 'destructive', 'privileged', 'unknown'],
        },
        status: 'running',
        closePolicy: 'keep-running',
        sessionId: 'remote-terminal-running',
      },
    })
    const tabId = useTabStore.getState().activeTabId!

    expect(await closeTabWithDraftPolicy(tabId)).toBe(true)
    expect(window.cclinkStudio.terminal.terminatePty).toHaveBeenCalledWith(
      'remote-terminal-running',
    )
    expect(useTabStore.getState().tabs.some((tab) => tab.id === tabId)).toBe(false)
  })
})

describe('closeTabWithDraftPolicy scheduled task drafts', () => {
  it('keeps a dirty scheduled task open when the user continues editing', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'scheduled-task',
          type: 'scheduled-task',
          title: '每周工作总结',
          icon: '🕒',
          dirty: true,
          workspaceRef: { kind: 'local', path: '/workspace' },
          scheduledTask: { taskId: null, draftKey: 'draft-1' },
        },
      ],
      activeTabId: 'scheduled-task',
    })
    vi.mocked(window.cclinkStudio.dialog.showMessageBox).mockResolvedValueOnce({
      response: 1,
      checkboxChecked: false,
    })

    expect(await closeTabWithDraftPolicy('scheduled-task')).toBe(false)
    expect(useTabStore.getState().tabs).toHaveLength(1)
  })

  it('closes a dirty scheduled task only after explicit discard', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'scheduled-task',
          type: 'scheduled-task',
          title: '每周工作总结',
          icon: '🕒',
          dirty: true,
          workspaceRef: { kind: 'local', path: '/workspace' },
          scheduledTask: { taskId: '11111111-1111-4111-8111-111111111111', draftKey: 'task-1' },
        },
      ],
      activeTabId: 'scheduled-task',
    })

    expect(await closeTabWithDraftPolicy('scheduled-task')).toBe(true)
    expect(useTabStore.getState().tabs).toHaveLength(0)
  })
})

describe('closeTabWithDraftPolicy media project drafts', () => {
  it('keeps a dirty media project open when saving fails', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'media-project',
          type: 'media-production',
          title: '产品发布',
          icon: '🎬',
          dirty: true,
          workspaceRef: { kind: 'local', path: '/workspace' },
          mediaProject: { projectId: '11111111-1111-4111-8111-111111111111' },
        },
      ],
      activeTabId: 'media-project',
    })
    const save = vi.fn(async () => false)
    const unregister = registerMediaProjectDraft('media-project', { save })

    expect(await closeTabWithDraftPolicy('media-project')).toBe(false)
    expect(save).toHaveBeenCalledOnce()
    expect(useTabStore.getState().tabs).toHaveLength(1)
    unregister()
  })

  it('discards a dirty media project only after explicit confirmation', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'media-project',
          type: 'media-production',
          title: '产品发布',
          icon: '🎬',
          dirty: true,
          workspaceRef: { kind: 'local', path: '/workspace' },
          mediaProject: { projectId: '11111111-1111-4111-8111-111111111111' },
        },
      ],
      activeTabId: 'media-project',
    })
    const save = vi.fn(async () => true)
    const unregister = registerMediaProjectDraft('media-project', { save })
    vi.mocked(window.cclinkStudio.dialog.showMessageBox).mockResolvedValueOnce({ response: 1 })

    expect(await closeTabWithDraftPolicy('media-project')).toBe(true)
    expect(save).not.toHaveBeenCalled()
    expect(useTabStore.getState().tabs).toHaveLength(0)
    unregister()
  })
})

describe('closeTabWithDraftPolicy website-account drafts', () => {
  it('closes one shared popup without clearing the still-used login environment', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'source',
          type: 'browser',
          title: '博客园',
          icon: '🌐',
          workspaceRef: { kind: 'local', path: '/workspace' },
          browserProfile: 'web-draft-profile',
          webResourceDraftRef: { draftId: 'draft-1' },
        },
        {
          id: 'popup',
          type: 'browser',
          title: '博客园登录',
          icon: '🌐',
          workspaceRef: { kind: 'local', path: '/workspace' },
          browserProfile: 'web-draft-profile',
          webResourceDraftRef: { draftId: 'draft-1' },
        },
      ],
      activeTabId: 'popup',
    })

    expect(await closeTabWithDraftPolicy('popup')).toBe(true)
    expect(window.cclinkStudio.webResources.cancelDraft).not.toHaveBeenCalled()
    expect(useTabStore.getState().tabs).toEqual([expect.objectContaining({ id: 'source' })])
  })

  it('cleans the isolated draft before closing its Browser Tab', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'web-draft-tab',
          type: 'browser',
          title: '未保存的网站账号',
          icon: '🌐',
          workspaceRef: { kind: 'local', path: '/workspace' },
          browserProfile: 'web-draft-profile',
          webResourceDraftRef: { draftId: 'draft-1' },
        },
      ],
      activeTabId: 'web-draft-tab',
    })

    expect(await closeTabWithDraftPolicy('web-draft-tab')).toBe(true)
    expect(window.cclinkStudio.webResources.cancelDraft).toHaveBeenCalledWith({
      workspaceRef: { kind: 'local', path: '/workspace' },
      draftId: 'draft-1',
      tabId: 'web-draft-tab',
    })
    expect(useTabStore.getState().tabs).toHaveLength(0)
  })
})

it('keeps a virtual draft if more text was typed during save and close', async () => {
  const key = 'virtual:d'
  useEditorStore.getState().initVirtualFile(key, '初稿')
  useTabStore.setState({
    tabs: [{ id: 'd', title: '未命名.md', icon: '', type: 'editor' }],
    activeTabId: 'd',
  })
  Object.assign(window.cclinkStudio.dialog, {
    showSaveDialog: async () => ({ canceled: false, filePath: '/p/d.md' }),
  })
  const saveMarkdownDocumentAs = vi.fn(async () => {
    useEditorStore.getState().updateContent(key, '初稿+补充')
    return { status: 'saved' }
  })
  Object.assign(window.cclinkStudio, { fs: { saveMarkdownDocumentAs } })
  expect(await closeTabWithDraftPolicy('d')).toBe(false)
  expect(saveMarkdownDocumentAs).toHaveBeenCalledWith(
    expect.objectContaining({ targetPath: '/p/d.md', content: '初稿' }),
  )
  expect(useEditorStore.getState().files[key]).toMatchObject({
    currentContent: '初稿+补充',
    dirty: true,
  })
  expect(useTabStore.getState().activeTabId).toBe('d')
})

it('keeps an independent legacy application tab when the user returns to a dirty form', async () => {
  const root = '/workspace'
  const workspace = vi
    .fn()
    .mockResolvedValueOnce({ dirty: true })
    .mockResolvedValueOnce({ dirty: false })
  Object.assign(window.cclinkStudio, { personalApp: { workspace } })
  useTabStore.setState({
    tabs: [
      {
        id: 'app',
        title: '项目自定义应用',
        icon: '◫',
        workspaceRef: { kind: 'local', path: root },
        type: 'workspace-frontend',
        frontendId: 'legacy',
      },
    ],
    activeTabId: 'app',
  })
  useCustomNavigation.setState({
    current: {
      root,
      generation: 1,
      instance: 'one',
      busy: false,
      state: { mode: 'live' },
      go: vi.fn(),
      serviceAction: vi.fn(),
    },
  })
  try {
    expect(await closeTabWithDraftPolicy('app')).toBe(false)
    expect(useTabStore.getState().activeTabId).toBe('app')
    expect(workspace).toHaveBeenCalledWith({
      workspacePath: root,
      instance: 'one',
      action: 'checkAppLeave',
    })
    expect(await closeTabWithDraftPolicy('app')).toBe(true)
  } finally {
    useCustomNavigation.setState({ current: undefined })
  }
})

it('does not apply an earlier discard decision to a restored tab with the same id', async () => {
  const store = useWorkspaceStore.getState()
  const a = { kind: 'local' as const, path: '/a' }
  store.commitActiveWorkspace(a)
  const tab = {
    type: 'scheduled-task' as const,
    id: 'same',
    icon: 'T',
    title: 'A',
    dirty: true,
    workspaceRef: a,
  }
  useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
  vi.mocked(window.cclinkStudio.dialog.showMessageBox).mockImplementationOnce(async () => {
    store.commitActiveWorkspace({ kind: 'local', path: '/b' })
    store.commitActiveWorkspace(a)
    useTabStore.setState({ tabs: [{ ...tab, title: 'new' }] })
    return { response: 0, checkboxChecked: false }
  })
  expect(await closeTabWithDraftPolicy(tab.id)).toBe(false)
  expect(useTabStore.getState().tabs[0]?.title).toBe('new')
})

it('defers discarding external edits until the last quit decision and retains missing drafts', async () => {
  const paths = ['/private/a.md', '/private/b.md']
  useTabStore.setState({
    tabs: paths.map((filePath, index) => ({
      id: filePath,
      title: filePath,
      filePath,
      icon: '',
      localExternal: true,
      type: index ? 'file-preview' : 'editor',
      localOpenError: index ? 'missing' : undefined,
    })),
  })
  useEditorStore.setState({
    files: Object.fromEntries(
      paths.map((path) => [
        path,
        {
          savedContent: 'old',
          currentContent: 'dirty',
          dirty: true,
          loading: false,
        },
      ]),
    ),
  })
  const ask = vi.mocked(window.cclinkStudio.dialog.showMessageBox)
  ask.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 2 })
  expect(await confirmExternalEditorsOnQuit(dirtyExternalEditors())).toBe(false)
  expect(dirtyExternalEditors()).toHaveLength(2)
  ask.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 })
  expect(await confirmExternalEditorsOnQuit(dirtyExternalEditors())).toBe(true)
  expect(useEditorStore.getState().files[paths[0]].currentContent).toBe('old')
  expect(useEditorStore.getState().files[paths[1]].currentContent).toBe('dirty')
  expect(useTabStore.getState().tabs).toHaveLength(2)
})

it('does not discard the source draft when closing a missing HTML preview', async () => {
  const filePath = '/private/draft.html'
  const base = {
    title: 'draft.html',
    filePath,
    icon: '',
    localExternal: true as const,
    type: 'file-preview' as const,
    localOpenError: 'missing',
  }
  useTabStore.setState({
    tabs: [
      { ...base, id: 'preview', localOriginalType: 'browser' },
      { ...base, id: 'source', localOriginalType: 'editor' },
    ],
    activeTabId: 'preview',
  })
  useEditorStore.setState({
    files: {
      [filePath]: { savedContent: 'old', currentContent: 'keep', dirty: true, loading: false },
    },
  })
  expect(dirtyExternalEditors().map((tab) => tab.id)).toEqual(['source'])
  expect(await closeTabWithDraftPolicy('preview')).toBe(true)
  expect(useEditorStore.getState().files[filePath].currentContent).toBe('keep')
  expect(dirtyExternalEditors().map((tab) => tab.id)).toEqual(['source'])
})
