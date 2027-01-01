import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useToastStore } from '../components/common/Toast'
import { useEditorStore, type EditorFileState } from '../stores/editor-store'
import { useWorkspaceStore } from '../stores/workspace-store'
import { useFsStore } from '../stores/fs-store'
import { useTabStore } from '../stores/tab-store'
import { saveEditorAs } from './save-editor-as'

const file = (content: string, dirty = false): EditorFileState => ({
  savedContent: dirty ? 'old' : content,
  currentContent: content,
  dirty,
  loading: false,
})
const snapshot = (path: string, content: string) => ({
  path,
  content,
  hash: 'hash',
  modifiedAt: 1,
  size: content.length,
})
const editorTab = (id: string, filePath?: string) => ({
  id,
  type: 'editor' as const,
  title: filePath?.split('/').pop() ?? '未命名.md',
  icon: '📄',
  filePath,
})

let disk: Record<string, string>
const showSaveDialog = vi.fn()
const saveMarkdownDocumentAs = vi.fn()
const saveTextDocument = vi.fn()
const pick = (filePath: string) => showSaveDialog.mockResolvedValue({ canceled: false, filePath })
const tab = (id: string) => useTabStore.getState().tabs.find((item) => item.id === id)

beforeEach(() => {
  vi.clearAllMocks()
  disk = { '/p/a.md': 'old' }
  saveMarkdownDocumentAs.mockImplementation(async ({ targetPath, content }) => {
    disk[targetPath] = content
    return { filePath: targetPath, copiedAssets: 0, snapshot: snapshot(targetPath, content) }
  })
  saveTextDocument.mockImplementation(async ({ filePath, content }) => {
    disk[filePath] = content
    return { status: 'saved', snapshot: snapshot(filePath, content) }
  })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() })
  vi.stubGlobal('window', {
    cclinkStudio: {
      dialog: { showSaveDialog },
      fs: {
        resolveLocalFile: vi.fn(async (path: string) => ({
          path,
          size: 12,
          workspacePath: path.startsWith('/p/') ? '/p' : null,
        })),
        saveMarkdownDocumentAs,
        saveTextDocument,
        readTextDocument: async (path: string) => snapshot(path, disk[path]),
      },
    },
  })
  useToastStore.setState({ show: vi.fn() })
  useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/p' })
  useFsStore.setState({ workspacePath: '/p', tree: [], selectedPath: null, lastSelectedPath: null })
  useEditorStore.setState({ files: { '/p/a.md': file('edited', true) }, pendingUpdates: [] })
  useTabStore.setState({ tabs: [editorTab('a', '/p/a.md')], activeTabId: 'a' })
})

