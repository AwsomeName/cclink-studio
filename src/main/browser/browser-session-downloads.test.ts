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
      getActiveTaskForTab: vi
        .fn()
        .mockReturnValue({ id: 'task-a', correlation: { workspaceKey: '/task-space' } }),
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
