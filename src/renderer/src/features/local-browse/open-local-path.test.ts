import { afterEach, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useToastStore } from '../../components/common/Toast'
import { openLocalFile } from './open-local-path'
import { localOpenAnchor } from '@shared/local-open'
import { findLocalTab, localFileDraft } from './local-file-draft'
import type { Tab } from '../../types'

const info = (path: string, workspacePath: string | null = null) => ({
  path,
  workspacePath,
  size: 12,
})
it('prefers current workspace in a mixed selection, otherwise uses first match', () => {
  const files = [info('/tmp/a'), info('/b/a', '/b'), info('/a/test', '/a')]
  expect(localOpenAnchor(files, '/a')).toBe('/a')
  expect(localOpenAnchor(files, null)).toBe('/b')
  expect(localOpenAnchor(files, '/c')).toBe('/b')
  expect(localOpenAnchor([files[0]!], '/a')).toBeNull()
})
it('keeps project work and Gerber semantics only in the owning project', () => {
  for (const path of ['/a/one.work.md', '/a/one.longterm.md']) {
    expect(localFileDraft(info(path), null).type).toBe('editor')
    expect(localFileDraft(info(path), '/a').type).toBe(
      path.endsWith('.work.md') ? 'project-document' : 'editor',
    )
  }
  for (const ext of ['obj', 'mtl', 'glb'])
    expect(localFileDraft(info('/a/test.' + ext), null).type).toBe('model')
  expect(localFileDraft(info('/a/one.gtl'), null)).toMatchObject({
    type: 'file-preview',
    localPreviewReason: expect.stringContaining('多图层'),
  })
  expect(localFileDraft(info('/a/one.gtl'), '/a').type).toBe('hardware-gerber')
  expect(localFileDraft({ ...info('/a/video.ts'), reason: '二进制' }, null).type).toBe(
    'file-preview',
  )
})
it('opens an archive through the ordinary Markdown path without writing or registering', async () => {
  useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/a' })
  const path = '/a/archive.longterm.md'
  const write = vi.fn()
  const resolveLocalFile = vi.fn(async () => info(path, '/a'))
  vi.stubGlobal('window', {
    cclinkStudio: {
      fs: { resolveLocalFile, writeFile: write, saveTextDocument: write },
      scheduledTasks: { save: write, list: write },
      historyFiles: { read: write },
    },
  })
  const id = await openLocalFile(path)
  expect(useTabStore.getState().getActiveTab()).toMatchObject({
    id,
    type: 'editor',
    filePath: path,
  })
  expect(resolveLocalFile).toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})
it('selects the original dirty tab across canonical Unicode spellings, preferring HTML preview', () => {
  const dirty: Tab = {
    id: '1',
    type: 'editor',
    title: 'test',
    icon: '',
    dirty: true,
    filePath: '/a/e\u0301.html',
    workspaceRef: { kind: 'local', path: '/a' },
  }
  expect(findLocalTab([dirty], '/a', '/a/é.html', 'browser')).toBe(dirty)
  expect(findLocalTab([dirty], '/b', '/a/é.html', 'browser')).toBeUndefined()
  const preview: Tab = { ...dirty, id: '2', type: 'browser' }
  expect(findLocalTab([dirty, preview], '/a', '/a/é.html', 'browser')).toBe(preview)
})

