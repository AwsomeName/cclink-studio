import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ASSET_LIBRARY } from '../../shared/promotion-assets'
import { registerDialogIpc } from '../ipc/dialog-ipc'
import { FileService } from './file-service'
import type { SettingsService } from '../settings/settings-service'

const mockIpcMain = vi.hoisted(() => ({
  handle: vi.fn(),
  showMessageBox: vi.fn(),
  showOpenDialog: vi.fn(),
  fromWebContents: vi.fn(),
}))
const trustedRendererGuard = {
  workspaceActivation: () => ({ generation: 3, workspacePath: '/project' }),
  assert: vi.fn(),
  isTrusted: vi.fn(() => true),
}

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
  shell: { openPath: vi.fn() },
  dialog: {
    showMessageBox: mockIpcMain.showMessageBox,
    showOpenDialog: mockIpcMain.showOpenDialog,
  },
  BrowserWindow: { fromWebContents: mockIpcMain.fromWebContents },
}))

import { registerFsIpc } from './fs-ipc'

function getHandler(channel: string): (...args: any[]) => any {
  const registration = mockIpcMain.handle.mock.calls.find(([name]) => name === channel)
  if (!registration) throw new Error(`Missing IPC handler: ${channel}`)
  return registration[1]
}

function createSender(): EventEmitter & {
  id: number
  isDestroyed: ReturnType<typeof vi.fn>
  send: ReturnType<typeof vi.fn>
} {
  return Object.assign(new EventEmitter(), {
    id: 7,
    isDestroyed: vi.fn(() => false),
    send: vi.fn(),
  })
}

function withAccess<T extends object>(methods: T): T & Pick<FileService, 'withAccess'> {
  return Object.assign(methods, {
    withAccess: <Result>(_context: unknown, operation: () => Result) => operation(),
  })
}