describe('saveEditorAs', () => {
  it('opens beside the original, switches the tab and leaves the original on disk', async () => {
    pick('/p/sub/b.md')
    expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(true)
    expect(showSaveDialog.mock.calls[0][0].defaultPath).toBe('/p/a.md')
    expect(disk).toEqual({ '/p/a.md': 'old', '/p/sub/b.md': 'edited' })
    expect(tab('a')).toMatchObject({ filePath: '/p/sub/b.md', title: 'b.md' })
    expect(useEditorStore.getState().files['/p/sub/b.md']).toMatchObject({
      currentContent: 'edited',
      dirty: false,
    })
    expect(useEditorStore.getState().files['/p/a.md']).toBeUndefined()
  })

  it('does not carry an unresolved original conflict into a new copy', async () => {
    useEditorStore.setState({
      files: {
        '/p/a.md': {
          ...file('local', true),
          externalContent: 'external',
          externalHash: 'external-hash',
          error: '文件已被外部修改',
        },
      },
    })
    disk['/p/a.md'] = 'external'
    pick('/p/copy.md')
    expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(true)
    expect(useEditorStore.getState().files['/p/copy.md']).toMatchObject({
      currentContent: 'local',
      externalContent: undefined,
      externalHash: undefined,
      dirty: false,
      error: undefined,
    })
    expect(disk['/p/a.md']).toBe('external')
  })

  it.each(['/p/a.md', '/p/copy.md'])(
    'passes the picker version through to %s',
    async (filePath) => {
      const expectedHash = 'a'.repeat(64)
      showSaveDialog.mockResolvedValue({
        canceled: false,
        filePath,
        markdownTargetHash: expectedHash,
      })
      expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(true)
      if (filePath === '/p/a.md')
        expect(saveTextDocument).toHaveBeenCalledWith(
          expect.objectContaining({ expectedHash, force: false }),
        )
      else
        expect(saveMarkdownDocumentAs).toHaveBeenCalledWith(
          expect.objectContaining({ expectedHash, targetPath: filePath }),
        )
    },
  )

  it('changes nothing when cancelled', async () => {
    showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' })
    expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(false)
    expect(disk).toEqual({ '/p/a.md': 'old' })
    expect(useEditorStore.getState().files['/p/a.md'].dirty).toBe(true)
  })

  it('saves in place when the same file is chosen', async () => {
    pick('/p/a.md')
    expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(true)
    expect(saveMarkdownDocumentAs).not.toHaveBeenCalled()
    expect(disk['/p/a.md']).toBe('edited')
  })

  it('refuses a target that is open with unsaved changes', async () => {
    useEditorStore.setState((state) => ({
      files: { ...state.files, '/p/b.md': file('other draft', true) },
    }))
    pick('/p/b.md')
    expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(false)
    expect(disk['/p/b.md']).toBeUndefined()
    expect(useEditorStore.getState().files['/p/b.md'].currentContent).toBe('other draft')
    expect(tab('a')?.filePath).toBe('/p/a.md')
  })

  it('replaces the tab of a target that is open without changes', async () => {
    useEditorStore.setState((state) => ({ files: { ...state.files, '/p/b.md': file('b') } }))
    useTabStore.setState({
      tabs: [editorTab('a', '/p/a.md'), editorTab('b', '/p/b.md')],
      activeTabId: 'a',
    })
    pick('/p/b.md')
    expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(true)
    expect(useTabStore.getState().tabs.map((item) => item.filePath)).toEqual(['/p/b.md'])
    expect(useEditorStore.getState().files['/p/b.md'].currentContent).toBe('edited')
  })

  it('keeps the tab on the original when writing fails', async () => {
    saveMarkdownDocumentAs.mockRejectedValueOnce(new Error('磁盘已满'))
    pick('/p/b.md')
    expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(false)
    expect(tab('a')?.filePath).toBe('/p/a.md')
    expect(useEditorStore.getState().files['/p/a.md'].currentContent).toBe('edited')
  })

  it('writes other text files directly, keeping their extension in the dialog', async () => {
    useEditorStore.setState({ files: { '/p/a.json': file('{}', true) } })
    useTabStore.setState({ tabs: [editorTab('a', '/p/a.json')], activeTabId: 'a' })
    pick('/p/b.json')
    expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.json' })).toBe(true)
    expect(showSaveDialog.mock.calls[0][0].filters[0].extensions).toEqual(['json'])
    expect(saveMarkdownDocumentAs).not.toHaveBeenCalled()
    expect(disk['/p/b.json']).toBe('{}')
  })

  it('only writes a copy for an editor embedded in a page', async () => {
    pick('/p/b.md')
    expect(await saveEditorAs({ tabId: 'plan:/p/a.md', filePath: '/p/a.md' })).toBe(true)
    expect(disk['/p/b.md']).toBe('edited')
    expect(useEditorStore.getState().files['/p/a.md'].dirty).toBe(true)
  })

  it('keeps text typed while the file is being written', async () => {
    saveMarkdownDocumentAs.mockImplementationOnce(async ({ targetPath, content }) => {
      useEditorStore.getState().updateContent('/p/a.md', 'edited more')
      return { filePath: targetPath, copiedAssets: 0, snapshot: snapshot(targetPath, content) }
    })
    pick('/p/b.md')
    expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(true)
    expect(useEditorStore.getState().files['/p/b.md']).toMatchObject({
      savedContent: 'edited',
      currentContent: 'edited more',
      dirty: true,
    })
  })

  it('binds the copy to its canonical nested owner instead of the parent project', async () => {
    const outside = '/Downloads/a.md'
    useEditorStore.setState({ files: { [outside]: file('draft', true) } })
    useTabStore.setState({
      tabs: [{ ...editorTab('a', outside), localExternal: true }],
      activeTabId: 'a',
    })
    pick('/link/new.md')
    vi.mocked(window.cclinkStudio.fs.resolveLocalFile).mockResolvedValueOnce({
      path: '/p/child/new.md',
      workspacePath: '/p/child',
      size: 5,
    })
    expect(await saveEditorAs({ tabId: 'a', filePath: outside })).toBe(true)
    expect(tab('a')).toMatchObject({
      filePath: '/p/child/new.md',
      localExternal: true,
      matchedLocalRoot: '/p/child',
    })
    expect(useEditorStore.getState().files['/p/child/new.md'].currentContent).toBe('draft')
  })

  it('stays on the project file when the copy goes outside the project', async () => {
    pick('/Downloads/b.md')
    expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(true)
    expect(disk['/Downloads/b.md']).toBe('edited')
    expect(tab('a')?.filePath).toBe('/p/a.md')
    expect(useEditorStore.getState().files['/p/a.md'].dirty).toBe(true)
  })

  it('brings an outside file into the project after its grant expired', async () => {
    const outside = '/Downloads/a.md'
    useEditorStore.setState({ files: { [outside]: file('![x](a.assets/x.png)', true) } })
    useTabStore.setState({
      tabs: [{ ...editorTab('a', outside), localExternal: true, matchedLocalRoot: '/Downloads' }],
      activeTabId: 'a',
    })
    saveMarkdownDocumentAs.mockRejectedValueOnce(new Error('OUTSIDE_WORKSPACE: 没有授权'))
    pick('/p/b.md')
    expect(await saveEditorAs({ tabId: 'a', filePath: outside })).toBe(true)
    expect(tab('a')?.localExternal).toBeUndefined()
    expect(tab('a')?.matchedLocalRoot).toBeUndefined()
    expect(disk['/p/b.md']).toBe('![x](a.assets/x.png)')
    expect(tab('a')?.filePath).toBe('/p/b.md')
    expect(useToastStore.getState().show).toHaveBeenCalledWith(
      expect.stringContaining('图片没有一起复制'),
      'info',
    )
  })
})