afterEach(() => {
  vi.unstubAllGlobals()
  useTabStore.setState({ tabs: [], activeTabId: null })
  useWorkbenchWindowStore.setState({ placements: {} })
})
it.each(['cclink', 'codexhost'] as const)(
  'keeps external documents local under %s and refocuses the detached original',
  async (transport) => {
    const ref = remoteWorkspaceRef(
      { workspaceId: 'demo', endpointId: 'machine', path: '/work' },
      transport,
    )
    useWorkspaceStore.getState().commitActiveWorkspace(ref)
    const focusTabWindow = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', {
      cclinkStudio: {
        fs: {
          resolveLocalFile: vi.fn(async (path: string) =>
            info(path === '/alias' ? '/tmp/file.md' : path),
          ),
        },
        workbenchWindow: { focusTabWindow },
      },
    })
    await openLocalFile(['/tmp/file.md', '/tmp/second.pdf', '/alias'], {
      switchToMatchedWorkspace: true,
    })
    const tabs = useTabStore.getState()
    expect(tabs.tabs).toHaveLength(2)
    const first = tabs.getActiveTab()!
    expect(first).toMatchObject({
      localExternal: true,
      type: 'editor',
      filePath: '/tmp/file.md',
      workspaceRef: ref,
    })
    expect(first.remoteFile).toBeUndefined()
    const dirty = { ...first, dirty: true }
    useTabStore.setState({ tabs: [dirty] })
    useWorkbenchWindowStore.getState().applyPlacement({
      windowId: 'aux',
      tabId: first.id,
      workspaceKey: workspaceRefKey(ref),
      state: 'attached',
      active: true,
      generation: 1,
    })
    const resolve = vi.mocked(window.cclinkStudio.fs.resolveLocalFile)
    resolve.mockClear()
    await openLocalFile('/alias', { switchToMatchedWorkspace: true })
    expect(resolve).toHaveBeenCalledExactlyOnceWith('/alias', 'identity')
    expect(focusTabWindow).toHaveBeenCalledExactlyOnceWith({
      tabId: first.id,
      workspaceKey: workspaceRefKey(ref),
    })
    expect(useTabStore.getState().tabs[0]).toBe(dirty)
  },
)

it('keeps strict workspace opens scoped and rejects a linked directory swapped during open', async () => {
  useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/a' })
  const path = '/a/notes/page.html'
  const resolveLocalFile = vi.fn(async () => info('/outside/page.html'))
  vi.stubGlobal('window', { cclinkStudio: { fs: { resolveLocalFile } } })
  try {
    await openLocalFile(path, { workspaceOnly: true })
    expect(useToastStore.getState().message).toContain('文件不在会话所属工作空间内')
    resolveLocalFile.mockResolvedValueOnce(info('/first/page.html'))
    await openLocalFile(path, { workspaceOnly: 'include-linked-directories' })
    expect(useToastStore.getState().message).toContain('文件或所属项目已变化')
    expect(useTabStore.getState().tabs).toHaveLength(0)
  } finally {
    useToastStore.getState().dismiss()
  }
})

it('never duplicates a local preview into an ordinary browser descriptor', async () => {
  useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/a' })
  vi.stubGlobal('window', {
    cclinkStudio: { fs: { resolveLocalFile: vi.fn(async (path: string) => info(path)) } },
  })
  await openLocalFile('/tmp/sample.html')
  const tab = useTabStore.getState().getActiveTab()!
  expect(tab.localExternal).toBe(true)
  useTabStore.getState().duplicateTab(tab.id)
  expect(useTabStore.getState().tabs).toEqual([tab])
})

it('retries an unavailable tab in place and keeps it external', async () => {
  useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/a' })
  const path = '/tmp/gone.md'
  const resolveLocalFile = vi.fn(async () => info(path))
  vi.stubGlobal('window', { cclinkStudio: { fs: { resolveLocalFile } } })
  await openLocalFile(path)
  const tab = useTabStore.getState().getActiveTab()!
  useTabStore.setState({ tabs: [{ ...tab, type: 'file-preview', localOpenError: 'missing' }] })
  expect(await openLocalFile(path)).toBe(tab.id)
  expect(useTabStore.getState().tabs).toHaveLength(1)
  expect(useTabStore.getState().getActiveTab()).toMatchObject({
    type: 'editor',
    localOpenError: undefined,
    localExternal: true,
  })
})

it('navigates with one stack for context menu and double click and preserves view mode', async () => {
  useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/a' })
  const store = useTabStore.getState()
  store.openTab({ type: 'folder-browser', folderBrowser: { path: '/a' }, title: 'a', icon: 'F' })
  const id = store.getActiveTab()!.id
  store.setFolderView(id, { filter: 'child', icons: true })
  const { openLocalEntry } = await import('../context-actions/domains/local-entry-context-actions')
  await openLocalEntry({ tabId: id, path: '/a/child', fileType: 'directory' })
  expect(store.getActiveTab()?.folderView).toMatchObject({ back: ['/a'], filter: '', icons: true })
  store.setFolderBrowser(id, { path: '/a' }, 'back')
  expect(store.getActiveTab()?.folderView).toMatchObject({ back: [], forward: ['/a/child'] })
})

