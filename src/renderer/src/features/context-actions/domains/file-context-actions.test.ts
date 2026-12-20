import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEditorStore } from '../../../stores/editor-store'
import { useTabStore } from '../../../stores/tab-store'
import { useFsStore } from '../../../stores/fs-store'
import { createFileContextCommands, fileMenuContributions } from './file-context-actions'

const fileTarget = {
  kind: 'file' as const,
  workspaceKey: '/workspace',
  path: '/workspace/note.md',
  name: 'note.md',
  fileType: 'file' as const,
  extension: '.md',
}

describe('file context rename', () => {
  beforeEach(() => {
    useFsStore.setState({
      workspacePath: '/workspace',
      tree: [
        {
          name: 'note.md',
          path: '/workspace/note.md',
          type: 'file',
          extension: '.md',
        },
      ],
      operationError: null,
      clipboardEntry: null,
    })
  })

  it('edits the file name inside the context menu and executes the filesystem rename', async () => {
    const contribution = fileMenuContributions.find((item) => item.id === 'file.rename')!
    const confirmRename = vi.fn().mockResolvedValue(true)
    useFsStore.setState({ confirmRename })

    expect(
      contribution.inlineInput?.initialValue({ source: 'context-menu', target: fileTarget }),
    ).toBe('note.md')

    const command = createFileContextCommands().find((item) => item.id === 'fileTree.rename')!
    await command.action({
      source: 'context-menu',
      target: fileTarget,
      inputValue: 'renamed.md',
    })

    expect(confirmRename).toHaveBeenCalledWith('/workspace/note.md', 'renamed.md')
  })

  it('surfaces the filesystem failure instead of silently closing the menu', async () => {
    const confirmRename = vi.fn().mockResolvedValue(false)
    useFsStore.setState({
      confirmRename,
      operationError: '重命名失败: 目标文件已存在',
    })
    const command = createFileContextCommands().find((item) => item.id === 'fileTree.rename')!

    await expect(
      command.action({
        source: 'context-menu',
        target: fileTarget,
        inputValue: 'existing.md',
      }),
    ).rejects.toThrow('重命名失败: 目标文件已存在')
  })
})

describe('file context clipboard', () => {
  it('offers bitmap copy separately from file copy only for supported image files', () => {
    const copy = createFileContextCommands().find((item) => item.id === 'fileTree.copyImage')!
    const image = { ...fileTarget, extension: '.AVIF' }
    expect(copy.visible?.({ source: 'context-menu', target: image })).toBe(true)
    expect(
      copy.visible?.({ source: 'context-menu', target: { ...image, fileType: 'directory' } }),
    ).toBe(false)
    expect(copy.visible?.({ source: 'context-menu', target: fileTarget })).toBe(false)
  })

  it('uses the same copy command for the menu and keyboard shortcut', async () => {
    const copyEntryToClipboard = vi.fn()
    useFsStore.setState({ copyEntryToClipboard })
    const command = createFileContextCommands().find((item) => item.id === 'fileTree.copyEntry')!
    const contribution = fileMenuContributions.find((item) => item.id === 'file.copy-entry')!

    expect(command.shortcut).toBe('⌘C')
    expect(contribution.commandId).toBe(command.id)
    await command.action({ source: 'shortcut', target: fileTarget })

    expect(copyEntryToClipboard).toHaveBeenCalledWith({
      workspacePath: '/workspace',
      path: '/workspace/note.md',
      name: 'note.md',
      fileType: 'file',
    })
  })

  it('pastes through the filesystem store and reports an unavailable clipboard', async () => {
    const command = createFileContextCommands().find((item) => item.id === 'fileTree.pasteEntry')!
    expect(command.enabled?.({ source: 'context-menu', target: fileTarget })).toEqual({
      enabled: false,
      reason: '尚未复制文件或文件夹',
    })

    const pasteClipboardEntry = vi.fn().mockResolvedValue({
      sourcePath: '/workspace/source.md',
      destinationPath: '/workspace/source 副本.md',
    })
    useFsStore.setState({
      clipboardEntry: {
        workspacePath: '/workspace',
        path: '/workspace/source.md',
        name: 'source.md',
        fileType: 'file',
      },
      pasteClipboardEntry,
    })

    expect(command.enabled?.({ source: 'context-menu', target: fileTarget })).toBe(true)
    await command.action({ source: 'shortcut', target: fileTarget })
    expect(pasteClipboardEntry).toHaveBeenCalledWith('/workspace/note.md', 'file')
  })
})

