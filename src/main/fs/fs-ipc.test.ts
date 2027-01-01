import { ProjectFileError } from '../../shared/project-file-error'
import { productMockupProtocol } from './product-mockup-protocol'
import { ProjectFiles } from './project-files'
import { localWorkspaceRef, remoteWorkspaceRef } from '../../shared/workspace-ref'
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
    const projects = new ProjectFiles(fs)
    const ref = localWorkspaceRef(root)
    const guard = {
      ...trustedRendererGuard,
      workspaceActivation: () => ({ generation: 3, workspacePath: ref.path, ref }),
    }
    const source = {
      project: { ref, assertCurrent: () => {} },
      access: async () => ({ online: true, canList: true, canReadText: true, canReadBinary: true }),
      readGroup: async (scan: (signal: AbortSignal) => Promise<unknown>) => {
        await scan(new AbortController().signal)
        return new Map()
      },
      list: readDir,
    }
    vi.spyOn(projects, 'open').mockReturnValue(source as never)
    registerFsIpc(fs, {} as SettingsService, guard as never, undefined, projects)
    const scan = getHandler('fs:scanProduct')
    const id = crypto.randomUUID()
    await expect(scan({ sender }, 3, localWorkspaceRef('/other'), id)).rejects.toThrow()
    expect(readDir).not.toHaveBeenCalled()
    await expect(scan({ sender }, 3, ref, id)).resolves.toMatchObject({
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
    const cancelled = scan({ sender }, 3, ref, id)
    await vi.waitFor(() => expect(finishRead).toBeDefined())
    const cancel = getHandler('fs:cancelProductScan')
    expect(await cancel({ sender: createSender() }, id)).toBe(false)
    expect(await cancel({ sender }, crypto.randomUUID())).toBe(false)
    expect(await cancel({ sender }, id)).toBe(true)
    finishRead([])
    await expect(cancelled).rejects.toThrow()
    const pending = scan({ sender }, 3, ref, crypto.randomUUID())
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
      Promise.resolve().then(() =>
        readCases({ sender }, 3, { workspaceRef: ref, scanSequence: 1, featurePath: 'product/f1' }),
      ),
    ).rejects.toThrow('请在当前项目打开 App 开发')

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
      Promise.resolve().then(() =>
        readIterate({ sender }, 3, {
          workspaceRef: ref,
          scanSequence: 1,
          featurePath: 'product/f1',
        }),
      ),
    ).rejects.toThrow('请在当前项目打开 App 开发')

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

  it('serves cases and iteration from the same verified scan only to its renderer', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'product-ipc-')))
    const ref = localWorkspaceRef(root)
    const guard = {
      ...trustedRendererGuard,
      workspaceActivation: () => ({ generation: 3, workspacePath: root, ref }),
    }
    const fs = new FileService({ getActiveWorkspace: () => root })
    const projects = new ProjectFiles(fs)
    try {
      const dir = join(root, 'product/f')
      await mkdir(join(dir, 'screens'), { recursive: true })
      await writeFile(join(root, 'product/product.yaml'), 'id: p')
      await writeFile(join(dir, 'node.yaml'), 'id: f\nkind: feature')
      await writeFile(join(dir, 'screens/a.yaml'), 'id: a')
      registerFsIpc(fs, {} as SettingsService, guard as never, undefined, projects)
      const sender = createSender()
      const scan = () => getHandler('fs:scanProduct')({ sender }, 3, ref, crypto.randomUUID())
      const { scanSequence } = await scan()
      const input = { workspaceRef: ref, scanSequence, featurePath: 'product/f' }
      const read = (name: string, owner = sender) =>
        Promise.resolve().then(() =>
          getHandler('fs:readProduct' + name)({ sender: owner }, 3, input),
        )
      await rm(dir, { recursive: true })
      for (const name of ['Cases', 'Iterate']) {
        await expect(read(name)).resolves.toMatchObject({ featureId: 'f' })
        await expect(read(name, createSender())).rejects.toThrow('请刷新')
      }
      await scan()
      await expect(read('Cases')).rejects.toThrow('请刷新')
    } finally {
      projects.reset()
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each(['ack', 'refresh', 'authorization', 'denied', 'race', 'missing', 'other window'])(
    'preserves the displayed preview across %s transitions',
    async (mode) => {
      const ref = remoteWorkspaceRef({ path: '/p', workspaceId: 'p', endpointId: 'host' })
      const guard = {
        ...trustedRendererGuard,
        workspaceActivation: () => ({ generation: 3, workspacePath: null, ref }),
      }
      const files: Record<string, string> = {
        '/p/product/product.yaml': 'id: p',
        '/p/product/f/node.yaml': 'id: f\nkind: feature',
        '/p/product/f/screens/a.yaml': 'id: a',
        '/p/product/f/mockups/a.html': 'A',
        '/p/product/f/mockups/b/a.html': 'B',
        '/p/product/f/mockups/style.css': 'one',
      }
      let allowed = true
      const fs = new FileService({ getActiveWorkspace: () => null })
      const projects = new ProjectFiles(fs, {
        activation: guard.workspaceActivation,
        accountId: () => 'one',
        provider: () => ({
          getStatus: async () =>
            ({
              ref,
              state: 'online',
              capabilities: { file: { tree: true, read: allowed }, agent: {} },
            }) as never,
          listFileTree: async ({ path = '/p' }) => {
            const entry = (name: string, path: string) => ({
              name,
              id: path,
              path,
              type: path in files ? ('file' as const) : ('directory' as const),
              modifiedByAgent: false,
            })
            const names = new Set(
              Object.keys(files)
                .filter((f) => f.startsWith(path + '/'))
                .map((f) => f.slice(path.length + 1).split('/')[0]),
            )
            return {
              success: true,
              tree: {
                ...entry('dir', path),
                children: [...names].map((name) => entry(name, path + '/' + name)),
              },
            }
          },
          readFile: async ({ path }) => ({
            success: true,
            file: { path, content: files[path], complete: true, totalLines: 1 },
          }),
        }),
      })
      const sender = createSender()
      try {
        registerFsIpc(fs, {} as SettingsService, guard as never, undefined, projects)
        const scan = (displayed?: number) =>
          getHandler('fs:scanProduct')(
            { sender },
            3,
            ref,
            crypto.randomUUID(),
            ...(displayed ? [displayed] : []),
          )
        const ack = (seq: number, owner = sender) =>
          getHandler('fs:acceptProductScan')({ sender: owner }, 3, seq)
        const preview = (origin: string, file = 'a.html') =>
          productMockupProtocol.respond(new Request(origin + '/product/f/mockups/' + file))
        const first = await scan()
        if (mode === 'ack') {
          files['/p/product/f/mockups/a.html'] = 'other'
          const discarded = await scan(first.scanSequence)
          expect(await ack(first.scanSequence, createSender())).toBe(false)
          expect(await ack(first.scanSequence)).toBe(true)
          expect(await ack(first.scanSequence)).toBe(true)
          expect((await preview(discarded.mockupOrigin)).status).toBe(200)
          const next = await scan(first.scanSequence)
          expect((await preview(discarded.mockupOrigin)).status).toBe(404)
          expect(await (await preview(first.mockupOrigin)).text()).toBe('A')
          for (const kind of ['Cases', 'Iterate']) {
            expect(
              await getHandler('fs:readProduct' + kind)({ sender }, 3, {
                workspaceRef: ref,
                featurePath: 'product/f',
                scanSequence: first.scanSequence,
              }),
            ).toMatchObject({ featureId: 'f' })
          }
          expect(await ack(next.scanSequence)).toBe(true)
          expect(await ack(first.scanSequence)).toBe(false)
          expect((await preview(first.mockupOrigin)).status).toBe(404)
          return
        }
        expect(await ack(first.scanSequence)).toBe(true)
        const source = projects.open(ref)
        if (mode === 'denied') {
          vi.spyOn(source, 'access').mockRejectedValueOnce(new ProjectFileError('denied'))
          await expect(scan()).rejects.toThrow()
          expect((await preview(first.mockupOrigin)).status).toBe(404)
          return
        }
        if (mode === 'missing') {
          vi.spyOn(source, 'readBytes').mockRejectedValueOnce(new ProjectFileError('not-found'))
          expect((await preview(first.mockupOrigin, 'style.css')).status).toBe(404)
          expect((await scan()).mockupOrigin).not.toBe(first.mockupOrigin)
          return
        }
        if (mode === 'race') {
          await preview(first.mockupOrigin, 'style.css')
          const original = source.readBytes.bind(source)
          let finish!: () => void
          let start!: () => void
          const ready = new Promise<void>((resolve) => {
            start = resolve
          })
          vi.spyOn(source, 'readBytes').mockImplementation((path, limit, signal) => {
            if (path.endsWith('style.css'))
              return new Promise((resolve) => {
                finish = () => resolve(Buffer.from('changed'))
                start()
              })
            return original(path, limit, signal)
          })
          const pending = scan()
          await ready
          sender.emit('destroyed')
          finish()
          await expect(pending).rejects.toThrow()
          expect((await preview(first.mockupOrigin)).status).toBe(404)
          return
        }
        if (mode === 'other window') {
          const other = createSender()
          other.id = 8
          const otherScan = () =>
            getHandler('fs:scanProduct')(
              { sender: other },
              3,
              ref,
              crypto.randomUUID(),
              first.scanSequence,
            )
          try {
            const second = await otherScan()
            expect(await ack(first.scanSequence, other)).toBe(false)
            expect(await ack(second.scanSequence, other)).toBe(true)
            const list = source.list.bind(source)
            let release!: () => void
            let start!: () => void
            const started = new Promise<void>((resolve) => {
              start = resolve
            })
            vi.spyOn(source, 'list').mockImplementationOnce(async (path, signal) => {
              start()
              await new Promise<void>((resolve) => {
                release = resolve
              })
              return list(path, signal)
            })
            const pending = otherScan()
            await started
            allowed = false
            await expect(scan()).rejects.toThrow()
            release()
            await expect(pending).rejects.toThrow()
            expect((await preview(second.mockupOrigin)).status).toBe(404)
          } finally {
            other.emit('destroyed')
          }
          return
        }
        if (mode === 'authorization') {
          allowed = false
          await expect(scan()).rejects.toThrow()
          expect((await preview(first.mockupOrigin)).status).toBe(404)
          allowed = true
          expect((await scan()).mockupOrigin).not.toBe(first.mockupOrigin)
          return
        }
        const css = '/p/product/f/mockups/style.css'
        files[css] = 'first load'
        expect(await (await preview(first.mockupOrigin, 'style.css')).text()).toBe('first load')
        const same = await scan()
        expect(same.mockupOrigin).toBe(first.mockupOrigin)
        expect(await ack(same.scanSequence)).toBe(true)
        files[css] = 'two'
        expect(await (await preview(same.mockupOrigin, 'style.css')).text()).toBe('first load')
        const renewed = await scan()
        expect(renewed.mockupOrigin).not.toBe(same.mockupOrigin)
        expect(await (await preview(renewed.mockupOrigin, 'style.css')).text()).toBe('two')
        expect(await ack(renewed.scanSequence)).toBe(true)
        files['/p/product/f/mockups/b/a.html'] = 'B2'
        expect((await scan()).mockupOrigin).not.toBe(renewed.mockupOrigin)
      } finally {
        sender.emit('destroyed')
        projects.reset()
      }
    },
  )

  it('keeps accepted details and token through discarded scans and a disconnect, then retires both', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'product-grant-')))
    const ref = localWorkspaceRef(root)
    const guard = {
      ...trustedRendererGuard,
      workspaceActivation: () => ({ generation: 3, workspacePath: root, ref }),
    }
    const fs = new FileService({ getActiveWorkspace: () => root })
    const projects = new ProjectFiles(fs)
    const sender = createSender()
    try {
      const dir = join(root, 'product/f')
      await mkdir(join(dir, 'screens'), { recursive: true })
      await mkdir(join(dir, 'mockups'))
      await writeFile(join(root, 'product/product.yaml'), 'id: p')
      await writeFile(join(dir, 'node.yaml'), 'id: f\nkind: feature')
      await writeFile(join(dir, 'screens/a.yaml'), 'id: a')
      const file = join(dir, 'mockups/a.html')
      await writeFile(file, 'first')
      registerFsIpc(fs, {} as SettingsService, guard as never, undefined, projects)
      const scan = () => getHandler('fs:scanProduct')({ sender }, 3, ref, crypto.randomUUID())
      const preview = (result: { mockupOrigin: string }) =>
        productMockupProtocol.respond(
          new Request(result.mockupOrigin + '/product/f/mockups/a.html'),
        )
      const read = (scanSequence: number) =>
        Promise.resolve().then(() =>
          getHandler('fs:readProductCases')({ sender }, 3, {
            workspaceRef: ref,
            featurePath: 'product/f',
            scanSequence,
          }),
        )
      const first = await scan()
      const ack = getHandler('fs:acceptProductScan')
      expect(await ack({ sender }, 3, first.scanSequence)).toBe(true)
      const unchanged = await scan()
      expect(unchanged.mockupOrigin).toBe(first.mockupOrigin)
      await writeFile(file, 'second')
      const second = await scan()
      vi.spyOn(projects.open(ref), 'access').mockRejectedValueOnce(new Error('断线'))
      await expect(scan()).rejects.toThrow('断线')
      expect(await (await preview(first)).text()).toBe('first')
      await expect(read(first.scanSequence)).resolves.toMatchObject({ featureId: 'f' })
      const fourth = await scan()
      expect((await preview(second)).status).toBe(404)
      await expect(read(second.scanSequence)).rejects.toThrow()
      expect((await preview(first)).status).toBe(200)
      expect(await ack({ sender }, 3, second.scanSequence)).toBe(false)
      expect(await ack({ sender }, 3, fourth.scanSequence)).toBe(true)
      expect((await preview(first)).status).toBe(404)
      await expect(read(first.scanSequence)).rejects.toThrow()
      expect(await (await preview(fourth)).text()).toBe('second')
      const last = await scan()
      sender.emit('destroyed')
      for (const result of [fourth, last]) {
        expect((await preview(result)).status).toBe(404)
        await expect(read(result.scanSequence)).rejects.toThrow()
      }
    } finally {
      sender.emit('destroyed')
      projects.reset()
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each(['account', 'workspace'])(
    'revokes both grants permanently on a %s change',
    async (change) => {
      const ref = remoteWorkspaceRef({ path: '/project', endpointId: 'device', workspaceId: 'id' })
      const listeners = new Set<() => void>()
      const guard = {
        ...trustedRendererGuard,
        workspaceActivation: () => ({ generation: 3, workspacePath: null, ref }),
        onWorkspaceChanged: (fn: () => void) => {
          listeners.add(fn)
          return () => listeners.delete(fn)
        },
      }
      let account = 'first'
      const fs = new FileService({ getActiveWorkspace: () => null })
      const projects = new ProjectFiles(fs, {
        activation: guard.workspaceActivation,
        accountId: () => account,
        provider: () => ({
          getStatus: async () =>
            ({
              ref,
              state: 'online',
              capabilities: { file: { tree: true, read: true }, agent: {} },
            }) as never,
          listFileTree: async () => ({
            success: true,
            tree: {
              type: 'directory',
              id: 'root',
              name: 'project',
              path: ref.path,
              modifiedByAgent: false,
              children: [],
            },
          }),
          readFile: vi.fn(),
        }),
      })
      const sender = createSender()
      try {
        registerFsIpc(fs, {} as SettingsService, guard as never, undefined, projects)
        const scan = () => getHandler('fs:scanProduct')({ sender }, 3, ref, crypto.randomUUID())
        const preview = (origin: string) =>
          productMockupProtocol.respond(
            new Request(origin + '/__studio_frame__.html?src=/product/a.html'),
          )
        const first = await scan()
        const ack = getHandler('fs:acceptProductScan')
        expect(await ack({ sender: createSender() }, 3, first.scanSequence)).toBe(false)
        expect(() => ack({ sender }, 2, first.scanSequence)).toThrow('工作空间已变化')
        expect(await ack({ sender }, 3, first.scanSequence)).toBe(true)
        const next = await scan()
        projects.notify(() => true, true)
        expect((await preview(first.mockupOrigin)).status).toBe(200)
        if (change === 'account') {
          account = 'second'
          projects.notify(() => true)
          account = 'first'
        } else {
          for (const listener of listeners) listener()
        }
        for (const scan of [first, next])
          expect((await preview(scan.mockupOrigin)).status).toBe(404)
        expect(await ack({ sender }, 3, next.scanSequence)).toBe(false)
        expect(sender.listenerCount('destroyed')).toBe(0)
      } finally {
        sender.emit('destroyed')
        projects.reset()
      }
    },
  )

  it('rejects remote project writes even with a matching local path or a forged ref', async () => {
    const ref = remoteWorkspaceRef({ path: '/project', endpointId: 'device', workspaceId: 'id' })
    const guard = {
      ...trustedRendererGuard,
      workspaceActivation: () => ({ generation: 3, workspacePath: null, ref }),
    }
    const fs = withAccess({ getCurrentAccessRoot: () => ref.path }) as unknown as FileService
    registerFsIpc(fs, {} as SettingsService, guard as never)
    const sender = createSender()
    const target = { workspacePath: ref.path, featurePath: 'product/f1' }
    for (const [name, input] of Object.entries({
      Tree: { action: 'recover', workspacePath: ref.path },
      Define: { ...target, action: 'withdraw', screenId: 's' },
      Develop: { ...target, action: 'enqueue', screens: { s: 'd' }, requestId: 'r' },
      Cases: { ...target, action: 'quickAdd', name: '登录', screenId: 's', expectedDigest: 'd' },
      Iterate: { ...target, action: 'withdrawFinal' },
    })) {
      const invoke = getHandler('fs:product' + name + 'Action')
      await expect(invoke({ sender }, 3, input)).rejects.toThrow('远程项目目前仅支持查看')
      expect(() => invoke({ sender }, 3, { ...input, workspaceRef: ref })).toThrow(
        '远程项目目前仅支持查看',
      )
    }
    await expect(
      getHandler('fs:scanProduct')({ sender }, 3, { ...ref, path: '/wrong' }, crypto.randomUUID()),
    ).rejects.toThrow('操作目标与当前项目不一致')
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
