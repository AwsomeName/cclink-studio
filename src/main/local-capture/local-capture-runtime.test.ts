import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { localCaptureIpc } from '../../shared/ipc/local-capture'
import { CaptureTicket } from './capture-ticket'
import { createLocalCaptureRuntime } from './local-capture-runtime'
const { handlers, lookup } = vi.hoisted(() => ({
  handlers: new Map(),
  lookup: vi.fn(async () => ({ name: 'sample' })),
}))
vi.mock('electron', () => ({
  ipcMain: { handle: handlers.set.bind(handlers), removeHandler: handlers.delete.bind(handlers) },
}))
vi.mock('./capture-sources', () => ({
  access: () => 'granted',
  lookupSource: lookup,
  listSources: vi.fn(),
  sourceVisible: vi.fn(),
}))
it('guards IPC and display requests, clears on reload and tears down the session handler', async () => {
  const session = { setDisplayMediaRequestHandler: vi.fn() }
  const wc = Object.assign(new EventEmitter(), {
    session,
    id: 7,
    mainFrame: {},
    isDestroyed: () => false,
  })
  const captureTicket = new CaptureTicket()
  const runtime = createLocalCaptureRuntime({
    captureTicket,
    mainWindow: { webContents: wc },
    trustedRendererGuard: {
      assert: (sender: unknown) => {
        if (sender !== wc) throw Error('untrusted')
      },
      isTrusted: () => true,
    },
  } as never)
  runtime.start?.()
  const prepare = handlers.get(localCaptureIpc.prepare.channel)
  expect(() => prepare({}, 'window:1:0')).toThrow('untrusted')
  const request = session.setDisplayMediaRequestHandler.mock.calls[0][0]
  const valid = { frame: wc.mainFrame, audioRequested: false, videoRequested: true }
  const deny = vi.fn(() => {
    throw Error('AbortError')
  })
  expect((await prepare(wc, 'window:1:0')).ok).toBe(true)
  expect((await prepare(wc, 'window:2:0')).reason).toBe('busy')
  request({ ...valid, audioRequested: true }, deny)
  request({ ...valid, frame: {} }, deny)
  request({ ...valid, videoRequested: false }, deny)
  expect(deny.mock.calls).toEqual([[{}], [{}], [{}]])
  const allow = vi.fn()
  request(valid, allow)
  expect(allow).toHaveBeenCalledWith({ video: { id: 'window:1:0', name: 'sample' } })
  request(valid, deny)
  expect(deny).toHaveBeenCalledTimes(4)
  for (const event of ['did-start-loading', 'render-process-gone', 'destroyed']) {
    await prepare(wc, 'window:1:0')
    wc.emit(event)
    expect(captureTicket.allowed(7)).toBe(false)
  }
  const pending = prepare(wc, 'window:1:0')
  runtime.stop?.()
  expect((await pending).ok).toBe(false)
  expect(handlers.size).toBe(0)
  expect(session.setDisplayMediaRequestHandler).toHaveBeenLastCalledWith(null)
  expect(wc.listenerCount('did-start-loading')).toBe(0)
})
