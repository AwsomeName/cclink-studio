import { beginWorkspaceRuntimeTransition } from '../utils/workspace-transition'
import type { EditorApiContract } from '@shared/ipc/editor'
import { listenForRelocations } from '../bootstrap/use-editor-agent-requests'
import { recoverPendingFileRelocations } from '../features/file-relocation/file-relocation-transition'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceStateSnapshot } from '@shared/ipc/workspace-state'
import { useAgentStore } from './agent-store'
import { useBrowserStore } from './browser-store'
import { useEditorStore } from './editor-store'
import { LINK_AUTH_REQUIRED_TREE_MESSAGE, useFsStore } from './fs-store'
import { useOpenProjectsStore } from './open-projects-store'
import { useSettingsStore } from './settings-store'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import { useTabStore } from './tab-store'
import { useWorkspaceStore } from './workspace-store'
import { setWorkspaceStateOwnerKey, setWorkspaceStatePath } from '../utils/workspace-state'
import { toLocalFileUrl } from '../utils/html-files'
import {
  createWorkspaceBootstrapDeps,
  restoreWorkspaceState,
} from '../bootstrap/use-workspace-bootstrap'
import { buildAgentConversationWorkspaceSnapshot } from '../features/agent-conversations/conversation-workspace-state'
import { createAgentConversationState } from '../features/agent-conversations/conversation-state'

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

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

