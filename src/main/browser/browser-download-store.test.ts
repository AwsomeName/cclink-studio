import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import { EventEmitter } from 'node:events'
import type { Page } from 'playwright-core'
import { PlaywrightBridge } from '../playwright/playwright-bridge'
import { PlaywrightViewConnection } from '../playwright/playwright-view-connection'
import { executePlaywrightAction } from '../playwright/playwright-actions'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronMocks = vi.hoisted(() => ({
  paths: { userData: '', downloads: '' },
  openPath: vi.fn().mockResolvedValue(''),
  showItemInFolder: vi.fn(),
}))

vi.mock('electron', () => ({
  app: {
    getPath: (name: 'userData' | 'downloads') => electronMocks.paths[name],
  },
  shell: {
    openPath: electronMocks.openPath,
    showItemInFolder: electronMocks.showItemInFolder,
  },
}))

import { BrowserTaskRuntime } from './browser-task-runtime'
import { BrowserSessionDownloads } from './browser-session-downloads'
import { BrowserDownloadStore } from './browser-download-store'

let tempDir = ''
let workspaceDir = ''
let stores: BrowserDownloadStore[] = []

function createStore(getWorkspace = (_key: string | null): string | null => workspaceDir): {
  store: BrowserDownloadStore
  send: ReturnType<typeof vi.fn>
} {
  const send = vi.fn()
  const mainWindow = {
    isDestroyed: () => false,
    webContents: { send },
  } as any
  const store = new BrowserDownloadStore(mainWindow, getWorkspace)
  stores.push(store)
  return { store, send }
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'cclink-studio-download-store-'))
  workspaceDir = join(await realpath(tempDir), 'workspace')
  electronMocks.paths.userData = join(tempDir, 'user-data')
  electronMocks.paths.downloads = join(tempDir, 'downloads')
  electronMocks.openPath.mockResolvedValue('')
  electronMocks.showItemInFolder.mockClear()
  stores = []
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(stores.map((store) => store.flushPersistence()))
  vi.clearAllMocks()
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
})

