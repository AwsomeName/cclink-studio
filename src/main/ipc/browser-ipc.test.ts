import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerBrowserIpc } from './browser-ipc'

const mockIpcMain = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  listeners: new Map<string, (...args: any[]) => any>(),
  handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
    mockIpcMain.handlers.set(channel, handler)
  }),
  on: vi.fn((channel: string, listener: (...args: any[]) => any) => {
    mockIpcMain.listeners.set(channel, listener)
  }),
}))

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
  dialog: { showSaveDialog: vi.fn() },
}))

describe('registerBrowserIpc', () => {
  beforeEach(() => {
    mockIpcMain.handlers.clear()
    mockIpcMain.listeners.clear()
    mockIpcMain.handle.mockClear()
    mockIpcMain.on.mockClear()
  })

  it('does not report an empty or cleared history when storage is unavailable', async () => {
    registerBrowserIpc(createBrowserManager() as never, createGuard('trusted') as never)
    for (const channel of ['browser:listHistory', 'browser:clearHistory']) {
      await expect(mockIpcMain.handlers.get(channel)!({ sender: 'trusted' })).rejects.toThrow(
        '浏览历史存储未初始化',
      )
    }
  })

  it('waits for persisted downloads before answering the authoritative list', async () => {
    let finish!: () => void
    const store = {
      load: () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
      listDownloads: vi.fn(() => ['restored']),
    }
    registerBrowserIpc(
      createBrowserManager() as never,
      createGuard('trusted') as never,
      undefined,
      undefined,
      store as never,
    )
    const pending = mockIpcMain.handlers.get('browserDownload:list')!({ sender: 'trusted' })
    expect(store.listDownloads).not.toHaveBeenCalled()
    finish()
    await expect(pending).resolves.toEqual(['restored'])
  })

  it('checks the trusted sender before allowing a page action or screenshot', () => {
    const manager = {
      ...createBrowserManager(),
      pageAction: vi.fn(),
      previewScreenshot: vi.fn(),
      outputScreenshot: vi.fn(),
    }
    registerBrowserIpc(manager as never, createGuard('trusted') as never)
    for (const name of ['pageAction', 'previewScreenshot', 'outputScreenshot'] as const) {
      expect(() =>
        mockIpcMain.handlers.get('browser:' + name)!({ sender: 'web-page' }, 'tab-1', 'copy-url'),
      ).toThrow('untrusted')
      expect(manager[name]).not.toHaveBeenCalled()
    }
  })

  it('rejects an intervening site change while retaining the original resume signature', () => {
    const manager = { ...createBrowserManager(), getCurrentURL: () => 'https://new.example/work' }
    const runtime = {
      getTask: () => ({ tabId: 'tab-1', correlation: { accountId: 'account' } }),
      resumeTask: vi.fn(),
    }
    registerBrowserIpc(
      manager as never,
      createGuard('trusted') as never,
      undefined,
      runtime as never,
    )
    const resume = mockIpcMain.handlers.get('browserTask:resume')!
    const event = { sender: 'trusted' }
    expect(() => resume(event, 'run', 'https://old.example')).toThrow('网站已变化')
    expect(runtime.resumeTask).not.toHaveBeenCalled()
    resume(event, 'run', 'https://new.example')
    resume(event, 'run')
    expect(runtime.resumeTask).toHaveBeenCalledTimes(2)
    expect(runtime.resumeTask).toHaveBeenCalledWith('run', 'https://new.example/work')
  })

  it('rejects an untrusted sender before navigation', () => {
    const browserManager = createBrowserManager()
    registerBrowserIpc(browserManager as never, createGuard('trusted') as never)

    expect(() =>
      mockIpcMain.handlers.get('browser:navigate')?.(
        { sender: 'other' },
        'tab-1',
        'https://example.com',
      ),
    ).toThrow('untrusted')
    expect(browserManager.navigate).not.toHaveBeenCalled()
  })

  it('blocks executable protocols before navigation', async () => {
    const browserManager = createBrowserManager()
    registerBrowserIpc(browserManager as never, createGuard('trusted') as never)

    await expect(
      mockIpcMain.handlers.get('browser:navigate')?.(
        { sender: 'trusted' },
        'tab-1',
        'javascript:alert(1)',
      ),
    ).rejects.toThrow('不允许的浏览器协议')
    expect(browserManager.navigate).not.toHaveBeenCalled()
  })

  it('accepts a trusted bounded navigation request', async () => {
    const browserManager = createBrowserManager()
    registerBrowserIpc(browserManager as never, createGuard('trusted') as never)

    await expect(
      mockIpcMain.handlers.get('browser:navigate')?.(
        { sender: 'trusted' },
        'tab-1',
        'https://example.com',
      ),
    ).resolves.toBeUndefined()
    expect(browserManager.navigate).toHaveBeenCalledWith('tab-1', 'https://example.com')
  })

  it('drops untrusted and malformed workbench bounds', () => {
    const browserManager = createBrowserManager()
    registerBrowserIpc(browserManager as never, createGuard('trusted') as never)
    const listener = mockIpcMain.listeners.get('workbench:bounds')

    listener?.({ sender: 'other' }, { x: 0, y: 0, width: 100, height: 100 })
    listener?.(
      { sender: 'trusted' },
      { x: 0, y: 0, width: Infinity, height: 100, protectedTop: 30 },
    )
    listener?.({ sender: 'trusted' }, { x: 0, y: 0, width: 100, height: 100 })
    expect(browserManager.updateBounds).not.toHaveBeenCalled()

    listener?.({ sender: 'trusted' }, { x: 0, y: 0, width: 100, height: 100, protectedTop: 30 })
    expect(browserManager.updateBounds).toHaveBeenCalledWith({
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      protectedTop: 30,
    })
  })
})

function createBrowserManager() {
  return {
    navigate: vi.fn(async () => undefined),
    updateBounds: vi.fn(),
  }
}

function createGuard(trustedSender: string) {
  return {
    assert: (event: { sender: string }) => {
      if (event.sender !== trustedSender) throw new Error('untrusted')
    },
    isTrusted: (event: { sender: string }) => event.sender === trustedSender,
  }
}
