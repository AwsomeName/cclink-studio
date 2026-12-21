import { describe, it, expect, vi } from 'vitest'
import { BrowserSessionDownloads } from './browser-session-downloads'
describe('BrowserManager Session downloads', () => {
  it('uses the Electron Session as the authoritative download lifecycle for a tab without Playwright', async () => {
    const downloadStore = {
      startDownloadNow: vi.fn().mockReturnValue({
        record: { id: 'electron-download' },
        targetPath: import.meta.filename,
      }),
      completeDownload: vi.fn(),
      failDownload: vi.fn(),
      attachCancelHandle: vi.fn(),
      updateProgress: vi.fn(),
    }
    const releaseCancel = vi.fn()
    downloadStore.attachCancelHandle.mockReturnValue(releaseCancel)
    const taskRuntime = {
      getActiveTaskForTab: vi.fn().mockReturnValue({
        id: 'task-a',
        status: 'running',
        correlation: { workspaceKey: '/task-space' },
      }),
      getTaskOutputOrigin: vi.fn(() => 'task-origin'),
      addDownload: vi.fn(),
    }
    const electronSession = {
      on: vi.fn(),
      removeListener: vi.fn(),
    }
    const webContents = { id: 42, session: electronSession, isDestroyed: () => false }
    const sessions = new BrowserSessionDownloads(downloadStore as never, taskRuntime as never)
    const other = { ...webContents, id: 43 }
    sessions.bind(webContents as never, { tabId: 'detached-tab', workspaceKey: '/tab-space' })
    sessions.bind(other as never, { tabId: 'other', workspaceKey: null })
    expect(electronSession.on).toHaveBeenCalledTimes(1)
    const handler = electronSession.on.mock.calls.find(([event]) => event === 'will-download')?.[1]
    expect(handler).toBeTypeOf('function')
    const item = {
      getFilename: () => 'file.txt',
      getURL: () => 'https://example.com/file.txt',
      setSavePath: vi.fn(),
      getSavePath: vi.fn(() => import.meta.filename),
      once: vi.fn(),
      on: vi.fn(),
      cancel: vi.fn(),
      getReceivedBytes: () => 512,
      getTotalBytes: () => 1024,
    }
    handler({}, item, webContents)

    const cancel = downloadStore.attachCancelHandle.mock.calls[0]?.[1]
    cancel()
    expect(item.cancel).toHaveBeenCalledTimes(1)
    const updated = item.on.mock.calls.find(([event]) => event === 'updated')?.[1]
    updated()
    expect(downloadStore.updateProgress).toHaveBeenCalledWith(expect.any(String), 512, 1024)

    expect(downloadStore.startDownloadNow).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: 'agent',
        taskRunId: 'task-a',
        taskOrigin: 'task-origin',
        workspaceKey: '/task-space',
        tabId: 'detached-tab',
        sourceUrl: 'https://example.com/file.txt',
        suggestedFilename: 'file.txt',
      }),
    )
    expect(item.setSavePath).toHaveBeenCalledWith(import.meta.filename)
    const done = item.once.mock.calls.find(([event]) => event === 'done')?.[1]
    done({}, 'completed')
    expect(releaseCancel).toHaveBeenCalledTimes(1)
    expect(downloadStore.completeDownload).toHaveBeenCalledWith(
      expect.any(String),
      import.meta.filename,
    )
    expect(taskRuntime.addDownload).toHaveBeenCalledWith('task-a', expect.any(String))

    taskRuntime.getActiveTaskForTab.mockReturnValue({ id: 'task-a', status: 'paused' })
    handler({}, item, webContents)
    expect(downloadStore.startDownloadNow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        trigger: 'user',
        taskRunId: undefined,
        workspaceKey: '/tab-space',
      }),
    )
    expect(taskRuntime.addDownload).toHaveBeenCalledTimes(1)

    taskRuntime.getActiveTaskForTab.mockReturnValue({
      id: 'unbound',
      status: 'running',
      correlation: { workspaceKey: null },
    })
    handler({}, item, webContents)
    expect(downloadStore.startDownloadNow).toHaveBeenLastCalledWith(
      expect.objectContaining({ trigger: 'agent', taskRunId: 'unbound', workspaceKey: null }),
    )
    taskRuntime.getActiveTaskForTab.mockReturnValue(undefined)
    handler({}, item, other)
    expect(downloadStore.startDownloadNow).toHaveBeenLastCalledWith(
      expect.objectContaining({ trigger: 'user', tabId: 'other' }),
    )
    item.getSavePath.mockReturnValue('/diverted/file.txt')
    item.once.mock.calls.at(-1)?.[1]({}, 'completed')
    expect(downloadStore.completeDownload).toHaveBeenCalledTimes(1)
    expect(downloadStore.failDownload).toHaveBeenCalledWith(expect.any(String), expect.any(Error))
    sessions.release(other as never, electronSession as never)
    expect(electronSession.removeListener).not.toHaveBeenCalled()
    sessions.release(webContents as never, electronSession as never)
    expect(electronSession.removeListener).toHaveBeenCalledWith('will-download', handler)
  })
})

it.each(['cancelled', 'completed', 'diverted', 'missing'])(
  'uses only the native dialog for ask mode (%s)',
  (outcome) => {
    const path = outcome === 'missing' ? import.meta.filename + '.missing' : import.meta.filename
    const item = {
      setSavePath: vi.fn(),
      setSaveDialogOptions: vi.fn(),
      getFilename: () => 'test.txt',
      getURL: () => 'https://example.test',
      getSavePath: () => path,
      once: vi.fn(),
      on: vi.fn(),
    }
    const session = { on: vi.fn() }
    const wc = { session }
    const store = {
      startDownloadNow: () => ({ targetPath: '/last/test.txt', ask: true }),
      attachCancelHandle: () => vi.fn(),
      dismissDownload: vi.fn(),
      completeDownload: vi.fn(),
      failDownload: vi.fn(),
      rememberDirectory: vi.fn(),
      isUserSelectedFile: () => outcome !== 'diverted',
    }
    new BrowserSessionDownloads(
      store as never,
      { getActiveTaskForTab: () => undefined } as never,
    ).bind(wc as never, { tabId: 'test', workspaceKey: null })
    session.on.mock.calls[0][1]({}, item, wc)
    expect(item.setSavePath).not.toHaveBeenCalled()
    expect(item.setSaveDialogOptions).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: '/last/test.txt' }),
    )
    item.once.mock.calls[0][1]({}, outcome === 'cancelled' ? 'cancelled' : 'completed')
    if (outcome === 'cancelled') expect(store.dismissDownload).toHaveBeenCalledOnce()
    if (outcome === 'completed') expect(store.rememberDirectory).toHaveBeenCalledWith(path)
    expect(store.completeDownload).toHaveBeenCalledTimes(outcome === 'completed' ? 1 : 0)
    expect(store.failDownload).toHaveBeenCalledTimes(
      ['missing', 'diverted'].includes(outcome) ? 1 : 0,
    )
  },
)
