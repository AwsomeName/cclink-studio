import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IsolatedViewHost, IsolatedViewSession } from './isolated-view-host'

const mocks = vi.hoisted(() => ({ before: vi.fn(), open: vi.fn(), permission: vi.fn(), id: 1 }))
vi.mock('../browser/browser-context-menu', () => ({ installIsolatedImageMenu: vi.fn() }))
vi.mock('electron', () => ({
  session: {
    fromPartition: () =>
      Object.assign(new EventEmitter(), {
        setPermissionRequestHandler: mocks.permission,
        setPermissionCheckHandler: vi.fn(),
        webRequest: { onBeforeRequest: mocks.before },
        protocol: { handle: vi.fn(), unhandle: vi.fn() },
      }),
  },
  WebContentsView: class {
    webContents = Object.assign(new EventEmitter(), {
      id: mocks.id++,
      setWindowOpenHandler: mocks.open,
      isDestroyed: () => false,
      close: vi.fn(),
      loadURL: async () => {},
    })
    setBounds = vi.fn()
  },
}))
class Host extends IsolatedViewHost {
  async serve() {
    return new Response()
  }
}
function setup() {
  const session = new IsolatedViewSession('test', 'temporary')
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    webContents: { getZoomFactor: () => 1.25 },
    getContentBounds: () => ({ width: 800, height: 600 }),
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  }) as unknown as BrowserWindow
  return { session, win, host: new Host(win, session, () => true) }
}
it('allows only the matching scheme, origin and owning webContents and denies escape channels', () => {
  const { session, win, host } = setup()
  const other = new Host(win, session, () => true)
  const wc = host.view.webContents
  const check = mocks.before.mock.calls.at(-1)![0]
  for (const [url, webContentsId, cancel] of [
    [host.origin, wc.id, false],
    [other.origin, wc.id, true],
    [host.origin, undefined, true],
    ['https://example.org', wc.id, true],
  ]) {
    const done = vi.fn()
    check({ url, webContentsId }, done)
    expect(done).toHaveBeenCalledWith({ cancel })
  }
  expect(mocks.open.mock.calls.at(-1)![0]()).toEqual({ action: 'deny' })
  const preventDefault = vi.fn()
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-attach-webview'])
    wc.emit(name, { preventDefault })
  session.ses.emit('will-download', { preventDefault })
  expect(preventDefault).toHaveBeenCalledTimes(4)
  const permission = vi.fn()
  mocks.permission.mock.calls.at(-1)![0](wc, 'media', permission)
  expect(permission).toHaveBeenCalledWith(false)
  session.dispose()
})
it('scales, clips and hides, then tears down on crash', () => {
  const { session, host } = setup()
  host.show({ x: 80, y: 80, width: 800, height: 800 })
  expect(host.view.setBounds).toHaveBeenCalledWith({ x: 100, y: 100, width: 700, height: 500 })
  host.show({ x: 0, y: 10, width: 800, height: 800 })
  expect(host.visible).toBe(false)
  host.view.webContents.emit('render-process-gone')
  expect(host.failed).toBe(true)
  expect(host.view.webContents.close).toHaveBeenCalled()
  session.dispose()
})
it('requires the ready handshake in 6 seconds', async () => {
  vi.useFakeTimers()
  const { session, host } = setup()
  try {
    const started = expect(host.start('main.html', Error('timeout'))).rejects.toThrow('timeout')
    await vi.advanceTimersByTimeAsync(6000)
    await started
  } finally {
    session.dispose()
    vi.useRealTimers()
  }
})
