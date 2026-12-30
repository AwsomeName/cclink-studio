import {
  app,
  session,
  webContents,
  WebContentsView,
  type BrowserWindow,
  type WebContents,
} from 'electron'
import { setOverlay } from '../workbench/native-overlay'
import type { VoiceBarSize } from '../../shared/voice-bar'
import { buildMainRendererCsp } from '../runtime/main-window'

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

// Chromium may already have focused the bar by the time pointerdown reaches preload.
function trackFocus(win: BrowserWindow, bar: WebContents) {
  let last = webContents.getFocusedWebContents()
  const subscriptions = new Set<() => void>()
  const watch = (target: WebContents) => {
    if (target === bar || target.isDestroyed()) return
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

export type VoiceBarView = ReturnType<typeof createVoiceBarView>
export function createVoiceBarView(
  win: BrowserWindow,
  preload: string,
  entry: string,
  crash: () => void,
  blur: () => void,
) {
  const partition = session.fromPartition('studio-voice-bar', { cache: false })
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
  const focus = trackFocus(win, wc)
  let closed = false
  const deny = () => {
    partition.setPermissionCheckHandler(() => false)
    partition.setPermissionRequestHandler((_wc, _permission, done) => done(false))
  }
  // The application-wide session policy is also installed again on the next tick.
  const permissions = setImmediate(deny)
  const prevent = (event: Electron.Event) => event.preventDefault()
  function returnFocus() {
    const target = focus.previous()
    if (
      !closed &&
      !win.isDestroyed() &&
      win.isFocused() &&
      !wc.isDestroyed() &&
      wc.isFocused() &&
      target &&
      belongsTo(win, target)
    )
      target.focus()
  }
  function close() {
    if (closed) return
    closed = true
    clearImmediate(permissions)
    focus.dispose()
    wc.off('blur', blur)
    wc.off('will-navigate', prevent)
    wc.off('will-frame-navigate', prevent)
    wc.off('render-process-gone', crash)
    wc.off('destroyed', crash)
    partition.webRequest.onHeadersReceived(null)
    setOverlay(win, null)
    if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false })
  }
  let ready = false
  let visible = false
  let scale = 1
  try {
    deny()
    const csp = buildMainRendererCsp(entry, !entry.startsWith('file:'))
    partition.webRequest.onHeadersReceived((details, done) => {
      if (details.resourceType !== 'mainFrame') return done({})
      done({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } })
    })
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', prevent)
    wc.on('will-frame-navigate', prevent)
    wc.once('render-process-gone', crash)
    wc.once('destroyed', crash)
    wc.on('blur', blur)
    view.setBackgroundColor('#00000000')
    view.setVisible(false)
    setOverlay(win, view)
    void wc
      .loadURL(entry)
      .then(() => {
        if (closed) return
        ready = true
        wc.setZoomFactor(scale)
        view.setVisible(visible)
      })
      .catch(() => {
        if (!closed) crash()
      })
    return {
      view,
      close,
      returnFocus,
      apply(bounds: Electron.Rectangle, zoom: number, size: VoiceBarSize, show: boolean) {
        scale = zoom
        visible = show
        if (ready && Math.abs(wc.getZoomFactor() - zoom) > 0.0001) wc.setZoomFactor(zoom)
        view.setBorderRadius(Math.round((size === 'compact' ? 8 : 12) * zoom))
        view.setBounds(bounds)
        view.setVisible(ready && visible)
      },
    }
  } catch (error) {
    close()
    throw error
  }
}