describe('BrowserDownloadStore', () => {
  it('routes download updates to the current tab owner before falling back to main', async () => {
    const send = vi.fn()
    const ownerSend = vi.fn(() => true)
    const store = new BrowserDownloadStore(
      { isDestroyed: () => false, webContents: { send } } as any,
      () => workspaceDir,
      ownerSend,
    )
    stores.push(store)
    await store.load()

    await store.startDownload({
      id: 'download-owner',
      trigger: 'user',
      tabId: 'browser-detached',
      workspaceKey: null,
      sourceUrl: 'https://example.test/file.pdf',
      suggestedFilename: 'file.pdf',
    })

    expect(ownerSend).toHaveBeenCalledWith(
      'browser-detached',
      'browserDownload:changed',
      expect.any(Object),
    )
    expect(send).not.toHaveBeenCalled()
  })

  it('stores agent downloads in the task temporary directory', async () => {
    const { store } = createStore()
    await store.load()

    const { record, targetPath } = await store.startDownload({
      id: 'download-1',
      trigger: 'agent',
      taskRunId: 'task-1',
      tabId: 'browser',
      workspaceKey: null,
      sourceUrl: 'https://example.test/file.pdf',
      suggestedFilename: 'file.pdf',
    })

    expect(record.retention).toBe('temporary')
    expect(record.tempPath).toBe(targetPath)
    expect(targetPath).toBe(
      join(electronMocks.paths.userData, 'agent-downloads', 'task-1', 'file.pdf'),
    )
  })

  it('exposes cancel only while a live handle exists and records progress without persisting it', async () => {
    const { store, send } = createStore()
    await store.load()
    store.startDownloadNow({
      id: 'download-cancel',
      trigger: 'user',
      tabId: 'browser',
      workspaceKey: null,
      sourceUrl: 'https://example.test/big.zip',
      suggestedFilename: 'big.zip',
    })
    expect(store.getDownload('download-cancel')?.cancellable).toBe(false)
    expect(() => store.cancelDownload('download-cancel')).toThrow('无法取消')

    const cancel = vi.fn()
    const release = store.attachCancelHandle('download-cancel', cancel)
    store.updateProgress('download-cancel', 50, 200)
    expect(store.getDownload('download-cancel')).toMatchObject({
      cancellable: true,
      receivedBytes: 50,
      totalBytes: 200,
    })
    expect(send).toHaveBeenLastCalledWith(
      'browserDownload:changed',
      expect.objectContaining({
        download: expect.objectContaining({ receivedBytes: 50, totalBytes: 200 }),
      }),
    )

    store.cancelDownload('download-cancel')
    expect(cancel).toHaveBeenCalledTimes(1)
    // 状态以 DownloadItem 的 done 事件为准，取消请求本身不改写状态。
    expect(store.getDownload('download-cancel')?.status).toBe('downloading')

    release()
    store.failDownload('download-cancel', new Error('已取消'), 'cancelled')
    expect(store.getDownload('download-cancel')).toMatchObject({
      status: 'cancelled',
      cancellable: false,
    })
  })

  it('stores manual downloads in the system downloads directory', async () => {
    const { store } = createStore()
    await store.load()

    const { record, targetPath } = await store.startDownload({
      id: 'download-1',
      trigger: 'user',
      tabId: 'browser',
      workspaceKey: null,
      sourceUrl: 'https://example.test/file.pdf',
      suggestedFilename: 'file.pdf',
    })

    expect(record.retention).toBe('kept')
    expect(record.savedPath).toBe(targetPath)
    expect(targetPath).toBe(join(electronMocks.paths.downloads, 'file.pdf'))
  })

  it.each(['replacement', 'symlink'])(
    'keeps temporary bytes for explicit save on %s',
    async (fault) => {
      await mkdir(workspaceDir)
      const { store } = createStore()
      await store.load()
      const { targetPath } = store.startDownloadNow({
        ...agentDownload,
        workspaceKey: workspaceDir,
        taskOrigin: workspaceDirectoryIdentity(workspaceDir),
      })
      await writeFile(targetPath, 'keep')
      store.completeDownload(agentDownload.id, targetPath)
      const other = workspaceDir + '-other'
      if (fault === 'replacement') {
        await rename(workspaceDir, other)
        await mkdir(workspaceDir)
      } else {
        await mkdir(other)
        await symlink(other, join(workspaceDir, '.cclink-studio'))
      }
      await expect(store.keepDownloadToWorkspace(agentDownload.id)).rejects.toThrow('另存为')
      expect(await readFile(targetPath, 'utf8')).toBe('keep')
      await expect(stat(join(other, 'downloads'))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(stat(join(workspaceDir, '.cclink-studio', 'downloads'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
    },
  )
  it.each(['existing', 'missing'] as const)(
    'does not adopt a replacement between task start and Electron download (%s root)',
    async (initial) => {
      if (initial === 'existing') await mkdir(workspaceDir)
      const { store } = createStore()
      const runtime = new BrowserTaskRuntime({ isDestroyed: () => true } as never)
      const correlation = {
        workspaceKey: workspaceDir,
        conversationId: 'chat',
        agentRunId: 'run',
        agentSessionRef: null,
        profileId: null,
      }
      const task = runtime.startTask({ tabId: 'a', goal: 'test', correlation })
      expect(() => runtime.updateCorrelation(task.id, { workspaceKey: '/other' })).toThrow(
        '工作空间',
      )
      if (initial === 'existing') await rename(workspaceDir, workspaceDir + '-old')
      await mkdir(workspaceDir)
      const child = runtime.startTask({
        tabId: 'child',
        goal: 'derived',
        correlation,
        sourceTaskId: task.id,
      })
      const session = new EventEmitter()
      const wc = { session }
      new BrowserSessionDownloads(store, runtime).bind(wc as never, {
        tabId: 'child',
        workspaceKey: workspaceDir,
      })
      let temporary = ''
      const item = Object.assign(new EventEmitter(), {
        getFilename: () => 'task.txt',
        getURL: () => 'https://example.test/task',
        setSavePath: (path: string) => {
          temporary = path
        },
        getSavePath: () => temporary,
      })
      session.emit('will-download', { preventDefault: vi.fn() }, item, wc)
      await writeFile(temporary, 'original')
      item.emit('done', {}, 'completed')
      const id = runtime.getTask(child.id)!.downloadIds[0]!
      await expect(store.keepDownloadToWorkspace(id)).rejects.toThrow('另存为')
      await expect(stat(join(workspaceDir, '.cclink-studio'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
      expect(await readFile(temporary, 'utf8')).toBe('original')
      const chosen = join(tempDir, 'saved.txt')
      await store.saveDownloadAs(id, chosen)
      expect(await readFile(chosen, 'utf8')).toBe('original')
    },
  )

  it('keeps temporary agent downloads inside the workspace .cclink-studio folder', async () => {
    await mkdir(workspaceDir)
    const { store } = createStore()
    await store.load()
    const { targetPath } = await store.startDownload({
      id: 'download-1',
      trigger: 'agent',
      taskRunId: 'task-1',
      tabId: 'browser',
      workspaceKey: workspaceDir,
      taskOrigin: workspaceDirectoryIdentity(workspaceDir),
      sourceUrl: 'https://example.test/file.pdf',
      suggestedFilename: 'file.pdf',
    })
    await writeFile(targetPath, 'pdf')
    store.completeDownload('download-1', targetPath)

    const kept = await store.keepDownloadToWorkspace('download-1')

    expect(kept.retention).toBe('kept')
    expect(kept.savedPath).toBe(
      join(workspaceDir, '.cclink-studio', 'downloads', 'task-1', 'file.pdf'),
    )
    expect(await readFile(kept.savedPath!, 'utf8')).toBe('pdf')
    expect(kept.tempPath).toBeUndefined()
    await expect(stat(dirname(targetPath))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('persists records and reloads them in a new store instance', async () => {
    const { store } = createStore()
    await store.load()
    const { targetPath } = await store.startDownload({
      id: 'download-1',
      trigger: 'agent',
      taskRunId: 'task-1',
      tabId: 'browser',
      workspaceKey: null,
      sourceUrl: 'https://example.test/file.pdf',
      suggestedFilename: 'file.pdf',
    })
    store.completeDownload('download-1', targetPath)
    await store.flushPersistence()

    const persisted = await readPersistedDownloads()
    expect(persisted).toHaveLength(1)

    const { store: reloaded } = createStore()
    await reloaded.load()

    expect(reloaded.getDownload('download-1')).toMatchObject({
      id: 'download-1',
      status: 'completed',
      retention: 'temporary',
    })
  })

  it('opens and reveals the persisted file path', async () => {
    const { store } = createStore()
    await store.load()
    const { targetPath } = await store.startDownload({
      id: 'download-1',
      trigger: 'agent',
      taskRunId: 'task-1',
      tabId: 'browser',
      workspaceKey: null,
      sourceUrl: 'https://example.test/file.pdf',
      suggestedFilename: 'file.pdf',
    })
    await writeFile(targetPath, 'pdf')
    store.completeDownload('download-1', targetPath)

    await store.openDownload('download-1')
    store.revealDownload('download-1')

    expect(electronMocks.openPath).toHaveBeenCalledWith(targetPath)
    expect(electronMocks.showItemInFolder).toHaveBeenCalledWith(targetPath)
  })

  it('does not mark failed or cancelled downloads without saved files as missing', async () => {
    const { store, send } = createStore()
    await store.load()

    await store.startDownload({
      id: 'download-failed',
      trigger: 'agent',
      taskRunId: 'task-1',
      tabId: 'browser',
      workspaceKey: null,
      sourceUrl: 'https://example.test/missing.pdf',
      suggestedFilename: 'missing.pdf',
    })
    store.failDownload('download-failed', new Error('network error'), 'failed')

    await store.startDownload({
      id: 'download-cancelled',
      trigger: 'user',
      tabId: 'browser',
      workspaceKey: null,
      sourceUrl: 'https://example.test/cancelled.zip',
      suggestedFilename: 'cancelled.zip',
    })
    store.failDownload('download-cancelled', new Error('user cancelled'), 'cancelled')

    expect(store.getDownload('download-failed')).toMatchObject({
      status: 'failed',
      fileMissing: false,
    })
    expect(store.getDownload('download-cancelled')).toMatchObject({
      status: 'cancelled',
      fileMissing: false,
    })
    expect(send).toHaveBeenLastCalledWith(
      'browserDownload:changed',
      expect.objectContaining({
        download: expect.objectContaining({
          id: 'download-cancelled',
          status: 'cancelled',
          fileMissing: false,
        }),
      }),
    )
  })

  it('marks records as missing only when a completed non-discarded file was removed externally', async () => {
    const { store } = createStore()
    await store.load()
    const { targetPath } = await store.startDownload({
      id: 'download-1',
      trigger: 'agent',
      taskRunId: 'task-1',
      tabId: 'browser',
      workspaceKey: null,
      sourceUrl: 'https://example.test/file.pdf',
      suggestedFilename: 'file.pdf',
    })
    await writeFile(targetPath, 'pdf')
    store.completeDownload('download-1', targetPath)
    expect(store.getDownload('download-1')?.fileMissing).toBe(false)

    await unlink(targetPath)

    expect(store.getDownload('download-1')?.fileMissing).toBe(true)
    await expect(store.openDownload('download-1')).rejects.toThrow('下载文件已不存在')

    await store.discardDownload('download-1')
    expect(store.getDownload('download-1')).toMatchObject({
      retention: 'discarded',
      fileMissing: false,
    })
  })
})

const agentDownload = {
  id: 'temporary',
  trigger: 'agent' as const,
  taskRunId: 'task',
  tabId: 'tab',
  workspaceKey: '/bound',
  sourceUrl: 'https://example.test/file',
  suggestedFilename: 'file.pdf',
}

it('keeps the source on copy failure and removes it only after save-as succeeds', async () => {
  const getWorkspace = vi.fn(() => null)
  const { store } = createStore(getWorkspace)
  await store.load()
  const { targetPath } = await store.startDownload(agentDownload)
  await writeFile(targetPath, 'pdf')
  store.completeDownload(agentDownload.id, targetPath)
  await expect(store.keepDownloadToWorkspace(agentDownload.id)).rejects.toThrow('另存为')
  expect(getWorkspace).toHaveBeenCalledWith('/bound')
  await expect(store.saveDownloadAs(agentDownload.id, tempDir)).rejects.toThrow()
  expect(store.getDownload(agentDownload.id)?.retention).toBe('temporary')
  const destination = join(tempDir, 'saved.pdf')
  const saved = await store.saveDownloadAs(agentDownload.id, destination)
  expect(saved.tempPath).toBeUndefined()
  expect(await readFile(destination, 'utf8')).toBe('pdf')
  await expect(stat(dirname(targetPath))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(store.discardDownload(agentDownload.id)).rejects.toThrow()
  expect(store.getDownload(agentDownload.id)?.retention).toBe('kept')
})

it('discards a completed temporary file and its empty task directory', async () => {
  const { store } = createStore()
  await store.load()
  const { targetPath } = store.startDownloadNow(agentDownload)
  await writeFile(targetPath, 'pdf')
  store.completeDownload(agentDownload.id, targetPath)
  expect(await store.discardDownload(agentDownload.id)).toMatchObject({ retention: 'discarded' })
  expect(store.getDownload(agentDownload.id)?.tempPath).toBeUndefined()
  await expect(stat(dirname(targetPath))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects discarding in-progress or failed downloads without changing their facts', async () => {
  const { store } = createStore()
  await store.load()
  const { targetPath } = await store.startDownload(agentDownload)
  await writeFile(targetPath, 'partial')
  await expect(store.discardDownload(agentDownload.id)).rejects.toThrow()
  store.failDownload(agentDownload.id, new Error('network'))
  await expect(store.discardDownload(agentDownload.id)).rejects.toThrow()
  expect(store.getDownload(agentDownload.id)).toMatchObject({
    status: 'failed',
    errorMessage: 'network',
  })
  expect(await readFile(targetPath, 'utf8')).toBe('partial')
})

it('reconciles interrupted, expired and orphaned downloads on disk while preserving new and kept files', async () => {
  const root = join(electronMocks.paths.userData, 'agent-downloads')
  const dir = join(root, 'task')
  await mkdir(dir, { recursive: true })
  await mkdir(join(root, 'empty'))
  const makeRecord = (id: string) => ({
    ...agentDownload,
    id,
    retention: 'temporary',
    status: 'completed',
    createdAt: Date.now(),
    tempPath: join(dir, id),
  })
  const records = [
    makeRecord('recent'),
    { ...makeRecord('expired'), createdAt: Date.now() - 8 * 86400000 },
    { ...makeRecord('pending'), status: 'pending' },
    { ...makeRecord('downloading'), status: 'downloading' },
    {
      ...makeRecord('saved'),
      retention: 'kept',
      savedPath: join(dir, 'saved'),
      tempPath: join(dir, 'old-temp'),
    },
  ]
  for (const name of ['recent', 'expired', 'saved', 'old-temp', 'orphan'])
    await writeFile(join(dir, name), name)
  const outside = join(tempDir, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'keep'), 'untouched')
  await symlink(outside, join(root, 'link'))
  await writeFile(
    join(electronMocks.paths.userData, 'browser-downloads.json'),
    JSON.stringify(records),
  )
  const { store } = createStore()
  await store.load()
  for (const id of ['pending', 'downloading']) {
    expect(store.getDownload(id)).toMatchObject({
      status: 'failed',
      errorMessage: '应用重启导致下载中断',
    })
  }
  expect(store.getDownload('expired')).toMatchObject({
    retention: 'discarded',
    status: 'completed',
  })
  expect(await readFile(join(outside, 'keep'), 'utf8')).toBe('untouched')
  for (const path of [
    join(root, 'empty'),
    ...['expired', 'orphan', 'old-temp'].map((id) => join(dir, id)),
  ]) {
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  }
  for (const name of ['recent', 'saved']) expect(await readFile(join(dir, name), 'utf8')).toBe(name)
  await store.flushPersistence()
  expect(await readPersistedDownloads()).toContainEqual(
    expect.objectContaining({ id: 'expired', retention: 'discarded' }),
  )
})

it('never deletes an external path through a legacy record or a symlinked cache directory', async () => {
  const { store } = createStore()
  await store.load()
  const { targetPath } = await store.startDownload(agentDownload)
  const outside = join(tempDir, 'outside.pdf')
  await writeFile(outside, 'keep')
  const link = join(dirname(targetPath), 'link')
  await symlink(tempDir, link)
  for (const path of [outside, join(link, 'outside.pdf')]) {
    store.completeDownload(agentDownload.id, path)
    await expect(store.discardDownload(agentDownload.id)).rejects.toThrow()
  }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const kept = await store.saveDownloadAs(agentDownload.id, join(tempDir, 'saved'))
    expect(kept.retention).toBe('kept')
    expect(kept.tempPath).toBeUndefined()
    expect(warn).toHaveBeenCalled()
  } finally {
    warn.mockRestore()
  }
  expect(await readFile(outside, 'utf8')).toBe('keep')
})

async function readPersistedDownloads(): Promise<unknown[]> {
  const filePath = join(electronMocks.paths.userData, 'browser-downloads.json')
  let lastError: unknown = null
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const raw = await readFile(filePath, 'utf-8')
      return JSON.parse(raw) as unknown[]
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  throw lastError
}

it('serves Agent wait/info/save from one native download, even when save starts before completion', async () => {
  const { store } = createStore()
  await store.load()
  const bridge = new PlaywrightBridge(store)
  const bind = async (tab: string, taskId: string) => {
    const page = Object.assign(new EventEmitter(), { isClosed: () => false }) as unknown as Page
    if (!bridge.onDemand) bridge.registerPage(page, tab)
    else {
      vi.spyOn(PlaywrightViewConnection.prototype, 'acquire').mockResolvedValueOnce(page)
      vi.spyOn(PlaywrightViewConnection.prototype, 'current', 'get').mockReturnValue(true)
      await bridge.acquireView(tab, {
        taskId,
        signal: new AbortController().signal,
        isCurrent: () => true,
        contents: {
          id: tab === 'agent-tab' ? 1 : 2,
          isDestroyed: () => false,
        } as Electron.WebContents,
      })
    }
    return page
  }
  const page = await bind('agent-tab', 'task')
  const call = (type: string, params = {}) =>
    executePlaywrightAction(page, { type, ...params }, bridge)
  const waiting = call('waitForDownload', { timeout: 1000 })
  const options = {
    id: 'native',
    trigger: 'agent' as const,
    tabId: 'agent-tab',
    taskRunId: 'task',
    workspaceKey: workspaceDir,
    sourceUrl: 'https://example.test/file',
    suggestedFilename: 'file.txt',
  }
  const { targetPath } = store.startDownloadNow(options)
  const expected = { suggestedFilename: 'file.txt', url: options.sourceUrl }
  expect(await waiting).toEqual({ downloadId: 'native', ...expected })
  expect(await call('downloadInfo', { downloadId: 'native' })).toEqual(expected)
  const other = await bind('other-tab', 'other')
  await expect(
    executePlaywrightAction(other, { type: 'downloadInfo', downloadId: 'native' }, bridge),
  ).rejects.toThrow('下载不存在')
  const path = join(workspaceDir, 'saved.txt')
  const saving = call('saveDownload', { downloadId: 'native', path })
  await writeFile(targetPath, 'native bytes')
  store.completeDownload('native', targetPath)
  expect(await saving).toEqual({ saved: path, filename: 'file.txt' })
  expect(await readFile(path, 'utf8')).toBe('native bytes')
  expect(store.listDownloads()).toHaveLength(1)
  expect(store.getDownload('native')).toMatchObject({
    retention: 'kept',
    savedPath: path,
    fileMissing: false,
  })
  store.startDownloadNow({ ...options, id: 'cancel' })
  const cancelled = call('saveDownload', { downloadId: 'cancel', path })
  store.failDownload('cancel', new Error('下载已取消'), 'cancelled')
  await expect(cancelled).rejects.toThrow('下载已取消')
  await expect(call('waitForDownload', { timeout: 5 })).rejects.toThrow('超时')
  if (bridge.onDemand) {
    bridge.unregisterPage('agent-tab')
    const next = await bind('agent-tab', 'replacement')
    await expect(
      executePlaywrightAction(next, { type: 'downloadInfo', downloadId: 'native' }, bridge),
    ).rejects.toThrow('下载不存在')
  }
  await bridge.disconnect()
})