describe('fs-store workspace switching', () => {
  const localStorageData = new Map<string, string>()

  beforeEach(() => {
    localStorageData.clear()
    vi.stubGlobal('window', {
      cclinkStudio: {
        fs: {
          readDir: vi.fn().mockResolvedValue([]),
          authorizeLinkedDirectory: vi.fn().mockResolvedValue(true),
          beginFileRelocation: vi.fn().mockResolvedValue(undefined),
          markFileRelocationCommitted: vi.fn().mockResolvedValue(undefined),
          completeFileRelocation: vi.fn().mockResolvedValue(undefined),
          listPendingFileRelocations: vi.fn().mockResolvedValue([]),
          isDirectory: vi.fn().mockResolvedValue(true),
          rename: vi.fn().mockResolvedValue(undefined),
          move: vi.fn().mockResolvedValue(undefined),
          copyFileToClipboard: vi.fn().mockResolvedValue(1),
          pasteFiles: vi.fn().mockResolvedValue(null),
          copyEntry: vi.fn().mockResolvedValue({
            sourcePath: '/Users/apple/project/source',
            destinationPath: '/Users/apple/project/source 副本',
          }),
          mkdir: vi.fn().mockResolvedValue(undefined),
          writeFile: vi.fn().mockResolvedValue(undefined),
          createFile: vi.fn().mockResolvedValue(undefined),
          watchDir: vi.fn().mockResolvedValue(vi.fn()),
        },
        workspaceState: {
          setActiveLocalWorkspace: vi.fn(async (workspacePath: string | null) => ({
            success: true,
            activeWorkspace: { workspacePath, generation: 1 },
          })),
          resolveLocalWorkspace: vi.fn(async (path: string) => ({
            valid: true,
            workspacePath: path,
          })),
          get: vi.fn(),
          setSection: vi.fn().mockResolvedValue({ success: true }),
          listLocalWorkspaces: vi.fn().mockResolvedValue([]),
        },
        settings: {
          getAll: vi.fn().mockResolvedValue({ lastWorkspacePath: '', recentWorkspacePaths: [] }),
          set: vi.fn().mockResolvedValue({ success: true }),
        },
        dialog: {
          showOpenDialog: vi.fn().mockResolvedValue({ canceled: true, filePaths: [] }),
        },
        browser: {
          navigate: vi.fn().mockResolvedValue(undefined),
        },
      },
    })
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => localStorageData.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        localStorageData.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        localStorageData.delete(key)
      }),
      clear: vi.fn(() => localStorageData.clear()),
    })
    useAgentStore.setState(useAgentStore.getInitialState(), true)
    useBrowserStore.setState(useBrowserStore.getInitialState(), true)
    useEditorStore.setState(useEditorStore.getInitialState(), true)
    useFsStore.setState(useFsStore.getInitialState(), true)
    useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState(), true)
    useTabStore.setState(useTabStore.getInitialState(), true)
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
    setWorkspaceStatePath(null)
    setWorkspaceStateOwnerKey('local:owner-1')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    setWorkspaceStatePath(null)
    setWorkspaceStateOwnerKey(null)
  })

  it('leaves errors alone when the picker is busy or superseded', async () => {
    useFsStore.setState({ loading: true, error: 'busy' })
    expect(await useFsStore.getState().openWorkspacePicker()).toBe(false)
    expect(useFsStore.getState().error).toBe('busy')
    useFsStore.setState({ loading: false })
    vi.mocked(window.cclinkStudio.dialog.showOpenDialog).mockResolvedValue({
      canceled: false,
      filePaths: ['/old'],
    })
    const pending = useFsStore.getState().openWorkspacePicker()
    beginWorkspaceRuntimeTransition()
    useFsStore.setState({ error: 'new' })
    expect(await pending).toBe(false)
    expect(useFsStore.getState()).toMatchObject({
      error: 'new',
      picking: false,
      switchingPath: null,
    })
    expect(window.cclinkStudio.fs.readDir).not.toHaveBeenCalled()
  })
  it.each(['picker', 'recent'] as const)(
    'releases the original %s token and remembers the canonical path before expansion',
    async (entry) => {
      const api = window.cclinkStudio
      vi.mocked(api.dialog.showOpenDialog).mockResolvedValue({
        canceled: false,
        filePaths: ['/alias'],
      })
      vi.mocked(api.workspaceState.resolveLocalWorkspace).mockResolvedValue({
        valid: true,
        workspacePath: '/root',
      })
      vi.mocked(api.workspaceState.get).mockResolvedValue(
        snapshot('/root', { fileTree: { expandedPaths: ['/root/a'], selectedPath: null } }),
      )
      const gate = deferred<[]>()
      const read = api.fs.readDir as ReturnType<typeof vi.fn>
      read
        .mockResolvedValueOnce([{ name: 'a', path: '/root/a', type: 'directory' }])
        .mockReturnValueOnce(gate.promise)
      const pending =
        entry === 'picker'
          ? useFsStore.getState().openWorkspacePicker()
          : useFsStore.getState().openRecentWorkspace('/alias')
      try {
        await vi.waitFor(() => expect(read).toHaveBeenCalledWith('/root/a'))
        // A recent project is usable as soon as it shows, while its folders still expand.
        expect(useFsStore.getState().switchingPath).toBe(entry === 'picker' ? '/root' : null)
        // A later switch owns the flag; this one finishing must not clear it.
        if (entry === 'recent') useFsStore.setState({ switchingPath: '/alias' })
        expect(localStorageData.get('cclink-studio-recent-workspaces')).toContain('/root')
      } finally {
        gate.resolve([])
      }
      expect(await pending).toBe(true)
      expect(useFsStore.getState()).toMatchObject({
        workspacePath: '/root',
        switchingPath: entry === 'picker' ? null : '/alias',
        loading: false,
        picking: false,
      })
    },
  )
  it.each([
    ['picker', false, true, '无法记住此工作空间，下次启动需重新选择'],
    ['picker', true, false, 'rejected'],
    ['recent', false, true, null],
    ['recent', true, true, null],
  ] as const)(
    'preserves %s persistence semantics (reject=%s)',
    async (entry, reject, success, error) => {
      const api = window.cclinkStudio
      vi.mocked(api.dialog.showOpenDialog).mockResolvedValue({
        canceled: false,
        filePaths: ['/target'],
      })
      vi.mocked(api.workspaceState.get).mockResolvedValue(snapshot('/target', {}))
      const save = api.settings.set as ReturnType<typeof vi.fn>
      if (reject) save.mockRejectedValue(Error('rejected'))
      else save.mockResolvedValue({ success: false })
      expect(
        await (entry === 'picker'
          ? useFsStore.getState().openWorkspacePicker()
          : useFsStore.getState().openRecentWorkspace('/target')),
      ).toBe(success)
      expect(useFsStore.getState()).toMatchObject({
        error,
        workspacePath: '/target',
        switchingPath: null,
      })
    },
  )
  it('restores sibling folders together and waits for parents before nested reads', async () => {
    const root = '/Users/apple/project'
    const folder = (path: string) => ({ path, name: path.split('/').at(-1), type: 'directory' })
    const a = root + '/a'
    const b = root + '/b'
    const child = a + '/child'
    const gate = deferred<unknown[]>()
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockImplementation(async (path: string) => {
      if (path === root) return [folder(a), folder(b)]
      if (path === a) return gate.promise
      return []
    })
    useFsStore.setState({ workspacePath: root, expandedPaths: [child, a, b] })
    const refresh = useFsStore.getState().refreshWorkspace()
    try {
      await vi.waitFor(() => expect(readDir).toHaveBeenCalledWith(b))
      expect(readDir).not.toHaveBeenCalledWith(child)
    } finally {
      gate.resolve([folder(child)])
      await refresh
    }
    expect(readDir).toHaveBeenCalledWith(child)
    expect(useFsStore.getState().tree).toMatchObject([
      { path: a, children: [{ path: child, expanded: true, children: [] }] },
      { path: b, expanded: true, children: [] },
    ])
  })

  it('replays every title, Markdown snapshot, nested resource and browser URL in one journal entry', async () => {
    const root = '/Users/apple/project'
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: root } })
    await useFsStore.getState().setWorkspace(root)
    const moves = Array.from({ length: 12 }, (_, i) => ({
      sourcePath: root + '/old' + i + '.md',
      targetPath: root + '/new' + i + '.md',
    }))
    const directory = { sourcePath: root + '/before', targetPath: root + '/after' }
    const html = directory.sourcePath + '/index.html'
    for (const move of moves)
      useTabStore
        .getState()
        .openTab({ type: 'editor', filePath: move.sourcePath, title: 'old', icon: 'doc' })
    useTabStore
      .getState()
      .openTab({ type: 'browser', filePath: html, title: 'preview', icon: 'browser' })
    const browser = useTabStore.getState().tabs.at(-1)!
    useBrowserStore.getState().ensureTab(browser.id, toLocalFileUrl(html))
    useAgentStore.getState().addMountedResource({
      id: 'file:' + html,
      kind: 'file',
      label: 'index.html',
      detail: html,
      ref: { type: 'file', path: html },
    })
    useEditorStore.setState({
      files: {
        [moves[1].sourcePath]: {
          currentContent: 'old',
          savedContent: 'old',
          dirty: false,
          loading: false,
        },
      },
    })
    window.cclinkStudio.fs.readTextDocument = vi.fn(async (path) => ({
      path,
      content: 'new snapshot',
      hash: 'version',
      size: 12,
      modifiedAt: 1,
    }))
    vi.mocked(window.cclinkStudio.fs.listPendingFileRelocations).mockResolvedValue([
      {
        operationId: 'file-relocation-100-3',
        state: 'disk-committed',
        workspacePath: root,
        moves: [...moves, directory],
        createdAt: 1,
        updatedAt: 2,
      },
    ])
    const result = await recoverPendingFileRelocations(root)
    expect(result).toEqual({ recovered: 1, conflicts: 0, pending: 0 })
    for (const move of moves)
      expect(useTabStore.getState().tabs).toContainEqual(
        expect.objectContaining({
          filePath: move.targetPath,
          title: move.targetPath.split('/').at(-1),
        }),
      )
    expect(useEditorStore.getState().files[moves[1].targetPath].savedContent).toBe('new snapshot')
    const next = directory.targetPath + '/index.html'
    expect(window.cclinkStudio.browser.navigate).toHaveBeenCalledWith(
      browser.id,
      toLocalFileUrl(next),
    )
    const agent = useAgentStore.getState()
    expect(agent.conversations[agent.activeConversationId].mountedResources[0].ref).toMatchObject({
      path: next,
    })
    expect(window.cclinkStudio.fs.completeFileRelocation).toHaveBeenCalledOnce()
  })

  it('rejects dirty source, descendants, conflicting targets and saved inactive-workspace drafts before locking', async () => {
    const root = '/workspace'
    useFsStore.setState({ workspacePath: root })
    const reply = vi.fn(async () => {})
    const prepare = vi.fn<EditorApiContract['onRelocationPrepareRequest']>(() => vi.fn())
    const dispose = listenForRelocations({
      onRelocationPrepareRequest: prepare,
      onRelocationCommitRequest: () => vi.fn(),
      onRelocationAbort: () => vi.fn(),
      relocationPrepareResult: reply,
    } as unknown as EditorApiContract)
    const file = { savedContent: 'old', currentContent: 'draft', loading: false, dirty: true }
    for (const [path, state] of [
      ['/workspace/src', file],
      ['/workspace/src/child', file],
      ['/workspace/dst', { ...file, dirty: false, externalContent: 'changed' }],
      ['/workspace/src/pending', { ...file, dirty: false, saving: true }],
    ] as const) {
      useEditorStore.setState({ files: { [path]: state } })
      await prepare.mock.calls[0][0]({
        id: 'a',
        workspacePath: root,
        sourcePaths: [root + '/src'],
        targetPaths: [root + '/dst'],
      })
      expect(reply).toHaveBeenLastCalledWith({ id: 'a', ok: false, dirtyPaths: [path] })
    }
    useEditorStore.setState({ files: {} })
    useFsStore.setState({ workspacePath: '/other' })
    vi.mocked(window.cclinkStudio.workspaceState.get).mockResolvedValue(
      snapshot(root, { editorDrafts: { files: { [root + '/src']: file } } }),
    )
    await prepare.mock.calls[0][0]({
      id: 'b',
      workspacePath: root,
      sourcePaths: [root + '/src'],
      targetPaths: [root + '/dst'],
    })
    expect(reply).toHaveBeenLastCalledWith({ id: 'b', ok: false, dirtyPaths: [root + '/src'] })
    dispose()
  })

  it('expands a linked directory only after approval and shows read failures inline', async () => {
    const workspacePath = '/Users/apple/project'
    const path = `${workspacePath}/notes`
    useFsStore.setState({
      workspacePath,
      tree: [{ name: 'notes', path, type: 'directory', symbolicLink: { target: '/outside' } }],
      expandedPaths: [],
    })
    vi.mocked(window.cclinkStudio.fs.authorizeLinkedDirectory).mockResolvedValueOnce(false)
    await useFsStore.getState().toggleDir(path)
    expect(useFsStore.getState().tree[0].expanded).toBeFalsy()
    expect(window.cclinkStudio.fs.readDir).not.toHaveBeenCalled()
    vi.mocked(window.cclinkStudio.fs.readDir).mockRejectedValueOnce(
      new Error('OUTSIDE_WORKSPACE: target changed'),
    )
    await useFsStore.getState().toggleDir(path)
    expect(useFsStore.getState().tree[0].loadError).toContain('target changed')
    expect(useFsStore.getState().error).toBeNull()
    await useFsStore.getState().toggleDir(path)
    await useFsStore.getState().toggleDir(path)
    expect(useFsStore.getState().tree[0].loadError).toBeUndefined()
    expect(useFsStore.getState().tree[0].children).toEqual([])
  })

  it('re-probes a broken linked directory before failing so a fixed target recovers on click', async () => {
    const workspacePath = '/Users/apple/project'
    const path = `${workspacePath}/研发日记`
    useFsStore.setState({
      workspacePath,
      tree: [
        {
          name: '研发日记',
          path,
          type: 'directory',
          symbolicLink: { error: '链接目标不存在', rawTarget: '/Users/apple/notes/研发日记' },
        },
      ],
      expandedPaths: [],
    })
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockImplementation((dir: string) => {
      if (dir === workspacePath) {
        return Promise.resolve([
          {
            name: '研发日记',
            path,
            type: 'directory',
            symbolicLink: { target: '/Users/apple/notes/研发日记' },
            size: 0,
            modifiedAt: 1,
          },
        ])
      }
      return Promise.resolve([
        {
          name: 'note.md',
          path: `${path}/note.md`,
          type: 'file',
          extension: '.md',
          size: 0,
          modifiedAt: 1,
        },
      ])
    })

    await useFsStore.getState().toggleDir(path)

    expect(readDir).toHaveBeenCalledWith(workspacePath)
    expect(window.cclinkStudio.fs.authorizeLinkedDirectory).toHaveBeenCalledWith(path)
    expect(useFsStore.getState().tree[0]?.expanded).toBe(true)
    expect(useFsStore.getState().tree[0]?.symbolicLink).toEqual({
      target: '/Users/apple/notes/研发日记',
    })
    expect(useFsStore.getState().tree[0]?.children).toEqual([
      expect.objectContaining({ name: 'note.md' }),
    ])
    expect(useFsStore.getState().tree[0]?.loadError).toBeUndefined()
  })

  it('turns a restored link whose grant expired into a re-authorization prompt instead of a raw IPC error', async () => {
    const workspacePath = '/Users/apple/project'
    const path = `${workspacePath}/研发日记`
    const child = `${path}/机器人`
    useFsStore.setState({
      workspacePath,
      tree: [
        {
          name: '研发日记',
          path,
          type: 'directory',
          symbolicLink: { target: '/outside' },
          expanded: true,
        },
      ],
      expandedPaths: [path, child],
    })
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockImplementation((dir: string) =>
      Promise.resolve(
        dir === path
          ? [{ name: '机器人', path: child, type: 'directory', size: 0, modifiedAt: 1 }]
          : [],
      ),
    )
    // 恢复路径（refreshDir）失败：提示挂在链接节点上，而不是暴露原始 IPC 错误
    readDir.mockRejectedValueOnce(
      new Error(
        `Error invoking remote method 'fs:readDir': Error: OUTSIDE_WORKSPACE: LINK_AUTH_REQUIRED: 链接目录需要重新授权: ${path}`,
      ),
    )
    await useFsStore.getState().refreshDir(path)
    expect(useFsStore.getState().tree[0].loadError).toBe(LINK_AUTH_REQUIRED_TREE_MESSAGE)
    expect(useFsStore.getState().tree[0].expanded).toBe(true)

    // 点击已展开的失效链接：发起授权而不是折叠，授权后恢复子目录展开状态
    await useFsStore.getState().toggleDir(path)
    expect(window.cclinkStudio.fs.authorizeLinkedDirectory).toHaveBeenCalledWith(path)
    const node = useFsStore.getState().tree[0]
    expect(node.expanded).toBe(true)
    expect(node.loadError).toBeUndefined()
    expect(node.children).toEqual([expect.objectContaining({ path: child, expanded: true })])
    expect(readDir).toHaveBeenCalledWith(child)
    expect(useFsStore.getState().linkGrantVersion).toBe(1)
  })

  it('keeps the expired-link prompt when the user cancels re-authorization', async () => {
    const workspacePath = '/Users/apple/project'
    const path = `${workspacePath}/研发日记`
    useFsStore.setState({
      workspacePath,
      tree: [
        {
          name: '研发日记',
          path,
          type: 'directory',
          symbolicLink: { target: '/outside' },
          expanded: true,
          loadError: LINK_AUTH_REQUIRED_TREE_MESSAGE,
        },
      ],
      expandedPaths: [path],
    })
    vi.mocked(window.cclinkStudio.fs.authorizeLinkedDirectory).mockResolvedValueOnce(false)
    await useFsStore.getState().toggleDir(path)
    expect(useFsStore.getState().tree[0]).toMatchObject({
      expanded: true,
      loadError: LINK_AUTH_REQUIRED_TREE_MESSAGE,
    })
    expect(useFsStore.getState().expandedPaths).toEqual([path])
    expect(window.cclinkStudio.fs.readDir).not.toHaveBeenCalled()
    expect(useFsStore.getState().linkGrantVersion).toBe(0)
  })

  it('does not expand a stale directory after switching during approval', async () => {
    const approval = deferred<boolean>()
    const path = '/Users/apple/project/notes'
    useFsStore.setState({
      workspacePath: '/Users/apple/project',
      tree: [{ name: 'notes', path, type: 'directory', symbolicLink: { target: '/outside' } }],
      expandedPaths: [],
    })
    vi.mocked(window.cclinkStudio.fs.authorizeLinkedDirectory).mockReturnValueOnce(approval.promise)
    const pending = useFsStore.getState().toggleDir(path)
    useFsStore.setState({ workspacePath: '/Users/apple/other', tree: [], expandedPaths: [] })
    approval.resolve(true)
    await pending
    expect(useFsStore.getState().tree).toEqual([])
    expect(window.cclinkStudio.fs.readDir).not.toHaveBeenCalled()
  })

  it('renames a directory link ending in .md as an entry instead of a Markdown resource group', async () => {
    const workspacePath = '/Users/apple/project'
    const path = `${workspacePath}/notes.md`
    useFsStore.setState({
      workspacePath,
      tree: [{ name: 'notes.md', path, type: 'directory', symbolicLink: { target: '/outside' } }],
      expandedPaths: [],
    })
    window.cclinkStudio.fs.relocateMarkdownDocument = vi.fn()
    await useFsStore.getState().confirmRename(path, 'renamed.md')
    expect(window.cclinkStudio.fs.rename).toHaveBeenCalledWith(path, `${workspacePath}/renamed.md`)
    expect(window.cclinkStudio.fs.relocateMarkdownDocument).not.toHaveBeenCalled()
  })

  it.each(['switch', 'return', 'owner', 'owner-return'])(
    'ignores stale tree operations after %s',
    async (change) => {
      const root = '/project'
      const activate = (path: string) =>
        useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path })
      activate(root)
      const ready = deferred<void>()
      const fs = window.cclinkStudio.fs
      vi.mocked(fs.createFile).mockReturnValueOnce(ready.promise)
      vi.mocked(fs.readDir).mockImplementationOnce(async () => {
        await ready.promise
        return [{ type: 'file', path: root + '/old', name: 'old', size: 1, modifiedAt: 1 }]
      })
      vi.mocked(fs.copyEntry).mockImplementationOnce(async () => {
        await ready.promise
        return { sourcePath: root + '/old', destinationPath: root + '/copy' }
      })
      useFsStore.setState({
        workspacePath: root,
        newFolderParent: root,
        clipboardEntry: { workspacePath: root, path: root + '/old', name: 'old', fileType: 'file' },
      })
      const tree = useFsStore.getState()
      const pending = [
        tree.refreshDir(root),
        tree.confirmNewFile('new'),
        tree.pasteClipboardEntry(root, 'directory'),
      ]
      if (change.startsWith('owner')) {
        setWorkspaceStateOwnerKey('other')
        if (change === 'owner-return') setWorkspaceStateOwnerKey('local:owner-1')
      } else {
        activate('/next')
        if (change === 'return') activate(root)
      }
      const path = change === 'switch' ? '/next' : root
      useFsStore.setState({ workspacePath: path, selectedPath: path + '/keep', tree: [] })
      ready.resolve()
      expect(await Promise.all(pending)).toEqual([false, undefined, null])
      expect(useFsStore.getState()).toMatchObject({ selectedPath: path + '/keep', tree: [] })
      expect(window.cclinkStudio.workspaceState.setSection).not.toHaveBeenCalled()
      expect(fs.readDir).toHaveBeenCalledTimes(1)
    },
  )

  it('creates a new file through the exclusive create API', async () => {
    useFsStore.setState({
      workspacePath: '/Users/apple/project',
      newFolderParent: '/Users/apple/project',
      editingPath: '__new_file__',
    })

    await useFsStore.getState().confirmNewFile('notes.md')

    expect(window.cclinkStudio.fs.createFile).toHaveBeenCalledWith('/Users/apple/project/notes.md')
    expect(window.cclinkStudio.fs.writeFile).not.toHaveBeenCalled()
    expect(useFsStore.getState().selectedPath).toBe('/Users/apple/project/notes.md')
    expect(useFsStore.getState().operationError).toBeNull()
  })

  it('re-enters a local project with the owner-scoped conversation snapshot', async () => {
    const workspacePath = '/Users/apple/project'
    const conversationId = 'agent-project-session'
    const ownerSnapshot = snapshot(workspacePath, {
      agentConversations: {
        conversations: {
          [conversationId]: {
            id: conversationId,
            title: '项目会话',
            surface: 'assistant-panel',
            runtime: {
              location: 'local',
              transport: 'local',
              backend: 'cclink-studio-agent',
              workspaceRef: { kind: 'local', path: workspacePath },
            },
            messages: [
              {
                id: 'msg-1',
                role: 'user',
                content: [{ type: 'text', text: '恢复项目里的这条消息' }],
                rawText: '恢复项目里的这条消息',
                timestamp: 1,
              },
            ],
            input: '',
            loading: false,
            backendState: 'connected',
            sessionId: 'claude-session-1',
            streamingMessageId: null,
            lastCost: null,
            scope: { kind: 'all' },
            mountedResources: [],
            mountedSkills: [],
            createdAt: 1,
            updatedAt: 2,
            archivedAt: null,
          },
        },
        conversationOrder: [conversationId],
        activeConversationId: conversationId,
      },
      tabs: { tabs: [], activeTabId: null },
      browserTabs: { tabs: {} },
      editorDrafts: { files: {} },
      fileTree: { expandedPaths: [], selectedPath: null },
    })

    const getWorkspaceState = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getWorkspaceState.mockImplementation((key: string | null, ownerKey?: string | null) => {
      if (key === workspacePath && ownerKey === 'local:owner-1') {
        return Promise.resolve(ownerSnapshot)
      }
      return Promise.resolve(snapshot(key, {}))
    })

    const switched = await useFsStore.getState().openRecentWorkspace(workspacePath)

    expect(switched).toBe(true)
    expect(getWorkspaceState).toHaveBeenCalledWith(workspacePath, 'local:owner-1')
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual({
      kind: 'local',
      path: workspacePath,
    })
    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([workspacePath])
    expect(useAgentStore.getState().activeConversationId).toBe(conversationId)
    expect(useAgentStore.getState().messages.at(-1)?.rawText).toBe('恢复项目里的这条消息')
  })

  it('switches projects with a dirty draft without using a native confirmation dialog', async () => {
    const currentPath = '/Users/apple/current-project'
    const nextPath = '/Users/apple/next-project'
    const confirm = vi.fn(() => false)
    Object.assign(window, { confirm })
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: currentPath })
    useFsStore.setState({ workspacePath: currentPath })
    useEditorStore.getState().initVirtualFile('virtual:draft', '未保存草稿')

    const getWorkspaceState = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getWorkspaceState.mockResolvedValue(snapshot(nextPath, {}))

    const switched = await useFsStore.getState().openRecentWorkspace(nextPath)

    expect(switched).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(useFsStore.getState().switchingPath).toBeNull()
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual({
      kind: 'local',
      path: nextPath,
    })
    expect(window.cclinkStudio.workspaceState.setSection).toHaveBeenCalledWith(
      currentPath,
      'editorDrafts',
      expect.anything(),
      'local:owner-1',
    )
  })

  it('keeps an open project when its path is missing and clears the switching state', async () => {
    const nextPath = '/Users/apple/missing-project'
    useOpenProjectsStore.setState({
      openProjectPaths: [nextPath, '/Users/apple/available-project'],
      recentWorkspaceRefs: [
        { kind: 'local', path: nextPath },
        { kind: 'local', path: '/Users/apple/available-project' },
      ],
    })
    useFsStore.setState({
      recentWorkspacePaths: [nextPath, '/Users/apple/available-project'],
    })
    const resolveLocalWorkspace = window.cclinkStudio.workspaceState
      .resolveLocalWorkspace as ReturnType<typeof vi.fn>
    resolveLocalWorkspace.mockResolvedValue({
      valid: false,
      workspacePath: null,
      error: 'ENOENT: no such file or directory',
    })

    const switched = await useFsStore.getState().openRecentWorkspace(nextPath)

    expect(switched).toBe(false)
    expect(useFsStore.getState().switchingPath).toBeNull()
    expect(useFsStore.getState().error).toBe(
      '该工作空间路径已不存在或已移动，项目仍保留；请从新位置重新打开或手动关闭',
    )
    expect(useFsStore.getState().recentWorkspacePaths).toEqual([
      nextPath,
      '/Users/apple/available-project',
    ])
    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([
      nextPath,
      '/Users/apple/available-project',
    ])
    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toEqual([
      { kind: 'local', path: nextPath },
      { kind: 'local', path: '/Users/apple/available-project' },
    ])
    expect(window.cclinkStudio.settings.set).not.toHaveBeenCalled()
  })

  it('keeps an open project when activation is rejected for a non-filesystem reason', async () => {
    const path = '/Users/apple/still-there'
    useOpenProjectsStore.setState({
      openProjectPaths: [path],
      recentWorkspaceRefs: [{ kind: 'local', path }],
    })
    useFsStore.setState({ recentWorkspacePaths: [path] })
    const resolveLocalWorkspace = window.cclinkStudio.workspaceState
      .resolveLocalWorkspace as ReturnType<typeof vi.fn>
    resolveLocalWorkspace.mockResolvedValue({
      valid: false,
      workspacePath: null,
      error: '工作空间必须来自主进程文件选择器或已登记的最近项目',
    })

    await expect(useFsStore.getState().openRecentWorkspace(path)).resolves.toBe(false)

    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([path])
    expect(useFsStore.getState().recentWorkspacePaths).toEqual([path])
    expect(useFsStore.getState().error).toContain('已登记的最近项目')
    expect(window.cclinkStudio.settings.set).not.toHaveBeenCalled()
  })

  it('exposes the target project while an asynchronous switch is in progress', async () => {
    const nextPath = '/Users/apple/slow-project'
    let finishResolve: ((value: { valid: true; workspacePath: string }) => void) | undefined
    const resolveLocalWorkspace = window.cclinkStudio.workspaceState
      .resolveLocalWorkspace as ReturnType<typeof vi.fn>
    resolveLocalWorkspace.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishResolve = resolve
        }),
    )
    const getWorkspaceState = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getWorkspaceState.mockResolvedValue(snapshot(nextPath, {}))

    const switching = useFsStore.getState().openRecentWorkspace(nextPath)

    expect(useFsStore.getState().switchingPath).toBe(nextPath)
    finishResolve?.({ valid: true, workspacePath: nextPath })
    await expect(switching).resolves.toBe(true)
    expect(useFsStore.getState().switchingPath).toBeNull()
  })

  it('keeps the current workspace projection until asynchronous runtime preparation finishes', async () => {
    const currentPath = '/Users/apple/current-project'
    const nextPath = '/Users/apple/next-project'
    let resolveSessions!: (sessions: []) => void
    const listSessions = vi.fn(
      () =>
        new Promise<[]>((resolve) => {
          resolveSessions = resolve
        }),
    )
    Object.assign(window.cclinkStudio, {
      browser: { reconcileViews: vi.fn().mockResolvedValue(undefined) },
      terminal: { listSessions },
    })
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: currentPath })
    useFsStore.setState({
      workspacePath: currentPath,
      selectedPath: `${currentPath}/selected.md`,
      expandedPaths: [`${currentPath}/docs`],
    })
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-a',
          type: 'browser',
          title: 'A',
          icon: 'browser',
          browserProfile: 'account-a-profile',
          webResourceRef: { accountId: 'account-a' },
          workspaceRef: { kind: 'local', path: currentPath },
        },
      ],
      activeTabId: 'browser-a',
    })
    const getWorkspaceState = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getWorkspaceState.mockResolvedValue(
      snapshot(nextPath, {
        tabs: {
          tabs: [
            {
              id: 'browser-b',
              type: 'browser',
              title: 'B',
              icon: 'browser',
              browserProfile: 'account-b-profile',
              webResourceRef: { accountId: 'account-b' },
              workspaceRef: { kind: 'local', path: nextPath },
            },
          ],
          activeTabId: 'browser-b',
        },
      }),
    )

    const switching = useFsStore.getState().openRecentWorkspace(nextPath)
    await vi.waitFor(() => expect(listSessions).toHaveBeenCalledOnce())

    expect(useFsStore.getState().workspacePath).toBe(currentPath)
    expect(useFsStore.getState().selectedPath).toBe(`${currentPath}/selected.md`)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual({
      kind: 'local',
      path: currentPath,
    })
    expect(useTabStore.getState().activeTabId).toBe('browser-a')

    resolveSessions([])
    await expect(switching).resolves.toBe(true)
    expect(useFsStore.getState().workspacePath).toBe(nextPath)
    expect(useFsStore.getState().selectedPath).toBeNull()
    expect(useFsStore.getState().expandedPaths).toEqual([])
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual({
      kind: 'local',
      path: nextPath,
    })
    expect(useTabStore.getState().activeTabId).toBe('browser-b')
  })

  it('commits the global workspace only after runtime preparation finishes', async () => {
    const currentPath = '/Users/apple/current-project'
    let resolveSessions!: (sessions: []) => void
    const listSessions = vi.fn(
      () =>
        new Promise<[]>((resolve) => {
          resolveSessions = resolve
        }),
    )
    Object.assign(window.cclinkStudio, {
      browser: { reconcileViews: vi.fn().mockResolvedValue(undefined) },
      terminal: { listSessions },
    })
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: currentPath })
    useFsStore.setState({ workspacePath: currentPath })
    const getWorkspaceState = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getWorkspaceState.mockResolvedValue(
      snapshot(null, {
        tabs: { tabs: [], activeTabId: null },
        fileTree: { expandedPaths: [], selectedPath: null },
      }),
    )

    const closing = useFsStore.getState().closeWorkspace()
    await vi.waitFor(() => expect(listSessions).toHaveBeenCalledOnce())

    expect(useFsStore.getState().workspacePath).toBe(currentPath)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual({
      kind: 'local',
      path: currentPath,
    })

    resolveSessions([])
    await closing
    expect(useFsStore.getState().workspacePath).toBeNull()
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual({ kind: 'global' })
    expect(useFsStore.getState().loading).toBe(false)
    expect(useFsStore.getState().switchingPath).toBeNull()
  })

  it('returns to the global workspace when the last active remote project is closed', async () => {
    const remoteRef = {
      kind: 'remote' as const,
      transport: 'cclink' as const,
      endpointId: 'agent-1',
      workspaceId: 'workspace-1',
      path: '/srv/project',
    }
    Object.assign(window.cclinkStudio, {
      browser: { reconcileViews: vi.fn().mockResolvedValue(undefined) },
      terminal: { listSessions: vi.fn().mockResolvedValue([]) },
    })
    useWorkspaceStore.getState().commitActiveWorkspace(remoteRef)
    const getWorkspaceState = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getWorkspaceState.mockResolvedValue(
      snapshot(null, {
        tabs: { tabs: [], activeTabId: null },
        fileTree: { expandedPaths: [], selectedPath: null },
      }),
    )

    await useFsStore.getState().closeWorkspace()

    expect(useFsStore.getState().workspacePath).toBeNull()
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual({ kind: 'global' })
    expect(useFsStore.getState().loading).toBe(false)
    expect(useFsStore.getState().switchingPath).toBeNull()
  })

  it('rejects a second workspace transition while the project picker is open', async () => {
    let resolveDialog!: (value: { canceled: boolean; filePaths: string[] }) => void
    const showOpenDialog = window.cclinkStudio.dialog.showOpenDialog as ReturnType<typeof vi.fn>
    showOpenDialog.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveDialog = resolve
      }),
    )

    const picking = useFsStore.getState().openWorkspacePicker()
    expect(useFsStore.getState().picking).toBe(true)

    await expect(
      useFsStore.getState().openRecentWorkspace('/Users/apple/other-project'),
    ).resolves.toBe(false)
    expect(useFsStore.getState().error).toBe('另一个项目正在切换，请稍候')
    expect(window.cclinkStudio.workspaceState.resolveLocalWorkspace).not.toHaveBeenCalled()

    resolveDialog({ canceled: true, filePaths: [] })
    await picking
    expect(useFsStore.getState().picking).toBe(false)
  })

  it('restores recent projects from last workspace and local fallback after restart', async () => {
    const lastWorkspacePath = '/Users/apple/current-project'
    const oldWorkspacePath = '/Users/apple/old-project'
    localStorageData.set('cclink-studio-recent-workspaces', JSON.stringify([oldWorkspacePath]))

    const getAll = window.cclinkStudio.settings.getAll as ReturnType<typeof vi.fn>
    getAll.mockResolvedValue({
      lastWorkspacePath,
      recentWorkspacePaths: [],
    })
    const getWorkspaceState = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getWorkspaceState.mockResolvedValue(snapshot(lastWorkspacePath, {}))

    await useFsStore.getState().initWorkspace()

    expect(useFsStore.getState().recentWorkspacePaths).toEqual([
      lastWorkspacePath,
      oldWorkspacePath,
    ])
    expect(window.cclinkStudio.settings.set).toHaveBeenCalledWith({
      recentWorkspacePaths: [lastWorkspacePath, oldWorkspacePath],
    })
    expect(localStorage.setItem).toHaveBeenCalledWith(
      'cclink-studio-recent-workspaces',
      JSON.stringify([lastWorkspacePath, oldWorkspacePath]),
    )
  })

  it('keeps recent projects from local fallback when settings are empty', async () => {
    const oldWorkspacePath = '/Users/apple/old-project'
    localStorageData.set('cclink-studio-recent-workspaces', JSON.stringify([oldWorkspacePath]))

    await useFsStore.getState().initWorkspace()

    expect(useFsStore.getState().recentWorkspacePaths).toEqual([oldWorkspacePath])
    expect(window.cclinkStudio.settings.set).toHaveBeenCalledWith({
      recentWorkspacePaths: [oldWorkspacePath],
    })
  })

  it('does not overwrite persisted recent projects with an empty startup merge', async () => {
    await useFsStore.getState().initWorkspace()

    expect(useFsStore.getState().recentWorkspacePaths).toEqual([])
    expect(window.cclinkStudio.settings.set).not.toHaveBeenCalledWith({
      recentWorkspacePaths: [],
    })
  })

  it('recovers recent projects from workspace state summaries after restart', async () => {
    const currentWorkspacePath = '/Users/apple/current-project'
    const olderWorkspacePath = '/Users/apple/old-project'
    const getAll = window.cclinkStudio.settings.getAll as ReturnType<typeof vi.fn>
    getAll.mockResolvedValue({
      lastWorkspacePath: currentWorkspacePath,
      recentWorkspacePaths: [currentWorkspacePath],
    })
    const listLocalWorkspaces = window.cclinkStudio.workspaceState
      .listLocalWorkspaces as ReturnType<typeof vi.fn>
    listLocalWorkspaces.mockResolvedValue([
      {
        workspaceKey: olderWorkspacePath,
        workspacePath: olderWorkspacePath,
        ownerKey: 'local:owner-1',
        updatedAt: 2,
      },
    ])
    const getWorkspaceState = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getWorkspaceState.mockResolvedValue(snapshot(currentWorkspacePath, {}))

    await useFsStore.getState().initWorkspace()

    expect(listLocalWorkspaces).toHaveBeenCalledWith('local:owner-1')
    expect(useFsStore.getState().recentWorkspacePaths).toEqual([
      currentWorkspacePath,
      olderWorkspacePath,
    ])
    expect(window.cclinkStudio.settings.set).toHaveBeenCalledWith({
      recentWorkspacePaths: [currentWorkspacePath, olderWorkspacePath],
    })
  })

  it('filters missing workspace-state summaries from recovered recent projects', async () => {
    const currentWorkspacePath = '/Users/apple/current-project'
    const missingWorkspacePath = '/Users/apple/deleted-smoke-project'
    const getAll = window.cclinkStudio.settings.getAll as ReturnType<typeof vi.fn>
    getAll.mockResolvedValue({
      lastWorkspacePath: currentWorkspacePath,
      recentWorkspacePaths: [currentWorkspacePath, missingWorkspacePath],
    })
    const listLocalWorkspaces = window.cclinkStudio.workspaceState
      .listLocalWorkspaces as ReturnType<typeof vi.fn>
    listLocalWorkspaces.mockResolvedValue([
      {
        workspaceKey: missingWorkspacePath,
        workspacePath: missingWorkspacePath,
        ownerKey: 'local:owner-1',
        updatedAt: 2,
      },
    ])
    const isDirectory = window.cclinkStudio.fs.isDirectory as ReturnType<typeof vi.fn>
    isDirectory.mockImplementation((path: string) => {
      return Promise.resolve(path !== missingWorkspacePath)
    })
    const getWorkspaceState = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getWorkspaceState.mockResolvedValue(snapshot(currentWorkspacePath, {}))

    await useFsStore.getState().initWorkspace()

    expect(useFsStore.getState().recentWorkspacePaths).toEqual([currentWorkspacePath])
    expect(window.cclinkStudio.settings.set).toHaveBeenCalledWith({
      recentWorkspacePaths: [currentWorkspacePath],
    })
  })

  it.each(['unfiled', 'missing-directory', 'activation-error'] as const)(
    'does not accumulate empty conversations across %s cold starts',
    async (scenario) => {
      vi.mocked(window.cclinkStudio.settings.getAll).mockResolvedValue({
        lastWorkspacePath: scenario === 'missing-directory' ? '/Users/apple/missing-project' : '',
        startupWorkspaceTarget: scenario === 'missing-directory' ? 'resume' : 'unfiled',
        recentWorkspacePaths: [],
      } as any)
      if (scenario === 'missing-directory') {
        vi.mocked(window.cclinkStudio.fs.readDir).mockRejectedValue(new Error('ENOENT'))
      }
      let persisted = snapshot(null, {})
      let expectedIds: string[] | undefined
      vi.mocked(window.cclinkStudio.workspaceState.get).mockImplementation(async () => persisted)

      for (let boot = 0; boot < 3; boot += 1) {
        useAgentStore.setState(useAgentStore.getInitialState(), true)
        if (scenario === 'activation-error') {
          vi.mocked(
            window.cclinkStudio.workspaceState.setActiveLocalWorkspace,
          ).mockRejectedValueOnce(new Error('activation unavailable'))
        }
        const result = await restoreWorkspaceState(createWorkspaceBootstrapDeps())
        expect(result).toEqual({ workspacePath: null, canPersistRuntime: true })
        const restored = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), null)
        expect(restored.conversationOrder).toHaveLength(1)
        expectedIds ??= restored.conversationOrder
        expect(restored.conversationOrder).toEqual(expectedIds)
        expect(restored.activeConversationId).toBe(expectedIds[0])
        persisted = snapshot(null, { agentConversations: restored })
      }
    },
  )

  it('restores unfiled conversation history without merging a startup placeholder', async () => {
    vi.mocked(window.cclinkStudio.settings.getAll).mockResolvedValue({
      lastWorkspacePath: '',
      startupWorkspaceTarget: 'unfiled',
      recentWorkspacePaths: [],
    } as any)
    const conversation = createAgentConversationState('existing-unfiled', {
      workspaceRef: { kind: 'global' },
    })
    conversation.messages.push({
      id: 'user-history',
      role: 'user',
      content: [{ type: 'text', text: '保留已有对话' }],
      rawText: '保留已有对话',
      timestamp: 1,
    })
    vi.mocked(window.cclinkStudio.workspaceState.get).mockResolvedValue(
      snapshot(null, {
        agentConversations: {
          conversations: { [conversation.id]: conversation },
          conversationOrder: [conversation.id],
          activeConversationId: conversation.id,
        },
      }),
    )

    await restoreWorkspaceState(createWorkspaceBootstrapDeps())

    expect(useAgentStore.getState().conversationOrder).toEqual([conversation.id])
    expect(useAgentStore.getState().messages).toMatchObject(conversation.messages)
  })

  it('startup clears stale project runtime when the last workspace path no longer opens', async () => {
    const missingWorkspacePath = '/Users/apple/missing-project'
    useWorkspaceStore
      .getState()
      .commitActiveWorkspace({ kind: 'local', path: missingWorkspacePath })
    const staleConversationId = useAgentStore.getState().createConversation({ activate: true })
    useBrowserStore.getState().ensureTab('stale-browser', 'https://stale.example')
    useTabStore.getState().openTab({
      type: 'browser',
      title: 'Stale',
      icon: '🌐',
      browserProfile: 'stale-profile',
      webResourceRef: { accountId: 'stale-account' },
      workspaceRef: { kind: 'local', path: missingWorkspacePath },
    })
    useEditorStore.getState().initVirtualFile('virtual:stale', 'stale draft')

    const getAll = window.cclinkStudio.settings.getAll as ReturnType<typeof vi.fn>
    getAll.mockResolvedValue({
      lastWorkspacePath: missingWorkspacePath,
      recentWorkspacePaths: [missingWorkspacePath],
    })
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockRejectedValue(new Error('ENOENT'))
    const getWorkspaceState = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    getWorkspaceState.mockImplementation((key: string | null) => {
      if (key === null) {
        return Promise.resolve(
          snapshot(null, {
            tabs: { tabs: [], activeTabId: null },
            browserTabs: { tabs: {} },
            editorDrafts: { files: {} },
            agentConversations: {
              conversations: {},
              conversationOrder: [],
              activeConversationId: null,
            },
            fileTree: { expandedPaths: [], selectedPath: null },
          }),
        )
      }
      return Promise.resolve(
        snapshot(key, {
          fileTree: { expandedPaths: [missingWorkspacePath], selectedPath: missingWorkspacePath },
        }),
      )
    })

    await restoreWorkspaceState(createWorkspaceBootstrapDeps())

    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual({ kind: 'global' })
    expect(useFsStore.getState().workspacePath).toBeNull()
    expect(useTabStore.getState().tabs).toEqual([])
    expect(useBrowserStore.getState().tabs).toEqual({})
    expect(useEditorStore.getState().files).toEqual({})
    expect(useAgentStore.getState().activeConversationId).not.toBe(staleConversationId)
    expect(window.cclinkStudio.workspaceState.setActiveLocalWorkspace).toHaveBeenCalledWith(
      null,
      'restore',
    )
  })

  it('refreshes root tree after renaming a root-level file', async () => {
    const workspacePath = '/Users/apple/project'
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockResolvedValueOnce([
      {
        name: 'a',
        path: `${workspacePath}/a`,
        type: 'file',
        size: 0,
        modifiedAt: 1,
      },
    ])
    readDir.mockResolvedValueOnce([
      {
        name: '05-c c lin k',
        path: `${workspacePath}/05-c c lin k`,
        type: 'file',
        size: 0,
        modifiedAt: 2,
      },
    ])

    await useFsStore.getState().setWorkspace(workspacePath)
    useTabStore.getState().openTab({
      type: 'editor',
      title: 'a',
      icon: '📄',
      filePath: `${workspacePath}/a`,
    })
    useTabStore.getState().openTab({
      type: 'browser',
      title: 'a',
      icon: '🌐',
      filePath: `${workspacePath}/a`,
      forceNew: true,
    })
    const browserTab = useTabStore.getState().tabs.find((tab) => tab.type === 'browser')!
    useBrowserStore.getState().ensureTab(browserTab.id, toLocalFileUrl(`${workspacePath}/a`))
    await expect(
      useFsStore.getState().confirmRename(`${workspacePath}/a`, '05-c c lin k'),
    ).resolves.toBe(true)

    expect(window.cclinkStudio.fs.rename).toHaveBeenCalledWith(
      `${workspacePath}/a`,
      `${workspacePath}/05-c c lin k`,
    )
    expect(useFsStore.getState().tree).toEqual([
      expect.objectContaining({
        name: '05-c c lin k',
        path: `${workspacePath}/05-c c lin k`,
      }),
    ])
    expect(useFsStore.getState().error).toBeNull()
    expect(useFsStore.getState().operationError).toBeNull()
    expect(useTabStore.getState().tabs).toEqual([
      expect.objectContaining({
        title: '05-c c lin k',
        filePath: `${workspacePath}/05-c c lin k`,
      }),
      expect.objectContaining({
        title: '05-c c lin k',
        filePath: `${workspacePath}/05-c c lin k`,
      }),
    ])
    expect(useBrowserStore.getState().tabs[browserTab.id].url).toBe(
      toLocalFileUrl(`${workspacePath}/05-c c lin k`),
    )
    expect(window.cclinkStudio.browser.navigate).toHaveBeenCalledWith(
      browserTab.id,
      toLocalFileUrl(`${workspacePath}/05-c c lin k`),
    )
  })

  it('keeps a disk rename successful when Browser navigation cannot reload the local file', async () => {
    const workspacePath = '/Users/apple/project'
    const sourcePath = `${workspacePath}/index.html`
    const targetPath = `${workspacePath}/renamed.html`
    const navigate = window.cclinkStudio.browser.navigate as ReturnType<typeof vi.fn>
    navigate.mockRejectedValue(new Error('browser view unavailable'))
    useFsStore.setState({ workspacePath, tree: [] })
    useTabStore.getState().openTab({
      type: 'browser',
      title: 'index.html',
      icon: '🌐',
      filePath: sourcePath,
      forceNew: true,
    })
    const browserTab = useTabStore.getState().tabs.find((tab) => tab.type === 'browser')!
    useBrowserStore.getState().ensureTab(browserTab.id, toLocalFileUrl(sourcePath))

    await expect(useFsStore.getState().confirmRename(sourcePath, 'renamed.html')).resolves.toBe(
      true,
    )

    expect(useTabStore.getState().tabs.find((tab) => tab.id === browserTab.id)?.filePath).toBe(
      targetPath,
    )
    expect(useBrowserStore.getState().tabs[browserTab.id]?.url).toBe(toLocalFileUrl(targetPath))
    expect(useFsStore.getState().operationError).toContain('重命名已完成')
  })

  it('reports projection recovery instead of disk failure when WorkspaceState persistence fails', async () => {
    const workspacePath = '/Users/apple/project'
    const sourcePath = `${workspacePath}/note.txt`
    const targetPath = `${workspacePath}/renamed.txt`
    const setSection = window.cclinkStudio.workspaceState.setSection as ReturnType<typeof vi.fn>
    setSection.mockResolvedValue({ success: false, error: 'state file unavailable' })
    useFsStore.setState({ workspacePath, tree: [] })
    useTabStore.getState().openTab({
      type: 'editor',
      title: 'note.txt',
      icon: '📄',
      filePath: sourcePath,
    })

    await expect(useFsStore.getState().confirmRename(sourcePath, 'renamed.txt')).resolves.toBe(true)

    expect(window.cclinkStudio.fs.rename).toHaveBeenCalledWith(sourcePath, targetPath)
    expect(useTabStore.getState().tabs[0]?.filePath).toBe(targetPath)
    expect(useFsStore.getState().operationError).toContain('重命名已完成')
  })

  it('keeps the committed rename projected when the follow-up directory refresh fails', async () => {
    const workspacePath = '/Users/apple/project'
    const sourcePath = `${workspacePath}/note.txt`
    const targetPath = `${workspacePath}/renamed.txt`
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir
      .mockResolvedValueOnce([
        {
          name: 'note.txt',
          path: sourcePath,
          type: 'file',
          size: 1,
          modifiedAt: 1,
        },
      ])
      .mockRejectedValueOnce(new Error('temporary refresh failure'))

    await useFsStore.getState().setWorkspace(workspacePath)
    useFsStore.getState().setSelectedPath(sourcePath)

    await expect(useFsStore.getState().confirmRename(sourcePath, 'renamed.txt')).resolves.toBe(true)

    expect(useFsStore.getState().tree).toEqual([
      expect.objectContaining({ name: 'renamed.txt', path: targetPath }),
    ])
    expect(useFsStore.getState().selectedPath).toBe(targetPath)
    expect(useFsStore.getState().operationError).toContain('重命名已完成')
  })

  it('retries an idempotent Store projection after the disk rename has committed', async () => {
    const workspacePath = '/Users/apple/project'
    const sourcePath = `${workspacePath}/note.txt`
    const targetPath = `${workspacePath}/renamed.txt`
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockResolvedValue([])
    useFsStore.setState({ workspacePath, tree: [] })
    useTabStore.getState().openTab({
      type: 'editor',
      title: 'note.txt',
      icon: '📄',
      filePath: sourcePath,
    })
    const tabState = useTabStore.getState()
    const originalRebase = tabState.rebaseFilePaths
    const rebase = vi
      .spyOn(tabState, 'rebaseFilePaths')
      .mockImplementationOnce(() => {
        throw new Error('injected tab projection failure')
      })
      .mockImplementation(originalRebase)

    await expect(useFsStore.getState().confirmRename(sourcePath, 'renamed.txt')).resolves.toBe(true)

    expect(rebase).toHaveBeenCalledTimes(2)
    expect(useTabStore.getState().tabs[0]?.filePath).toBe(targetPath)
    expect(useFsStore.getState().operationError).toBeNull()
  })

  it('queues a save requested during rename and writes it to the committed path', async () => {
    const workspacePath = '/Users/apple/project'
    const sourcePath = `${workspacePath}/note.txt`
    const targetPath = `${workspacePath}/renamed.txt`
    const renameGate = deferred<void>()
    const rename = window.cclinkStudio.fs.rename as ReturnType<typeof vi.fn>
    rename.mockImplementation(() => renameGate.promise)
    const saveTextDocument = vi.fn().mockResolvedValue({
      status: 'saved',
      snapshot: {
        path: targetPath,
        content: 'unsaved edit',
        size: 12,
        modifiedAt: 2,
        hash: 'saved-hash',
      },
    })
    Object.assign(window.cclinkStudio.fs, { saveTextDocument })
    useFsStore.setState({ workspacePath, tree: [] })
    useEditorStore.setState({
      files: {
        [sourcePath]: {
          savedContent: 'saved',
          currentContent: 'unsaved edit',
          dirty: true,
          loading: false,
        },
      },
      pendingUpdates: [],
    })

    const renamePromise = useFsStore.getState().confirmRename(sourcePath, 'renamed.txt')
    await vi.waitFor(() => expect(rename).toHaveBeenCalledWith(sourcePath, targetPath))
    const savePromise = useEditorStore.getState().saveFile(sourcePath)
    expect(saveTextDocument).not.toHaveBeenCalled()

    renameGate.resolve()
    await expect(renamePromise).resolves.toBe(true)
    await expect(savePromise).resolves.toBe('saved')
    expect(saveTextDocument).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: targetPath, content: 'unsaved edit' }),
    )
    expect(useEditorStore.getState().files[sourcePath]).toBeUndefined()
    expect(useEditorStore.getState().files[targetPath]?.dirty).toBe(false)
  })

  it('moves an open dirty markdown file and rebases its tab and editor buffer', async () => {
    const workspacePath = '/Users/apple/project'
    const sourcePath = `${workspacePath}/note.md`
    const targetDir = `${workspacePath}/docs`
    const destinationPath = `${targetDir}/note.md`
    let moved = false
    const move = window.cclinkStudio.fs.move as ReturnType<typeof vi.fn>
    move.mockImplementation(async () => {
      moved = true
    })
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockImplementation((path: string) => {
      if (path === workspacePath) {
        return Promise.resolve([
          {
            name: 'docs',
            path: targetDir,
            type: 'directory',
            size: 0,
            modifiedAt: 1,
          },
          ...(moved
            ? []
            : [
                {
                  name: 'note.md',
                  path: sourcePath,
                  type: 'file',
                  extension: '.md',
                  size: 10,
                  modifiedAt: 1,
                },
              ]),
        ])
      }
      if (path === targetDir) {
        return Promise.resolve(
          moved
            ? [
                {
                  name: 'note.md',
                  path: destinationPath,
                  type: 'file',
                  extension: '.md',
                  size: 10,
                  modifiedAt: 2,
                },
              ]
            : [],
        )
      }
      return Promise.resolve([])
    })

    await useFsStore.getState().setWorkspace(workspacePath)
    useFsStore.getState().setSelectedPath(sourcePath)
    useTabStore.getState().openTab({
      type: 'editor',
      title: 'note.md',
      icon: '📝',
      filePath: sourcePath,
    })
    useEditorStore.setState({
      files: {
        [sourcePath]: {
          savedContent: 'saved',
          currentContent: 'unsaved edit',
          dirty: true,
          loading: false,
        },
      },
      pendingUpdates: [],
    })
    useAgentStore.getState().addMountedResource({
      id: `file:${sourcePath}`,
      kind: 'file',
      label: 'note.md',
      detail: sourcePath,
      ref: { type: 'file', path: sourcePath },
    })

    await expect(useFsStore.getState().moveEntry(sourcePath, targetDir)).resolves.toBe(true)

    expect(move).toHaveBeenCalledWith(sourcePath, destinationPath)
    expect(useFsStore.getState().selectedPath).toBe(destinationPath)
    expect(useFsStore.getState().expandedPaths).toContain(targetDir)
    expect(useTabStore.getState().tabs.at(-1)?.filePath).toBe(destinationPath)
    expect(useEditorStore.getState().files[sourcePath]).toBeUndefined()
    expect(useEditorStore.getState().files[destinationPath]).toMatchObject({
      currentContent: 'unsaved edit',
      dirty: true,
    })
    const activeConversationId = useAgentStore.getState().activeConversationId
    expect(
      useAgentStore.getState().conversations[activeConversationId].mountedResources[0],
    ).toMatchObject({
      id: `file:${destinationPath}`,
      detail: destinationPath,
      ref: { path: destinationPath },
    })
    expect(useFsStore.getState().tree).toEqual([
      expect.objectContaining({
        path: targetDir,
        expanded: true,
        children: [expect.objectContaining({ path: destinationPath })],
      }),
    ])
  })

  it('rejects moving a directory into itself or its descendant', async () => {
    const workspacePath = '/Users/apple/project'
    const sourceDir = `${workspacePath}/docs`
    await useFsStore.getState().setWorkspace(workspacePath)

    await expect(useFsStore.getState().moveEntry(sourceDir, `${sourceDir}/archive`)).resolves.toBe(
      false,
    )

    expect(window.cclinkStudio.fs.move).not.toHaveBeenCalled()
    expect(useFsStore.getState().operationError).toContain('不能移动到自身或其子目录')
  })

  it('copies a selected file and pastes it into the selected directory', async () => {
    const workspacePath = '/Users/apple/project'
    const sourcePath = `${workspacePath}/note.txt`
    const targetDir = `${workspacePath}/archive`
    const destinationPath = `${targetDir}/note.txt`
    const copyEntry = window.cclinkStudio.fs.copyEntry as ReturnType<typeof vi.fn>
    copyEntry.mockResolvedValue({ sourcePath, destinationPath })
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockResolvedValue([
      {
        name: 'note.txt',
        path: destinationPath,
        type: 'file',
        extension: '.txt',
        size: 4,
        modifiedAt: 2,
      },
    ])
    useFsStore.setState({
      workspacePath,
      tree: [
        {
          name: 'note.txt',
          path: sourcePath,
          type: 'file',
          extension: '.txt',
        },
        {
          name: 'archive',
          path: targetDir,
          type: 'directory',
          expanded: false,
        },
      ],
      expandedPaths: [],
      selectedPath: sourcePath,
    })

    await useFsStore.getState().copyEntryToClipboard({
      workspacePath,
      path: sourcePath,
      name: 'note.txt',
      fileType: 'file',
    })
    await expect(
      useFsStore.getState().pasteClipboardEntry(targetDir, 'directory'),
    ).resolves.toEqual({ sourcePath, destinationPath })

    expect(copyEntry).toHaveBeenCalledWith({
      sourceWorkspacePath: workspacePath,
      sourcePath,
      targetWorkspacePath: workspacePath,
      targetDirectory: targetDir,
    })
    expect(useFsStore.getState().expandedPaths).toContain(targetDir)
    expect(useFsStore.getState().selectedPath).toBe(destinationPath)
    expect(useFsStore.getState().tree).toEqual([
      expect.objectContaining({ path: sourcePath }),
      expect.objectContaining({
        path: targetDir,
        expanded: true,
        children: [expect.objectContaining({ path: destinationPath })],
      }),
    ])
  })

  it('prefers the newer Finder copy even when the stale folder would be recursive', async () => {
    const workspacePath = '/Users/apple/project'
    const path = workspacePath + '/docs'
    const result = { destinationPath: path + '/fresh.pdf', sourcePath: '/tmp/fresh.pdf' }
    const fs = window.cclinkStudio.fs
    vi.mocked(fs.pasteFiles).mockResolvedValue({ copied: [result], errors: ['跳过目录'] })
    useFsStore.setState({
      workspacePath,
      clipboardEntry: {
        revision: Promise.resolve(1),
        workspacePath,
        path,
        fileType: 'directory',
        name: 'docs',
      },
    })
    expect(await useFsStore.getState().pasteClipboardEntry(path, 'directory')).toMatchObject({
      ...result,
      count: 1,
      errors: ['跳过目录'],
    })
    expect(fs.pasteFiles).toHaveBeenCalledWith({
      targetWorkspacePath: workspacePath,
      targetDirectory: path,
      internalRevision: 1,
    })
    expect(fs.copyEntry).not.toHaveBeenCalled()
  })

  it('rejects pasting a copied directory into itself before IPC', async () => {
    const workspacePath = '/Users/apple/project'
    const sourceDir = `${workspacePath}/docs`
    useFsStore.setState({
      workspacePath,
      clipboardEntry: {
        workspacePath,
        path: sourceDir,
        name: 'docs',
        fileType: 'directory',
      },
    })

    await expect(
      useFsStore.getState().pasteClipboardEntry(sourceDir, 'directory'),
    ).resolves.toBeNull()

    expect(window.cclinkStudio.fs.copyEntry).not.toHaveBeenCalled()
    expect(useFsStore.getState().operationError).toContain('不能复制到自身或其子目录')
  })

  it('refreshes workspace and reloads expanded directories', async () => {
    const workspacePath = '/Users/apple/project'
    const childDir = `${workspacePath}/docs`
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockImplementation((path: string) => {
      if (path === workspacePath) {
        return Promise.resolve([
          {
            name: 'docs',
            path: childDir,
            type: 'directory',
            size: 0,
            modifiedAt: 1,
          },
        ])
      }
      if (path === childDir) {
        return Promise.resolve([
          {
            name: 'new.md',
            path: `${childDir}/new.md`,
            type: 'file',
            extension: '.md',
            size: 0,
            modifiedAt: 2,
          },
        ])
      }
      return Promise.resolve([])
    })

    await useFsStore.getState().setWorkspace(workspacePath)
    await useFsStore.getState().toggleDir(childDir)
    await useFsStore.getState().refreshWorkspace()

    expect(readDir).toHaveBeenCalledWith(workspacePath)
    expect(readDir).toHaveBeenCalledWith(childDir)
    expect(useFsStore.getState().tree).toEqual([
      expect.objectContaining({
        path: childDir,
        expanded: true,
        children: [
          expect.objectContaining({
            name: 'new.md',
            path: `${childDir}/new.md`,
          }),
        ],
      }),
    ])
  })

  describe('切换显示隐藏文件', () => {
    const root = '/Users/apple/project'
    const setHidden = (showHiddenFiles: boolean) =>
      useSettingsStore.setState({
        loading: false,
        settings: { ...DEFAULT_SETTINGS, showHiddenFiles },
      })
    const entry = (path: string, type: 'directory' | 'file' = 'file') => ({
      name: path.slice(path.lastIndexOf('/') + 1),
      path,
      type,
      size: 0,
      modifiedAt: 1,
    })
    const paths = (nodes = useFsStore.getState().tree): string[] =>
      nodes.flatMap((node) => [node.path, ...paths(node.children ?? [])])
    const mockDisk = () => {
      const readDir = vi.mocked(window.cclinkStudio.fs.readDir)
      readDir.mockImplementation(async (path) => {
        const entries =
          path === root
            ? [entry(root + '/open', 'directory'), entry(root + '/closed', 'directory')]
            : [entry(path + '/file.md')]
        // 与主进程一致：读目录时按当前设置过滤。
        return useSettingsStore.getState().settings.showHiddenFiles
          ? [...entries, entry(path + '/.env')]
          : entries
      })
      return readDir
    }

    beforeEach(() => setHidden(false))
    afterEach(() => useSettingsStore.setState({ loading: true, settings: { ...DEFAULT_SETTINGS } }))

    it('刷新根目录、已展开目录和已加载的收起目录，保持展开状态', async () => {
      mockDisk()
      useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: root } })
      const store = useFsStore.getState()
      await store.setWorkspace(root)
      await store.toggleDir(root + '/open')
      await store.toggleDir(root + '/closed')
      await store.toggleDir(root + '/closed')
      const before = paths()

      setHidden(true)
      await vi.waitFor(() =>
        expect(paths().filter((path) => path.endsWith('/.env'))).toEqual([
          root + '/open/.env',
          root + '/closed/.env',
          root + '/.env',
        ]),
      )
      expect(useFsStore.getState().tree).toMatchObject([
        { path: root + '/open', expanded: true },
        { path: root + '/closed', expanded: false },
        { path: root + '/.env' },
      ])

      setHidden(false)
      await vi.waitFor(() => expect(paths()).toEqual(before))
      expect(useFsStore.getState().expandedPaths).toEqual([root + '/open'])
    })

    it('切换前发出的读取晚返回时，不会用旧结果覆盖', async () => {
      const readDir = mockDisk()
      useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: root } })
      setHidden(true)
      await useFsStore.getState().setWorkspace(root)
      let release!: () => void
      readDir.mockImplementationOnce(async (path) => {
        await new Promise<void>((resolve) => (release = resolve))
        return [entry(path + '/file.md'), entry(path + '/.env')]
      })
      const expanding = useFsStore.getState().toggleDir(root + '/open')
      setHidden(false)
      await vi.waitFor(() => expect(paths()).toContain(root + '/open/file.md'))
      release()
      await expanding
      expect(paths()).toEqual([root + '/open', root + '/open/file.md', root + '/closed'])
    })

    it('切换项目途中改变设置，新项目显示后按新设置刷新', async () => {
      const readDir = mockDisk()
      useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: root } })
      let release!: () => void
      readDir.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (release = resolve))
        return [entry(root + '/open', 'directory')]
      })
      const switching = useFsStore.getState().setWorkspace(root)
      setHidden(true)
      await new Promise((resolve) => setTimeout(resolve))
      release()
      await switching
      await vi.waitFor(() => expect(paths()).toContain(root + '/.env'))
    })

    it('隐藏时移除已展开的隐藏目录；子目录读取失败不影响其他目录', async () => {
      const readDir = mockDisk()
      useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: root } })
      let denied = ''
      readDir.mockImplementation(async (path) => {
        if (path === denied) throw new Error('EACCES')
        const hidden = useSettingsStore.getState().settings.showHiddenFiles
        if (path !== root)
          return [entry(path + '/file.md'), ...(hidden ? [entry(path + '/.env')] : [])]
        return [
          ...(hidden ? [entry(root + '/.git', 'directory')] : []),
          entry(root + '/open', 'directory'),
          entry(root + '/closed', 'directory'),
        ]
      })
      setHidden(true)
      const store = useFsStore.getState()
      await store.setWorkspace(root)
      for (const name of ['/.git', '/open', '/closed']) await store.toggleDir(root + name)

      denied = root + '/open'
      setHidden(false)
      await vi.waitFor(() =>
        expect(paths()).toEqual([root + '/open', root + '/closed', root + '/closed/file.md']),
      )
      expect(useFsStore.getState().tree[0].loadError).toContain('EACCES')

      denied = ''
      setHidden(true)
      await vi.waitFor(() =>
        expect(paths().filter((path) => path.endsWith('/.env'))).toHaveLength(3),
      )
      expect(useFsStore.getState().tree[0]).toMatchObject({ path: root + '/.git', expanded: true })
    })

    it('首次加载设置、其他设置变化、未打开或远程工作区都不读目录', async () => {
      const readDir = mockDisk()
      useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: root } })
      useFsStore.setState({ workspacePath: root })
      useSettingsStore.setState({ loading: true })
      setHidden(true)
      useSettingsStore.setState({
        settings: { ...useSettingsStore.getState().settings, editorFontSize: 18 },
      })
      useFsStore.setState({ workspacePath: null })
      setHidden(false)
      await new Promise((resolve) => setTimeout(resolve))
      useFsStore.setState({ workspacePath: root })
      useWorkspaceStore.setState({
        activeWorkspaceRef: { kind: 'remote' } as never,
      })
      setHidden(true)
      await new Promise((resolve) => setTimeout(resolve))
      expect(readDir).not.toHaveBeenCalled()
    })
  })

  it('keeps unchanged expanded nodes mounted while refreshing their parent', async () => {
    const workspacePath = '/Users/apple/project'
    const childDir = `${workspacePath}/docs`
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockImplementation((path: string) => {
      if (path === workspacePath) {
        return Promise.resolve([
          { name: 'docs', path: childDir, type: 'directory', size: 0, modifiedAt: 1 },
        ])
      }
      return Promise.resolve([
        {
          name: 'keep.md',
          path: `${childDir}/keep.md`,
          type: 'file',
          extension: '.md',
          size: 0,
          modifiedAt: 1,
        },
      ])
    })

    await useFsStore.getState().setWorkspace(workspacePath)
    await useFsStore.getState().toggleDir(childDir)
    const nodeBeforeRefresh = useFsStore.getState().tree[0]
    const childrenBeforeRefresh = nodeBeforeRefresh?.children

    await useFsStore.getState().refreshDir(workspacePath)

    expect(useFsStore.getState().tree[0]).toBe(nodeBeforeRefresh)
    expect(useFsStore.getState().tree[0]?.children).toBe(childrenBeforeRefresh)
  })

  it('keeps workspace visible when rename fails', async () => {
    const workspacePath = '/Users/apple/project'
    const readDir = window.cclinkStudio.fs.readDir as ReturnType<typeof vi.fn>
    readDir.mockResolvedValue([
      {
        name: 'a',
        path: `${workspacePath}/a`,
        type: 'file',
        size: 0,
        modifiedAt: 1,
      },
    ])
    const rename = window.cclinkStudio.fs.rename as ReturnType<typeof vi.fn>
    rename.mockRejectedValue(new Error('ENOENT'))

    await useFsStore.getState().setWorkspace(workspacePath)
    await expect(
      useFsStore.getState().confirmRename(`${workspacePath}/a`, '05-c c lin k'),
    ).resolves.toBe(false)

    expect(useFsStore.getState().workspacePath).toBe(workspacePath)
    expect(useFsStore.getState().tree).toEqual([
      expect.objectContaining({
        name: 'a',
        path: `${workspacePath}/a`,
      }),
    ])
    expect(useFsStore.getState().error).toBeNull()
    expect(useFsStore.getState().operationError).toContain('重命名失败')
  })
})