describe('registerFsIpc directory watcher lifecycle', () => {
  beforeEach(() => {
    mockIpcMain.handle.mockReset()
    trustedRendererGuard.assert.mockReset()
    trustedRendererGuard.isTrusted.mockReset()
    trustedRendererGuard.isTrusted.mockReturnValue(true)
  })

  const events = ['destroyed', 'render-process-gone', 'did-navigate']
  function watchScope(watchDir: ReturnType<typeof vi.fn>) {
    const callbacks: Array<() => void> = []
    const off = vi.fn()
    registerFsIpc(
      withAccess({ watchDir }) as unknown as FileService,
      {} as SettingsService,
      {
        ...trustedRendererGuard,
        onWorkspaceChanged: () => off,
        ipcRegistrations: {
          handle: mockIpcMain.handle,
          onDispose: (fn: () => void) => callbacks.push(fn),
        },
      } as never,
    )
    const start = getHandler('fs:watchDirStart')
    const stop = getHandler('fs:watchDirStop')
    return { start, stop, off, callbacks, dispose: () => callbacks.forEach((fn) => fn()) }
  }
  it('keeps Studio session saves out of page watchers, but not files opened from state', async () => {
    const watch = vi.fn().mockResolvedValue({ stop: vi.fn() })
    await watchScope(watch).start({ sender: createSender() }, '/a')
    const ignore = watch.mock.calls[0]![3] as (path: string) => boolean
    for (const path of [
      '.cclink-studio/state',
      '.cclink-studio/state/abc.json.12.tmp',
      '.cclink-studio/state/abc.conversations/f.json.bak',
      'sub/.cclink-studio/state/abc.json',
      '.cclink-studio\\state\\abc.json',
    ])
      expect(ignore(path)).toBe(true)
    for (const path of [
      'notes.md',
      '.git/config',
      'state/abc.json',
      '.cclink-studio/project.json',
      '.cclink-studio/workspace-settings.json',
      '.cclink-studio/shared/journal/2026-12-30.md',
      'abc.conversations/f.json',
    ])
      expect(ignore(path)).toBe(false)
  })
  it.each(['dispose', 'did-navigate'] as const)(
    'isolates teardown failures on %s and drops stale events',
    async (mode) => {
      const first = vi.fn(() => {
        throw Error('first stop')
      })
      const second = vi.fn()
      const third = vi.fn(() => {
        throw Error('third stop')
      })
      const watch = vi
        .fn()
        .mockResolvedValueOnce({ stop: first })
        .mockResolvedValueOnce({ stop: second })
        .mockResolvedValueOnce({ stop: third })
      const scope = watchScope(watch)
      const sender = createSender()
      const other = mode === 'dispose' ? createSender() : sender
      await scope.start({ sender }, '/a')
      await scope.start({ sender }, '/b')
      await scope.start({ sender: other }, '/c')
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        if (mode === 'dispose')
          scope.off.mockImplementation(() => {
            throw Error('unsubscribe')
          })
        let failure: unknown
        try {
          if (mode === 'dispose') scope.dispose()
          else sender.emit(mode)
        } catch (error) {
          failure = error
        }
        for (const stop of [first, second, third]) expect(stop).toHaveBeenCalledOnce()
        for (const target of [sender, other])
          for (const event of events) expect(target.listenerCount(event)).toBe(0)
        for (const [, change, invalidated] of watch.mock.calls) {
          change('change', '/late')
          invalidated()
        }
        expect(sender.send).not.toHaveBeenCalled()
        expect(other.send).not.toHaveBeenCalled()
        if (mode !== 'dispose') {
          expect(failure).toBeUndefined()
          failure = warning.mock.calls[0]?.[1]
        }
        expect(failure).toBeInstanceOf(AggregateError)
        expect((failure as AggregateError).errors.map((e) => e.message)).toEqual(
          mode === 'dispose'
            ? ['unsubscribe', 'first stop', 'third stop']
            : ['first stop', 'third stop'],
        )
      } finally {
        warning.mockRestore()
      }
    },
  )
  it.each(events)(
    'shares one group per sender and invalidates all pending starts on %s',
    async (event) => {
      const close = vi.fn()
      const watch = vi.fn().mockResolvedValue({ stop: close })
      const scope = watchScope(watch)
      const count = scope.callbacks.length
      const sender = createSender()
      const other = createSender()
      const start = () => scope.start({ sender }, '/project')
      await Promise.all(Array.from({ length: 12 }, start))
      await scope.start({ sender: other }, '/project')
      let finish!: () => void
      watch.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ stop: close })
          }),
      )
      const pending = start()
      for (const key of events) expect(sender.listenerCount(key)).toBe(1)
      sender.emit(event)
      expect(close).toHaveBeenCalledTimes(12)
      for (const key of events) expect(sender.listenerCount(key)).toBe(1)
      watch.mock.calls[0][1]('change', '/project/a')
      watch.mock.calls.at(-1)![2]()
      expect(sender.send).not.toHaveBeenCalled()
      const current = await start()
      finish()
      const stale = await pending
      expect(close).toHaveBeenCalledTimes(13)
      expect(scope.stop({ sender }, stale)).toBe(false)
      expect(scope.stop({ sender }, current)).toBe(true)
      for (const key of events) expect(sender.listenerCount(key)).toBe(0)
      expect(scope.callbacks).toHaveLength(count)
      scope.dispose()
      expect(scope.off).toHaveBeenCalledOnce()
      expect(close).toHaveBeenCalledTimes(15)
      expect(other.listenerCount('destroyed')).toBe(0)
    },
  )
  it('detaches on failure and stops a late watcher after disposal', async () => {
    const close = vi.fn()
    const watch = vi.fn().mockRejectedValueOnce(Error('failed')).mockResolvedValue({ stop: close })
    const scope = watchScope(watch)
    const sender = createSender()
    await expect(scope.start({ sender }, '/project')).rejects.toThrow('failed')
    for (const key of events) expect(sender.listenerCount(key)).toBe(0)
    const pending = scope.start({ sender }, '/project')
    scope.dispose()
    await pending
    expect(close).toHaveBeenCalledOnce()
    for (const key of events) expect(sender.listenerCount(key)).toBe(0)
  })
  it('passes optional text limits through the authorized reader and rejects invalid limits', async () => {
    const sender = createSender()
    const readTextDocument = vi.fn()
    registerFsIpc(
      withAccess({ readTextDocument }) as unknown as FileService,
      {} as SettingsService,
      trustedRendererGuard as never,
    )
    const read = getHandler('fs:readTextDocument')
    await read({ sender }, '/project/a.md')
    expect(readTextDocument).toHaveBeenLastCalledWith('/project/a.md', undefined)
    await read({ sender }, '/project/a.md', 1024)
    expect(readTextDocument).toHaveBeenLastCalledWith('/project/a.md', 1024)
    for (const limit of [-1, 1.2, Infinity, '1024'])
      expect(() => read({ sender }, '/project/a.md', limit)).toThrow()
    expect(readTextDocument).toHaveBeenCalledTimes(2)
  })

  it('binds promotion assets to the foreground local workspace receipt before touching files', () => {
    const sender = createSender()
    const fs = withAccess({ getCurrentAccessRoot: vi.fn() }) as unknown as FileService
    registerFsIpc(fs, {} as SettingsService, trustedRendererGuard as never)
    const assets = getHandler('fs:promotionAssets')
    const request = { workspacePath: '/project', command: { action: 'scan' } }
    expect(() => assets({ sender }, 2, request)).toThrow('工作空间已变化')
    expect(() => assets({ sender }, 3, { ...request, workspacePath: '/other' })).toThrow(
      '当前本地项目',
    )
    expect(() =>
      assets({ sender }, 3, { ...request, command: { action: 'create', folder: '..' } }),
    ).toThrow()
    expect(fs.getCurrentAccessRoot).not.toHaveBeenCalled()
    expect(trustedRendererGuard.assert).toHaveBeenCalledTimes(3)
  })

  it('requires the foreground local workspace receipt for manuscript operations', () => {
    const sender = createSender()
    const fs = withAccess({ getCurrentAccessRoot: vi.fn() }) as unknown as FileService
    registerFsIpc(fs, {} as SettingsService, trustedRendererGuard as never)
    const write = getHandler('fs:promotionWriting')
    const request = { workspacePath: '/project', command: { action: 'createTopic', title: '测试' } }
    expect(() => write({ sender }, 2, request)).toThrow('工作空间已变化')
    expect(() => write({ sender }, 3, { ...request, workspacePath: '/other' })).toThrow(
      '当前本地项目',
    )
    expect(() =>
      write({ sender }, 3, {
        ...request,
        command: { action: 'open', target: { platformId: 'jike', folder: '../a' } },
      }),
    ).toThrow()
    expect(fs.getCurrentAccessRoot).not.toHaveBeenCalled()
  })

  it('requires a fresh native selection before importing the same file into another project', async () => {
    const temp = await realpath(await mkdtemp(join(tmpdir(), 'promotion-picker-')))
    try {
      const sender = createSender()
      const a = join(temp, 'a')
      const b = join(temp, 'b')
      const source = join(temp, 'demo.png')
      const target = join(b, ASSET_LIBRARY, 'demo', 'demo.png')
      await mkdir(a)
      await mkdir(join(b, ASSET_LIBRARY, 'demo'), { recursive: true })
      await writeFile(source, 'chosen')
      let activation = { workspacePath: a, generation: 1 }
      const guard = { ...trustedRendererGuard, workspaceActivation: () => activation }
      const fs = new FileService({
        getActiveWorkspace: () => activation.workspacePath,
        machineBrowse: { protectedRoots: [] },
      })
      registerFsIpc(fs, {} as SettingsService, guard as never)
      registerDialogIpc({ isDestroyed: () => false } as never, guard as never, () => fs)
      const pick = () => {
        mockIpcMain.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [source] })
        return getHandler('dialog:showOpenDialog')({ sender }, {})
      }
      const importInB = () =>
        getHandler('fs:promotionAssets')({ sender }, 2, {
          workspacePath: b,
          command: { action: 'import', folder: 'demo', paths: [source] },
        })
      await pick()
      activation = { workspacePath: b, generation: 2 }
      await expect(importInB()).resolves.toMatchObject({
        success: false,
        error: { message: expect.stringContaining('重新选择') },
      })
      await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
      await pick()
      await expect(importInB()).resolves.toEqual({
        success: true,
        warnings: [],
        importedPaths: [target],
      })
      expect(await readFile(target, 'utf8')).toBe('chosen')
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  })

  it('binds tree writes to the active local workspace, generation and validated target', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-tree-ipc-')))
    try {
      let local = true
      const guard = {
        ...trustedRendererGuard,
        workspaceActivation: () => ({
          generation: 4,
          workspacePath: root,
          ref: { kind: local ? 'local' : 'remote' },
        }),
      }
      registerFsIpc(
        new FileService({ getActiveWorkspace: () => root }),
        {} as SettingsService,
        guard as never,
      )
      const treeHandler = getHandler('fs:productTreeAction')
      const invoke = async (...args: unknown[]) => treeHandler(...args)
      const event = { sender: createSender() }
      const input = {
        action: 'create',
        kind: 'feature',
        parent: null,
        name: '首页',
        workspacePath: root,
      }
      await expect(invoke(event, 3, input)).rejects.toThrow()
      await expect(invoke(event, 4, { ...input, workspacePath: '/other' })).rejects.toThrow()
      await expect(
        invoke(event, 4, { ...input, parent: { path: 'product/../outside', id: 'a' } }),
      ).rejects.toThrow()
      local = false
      await expect(invoke(event, 4, input)).rejects.toThrow()
      local = true
      await expect(readFile(join(root, 'product/product.yaml'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
      const result = await invoke(event, 4, input)
      expect(await readFile(join(root, result.path, 'node.yaml'), 'utf8')).toContain('首页')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('only scans the active local product, dropping results after a workspace switch', async () => {
    const sender = createSender()
    let root = '/project'
    const readDir = vi.fn(async () => [])
    const fs = withAccess({ getCurrentAccessRoot: () => root, readDir }) as unknown as FileService
    registerFsIpc(fs, {} as SettingsService, trustedRendererGuard as never)
    const scan = getHandler('fs:scanProduct')
    const id = crypto.randomUUID()
    await expect(scan({ sender }, '/other', id)).rejects.toThrow()
    expect(readDir).not.toHaveBeenCalled()
    await expect(scan({ sender }, root, id)).resolves.toMatchObject({
      status: 'empty',
      productRoot: 'product',
      workspacePath: root,
      scanSequence: 1,
      activationGeneration: trustedRendererGuard.workspaceActivation().generation,
    })
    let finishRead!: (result: never[]) => void
    readDir.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve
        }),
    )
    const cancelled = scan({ sender }, root, id)
    const cancel = getHandler('fs:cancelProductScan')
    expect(await cancel({ sender: createSender() }, id)).toBe(false)
    expect(await cancel({ sender }, crypto.randomUUID())).toBe(false)
    expect(await cancel({ sender }, id)).toBe(true)
    finishRead([])
    await expect(cancelled).rejects.toThrow()
    const pending = scan({ sender }, root, crypto.randomUUID())
    root = '/other'
    await expect(pending).rejects.toThrow()
    expect(sender.listenerCount('destroyed')).toBe(0)

    const defineAction = getHandler('fs:productDefineAction')
    await expect(
      defineAction({ sender }, trustedRendererGuard.workspaceActivation().generation, {
        action: 'redraw',
        workspacePath: '/project',
        featurePath: 'product/f1',
        screenId: 's1',
      }),
    ).rejects.toThrow('请在当前本地工作空间执行 App 开发操作')

    const developAction = getHandler('fs:productDevelopAction')
    await expect(
      developAction({ sender }, trustedRendererGuard.workspaceActivation().generation, {
        action: 'enqueue',
        workspacePath: '/project',
        featurePath: 'product/f1',
        screens: { s1: 'd1' },
        requestId: 'r1',
      }),
    ).rejects.toThrow('请在当前本地工作空间执行 App 开发操作')

    const readCases = getHandler('fs:readProductCases')
    await expect(
      readCases({ sender }, { workspacePath: '/project', featurePath: 'product/f1' }),
    ).rejects.toThrow('请在当前本地工作空间读取 App 开发用例')

    const casesAction = getHandler('fs:productCasesAction')
    await expect(
      casesAction({ sender }, trustedRendererGuard.workspaceActivation().generation, {
        action: 'quickAdd',
        name: '登录后回首页',
        workspacePath: '/project',
        featurePath: 'product/f1',
        screenId: 's1',
        expectedDigest: 'd1',
      }),
    ).rejects.toThrow('请在当前本地工作空间执行 App 开发操作')

    const readIterate = getHandler('fs:readProductIterate')
    await expect(
      readIterate({ sender }, { workspacePath: '/project', featurePath: 'product/f1' }),
    ).rejects.toThrow('请在当前本地工作空间读取 App 开发验收数据')

    await expect(
      getHandler('fs:previewProductRound')(
        { sender },
        { workspacePath: '/project', featurePath: 'product/f1' },
      ),
    ).rejects.toThrow('请在当前本地工作空间预览下一轮迭代')

    const iterateAction = getHandler('fs:productIterateAction')
    await expect(
      iterateAction({ sender }, trustedRendererGuard.workspaceActivation().generation, {
        action: 'withdrawFinal',
        workspacePath: '/project',
        featurePath: 'product/f1',
      }),
    ).rejects.toThrow('请在当前本地工作空间执行 App 开发操作')
  })

  it('uses a main-owned native prompt for linked directory approval', async () => {
    const owner = { isDestroyed: () => false }
    mockIpcMain.fromWebContents.mockReturnValue(owner)
    mockIpcMain.showMessageBox
      .mockResolvedValueOnce({ response: 0 })
      .mockResolvedValueOnce({ response: 1 })
    const authorizeLinkedDirectory = vi.fn(async (_path, confirm) => confirm('/actual/notes'))
    registerFsIpc(
      withAccess({ authorizeLinkedDirectory }) as unknown as FileService,
      { getAll: vi.fn() } as unknown as SettingsService,
      trustedRendererGuard as never,
    )
    const sender = createSender()
    const handler = getHandler('fs:authorizeLinkedDirectory')
    expect(await handler({ sender }, 3, '/project/notes')).toBe(false)
    expect(await handler({ sender }, 3, '/project/notes')).toBe(true)
    expect(mockIpcMain.showMessageBox).toHaveBeenLastCalledWith(
      owner,
      expect.objectContaining({
        detail: expect.stringContaining('/actual/notes'),
        cancelId: 0,
        defaultId: 0,
      }),
    )
    expect(() => handler({ sender }, 3, '/project/notes', true)).toThrow()
  })

  it('rejects an untrusted sender before reading a path', () => {
    const fs = { readFile: vi.fn() } as unknown as FileService
    const settings = { getAll: vi.fn() } as unknown as SettingsService
    trustedRendererGuard.assert.mockImplementationOnce(() => {
      throw new Error('untrusted')
    })
    registerFsIpc(fs, settings, trustedRendererGuard as never)

    expect(() => getHandler('fs:readFile')({ sender: {} }, '/tmp/project/file.md')).toThrow(
      'untrusted',
    )
    expect(fs.readFile).not.toHaveBeenCalled()
  })

  it('rejects malformed paths before invoking the file service', () => {
    const fs = { readFile: vi.fn() } as unknown as FileService
    const settings = { getAll: vi.fn() } as unknown as SettingsService
    registerFsIpc(fs, settings, trustedRendererGuard as never)

    expect(() => getHandler('fs:readFile')({ sender: {} }, '/tmp/bad\0path')).toThrow()
    expect(fs.readFile).not.toHaveBeenCalled()
  })

  it('validates and forwards a scoped file copy transaction', async () => {
    const copyEntry = vi.fn().mockResolvedValue({
      sourcePath: '/tmp/project/note.md',
      destinationPath: '/tmp/project/archive/note.md',
    })
    const fs = withAccess({ copyEntry }) as unknown as FileService
    const settings = { getAll: vi.fn() } as unknown as SettingsService
    registerFsIpc(fs, settings, trustedRendererGuard as never)

    const input = {
      sourceWorkspacePath: '/tmp/project',
      sourcePath: '/tmp/project/note.md',
      targetWorkspacePath: '/tmp/project',
      targetDirectory: '/tmp/project/archive',
    }
    await expect(getHandler('fs:copyEntry')({ sender: {} }, 3, input)).resolves.toEqual({
      sourcePath: input.sourcePath,
      destinationPath: '/tmp/project/archive/note.md',
    })
    expect(copyEntry).toHaveBeenCalledWith(input)

    expect(() =>
      getHandler('fs:copyEntry')({ sender: {} }, 3, {
        ...input,
        sourcePath: '/tmp/project/bad\0path',
      }),
    ).toThrow()
  })

  it('removes the sender destroyed listener when a watcher stops normally', async () => {
    const stop = vi.fn()
    const fs = withAccess({
      watchDir: vi.fn(async () => ({ stop })),
    }) as unknown as FileService
    const settings = {
      getAll: vi.fn(() => ({ showHiddenFiles: false })),
    } as unknown as SettingsService
    const sender = createSender()

    registerFsIpc(fs, settings, trustedRendererGuard as never)
    const start = getHandler('fs:watchDirStart')
    const stopWatching = getHandler('fs:watchDirStop')

    for (let index = 0; index < 12; index += 1) {
      const watchId = await start({ sender }, `/tmp/project-${index}`)
      expect(sender.listenerCount('destroyed')).toBe(1)
      expect(stopWatching({ sender }, watchId)).toBe(true)
      expect(sender.listenerCount('destroyed')).toBe(0)
    }

    expect(stop).toHaveBeenCalledTimes(12)
  })

  it('stops the watcher when its sender is destroyed', async () => {
    const stop = vi.fn()
    const fs = withAccess({
      watchDir: vi.fn(async () => ({ stop })),
    }) as unknown as FileService
    const settings = {
      getAll: vi.fn(() => ({ showHiddenFiles: false })),
    } as unknown as SettingsService
    const sender = createSender()

    registerFsIpc(fs, settings, trustedRendererGuard as never)
    const start = getHandler('fs:watchDirStart')
    const stopWatching = getHandler('fs:watchDirStop')
    const watchId = await start({ sender }, '/tmp/project')

    sender.emit('destroyed')

    expect(stop).toHaveBeenCalledOnce()
    expect(sender.listenerCount('destroyed')).toBe(0)
    expect(stopWatching({ sender }, watchId)).toBe(false)
  })
})
