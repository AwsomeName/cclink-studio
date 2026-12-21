import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
      mocks.handlers.set(channel, handler)
    }),
  },
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
    showMessageBox: vi.fn(),
  },
}))

vi.mock('electron', () => ({ ipcMain: mocks.ipcMain, dialog: mocks.dialog }))

import { registerDialogIpc } from './dialog-ipc'
import { registerEditorIpc } from './editor-ipc'

describe('renderer response IPC boundaries', () => {
  beforeEach(() => {
    mocks.handlers.clear()
  })

  it('rejects untrusted dialog callers before opening native UI', () => {
    registerDialogIpc(createWindow() as never, createGuard('trusted') as never)

    expect(() => mocks.handlers.get('dialog:showOpenDialog')?.({ sender: 'other' }, {})).toThrow(
      'untrusted',
    )
    expect(mocks.dialog.showOpenDialog).not.toHaveBeenCalled()
  })

  it('passes a validated default directory to the native open dialog', async () => {
    const mainWindow = createWindow()
    mocks.dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    registerDialogIpc(mainWindow as never, createGuard('trusted') as never)

    await mocks.handlers.get('dialog:showOpenDialog')?.(
      { sender: 'trusted' },
      { title: '选择 Markdown', defaultPath: '/workspace/project' },
    )

    expect(mocks.dialog.showOpenDialog).toHaveBeenCalledWith(mainWindow, {
      title: '选择 Markdown',
      defaultPath: '/workspace/project',
      properties: ['openFile'],
      filters: undefined,
    })
  })

  it('registers an exact renderer-bound capability after native file selection', async () => {
    const sender = { id: 42 }
    const sink = {
      captureEditorSaveTarget: vi.fn(),
      registerPickerSelection: vi.fn(),
      captureMarkdownSaveTarget: vi.fn(),
    }
    mocks.dialog.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ['/outside/canary.apk'],
    })
    registerDialogIpc(createWindow() as never, createGuard(sender) as never, () => sink)

    await mocks.handlers.get('dialog:showOpenDialog')?.({ sender }, { title: '选择 APK' })

    expect(sink.registerPickerSelection).toHaveBeenCalledWith(
      42,
      ['/outside/canary.apk'],
      'file-read',
    )
  })

  it('does not issue an old picker grant after switching away and back', async () => {
    const sender = { id: 42 }
    const sink = {
      captureEditorSaveTarget: vi.fn(),
      registerPickerSelection: vi.fn(),
      captureMarkdownSaveTarget: vi.fn(),
    }
    let generation = 1
    const guard = {
      ...createGuard(sender),
      workspaceActivation: () => ({ workspacePath: '/a', generation }),
    }
    mocks.dialog.showSaveDialog.mockImplementationOnce(async () => {
      generation += 2
      return { canceled: false, filePath: '/b/note.md' }
    })
    registerDialogIpc(createWindow() as never, guard as never, () => sink)
    await expect(
      mocks.handlers.get('dialog:showSaveDialog')!({ sender }, { title: '另存为' }),
    ).resolves.toMatchObject({ canceled: true })
    expect(sink.registerPickerSelection).not.toHaveBeenCalled()
  })

  it('binds the selected Markdown target version to the picker result', async () => {
    const sender = { id: 42 }
    const sink = {
      captureEditorSaveTarget: vi.fn(),
      registerPickerSelection: vi.fn(),
      captureMarkdownSaveTarget: vi.fn().mockResolvedValue(null),
    }
    mocks.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: '/p/new.md' })
    registerDialogIpc(createWindow() as never, createGuard(sender) as never, () => sink)
    const result = await mocks.handlers.get('dialog:showSaveDialog')?.(
      { sender },
      { title: '另存为' },
    )
    expect(sink.captureMarkdownSaveTarget).toHaveBeenCalledWith(42, '/p/new.md')
    expect(result).toEqual({ canceled: false, filePath: '/p/new.md', markdownTargetHash: null })
  })

  it('rejects oversized editor responses before resolving an Agent operation', () => {
    const editor = { resolveOperation: vi.fn(), rejectOperation: vi.fn() }
    registerEditorIpc(editor as never, createGuard('trusted') as never)

    expect(() =>
      mocks.handlers.get('editor:readResponse')?.(
        { sender: 'trusted' },
        'operation-1',
        'x'.repeat(5 * 1024 * 1024 + 1),
      ),
    ).toThrow()
    expect(editor.resolveOperation).not.toHaveBeenCalled()
  })
})

function createWindow() {
  return { isDestroyed: () => false }
}

function createGuard(trustedSender: unknown) {
  return {
    assert: (event: { sender: unknown }) => {
      if (event.sender !== trustedSender) throw new Error('untrusted')
    },
    isTrusted: (event: { sender: unknown }) => event.sender === trustedSender,
  }
}