it.each([false, true])(
  'refreshes the owner of an existing dirty tab without reloading it (Finder %s)',
  async (switchToMatchedWorkspace) => {
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/a' })
    const path = '/a/nested/doc.md'
    let owner = '/a'
    const resolveLocalFile = vi.fn(async (file: string) => info(file, file === path ? owner : '/a'))
    vi.stubGlobal('window', { cclinkStudio: { fs: { resolveLocalFile } } })
    const id = await openLocalFile(path)
    useTabStore.getState().updateTabDirty(id!, true)
    owner = '/a/nested'
    resolveLocalFile.mockClear()
    expect(await openLocalFile([path, '/a/stay.md'], { switchToMatchedWorkspace })).toBe(id)
    expect(useTabStore.getState().getActiveTab()).toMatchObject({
      id,
      dirty: true,
      localExternal: true,
      matchedLocalRoot: owner,
    })
    expect(resolveLocalFile).not.toHaveBeenCalledWith(path)
    owner = '/a'
    expect(await openLocalFile(path)).toBe(id)
    expect(useTabStore.getState().getActiveTab()).toMatchObject({
      id,
      dirty: true,
      localExternal: undefined,
      matchedLocalRoot: undefined,
    })
  },
)

it('targets the right Finder path and retries only the denied file in a mixed failure', async () => {
  useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/a' })
  const revealLocalPath = vi.fn(async () => {})
  let permission = false
  const resolveLocalFile = vi.fn(async (path: string) => {
    if (path.endsWith('.icloud')) throw Error('仅在 iCloud 云端')
    if (!permission) throw Error('ACCESS_DENIED: 拒绝')
    return info(path, '/a')
  })
  vi.stubGlobal('window', { cclinkStudio: { fs: { resolveLocalFile, revealLocalPath } } })
  const action = (label: string) =>
    useToastStore
      .getState()
      .actions.find((a) => a.label === label)!
      .run()
  await openLocalFile(['/a/private.md', '/a/cloud.icloud'], { switchToMatchedWorkspace: true })
  action('在 Finder 中显示')
  expect(revealLocalPath).toHaveBeenCalledExactlyOnceWith('/a/cloud.icloud')
  action('处理权限问题')
  expect(useToastStore.getState().actions.map((a) => a.label)).toEqual(['打开系统设置', '重试'])
  resolveLocalFile.mockClear()
  permission = true
  action('重试')
  await vi.waitFor(() =>
    expect(useTabStore.getState().getActiveTab()?.filePath).toBe('/a/private.md'),
  )
  expect(resolveLocalFile.mock.calls.every(([path]) => path === '/a/private.md')).toBe(true)
  useToastStore.getState().dismiss()
})

it('does not dismiss first-use setup during an active operation', async () => {
  useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'global' })
  vi.stubGlobal('window', {
    cclinkStudio: { fs: { resolveLocalFile: vi.fn(async (path: string) => info(path)) } },
  })
  useFixedSpacesStore.setState({ firstUse: true, firstUseBusy: true })
  await openLocalFile('/tmp/test.md')
  expect(useFixedSpacesStore.getState().firstUse).toBe(true)
  useFixedSpacesStore.setState({ firstUseBusy: false })
  await openLocalFile('/tmp/test.md')
  expect(useFixedSpacesStore.getState().firstUse).toBe(false)
})

it.each([false, true])(
  'recovers a missing HTML source without replacing it with a browser (Finder %s)',
  async (finder) => {
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/a' })
    const path = '/tmp/page.html'
    vi.stubGlobal('window', {
      cclinkStudio: { fs: { resolveLocalFile: vi.fn(async () => info(path)) } },
    })
    await openLocalFile(path)
    const tab = useTabStore.getState().getActiveTab()!
    const missing: Tab = {
      ...tab,
      type: 'file-preview',
      localOpenError: 'missing',
      localOriginalType: 'editor',
      dirty: true,
      initialUrl: undefined,
    }
    useTabStore.setState({
      tabs: finder
        ? [missing]
        : [{ ...missing, id: 'preview', localOriginalType: 'browser', dirty: false }, missing],
    })
    expect(
      await openLocalFile(
        path,
        finder ? { switchToMatchedWorkspace: true } : { retryTabId: tab.id },
      ),
    ).toBe(tab.id)
    expect(useTabStore.getState().getActiveTab()).toMatchObject({
      type: 'editor',
      dirty: true,
      localOpenError: undefined,
      initialUrl: undefined,
    })
    if (!finder) {
      expect(await openLocalFile(path, { switchToMatchedWorkspace: true })).toBe('preview')
      expect(useTabStore.getState().getActiveTab()?.type).toBe('browser')
      expect(useTabStore.getState().tabs.find((t) => t.id === tab.id)?.type).toBe('editor')
    }
  },
)

