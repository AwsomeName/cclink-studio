import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app, nativeTheme } from 'electron'
import { registerWindowIpc } from './window-ipc'

const mockIpcMain = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
    mockIpcMain.handlers.set(channel, handler)
  }),
}))

vi.mock('electron', () => ({
  app: { quit: vi.fn() },
  nativeTheme: {
    themeSource: 'system',
    get shouldUseDarkColors() {
      return this.themeSource !== 'light'
    },
  },
  ipcMain: mockIpcMain,
}))

describe('registerWindowIpc', () => {
  beforeEach(() => {
    mockIpcMain.handlers.clear()
    mockIpcMain.handle.mockClear()
  })

  it('only accepts an explicit theme source from the trusted main window', () => {
    const sender = createWebContents()
    const mainWindow = createMainWindow(sender)
    registerWindowIpc(mainWindow as never, createGuard(sender) as never)
    const apply = mockIpcMain.handlers.get('window:setThemeSource')!
    expect(() => apply({ sender: {} }, 'dark')).toThrow('untrusted')
    expect(() => apply({ sender }, 'auto')).toThrow()
    expect(() => apply({ sender }, 'dark', 'light')).toThrow()
    expect(nativeTheme.themeSource).toBe('system')
    for (const theme of ['dark', 'light', 'system']) {
      expect(apply({ sender }, theme)).toEqual({
        success: true,
        resolvedTheme: theme === 'light' ? 'light' : 'dark',
      })
      expect(nativeTheme.themeSource).toBe(theme)
    }
    mainWindow.isDestroyed.mockReturnValue(true)
    expect(apply({ sender }, 'light')).toEqual({ success: false })
    expect(nativeTheme.themeSource).toBe('system')
  })

  it('moves native focus back to the trusted workbench renderer', () => {
    const webContents = createWebContents()
    const mainWindow = createMainWindow(webContents)
    registerWindowIpc(mainWindow as never, createGuard(webContents) as never)

    const handler = mockIpcMain.handlers.get('window:focusRenderer')
    expect(handler?.({ sender: webContents })).toEqual({ success: true })
    expect(webContents.focus).toHaveBeenCalledOnce()
  })

  it('copies only a bounded point from the foreground workbench, with app zoom applied', () => {
    const sender = {
      ...createWebContents(),
      isDestroyed: () => false,
      copyImageAt: vi.fn(),
      getZoomFactor: () => 1.25,
    }
    const window = {
      ...createMainWindow(sender),
      isFocused: vi.fn(() => true),
      getContentBounds: () => ({ width: 800, height: 600 }),
    }
    registerWindowIpc(window as never, createGuard(sender) as never)
    const copy = mockIpcMain.handlers.get('window:copyContextImage')!
    expect(() => copy({ sender: {} }, 10, 20)).toThrow('untrusted')
    expect(() => copy({ sender }, -1, 20)).toThrow()
    expect(() => copy({ sender }, NaN, 20)).toThrow()
    expect(() => copy({ sender }, 'https://example.org/', 20)).toThrow()
    expect(copy({ sender }, 640, 15).success).toBe(false)
    window.isFocused.mockReturnValueOnce(false)
    expect(copy({ sender }, 10, 20).success).toBe(false)
    expect(copy({ sender }, 12, 20).success).toBe(true)
    expect(sender.copyImageAt).toHaveBeenCalledExactlyOnceWith(15, 25)
  })

  it('honors an exit requested while macOS is still entering fullscreen', () => {
    const webContents = createWebContents()
    const mainWindow = createMainWindow(webContents)
    registerWindowIpc(mainWindow as never, createGuard(webContents) as never)
    const set = mockIpcMain.handlers.get('window:setFullscreen')!
    const sender = { sender: webContents }
    expect(set(sender, true).previous).toBe(false)
    expect(set(sender, false).previous).toBe(true)
    expect(mainWindow.setFullScreen.mock.calls).toEqual([[true]])

    const events = new Map(mainWindow.on.mock.calls)
    mainWindow.isFullScreen.mockReturnValue(true)
    events.get('enter-full-screen')!()
    expect(mainWindow.setFullScreen.mock.calls).toEqual([[true], [false]])
    mainWindow.isFullScreen.mockReturnValue(false)
    events.get('leave-full-screen')!()
    expect(set(sender, false).previous).toBe(false)
    expect(mainWindow.setFullScreen).toHaveBeenCalledTimes(2)
  })

  it('shares the update restart transition with manual fullscreen controls', () => {
    const mainWindow = createMainWindow()
    const { webContents } = mainWindow
    const enterAfterUpdate = registerWindowIpc(
      mainWindow as never,
      createGuard(webContents) as never,
    )
    expect(mainWindow.setFullScreen).not.toHaveBeenCalled()
    enterAfterUpdate()
    expect(mainWindow.setFullScreen.mock.calls).toEqual([[true]])
    mockIpcMain.handlers.get('window:toggleFullscreen')!({ sender: webContents })
    new Map(mainWindow.on.mock.calls).get('enter-full-screen')!()
    expect(mainWindow.setFullScreen.mock.calls).toEqual([[true], [false]])
  })

  it('leaves a hidden, minimized, closed or already fullscreen window alone after an update', () => {
    const mainWindow = createMainWindow()
    const enterAfterUpdate = registerWindowIpc(
      mainWindow as never,
      createGuard(mainWindow.webContents) as never,
    )
    mainWindow.isVisible.mockReturnValueOnce(false)
    enterAfterUpdate()
    mainWindow.isMinimized.mockReturnValueOnce(true)
    enterAfterUpdate()
    mainWindow.isDestroyed.mockReturnValueOnce(true)
    enterAfterUpdate()
    mainWindow.isFullScreen.mockReturnValueOnce(true)
    enterAfterUpdate()
    expect(mainWindow.setFullScreen).not.toHaveBeenCalled()
  })

  it('rejects focus requests from another webContents', () => {
    const webContents = createWebContents()
    const mainWindow = createMainWindow(webContents)
    registerWindowIpc(mainWindow as never, createGuard(webContents) as never)

    const handler = mockIpcMain.handlers.get('window:focusRenderer')
    expect(() => handler?.({ sender: {} })).toThrow('untrusted')
    expect(webContents.focus).not.toHaveBeenCalled()
  })

  it('preserves explicit shutdown for trusted programmatic close requests', () => {
    const webContents = createWebContents()
    const mainWindow = createMainWindow(webContents)
    registerWindowIpc(mainWindow as never, createGuard(webContents) as never)

    const handler = mockIpcMain.handlers.get('window:requestClose')
    expect(handler?.({ sender: webContents })).toEqual({ success: true })
    if (process.platform === 'darwin') expect(app.quit).toHaveBeenCalledOnce()
    else expect(mainWindow.close).toHaveBeenCalledOnce()
  })

  it('intercepts Cmd+W while recording and forwards the captured chord', () => {
    const webContents = createWebContents()
    const mainWindow = createMainWindow(webContents)
    registerWindowIpc(mainWindow as never, createGuard(webContents) as never)

    const guardHandler = mockIpcMain.handlers.get('window:setShortcutCaptureGuard')
    expect(
      guardHandler?.(
        { sender: webContents },
        { sessionId: 'capture-1', active: true, timeoutMs: 30_000 },
      ),
    ).toEqual({ success: true })

    const event = { preventDefault: vi.fn() }
    webContents.listeners.get('before-input-event')?.(event, {
      type: 'keyDown',
      code: 'KeyW',
      meta: process.platform === 'darwin',
      control: process.platform !== 'darwin',
      alt: false,
      shift: false,
    })

    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(webContents.send).toHaveBeenCalledWith('window:shortcutCaptureInput', {
      sessionId: 'capture-1',
      chord: { code: 'KeyW', modifiers: ['primary'] },
    })
  })
})

function createWebContents() {
  return {
    focus: vi.fn(),
    send: vi.fn(),
    toggleDevTools: vi.fn(),
    listeners: new Map<string, (...args: any[]) => void>(),
    on: vi.fn(function (
      this: { listeners: Map<string, (...args: any[]) => void> },
      channel,
      listener,
    ) {
      this.listeners.set(channel, listener)
    }),
  }
}

function createMainWindow(webContents = createWebContents()) {
  return {
    webContents,
    on: vi.fn<(_name: string, _handler: () => void) => void>(),
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => true),
    isMinimized: vi.fn(() => false),
    isFullScreen: vi.fn(() => false),
    setFullScreen: vi.fn(),
    reload: vi.fn(),
    close: vi.fn(),
  }
}

function createGuard(webContents: object) {
  return {
    assert: (event: { sender: object }) => {
      if (event.sender !== webContents) throw new Error('untrusted')
    },
    isTrusted: (event: { sender: object }) => event.sender === webContents,
  }
}