it('preserves edits made in the destination tab during Save As', async () => {
  const target = '/p/b.md'
  pick(target)
  disk[target] = 'old B'
  useEditorStore.setState((s) => ({
    files: { ...s.files, [target]: { ...file('old B'), versionHash: 'original-b' } },
  }))
  useTabStore.setState({
    tabs: [editorTab('a', '/p/a.md'), editorTab('b', target)],
    activeTabId: 'a',
  })
  saveMarkdownDocumentAs.mockImplementationOnce(async ({ targetPath, content }) => {
    useTabStore.getState().activateTab('b')
    useEditorStore.getState().updateContent(target, 'new B unsaved')
    disk[targetPath] = content
    return { filePath: targetPath, copiedAssets: 0, snapshot: snapshot(targetPath, content) }
  })
  expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(true)
  expect(disk[target]).toBe('edited')
  expect(useEditorStore.getState().files[target]).toMatchObject({
    dirty: true,
    currentContent: 'new B unsaved',
    externalContent: 'edited',
  })
  expect(tab('b')?.filePath).toBe(target)
  expect(tab('a')?.filePath).toBe('/p/a.md')
  expect(useEditorStore.getState().files['/p/a.md'].dirty).toBe(true)
})

it('queues target saves during copying and releases them into conflict protection', async () => {
  const target = '/p/b.md'
  pick(target)
  disk[target] = 'before'
  useEditorStore.setState((s) => ({
    files: { ...s.files, [target]: { ...file('before'), versionHash: 'before', sessionId: 1234 } },
  }))
  useTabStore.setState({
    tabs: [editorTab('a', '/p/a.md'), editorTab('b', target)],
    activeTabId: 'a',
  })
  let pending: Promise<string> | undefined
  saveMarkdownDocumentAs.mockImplementationOnce(async ({ targetPath, content }) => {
    const editor = useEditorStore.getState()
    editor.updateContent(target, 'a later edit')
    pending = editor.saveFile(target)
    disk[target] = content
    return { filePath: targetPath, copiedAssets: 0, snapshot: snapshot(target, content) }
  })
  expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(true)
  expect(await pending).toBe('conflict')
  expect(saveTextDocument).not.toHaveBeenCalled()
  expect(useEditorStore.getState().files[target].currentContent).toBe('a later edit')
})

it('checks the open editor under the NFC equivalent picker spelling before any write', async () => {
  useEditorStore.setState((state) => ({
    files: { ...state.files, ['/p/é.md'.normalize('NFD')]: file('keep', true) },
  }))
  pick('/p/é.md')
  expect(await saveEditorAs({ tabId: 'a', filePath: '/p/a.md' })).toBe(false)
  expect(saveMarkdownDocumentAs).not.toHaveBeenCalled()
})

it('promotes an external work document to the project view on Save As', async () => {
  const path = '/Downloads/task.work.md'
  const dest = '/p/copy.work.md'
  useEditorStore.setState({ files: { [path]: file('task', true) } })
  useTabStore.setState({ tabs: [{ ...editorTab('a', path), localExternal: true }] })
  pick(dest)
  expect(await saveEditorAs({ tabId: 'a', filePath: path })).toBe(true)
  expect(tab('a')).toMatchObject({
    filePath: dest,
    type: 'project-document',
    icon: '◎',
    localExternal: undefined,
  })
  expect(disk[dest]).toBe('task')
  expect(useEditorStore.getState().files[dest]).toBeUndefined()
})

