import { EventEmitter } from 'node:events'
import type { BrowserWindow, Rectangle } from 'electron'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { createVoiceBarView } from './voice-bar-view'
import { VoiceBarService } from './voice-bar-service'
import { DEFAULT_SETTINGS } from '../../shared/settings-constants'
import type { VoiceBarLayoutReport, VoiceBarPosition } from '../../shared/voice-bar'
vi.mock('../runtime/main-window', () => ({ buildMainRendererCsp: () => "default-src 'self'" }))

const app = new EventEmitter()
const cursor = { x: 0, y: 0 }
class Contents extends EventEmitter {
  mainFrame = {}
  getZoomFactor = vi.fn(() => 1)
  setZoomFactor = vi.fn()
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
  setVisible = vi.fn()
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
const partition = {
  webRequest: { onHeadersReceived: vi.fn() },
  setPermissionRequestHandler: vi.fn(),
  setPermissionCheckHandler: vi.fn(),
}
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

function setup(zoom = 1) {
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
  owner.getZoomFactor.mockReturnValue(zoom)
  let user = 'local'
  let onChanged = () => {}
  const values = { ...DEFAULT_SETTINGS }
  values.voiceBarMode = 'announce'
  const set = vi.fn(async (patch: Partial<typeof values>) => {
    Object.assign(values, patch)
    if (values.voiceBarMode !== 'off') values.voiceBarLastOnMode = values.voiceBarMode
    onChanged()
    return values
  })
  const saved = new Map<string, VoiceBarPosition>()
  const service = new VoiceBarService({
    win: win as unknown as BrowserWindow,
    scope: () => user,
    settings: {
      getAll: () => values,
      set,
      onDidChange: (fn) => {
        onChanged = () => fn(values, 'ipc')
        return vi.fn()
      },
    },
    positions: {
      read: (key) => saved.get(key) ?? { mode: 'anchored' },
      save: (key, pos) => saved.set(key, pos),
    },
    create: (crash, blur) =>
      createVoiceBarView(
        win as unknown as BrowserWindow,
        'voiceBar.js',
        'file:///voice-bar.html',
        crash,
        blur,
      ),
    notify: vi.fn(),
  })
  const report: VoiceBarLayoutReport = {
    center: { x: 100, y: 50, width: 600, height: 400 },
    topbarBottom: 50,
    composerTop: null,
    theme: 'dark',
    occluders: [],
  }
  service.start()
  service.layout(report)
  const view = children[0],
    wc = view.webContents
  const pointer = (stage: 'start' | 'move' | 'end') =>
    service.command({ type: 'drag', stage }, true)
  const move = (x: number, y: number) => {
    Object.assign(cursor, { x, y })
    void pointer('move')
  }
  const change = (id: string) => {
    user = id
    service.layout(report)
  }
  return { win, service, children, view, wc, pointer, move, saved, change, set, report }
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
it('isolates the view and denies permissions, navigation and new windows', () => {
  const { view, wc, service } = setup()
  expect(view.options).toMatchObject({
    webPreferences: {
      sandbox: true,
      preload: 'voiceBar.js',
      contextIsolation: true,
      nodeIntegration: false,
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
  service.stop()
})
it.each([0.8, 1, 1.25])('scales the anchor, composer clearance and top bar at %s', async (zoom) => {
  const { view, wc, service, report, move, pointer } = setup(zoom)
  await Promise.resolve()
  expect(wc.setZoomFactor).toHaveBeenCalledWith(zoom)
  expect(view.bounds).toEqual({
    x: Math.round(112 * zoom),
    y: Math.round(390 * zoom),
    width: Math.floor(576 * zoom),
    height: Math.round(44 * zoom),
  })
  service.layout({ ...report, composerTop: 300 })
  expect(view.bounds.y).toBe(Math.round(288 * zoom) - view.bounds.height)
  await pointer('start')
  move(-500, -500)
  expect(view.bounds).toMatchObject({
    x: Math.ceil(8 * zoom),
    y: Math.ceil(50 * zoom) + Math.ceil(8 * zoom),
  })
  service.stop()
})
it('distinguishes click, drag, double click and clamps only the projection', async () => {
  const { service, view, win, pointer, move, change, saved } = setup()
  await pointer('start')
  move(109, 100)
  await pointer('end')
  expect(saved.size).toBe(0)
  vi.advanceTimersByTime(250)
  expect(service.snapshot().line).toBe('语音识别尚未开放')
  vi.advanceTimersByTime(2600)
  await pointer('start')
  move(115, 108)
  await pointer('end')
  expect(view.bounds).toMatchObject({ x: 118, y: 398 })
  const pos = saved.get('local')
  expect(pos).toEqual({ mode: 'free', xRatio: 0.118, yRatio: 398 / 600 })
  win.getContentBounds.mockReturnValue({ width: 500, height: 320 })
  win.emit('resize')
  expect(view.bounds.x).toBe(8)
  expect(saved.get('local')).toBe(pos)
  win.getContentBounds.mockReturnValue({ width: 1000, height: 600 })
  win.emit('resize')
  expect(view.bounds.x).toBe(118)
  change('other')
  expect(view.bounds.x).toBe(112)
  change('local')
  expect(view.bounds.x).toBe(118)
  for (let i = 0; i < 2; i++) {
    await pointer('start')
    await pointer('end')
  }
  vi.advanceTimersByTime(300)
  expect(service.snapshot().line).toBeNull()
  expect(view.bounds.x).toBe(112)
  expect(saved.get('local')).toEqual({ mode: 'anchored' })
  service.stop()
})
it('returns focus only to live visible contents in the focused window', async () => {
  const { win, children, wc, service } = setup()
  const page = new View()
  children.push(page)
  app.emit('web-contents-created', {}, page.webContents)
  page.webContents.emit('focus')
  const release = () => service.command({ type: 'return-focus' }, true)
  await release()
  expect(page.webContents.focus).toHaveBeenCalledOnce()
  page.webContents.isDestroyed.mockReturnValue(true)
  await release()
  expect(page.webContents.focus).toHaveBeenCalledOnce()
  owner.emit('focus')
  win.isFocused.mockReturnValue(false)
  await release()
  win.isFocused.mockReturnValue(true)
  wc.isFocused.mockReturnValue(false)
  await release()
  expect(owner.focus).not.toHaveBeenCalled()
  wc.isFocused.mockReturnValue(true)
  await release()
  expect(owner.focus).toHaveBeenCalledOnce()
  service.stop()
  expect(page.webContents.listenerCount('focus')).toBe(0)
})
it.each(['blur', 'view blur', 'closed', 'render-process-gone', 'destroyed'])(
  'ends a drag on %s and retries a failed view only once',
  async (event) => {
    const { service, win, children, wc, pointer, move, saved } = setup()
    await pointer('start')
    move(180, 200)
    if (event === 'view blur') wc.emit('blur')
    else if (event === 'blur' || event === 'closed') win.emit(event)
    else {
      wc.emit(event)
      expect(children).toHaveLength(1)
      expect(children[0].webContents).not.toBe(wc)
      children[0].webContents.emit(event)
      win.emit('resize')
      expect(children).toHaveLength(0)
      expect(service.snapshot().error).toBe('view')
      expect(owner.close).not.toHaveBeenCalled()
    }
    await pointer('end')
    expect(saved.size).toBe(0)
    service.stop()
    expect(children).toHaveLength(0)
    expect(win.eventNames()).toEqual([])
    expect(wc.eventNames()).toEqual([])
    expect(owner.eventNames()).toEqual([])
  },
)
it('serializes commands against committed settings and restores truth after failed writes', async () => {
  const { service, set, children } = setup()
  await service.command({ type: 'set-mode', mode: 'quiet' }, true)
  await service.command({ type: 'toggle' }, false)
  expect(children).toHaveLength(0)
  await service.command({ type: 'toggle' }, false)
  expect(service.snapshot().mode).toBe('quiet')
  set.mockRejectedValueOnce(Error('disk'))
  await service.command({ type: 'set-mode', mode: 'off' }, false)
  expect(service.snapshot()).toMatchObject({ mode: 'quiet', error: 'save' })
  await Promise.all([
    service.command({ type: 'toggle' }, false),
    service.command({ type: 'talk' }, false),
  ])
  expect(service.snapshot()).toMatchObject({ mode: 'quiet', line: '语音识别尚未开放' })
  service.stop()
})

it('fits narrow panes and hides only while the scaled rectangle intersects', () => {
  const { service, report, view } = setup(1.25)
  const narrow = { ...report, center: { x: 80, y: 50, width: 300, height: 350 } }
  service.layout(narrow)
  expect(view.bounds.width).toBe(345)
  const box = { x: view.bounds.x / 1.25 + 276, y: view.bounds.y / 1.25, width: 2, height: 5 }
  service.layout({ ...narrow, occluders: [box] })
  expect(service.snapshot().suppressed).toBe(false)
  service.layout({ ...narrow, occluders: [{ ...box, x: box.x - 1 }] })
  expect(service.snapshot()).toMatchObject({ mode: 'announce', suppressed: true })
  service.layout(narrow)
  expect(service.snapshot().suppressed).toBe(false)
  service.stop()
})

it('discards the in-flight drag on account switch without writing either partition', async () => {
  const { service, change, view, move, pointer, saved } = setup()
  try {
    saved.set('local', { mode: 'free', xRatio: 0.1, yRatio: 0.2 })
    saved.set('second', { mode: 'free', xRatio: 0.3, yRatio: 0.4 })
    const writes = vi.spyOn(saved, 'set')
    change('local')
    expect(view.bounds).toMatchObject({ x: 100, y: 120 })
    await pointer('start')
    move(150, 150)
    expect(view.bounds).toMatchObject({ x: 150, y: 170 })
    change('second')
    expect(view.bounds).toMatchObject({ x: 300, y: 240 })
    move(250, 250)
    await pointer('end')
    expect(view.bounds).toMatchObject({ x: 300, y: 240 })
    change('local')
    expect(view.bounds).toMatchObject({ x: 100, y: 120 })
    expect(writes).not.toHaveBeenCalled()
  } finally {
    service.stop()
  }
})