describe('file tree trash with unsaved drafts', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  const trash = createFileContextCommands().find((c) => c.id === 'fileTree.trash')!
  function setup(path: string, answer: number, folder = false, includeAssets = false) {
    const root = folder ? '/workspace/folder' : fileTarget.path
    const target = folder
      ? { ...fileTarget, path: root, name: 'folder', fileType: 'directory' as const, extension: '' }
      : fileTarget
    const trashedPaths = includeAssets ? [root, '/workspace/note.assets'] : [root]
    const remove = vi.fn(async () => ({ trashedPaths, trashedPath: root, failedPaths: [] }))
    const dialog = vi
      .fn()
      .mockResolvedValueOnce({ response: includeAssets ? 2 : 1 })
      .mockResolvedValue({ response: answer })
    const saveTextDocument = vi.fn(async () => ({
      status: 'saved',
      snapshot: { path, content: '修改', hash: 'hash', size: 2, modifiedAt: 2 },
    }))
    vi.stubGlobal('window', {
      cclinkStudio: {
        dialog: { showMessageBox: dialog },
        fs: {
          inspectMarkdownDocument: async () => ({
            assetDirectoryPresent: includeAssets,
            assetDir: '/workspace/note.assets',
          }),
          trashPath: remove,
          trashMarkdownDocument: remove,
          saveTextDocument,
        },
      },
    })
    useFsStore.setState({
      workspacePath: '/workspace',
      tree: [{ name: target.name, path: root, type: target.fileType }],
      refreshDir: async () => true,
    })
    useEditorStore.setState({
      files: {
        [path]: {
          savedContent: '原文',
          currentContent: '修改',
          loading: false,
          dirty: true,
          sessionId: 1,
        },
      },
    })
    useTabStore.setState({
      tabs: [{ id: 'a', type: 'editor', filePath: path, title: 'note.md', icon: '' }],
      activeTabId: 'a',
    })
    return {
      run: () => trash.action({ source: 'context-menu', target }),
      dialog,
      remove,
      saveTextDocument,
    }
  }

  it.each([fileTarget.path, '/workspace/folder/note.md', '/workspace/note.assets/nested.md'])(
    'allows cancelling before trashing the draft at %s',
    async (path) => {
      const { run, dialog, remove } = setup(
        path,
        0,
        path.includes('/folder/'),
        path.includes('.assets/'),
      )
      await run()
      expect(dialog).toHaveBeenCalledTimes(2)
      expect(dialog.mock.calls[1][0]).toMatchObject({
        defaultId: 0,
        cancelId: 0,
        detail: expect.stringContaining(path),
      })
      expect(remove).not.toHaveBeenCalled()
      expect(useEditorStore.getState().files[path].currentContent).toBe('修改')
    },
  )
  it('defaults to keeping assets and blocks an explicit shared deletion for unsaved references', async () => {
    const path = '/workspace/sub/draft.md'
    const { run, dialog, remove } = setup(path, 0, false, true)
    useEditorStore.getState().updateContent(path, '![draft](../note.assets/new.png)')
    await expect(run()).rejects.toThrow('仅 Markdown')
    expect(dialog.mock.calls[0][0]).toMatchObject({ defaultId: 1 })
    expect(remove).not.toHaveBeenCalled()
  })
  it('saves before trashing and only discards on explicit confirmation', async () => {
    for (const answer of [1, 2]) {
      const { run, remove, saveTextDocument } = setup(fileTarget.path, answer)
      await run()
      expect(saveTextDocument).toHaveBeenCalledTimes(answer === 1 ? 1 : 0)
      if (answer === 1)
        expect(saveTextDocument.mock.invocationCallOrder[0]).toBeLessThan(
          remove.mock.invocationCallOrder[0],
        )
      expect(remove).toHaveBeenCalledOnce()
      expect(useEditorStore.getState().files[fileTarget.path]).toBeUndefined()
    }
  })
  it('cancels deletion if saving the affected file failed', async () => {
    const { run, remove, saveTextDocument } = setup(fileTarget.path, 1)
    saveTextDocument.mockRejectedValueOnce(new Error('磁盘已满'))
    await expect(run()).rejects.toThrow('磁盘已满')
    expect(remove).not.toHaveBeenCalled()
    expect(useEditorStore.getState().files[fileTarget.path]?.dirty).toBe(true)
  })
  it('keeps edits made while trashing an earlier confirmed draft', async () => {
    const { run, remove } = setup(fileTarget.path, 2)
    remove.mockImplementationOnce(async () => {
      useEditorStore.getState().updateContent(fileTarget.path, '更晚的修改')
      return { trashedPaths: [fileTarget.path], trashedPath: fileTarget.path, failedPaths: [] }
    })
    await run()
    expect(useEditorStore.getState().files[fileTarget.path]?.currentContent).toBe('更晚的修改')
    expect(useTabStore.getState().tabs).toHaveLength(1)
  })
})
