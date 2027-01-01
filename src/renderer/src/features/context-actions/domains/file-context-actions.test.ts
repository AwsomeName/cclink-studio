import * as writing from '../../writing/open-writing'
import { agentSendMessageInputSchema } from '@shared/ipc/agent-schema'
import { splitInlineReferences } from '../../agent-conversations/payload'
import * as attachments from '../../agent-conversations/markdown-image-attachments'
import { createConversationRuntimeForWorkspace } from '../../agent-conversations/view-model'
import { useAgentStore } from '../../../stores/agent-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { taskInstructionPath } from '@shared/scheduled-task/task-instruction-file'
import { useScheduledTaskStore } from '../../scheduled-tasks/scheduled-task-store'
import { useContextMenuStore } from '../context-menu-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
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

describe('file context commands', () => {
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

  it.each(['fileTree.uploadToDrive', 'fileTree.uploadToDriveAndTrash'])(
    'contributes Drive once for files and rejects a vanished target before IPC',
    async (id) => {
      const command = createFileContextCommands().find((c) => c.id === id)!
      expect(fileMenuContributions.filter((c) => c.commandId === id)).toHaveLength(1)
      const context = { source: 'context-menu' as const, target: fileTarget }
      expect(command.visible?.(context)).toBe(true)
      expect(
        command.visible?.({ ...context, target: { ...fileTarget, fileType: 'directory' } }),
      ).toBe(true)
      useFsStore.setState({ tree: [] })
      await expect(command.action(context)).rejects.toThrow('文件已变化')
    },
  )
  it('opens the selected Markdown directly with writing and no task form', async () => {
    const command = createFileContextCommands().find(
      (item) => item.id === 'fileTree.useCapability',
    )!
    const open = vi.spyOn(writing, 'openWriting').mockResolvedValue()
    try {
      const context = { source: 'context-menu' as const, target: fileTarget }
      expect(command.contextLabel?.(context)).toBe('用写作能力打开')
      await command.action(context)
      expect(open).toHaveBeenCalledWith('/workspace', '/workspace/note.md')
    } finally {
      open.mockRestore()
    }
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

  it('allows Finder paste without a prior internal copy', async () => {
    const command = createFileContextCommands().find((item) => item.id === 'fileTree.pasteEntry')!
    expect(command.enabled?.({ source: 'context-menu', target: fileTarget })).toBe(true)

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

describe('scheduled tasks in the file menu', () => {
  const command = createFileContextCommands().find((c) => c.id === 'fileTree.scheduledTask')!
  const old = { ...fileTarget, name: '旧.longterm.md', path: '/workspace/旧.longterm.md' }
  const content =
    '---\ncclink: longterm/1\nid: 8b30a1e2-1f6b-4c1a-9a51-6f3f2a0c9d11\ntitle: 检查\nduty: 核对样本\nresources: [{path: 样本, access: read}]\nschedule: {kind: weekly, time: "11:00", weekdays: [2], timezone: UTC}\nrules: [规则甲]\nscheduled_task: task-1\ncreated: 2026-01-01\n---\n## 积累的经验\n\n经验甲\n\n## 运行记录\n\n- 忽略这段'
  const workspace = useWorkspaceStore.getState()
  const projection = useScheduledTaskStore.getState()
  const activeTabId = useTabStore.getState().activeTabId
  const open = vi.fn()
  const write = vi.fn()
  const inspect = vi.fn()
  const readFile = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(useTabStore.getState(), 'openTab').mockImplementation(open)
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/workspace' } })
    readFile.mockResolvedValue({ content })
    vi.stubGlobal('window', {
      cclinkStudio: {
        fs: {
          readFile,
          stat: async () => ({ type: 'directory' }),
          saveTextDocument: write,
          writeFile: write,
        },
        scheduledTasks: { inspect, save: write, list: write, setEnabled: write },
      },
    })
  })
  afterEach(() => {
    useWorkspaceStore.setState(workspace, true)
    useTabStore.setState({ activeTabId })
    useScheduledTaskStore.setState(projection, true)
    useContextMenuStore.getState().hide()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  function menu(target: typeof old | (Omit<typeof old, 'fileType'> & { fileType: 'directory' })) {
    useFsStore.setState({
      workspacePath: '/workspace',
      tree: [{ name: target.name, path: target.path, type: target.fileType }],
    })
    useContextMenuStore.getState().show({ target, x: 0, y: 0 })
    return { source: 'context-menu' as const, target: useContextMenuStore.getState().target! }
  }
  it.each([true, false])('uses only read APIs for an archive, linked=%s', async (linked) => {
    inspect.mockResolvedValue({
      success: true,
      tasks: linked ? [{ definition: { id: 'task-1', title: '原登记' } }] : [],
    })
    const context = menu(old)
    expect(command.contextLabel?.(context)).toBe('打开对应的定时任务…')
    expect(readFile).not.toHaveBeenCalled()
    expect(inspect).not.toHaveBeenCalled()
    await command.action(context)
    expect(readFile).toHaveBeenCalledOnce()
    expect(inspect).toHaveBeenCalledOnce()
    expect(inspect).toHaveBeenCalledWith('/workspace')
    expect(write).not.toHaveBeenCalled()
    const tab = open.mock.calls[0][0]
    expect(tab.type).toBe('scheduled-task')
    if (linked) expect(tab.scheduledTask).toEqual({ taskId: 'task-1', draftKey: 'task-1' })
    else {
      expect(tab.scheduledTask).toMatchObject({
        taskId: null,
        prefill: {
          title: '检查',
          resourcePaths: '样本/',
          scheduleKind: 'weekly',
          weekdays: [2],
          time: '11:00',
          timezone: 'UTC',
        },
      })
      for (const part of ['核对样本', '规则甲', '经验甲'])
        expect(tab.scheduledTask.prefill.instruction).toContain(part)
      expect(tab.scheduledTask.prefill.instruction).not.toContain('忽略这段')
    }
  })
  it.each(['tab', 'return', 'project', 'request'])(
    'ignores a late response after a new %s',
    async (change) => {
      inspect.mockResolvedValue({ success: true, tasks: [] })
      const context = menu(old)
      const pending = command.action(context)
      if (change === 'project')
        useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/other' } })
      else if (change === 'request') await command.action(context)
      else {
        useTabStore.setState({ activeTabId: 'another' })
        if (change === 'return') useTabStore.setState({ activeTabId })
      }
      await pending
      expect(open).toHaveBeenCalledTimes(change === 'request' ? 1 : 0)
    },
  )
  it.each(['file', 'directory'] as const)(
    'keeps %s checks out of reserved Markdown formats',
    async (fileType) => {
      for (const name of ['go.work', '周报.LONGTERM', 'a'.repeat(53) + '.work_more']) {
        await command.action(menu({ ...fileTarget, fileType, name, path: '/workspace/' + name }))
        const title = open.mock.lastCall![0].scheduledTask.prefill.title
        expect(title).toBe('检查' + name)
        expect(taskInstructionPath(title, 'local')).not.toMatch(/\.(work|longterm)\.md$/i)
      }
    },
  )
  it.each([' reports', 'reports ', ' \t', '\u3000reports', 'a\nb', 'a\rb', 'a\\b'])(
    'explains unsupported paths %j',
    async (name) => {
      for (const fileType of ['file', 'directory'] as const)
        await expect(
          command.action(menu({ ...fileTarget, fileType, name, path: '/workspace/' + name })),
        ).rejects.toThrow(/不支持/)
      expect(open).not.toHaveBeenCalled()
    },
  )
  it.each(['a\n', 'a\\b'])('explains unsupported archived resources %j', async (name) => {
    readFile.mockResolvedValue({
      content: content.replace('path: 样本', 'path: ' + JSON.stringify(name)),
    })
    inspect.mockResolvedValue({ success: true, tasks: [] })
    await expect(command.action(menu(old))).rejects.toThrow(/换行|反斜杠/)
    expect(open).not.toHaveBeenCalled()
  })
  it('preserves spaces inside a resource name', async () => {
    const name = 'weekly reports'
    await command.action(
      menu({ ...fileTarget, fileType: 'directory', name, path: '/workspace/' + name }),
    )
    expect(open.mock.lastCall![0].scheduledTask.prefill.resourcePaths).toBe('weekly reports/')
  })
  it('explains malformed archives without creating a task', async () => {
    readFile.mockResolvedValue({ content: '坏文件' })
    await expect(command.action(menu(old))).rejects.toThrow(/解析失败.*第 1 行/)
    expect(open).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })
  it.each(['file', 'directory'] as const)(
    'prepares a read-only weekly check for a %s',
    async (fileType) => {
      const context = menu({ ...fileTarget, fileType })
      expect(command.contextLabel?.(context)).toBe('为它建定时任务…')
      await command.action(context)
      const { prefill, taskId } = open.mock.calls[0][0].scheduledTask
      expect(taskId).toBeNull()
      expect(prefill).toMatchObject({
        scheduleKind: 'weekly',
        weekdays: [1],
        time: '09:00',
        resourcePaths: fileType === 'directory' ? 'note.md/' : 'note.md',
      })
      expect(prefill.instruction).toMatch(/只读.*首行.*结论：正常.*结论：发现问题/)
      expect(write).not.toHaveBeenCalled()
    },
  )
})

describe('file tree current draft', () => {
  const send = createFileContextCommands().find((c) => c.id === 'fileTree.sendToConversation')!
  const workspace = { kind: 'local' as const, path: '/workspace' }
  function setup(name: string, type: 'file' | 'directory' = 'file') {
    vi.stubGlobal('requestAnimationFrame', vi.fn())
    const path = '/workspace/' + name
    useWorkspaceStore.setState({ activeWorkspaceRef: workspace, committing: false })
    useFsStore.setState({ workspacePath: workspace.path, tree: [{ name, path, type }] })
    const id = useAgentStore.getState().createConversation({
      runtime: createConversationRuntimeForWorkspace(workspace),
      activate: true,
    })
    const context = {
      source: 'context-menu' as const,
      target: { ...fileTarget, path, name, fileType: type },
    }
    return {
      context,
      run: () => send.action(context),
      chat: () => useAgentStore.getState().conversations[id],
    }
  }
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  it.each([
    ['guide.pdf', 'file', 'file'],
    ['docs', 'directory', 'folder'],
  ] as const)('inserts %s without a persistent mount', async (name, type, kind) => {
    const { run, chat } = setup(name, type)
    await run()
    await run()
    expect(chat().mountedResources).toEqual([])
    const payload = splitInlineReferences(chat().input)
    agentSendMessageInputSchema.parse(payload)
    expect(payload.resources).toMatchObject([
      { kind, ref: { workspaceKey: '/workspace', path: '/workspace/' + name } },
    ])
  })
  it('keeps Markdown image extraction, skips duplicates and rejects a changed conversation during the read', async () => {
    const { run, chat } = setup('note.md')
    const file = { encoding: 'utf-8', content: '![a](./image.png)' }
    const readFile = vi.fn().mockResolvedValue(file)
    vi.stubGlobal('window', { cclinkStudio: { fs: { readFile } } })
    const attach = vi
      .spyOn(attachments, 'attachMarkdownImages')
      .mockResolvedValue({ attached: 1, pathOnly: 0, remote: 0 })
    await run()
    await run()
    expect(attach).toHaveBeenCalledExactlyOnceWith({
      referenceId: expect.any(String),
      markdown: file.content,
      conversationId: chat().id,
      documentPath: '/workspace/note.md',
      workspaceRoot: '/workspace',
    })
    const next = setup('other.md')
    const pending = next.run()
    const other = setup('third.md')
    await expect(pending).rejects.toThrow('切换')
    expect(other.chat().input).toBe('')
    expect(next.chat().input).toBe('')
    expect(attach).toHaveBeenCalledOnce()
  })
  it.each(['file', 'directory'] as const)(
    'orders %s actions and rechecks the workspace after an async read',
    async (type) => {
      const { context, chat } = setup('guide.md', type)
      const { resolveContextMenu } = await import('../resolve-context-menu')
      const { fileMenuContributions } = await import('./file-context-actions')
      const { items } = resolveContextMenu({
        context,
        commands: createFileContextCommands(),
        contributions: fileMenuContributions,
      })
      const order = items.filter((i) => i.contribution.hint).map((i) => i.label)
      expect(order).toEqual([
        ...(type === 'directory' ? ['挂载到会话', '发送到会话'] : ['发送到会话', '挂载到会话']),
        '发送到其他会话…',
      ])
      const mount = createFileContextCommands().find(
        (c) => c.id === 'fileTree.mountToConversation',
      )!
      vi.stubGlobal('window', {
        cclinkStudio: { fs: { readFile: async () => ({ encoding: 'utf-8', content: '' }) } },
      })
      const pending = mount.action(context)
      if (type === 'file') {
        useWorkspaceStore.setState({ generation: useWorkspaceStore.getState().generation + 1 })
        await expect(pending).rejects.toThrow('切换')
      } else await pending
      expect(chat().mountedResources).toHaveLength(type === 'file' ? 0 : 1)
      expect(chat().input).toBe('')
    },
  )
  it('does not attach to another workspace', async () => {
    const { run, chat } = setup('guide.pdf')
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/other' } })
    await expect(run()).rejects.toThrow('其他项目')
    expect(chat().input).toBe('')
  })
})