it('rechecks a denied link as a directory on retry in its original folder tab', async () => {
  useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/a' })
  const store = useTabStore.getState()
  store.openTab({ type: 'folder-browser', folderBrowser: { path: '/a' }, title: 'a', icon: 'F' })
  const tabId = store.getActiveTab()!.id
  const stat = vi
    .fn()
    .mockRejectedValueOnce(Error('EPERM'))
    .mockResolvedValue({ type: 'directory' })
  vi.stubGlobal('window', { cclinkStudio: { fs: { stat } } })
  const { openLocalEntry } = await import('../context-actions/domains/local-entry-context-actions')
  await openLocalEntry({ tabId, path: '/a/link', fileType: 'directory', unresolvedLink: true })
  expect(useToastStore.getState().actions.map((a) => a.label)).toEqual(['打开系统设置', '重试'])
  useToastStore
    .getState()
    .actions.find((a) => a.label === '重试')!
    .run()
  await vi.waitFor(() => expect(store.getActiveTab()?.folderBrowser?.path).toBe('/a/link'))
})

it('restores the HTML sibling requested by history and only revokes a closed editor grant', async () => {
  useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/a' })
  const path = '/tmp/pair.html'
  const resolveLocalFile = vi.fn(async () => info(path))
  const releaseExternalWrite = vi.fn(async () => {})
  vi.stubGlobal('window', { cclinkStudio: { fs: { resolveLocalFile, releaseExternalWrite } } })
  const preview = await openLocalFile(path)
  resolveLocalFile.mockClear()
  const source = await openLocalFile(path, { restoreHtmlView: 'editor' })
  expect(resolveLocalFile).toHaveBeenCalledWith(path)
  expect(source).not.toEqual(preview)
  expect(useTabStore.getState().getActiveTab()).toMatchObject({
    type: 'editor',
    localExternal: true,
  })
  expect(await openLocalFile(path, { switchToMatchedWorkspace: true })).toBe(preview)
  useTabStore.getState().closeTab(preview!)
  expect(releaseExternalWrite).not.toHaveBeenCalled()
  expect(await openLocalFile(path, { switchToMatchedWorkspace: true })).toBe(source)
  const restored = await openLocalFile(path, { restoreHtmlView: 'browser' })
  expect(restored).not.toEqual(source)
  expect(await openLocalFile(path, { restoreHtmlView: 'editor' })).toBe(source)
  expect(useTabStore.getState().tabs).toHaveLength(2)
  useTabStore.getState().closeTab(source!)
  expect(releaseExternalWrite).toHaveBeenCalledExactlyOnceWith(path)
})

it('recovers the original unavailable HTML source alongside a working preview', async () => {
  const ref = { kind: 'local' as const, path: '/a' }
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  const filePath = '/tmp/sample.html'
  vi.stubGlobal('window', {
    cclinkStudio: { fs: { resolveLocalFile: vi.fn(async () => info(filePath)) } },
  })
  const preview = await openLocalFile(filePath)
  useTabStore.setState((state) => ({
    tabs: [
      ...state.tabs,
      {
        id: 'source',
        title: 'sample.html',
        icon: '',
        type: 'file-preview',
        filePath,
        workspaceRef: ref,
        dirty: true,
        localExternal: true,
        localOriginalType: 'editor',
        localOpenError: 'missing',
      },
    ],
  }))
  expect(await openLocalFile(filePath, { restoreHtmlView: 'editor' })).toBe('source')
  expect(useTabStore.getState().getActiveTab()).toMatchObject({
    type: 'editor',
    dirty: true,
    localOpenError: undefined,
  })
  expect(await openLocalFile(filePath, { switchToMatchedWorkspace: true })).toBe(preview)
  expect(useTabStore.getState().tabs).toHaveLength(2)
})
