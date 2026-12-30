import {
  app,
  screen,
  session,
  webContents,
  WebContentsView,
  type BrowserWindow,
  type Point,
  type WebContents,
} from 'electron'
import { setOverlay } from '../workbench/native-overlay'
import { probeChannel, probeHtml } from './voice-bar-probe'

function belongsTo(win: BrowserWindow, target: WebContents): boolean {
  return (
    !target.isDestroyed() &&
    (target === win.webContents ||
      win.contentView.children.some(
        (child) =>
          child instanceof WebContentsView && child.webContents === target && child.getVisible(),
      ))
  )
}

// Chromium may already have focused the probe by the time pointerdown reaches preload.
function trackFocus(win: BrowserWindow, probe: WebContents) {
  let last = webContents.getFocusedWebContents()
  const subscriptions = new Set<() => void>()
  const watch = (target: WebContents) => {
    if (target === probe || target.isDestroyed()) return
    const remember = () => {
      if (!win.isDestroyed() && belongsTo(win, target)) last = target
    }
    const stop = () => {
      target.off('focus', remember)
      target.off('destroyed', stop)
      subscriptions.delete(stop)
      if (last === target) last = null
    }
    target.on('focus', remember)
    target.once('destroyed', stop)
    subscriptions.add(stop)
  }
  const created = (_event: Electron.Event, target: WebContents) => watch(target)
  webContents.getAllWebContents().forEach(watch)
  app.on('web-contents-created', created)
  return {
    previous: () => last,
    dispose() {
      app.off('web-contents-created', created)
      for (const stop of subscriptions) stop()
    },
  }
}

export function createVoiceBarView(win: BrowserWindow, preload: string): () => void {
  const partition = session.fromPartition('studio-voice-bar-probe', { cache: false })
  const view = new WebContentsView({
    webPreferences: {
      session: partition,
      preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: false,
      disableDialogs: true,
    },
  })
  const wc = view.webContents
  const ipc = wc.ipc
  const focus = trackFocus(win, wc)
  let closed = false
  let position: Point | undefined
  let timer: NodeJS.Timeout | undefined
  let press:
    | { target: WebContents | null; start?: Point; origin: Point; dragging: boolean }
    | undefined

  function layout() {
    const area = win.getContentBounds()
    const width = Math.min(480, area.width)
    const height = Math.min(44, area.height)
    view.setBounds({
      width,
      height,
      x: Math.max(
        0,
        Math.min(area.width - width, position?.x ?? Math.round((area.width - width) / 2)),
      ),
      y: Math.max(0, Math.min(area.height - height, position?.y ?? area.height - height - 48)),
    })
  }

  function move() {
    if (!press?.start || win.isDestroyed()) return
    const cursor = screen.getCursorScreenPoint()
    const dx = cursor.x - press.start.x,
      dy = cursor.y - press.start.y
    if (!press.dragging && Math.hypot(dx, dy) < 10) return
    press.dragging = true
    position = { x: press.origin.x + dx, y: press.origin.y + dy }
    layout()
  }

  function cancel() {
    clearInterval(timer)
    timer = undefined
    press = undefined
  }
  function pointer(event: Electron.IpcMainInvokeEvent, action: unknown) {
    if (closed || event.sender !== wc || event.senderFrame !== wc.mainFrame || win.isDestroyed())
      return
    if (action === 'cancel') return cancel()
    if (!win.isFocused()) return cancel()
    if (action === 'release') {
      if (!press) return
      move()
      const { target } = press
      cancel()
      if (target && belongsTo(win, target) && wc.isFocused()) target.focus()
    } else if ((action === 'drag' || action === 'press') && !press) {
      press = { target: focus.previous(), origin: view.getBounds(), dragging: false }
      if (action === 'drag') {
        press.start = screen.getCursorScreenPoint()
        timer = setInterval(move, 16)
      }
    }
  }

  const deny = () => {
    partition.setPermissionCheckHandler(() => false)
    partition.setPermissionRequestHandler((_wc, _permission, done) => done(false))
  }
  // The application-wide session policy is also installed again on the next tick.
  const permissions = setImmediate(deny)
  const prevent = (event: Electron.Event) => event.preventDefault()
  function close() {
    if (closed) return
    closed = true
    cancel()
    clearImmediate(permissions)
    focus.dispose()
    win.off('resize', layout)
    win.off('blur', cancel)
    win.off('closed', close)
    wc.off('blur', cancel)
    wc.off('will-navigate', prevent)
    wc.off('will-frame-navigate', prevent)
    wc.off('render-process-gone', close)
    wc.off('destroyed', close)
    ipc.removeHandler(probeChannel)
    setOverlay(win, null)
    if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false })
  }
  try {
    deny()
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', prevent)
    wc.on('will-frame-navigate', prevent)
    wc.once('render-process-gone', close)
    wc.once('destroyed', close)
    wc.on('blur', cancel)
    win.once('closed', close)
    win.on('blur', cancel)
    win.on('resize', layout)
    ipc.handle(probeChannel, pointer)
    view.setBackgroundColor('#00000000')
    view.setBorderRadius(8)
    layout()
    setOverlay(win, view)
    void wc
      .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(probeHtml))
      .catch((error) => {
        if (closed) return
        console.error('[VoiceBarProbe] 加载失败', error)
        close()
      })
    return close
  } catch (error) {
    close()
    throw error
  }
}
