import { EventEmitter } from 'node:events'
import type { BrowserWindow, Rectangle } from 'electron'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { createVoiceBarView } from './voice-bar-view'
import { probeChannel } from './voice-bar-probe'

const app = new EventEmitter()
const cursor = { x: 0, y: 0 }
class Contents extends EventEmitter {
  mainFrame = {}
  ipc = { handle: vi.fn(), removeHandler: vi.fn() }
  focus = vi.fn()
  isFocused = vi.fn(() => true)
  isDestroyed = vi.fn(() => false)
  close = vi.fn()
  loadURL = vi.fn(async () => {})
  setWindowOpenHandler = vi.fn()
}
class View {
  webContents = new Contents()
  bounds!: Rectangle
  setBackgroundColor = vi.fn()
  setBorderRadius = vi.fn()
  constructor(readonly options?: unknown) {}
  getVisible() {
    return true
  }
  setBounds(rect: Rectangle) {
    this.bounds = rect
  }
  getBounds() {
    return this.bounds
  }
}
const partition = { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }
const fromPartition = vi.fn((..._args: unknown[]) => partition)
let owner: Contents
vi.mock('electron', () => ({
  get app() {
    return app
  },
  get WebContentsView() {
    return View
  },
  session: { fromPartition: (...args: unknown[]) => fromPartition(...args) },
  screen: { getCursorScreenPoint: () => ({ ...cursor }) },
  webContents: { getFocusedWebContents: () => owner, getAllWebContents: () => [owner] },
}))

function setup() {
  owner = new Contents()
  const children: View[] = []
  const win = Object.assign(new EventEmitter(), {
    webContents: owner,
    contentView: {
      children,
      addChildView: (v: View) => children.push(v),
      removeChildView: (v: View) => children.splice(children.indexOf(v), 1),
    },
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => true),
    getContentBounds: vi.fn(() => ({ width: 1000, height: 600 })),
  })
  const close = createVoiceBarView(win as unknown as BrowserWindow, 'probe.js')
  const view = children[0]
  const wc = view.webContents
  const [channel, invoke] = wc.ipc.handle.mock.calls[0]
  expect(channel).toBe(probeChannel)
  const send = (action: string, sender = wc, senderFrame = wc.mainFrame) =>
    invoke({ sender, senderFrame }, action)
  return { win, view, wc, send, close, children }
}
beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(cursor, { x: 100, y: 100 })
})
afterEach(() => {
  expect(app.listenerCount('web-contents-created')).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('isolates the probe and rejects navigation, permissions, foreign frames and invalid actions', () => {
  const { wc, view, send, close } = setup()
  expect(view.options).toMatchObject({
    webPreferences: {
      preload: 'probe.js',
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      session: partition,
    },
  })
  expect(fromPartition.mock.calls[0][0]).not.toMatch(/^persist:/)
  expect(view.setBackgroundColor).toHaveBeenCalledWith('#00000000')
  expect(view.setBorderRadius).toHaveBeenCalledWith(8)
  expect(wc.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' })
  const preventDefault = vi.fn()
  wc.emit('will-navigate', { preventDefault })
  wc.emit('will-frame-navigate', { preventDefault })
  expect(preventDefault).toHaveBeenCalledTimes(2)
  vi.runAllTimers()
  expect(partition.setPermissionCheckHandler.mock.calls.at(-1)![0]()).toBe(false)
  const done = vi.fn()
  partition.setPermissionRequestHandler.mock.calls.at(-1)![0](wc, 'media', done)
  expect(done).toHaveBeenCalledWith(false)
  send('drag', owner)
  send('drag', wc, {})
  send('unexpected')
  expect(vi.getTimerCount()).toBe(0)
  send('release')
  expect(owner.focus).not.toHaveBeenCalled()
  close()
})

it('uses screen delta from 10 DIP, clamps to content and stops tracking on release and blur', () => {
  const { win, view, wc, send, close } = setup()
  expect(view.bounds).toEqual({ x: 260, y: 508, width: 480, height: 44 })
  send('drag')
  function move(x: number, y: number) {
    Object.assign(cursor, { x, y })
    vi.advanceTimersByTime(16)
  }
  move(109, 100)
  expect(view.bounds.x).toBe(260)
  move(106, 108)
  expect(view.bounds).toMatchObject({ x: 266, y: 516 })
  move(9999, -500)
  expect(view.bounds).toMatchObject({ x: 520, y: 0 })
  send('release')
  move(0, 0)
  expect(view.bounds).toMatchObject({ x: 520, y: 0 })
  win.getContentBounds.mockReturnValue({ width: 400, height: 30 })
  win.emit('resize')
  expect(view.bounds).toEqual({ width: 400, height: 30, x: 0, y: 0 })
  for (const source of [wc, win]) {
    send('drag')
    expect(vi.getTimerCount()).toBe(1)
    source.emit('blur')
    expect(vi.getTimerCount()).toBe(0)
  }
  close()
})

it('returns focus to the previous live contents only while the probe still has focus', () => {
  const { win, children, wc, send, close } = setup()
  const page = new View()
  children.push(page)
  app.emit('web-contents-created', {}, page.webContents)
  page.webContents.emit('focus')
  send('press')
  send('release')
  expect(page.webContents.focus).toHaveBeenCalledOnce()
  send('press')
  page.webContents.isDestroyed.mockReturnValue(true)
  send('release')
  expect(page.webContents.focus).toHaveBeenCalledOnce()
  owner.emit('focus')
  send('press')
  win.isFocused.mockReturnValue(false)
  send('release')
  win.isFocused.mockReturnValue(true)
  send('press')
  wc.isFocused.mockReturnValue(false)
  send('release')
  expect(owner.focus).not.toHaveBeenCalled()
  wc.isFocused.mockReturnValue(true)
  send('press')
  send('release')
  expect(owner.focus).toHaveBeenCalledOnce()
  close()
  expect(page.webContents.listenerCount('focus')).toBe(0)
})

it.each(['closed', 'render-process-gone', 'destroyed'])(
  'cleans up once on %s mid-drag',
  (event) => {
    const { win, wc, send, close, children } = setup()
    send('drag')
    if (event === 'destroyed') wc.isDestroyed.mockReturnValue(true)
    const source = event === 'closed' ? win : wc
    source.emit(event)
    close()
    expect(children).toHaveLength(0)
    expect(win.eventNames()).toEqual([])
    expect(wc.eventNames()).toEqual([])
    expect(owner.eventNames()).toEqual([])
    expect(wc.ipc.removeHandler).toHaveBeenCalledExactlyOnceWith(probeChannel)
    expect(wc.close).toHaveBeenCalledTimes(event === 'destroyed' ? 0 : 1)
  },
)
