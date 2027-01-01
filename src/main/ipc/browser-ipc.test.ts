import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserWindow, dialog, shell } from 'electron'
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
  BrowserWindow: { fromWebContents: vi.fn() },
  dialog: { showSaveDialog: vi.fn(), showMessageBox: vi.fn() },
  shell: { openExternal: vi.fn() },
}))

describe('registerBrowserIpc', () => {
  beforeEach(() => {
    mockIpcMain.handlers.clear()
    mockIpcMain.listeners.clear()
    mockIpcMain.handle.mockClear()
    mockIpcMain.on.mockClear()
  })

  it('ignores old projections after returning to the same root and fences late view creation', async () => {
    const active = { ref: { kind: 'local', path: '/a' }, generation: 7 }
    const manager = { ...createBrowserManager(), reconcileViews: vi.fn(), createView: vi.fn() }
    registerBrowserIpc(
      manager as never,
      createGuard('trusted') as never,
      undefined,
      undefined,
      undefined,
      undefined,
      { getActivation: () => active } as never,
    )
    const sender = { sender: 'trusted' }
    const views = mockIpcMain.handlers.get('browser:reconcileViews')!
    const options = { workspaceKey: '/a', views: [], activeTabId: null }
    views(sender, { ...options, generation: 5 })
    views(sender, { ...options, generation: 7, workspaceKey: '/b' })
    expect(manager.reconcileViews).not.toHaveBeenCalled()
    views(sender, { ...options, generation: 7 })
    expect(manager.reconcileViews).toHaveBeenCalledOnce()
    await mockIpcMain.handlers.get('browser:createView')!(sender, 'tab', 'https://example.test/', {
      workspaceKey: '/a',
      generation: 7,
    })
    const current = manager.createView.mock.calls[0][3]
    expect(current()).toBe(true)
    active.generation += 2
    expect(current()).toBe(false)
  })

  it('uses passive diagnostics for an idle page and never acquires a Page', async () => {
    const summary = { tabId: 'tab', url: 'http://127.0.0.1/', collectionScope: 'native-network' }
    const manager = {
      ...createBrowserManager(),
      getPassivePageDiagnostics: vi.fn(() => summary),
      getRuntimeDiagnostics: vi.fn(async () => ({ visibleTabId: 'tab', visibleUrl: summary.url })),
      acquirePlaywrightView: vi.fn(),
    }
    const bridge = {
      onDemand: true,
      availableOnDemand: true,
      getPageDiagnostics: vi.fn(),
      getPageBindingDiagnostics: vi.fn(async () => ({
        playwrightTabId: null,
        playwrightUrl: null,
        playwrightTitle: null,
      })),
    }
    registerBrowserIpc(
      manager as never,
      createGuard('trusted') as never,
      undefined,
      undefined,
      undefined,
      () => bridge as never,
    )
    const sender = { sender: 'trusted' }
    expect(await mockIpcMain.handlers.get('browser:getDiagnostics')!(sender, 'tab')).toEqual(
      summary,
    )
    expect(
      await mockIpcMain.handlers.get('browser:getRuntimeDiagnostics')!(sender, 'tab'),
    ).toMatchObject({ bindingStatus: 'on_demand_idle', page: summary })
    expect(bridge.getPageDiagnostics).not.toHaveBeenCalled()
    expect(manager.acquirePlaywrightView).not.toHaveBeenCalled()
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

  it('opens only a confirmed conversation URL without creating or navigating a view', async () => {
    let generation = 7
    const manager = { ...createBrowserManager(), createView: vi.fn() }
    const guard = {
      ...createGuard('trusted'),
      workspaceActivation: () => ({ generation, workspacePath: null }),
    }
    registerBrowserIpc(manager as never, guard as never)
    const open = mockIpcMain.handlers.get('browser:openConversationLink')!
    const sender = { sender: 'trusted' }
    const address = 'https://example.org/family?lang=zh#account'
    const parent = { isDestroyed: () => false } as BrowserWindow
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValue(parent)
    const confirm = vi.mocked(dialog.showMessageBox)
    expect(() => open({ sender: 'web-page' }, generation, address)).toThrow('untrusted')
    expect(() => open(sender, generation - 1, address)).toThrow('工作空间')
    for (const url of [
      'file:///a',
      'javascript:void(0)',
      address + 'x'.repeat(32768),
      'https://example.org/?token=test',
      'https://example.org/logout?id_token_hint=test',
      'https://example.org/#/logout?id_token_hint=test',
      'https://example.org/#/auth?access_token=test&next=/home?page=1',
      'https://example.org/oauth/callback',
    ]) {
      await expect(open(sender, generation, url)).rejects.toThrow()
    }
    for (const invalid of ['https://user:pass@example.org', 'not a url']) {
      await expect(open(sender, generation, invalid)).rejects.toThrow(
        '链接无效、过长或包含明文凭证，不能交给系统浏览器',
      )
    }
    await expect(open(sender, generation, address, true)).rejects.toThrow()
    expect(confirm).not.toHaveBeenCalled()
    confirm.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    await expect(open(sender, generation, address)).resolves.toBe(false)
    expect(confirm).toHaveBeenCalledWith(
      parent,
      expect.objectContaining({
        message: expect.stringContaining('example.org'),
        detail: expect.stringContaining(address),
        defaultId: 0,
      }),
    )
    confirm.mockResolvedValue({ response: 1, checkboxChecked: false })
    const pending = open(sender, generation, address)
    generation++
    await expect(pending).rejects.toThrow('变化')
    expect(shell.openExternal).not.toHaveBeenCalled()
    await expect(open(sender, generation, address)).resolves.toBe(true)
    expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith(address)
    vi.mocked(shell.openExternal).mockRejectedValueOnce(Error('OS failure'))
    await expect(open(sender, generation, address)).rejects.toThrow('无法打开系统浏览器')
    expect(manager.createView).not.toHaveBeenCalled()
    expect(manager.navigate).not.toHaveBeenCalled()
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