it('keeps an external longterm document in the Markdown editor on Save As', async () => {
  const path = '/Downloads/task.longterm.md'
  const dest = '/p/copy.longterm.md'
  useEditorStore.setState({ files: { [path]: file('task', true) } })
  useTabStore.setState({ tabs: [{ ...editorTab('a', path), localExternal: true }] })
  pick(dest)
  expect(await saveEditorAs({ tabId: 'a', filePath: path })).toBe(true)
  expect(tab('a')).toMatchObject({
    filePath: dest,
    type: 'editor',
    icon: '📄',
    localExternal: undefined,
  })
  expect(disk[dest]).toBe('task')
})

it('keeps a live editor when text changes while a project task is being saved', async () => {
  const path = '/Downloads/task.work.md'
  const dest = '/p/copy.work.md'
  useEditorStore.setState({ files: { [path]: file('task', true) } })
  useTabStore.setState({ tabs: [{ ...editorTab('a', path), localExternal: true }] })
  pick(dest)
  saveMarkdownDocumentAs.mockImplementationOnce(async ({ targetPath, content }) => {
    useEditorStore.getState().updateContent(path, 'newer')
    return { filePath: targetPath, copiedAssets: 0, snapshot: snapshot(targetPath, content) }
  })
  expect(await saveEditorAs({ tabId: 'a', filePath: path })).toBe(true)
  expect(tab('a')).toMatchObject({ filePath: dest, type: 'editor' })
  expect(useEditorStore.getState().files[dest]).toMatchObject({
    dirty: true,
    currentContent: 'newer',
  })
})

it('reuses an already open work task across NFC spellings and retains edits made in flight', async () => {
  const path = '/Downloads/draft.md'
  const dest = '/p/é.work.md'
  const task = {
    ...editorTab('existing', dest.normalize('NFD')),
    type: 'project-document' as const,
    workspaceRef: { kind: 'local' as const, path: '/p' },
  }
  const source = { ...editorTab('a', path), localExternal: true as const }
  useEditorStore.setState({ files: { [path]: file('task', true) } })
  useTabStore.setState({ tabs: [source, { ...task, dirty: true }] })
  pick(dest)
  expect(await saveEditorAs({ tabId: 'a', filePath: path })).toBe(false)
  expect(saveMarkdownDocumentAs).not.toHaveBeenCalled()
  useTabStore.setState({ tabs: [source, task] })
  saveMarkdownDocumentAs.mockImplementationOnce(async ({ targetPath, content }) => {
    useEditorStore.getState().updateContent(path, 'newer')
    return { filePath: targetPath, copiedAssets: 0, snapshot: snapshot(targetPath, content) }
  })
  expect(await saveEditorAs({ tabId: 'a', filePath: path })).toBe(true)
  expect(tab('a')?.filePath).toBe(path)
  expect(useEditorStore.getState().files[path]).toMatchObject({
    dirty: true,
    currentContent: 'newer',
  })
  expect(await saveEditorAs({ tabId: 'a', filePath: path })).toBe(true)
  expect(disk[dest]).toBe('newer')
  expect(useTabStore.getState().tabs.map((t) => t.id)).toEqual(['existing'])
  expect(useTabStore.getState().activeTabId).toBe('existing')
  expect(useEditorStore.getState().files[path]).toBeUndefined()
})

it('uses the selected HTML version and refreshes the existing preview only after success', async () => {
  const path = '/p/first.html'
  const dest = '/p/second.html'
  const preview = {
    ...editorTab('preview', dest),
    type: 'browser' as const,
    workspaceRef: { kind: 'local' as const, path: '/p' },
  }
  useTabStore.setState({ tabs: [editorTab('a', path), preview] })
  useEditorStore.setState({ files: { [path]: file('new', true) } })
  const { useBrowserStore } = await import('../stores/browser-store')
  useBrowserStore.getState().ensureTab('preview', 'file://' + dest)
  const reload = vi.fn(async () => {})
  Object.assign(window.cclinkStudio, { browser: { reload } })
  const hash = 'a'.repeat(64)
  showSaveDialog.mockResolvedValue({
    canceled: false,
    filePath: dest,
    markdownTargetHash: hash,
    saveAsId: 'picked',
  })
  saveTextDocument.mockResolvedValueOnce({ status: 'conflict' })
  expect(await saveEditorAs({ tabId: 'a', filePath: path })).toBe(false)
  expect(reload).not.toHaveBeenCalled()
  expect(await saveEditorAs({ tabId: 'a', filePath: path })).toBe(true)
  expect(saveTextDocument).toHaveBeenCalledWith({
    filePath: dest,
    content: 'new',
    expectedHash: hash,
    saveAsId: 'picked',
  })
  expect(reload).toHaveBeenCalledExactlyOnceWith('preview')
  useBrowserStore.setState({ tabs: {} })
})
