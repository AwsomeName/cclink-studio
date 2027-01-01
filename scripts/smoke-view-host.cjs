/* eslint-disable @typescript-eslint/no-require-imports -- Entry of the disposable Electron test app. */
// This file lives outside the application bundle. Only the parent that created
// this child has its IPC channel. No HTTP discovery, global targets or debugger listener.
const { app, webContents, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { existsSync } = require('node:fs')
const { join } = require('node:path')
const profile = process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH
assert(process.send && profile && !app.isPackaged)
const root = process.env.CCLINK_SMOKE_HOME
assert(root)
const send = (message) => {
  if (process.connected) process.send(message)
}
for (const key of ['home', 'appData', 'downloads', 'desktop', 'documents', 'crashDumps'])
  app.setPath(key, root)
app.setAppLogsPath(root)
const offline = !existsSync(join(__dirname, 'manual-integration'))
if (offline) require('./offline.cjs')
const views = new Map()
function bind(key, contents, register) {
  const client = contents.debugger
  if (client.isAttached()) throw new Error('Fixture target already controlled')
  client.attach('1.3')
  // Allow Studio's own short zoom/capture operations to borrow only this fixture debugger.
  const unregister = register(
    client,
    () => views.has(key) && !contents.isDestroyed() && client.isAttached(),
  )
  const frames = new Set()
  const message = (_event, method, params, sessionId) => {
    if (sessionId && !frames.has(sessionId)) return
    if (method === 'Target.attachedToTarget') {
      if (params.targetInfo.type !== 'iframe') return
      frames.add(params.sessionId)
    } else if (method === 'Target.detachedFromTarget') frames.delete(params.sessionId)
    else if (method.startsWith('Target.')) return
    send({ key, packet: { method, params, sessionId: sessionId || 'view' } })
  }
  const close = () => {
    if (!views.delete(key)) return
    unregister()
    client.off('message', message)
    client.off('detach', close)
    contents.off('destroyed', close)
    if (!contents.isDestroyed() && client.isAttached()) client.detach()
    send({ key, closed: true })
  }
  client.on('message', message)
  client.once('detach', close)
  contents.once('destroyed', close)
  let announced = false
  async function dispatch({ method, params = {}, sessionId }) {
    if (!sessionId) {
      if (method === 'Browser.getVersion') return client.sendCommand(method)
      if (method === 'Target.getTargetInfo' || (method === 'Target.setAutoAttach' && !announced)) {
        const info = await client.sendCommand('Target.getTargetInfo')
        if (method === 'Target.getTargetInfo') return info
        announced = true
        send({
          key,
          packet: {
            method: 'Target.attachedToTarget',
            params: { ...info, sessionId: 'view', waitingForDebugger: false },
          },
        })
        return {}
      }
      throw new Error('No browser-wide command: ' + method)
    }
    assert(sessionId === 'view' || frames.has(sessionId))
    if (method === 'Target.setAutoAttach')
      params = {
        autoAttach: true,
        flatten: true,
        waitForDebuggerOnStart: false,
        filter: [{ type: 'iframe' }, { exclude: true }],
      }
    else if (method.startsWith('Target.')) throw new Error('No target discovery')
    return client.sendCommand(method, params, sessionId === 'view' ? undefined : sessionId)
  }
  views.set(key, { close, dispatch, contents })
}
function checkMode() {
  for (const name of ['remote-debugging-port', 'remote-debugging-pipe'])
    assert(!app.commandLine.hasSwitch(name))
  assert(!existsSync(join(profile, 'DevToolsActivePort')))
  assert.equal(app.getPath('userData'), profile)
}
process.on('disconnect', () => app.exit())
globalThis.startSmokeHost = (runtime, register) => {
  checkMode()
  assert(runtime.playwrightBridge?.availableOnDemand)
  // macOS may stop animation frames when another app covers the test window.
  // Playwright needs consecutive frames to verify that real click targets are stable.
  if (offline && process.platform === 'darwin')
    runtime.mainWindow.webContents.setBackgroundThrottling(false)
  const auxiliaries = () =>
    BrowserWindow.getAllWindows().filter(
      (w) =>
        w.webContents.getURL() === new URL('/#auxiliary', process.env.ELECTRON_RENDERER_URL).href,
    )
  let session
  function releaseSession() {
    if (session) runtime.toolHost.releaseToolSession(session)
    session = undefined
  }
  const scenario = existsSync(join(__dirname, 'scenario.cjs'))
    ? require('./scenario.cjs')(runtime)
    : null
  async function fixture(action, tabId) {
    if (action.startsWith('scenario:') && scenario) return scenario(action.slice(9), tabId)
    if (action === 'focusMain' || action === 'focusAuxiliary') {
      const win = action === 'focusMain' ? runtime.mainWindow : auxiliaries()[0]
      const shortcut = action === 'focusMain' && tabId === 'browser-shortcut'
      if (action === 'focusMain' && (tabId === 'recording' || shortcut) && !win.isFocused()) {
        // Match recording-smoke.mjs. Only the focused, visible main window can start.
        if (win.isMinimized()) win.restore()
        win.show()
        app.focus({ steal: true })
      }
      win.focus()
      // The native shortcut needs the key window, even when the renderer already has DOM focus.
      const attempts = shortcut ? 625 : 50
      for (let i = 0; !win.isFocused() && i < attempts; i++)
        await new Promise((resolve) => setTimeout(resolve, 40))
      assert(win.isFocused(), 'Fixture window did not gain keyboard focus')
      return
    }
    if (action === 'closeAuxiliary') {
      const windows = auxiliaries()
      assert.equal(windows.length, 1)
      windows[0].close()
      return
    }
    if (action === 'auxiliaryCount') return auxiliaries().length
    if (action === 'releaseSession') return releaseSession()
    const manager = runtime.browserManager
    const identity = manager.getViewRuntimeIdentity(tabId)
    assert(identity)
    const view = [...views.values()].find((v) => v.contents.id === identity.webContentsId)
    assert(view && new URL(view.contents.getURL()).hostname === '127.0.0.1')
    if (action === 'copyImage' || action === 'copyImageAlt') {
      const wc = view.contents
      BrowserWindow.fromWebContents(wc)?.focus()
      wc.focus()
      const key = {
        keyCode: 'C',
        modifiers: action === 'copyImageAlt' ? ['meta', 'alt'] : ['meta'],
      }
      wc.sendInputEvent({ ...key, type: 'keyDown' })
      wc.sendInputEvent({ ...key, type: 'keyUp' })
      return
    }
    if (action === 'releasePage') return view.close()
    if (action === 'visualZoom') {
      // Only this disposable view may reproduce the historical 30% pinch state.
      await view.contents.setVisualZoomLevelLimits(0.1, 3)
      return view.contents.debugger.sendCommand('Emulation.setPageScaleFactor', {
        pageScaleFactor: 0.3,
      })
    }
    if (action === 'restoreZoomLimits') return view.contents.setVisualZoomLevelLimits(1, 3)
    if (action === 'hasTestCookie') {
      const cookies = await view.contents.session.cookies.get({
        url: view.contents.getURL(),
        name: 'detachableSmokeSession',
      })
      return cookies.some((c) => c.httpOnly && c.value === 'authenticated')
    }
    assert.equal(action, 'startDetachedTask')
    assert(!session)
    const { randomUUID } = require('node:crypto')
    const context = {
      conversationId: randomUUID(),
      agentRunId: randomUUID(),
      workspaceKey: manager.getHostWorkspaceKey(),
    }
    const task = runtime.browserTaskRuntime.startTask({
      tabId,
      goal: 'detachable owner routing smoke',
      correlation: {
        ...context,
        agentSessionRef: null,
        profileId: manager.getViewProfileId(tabId),
        browserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
        webContentsId: identity.webContentsId,
      },
    })
    session = runtime.toolHost.createToolSession(context)
    return {
      taskId: task.id,
      endpoint: 'http://127.0.0.1:' + runtime.toolHost.getPort() + '/mcp?session=' + session,
    }
  }
  process.on(
    'message',
    async ({ key, attach, packet, close, quit, interrupt, fixture: action, tabId }) => {
      try {
        if (action) {
          const value = await fixture(action, tabId)
          send({ key, attached: true, value })
          return
        }
        if (quit) {
          releaseSession()
          checkMode()
          for (const view of views.values()) view.close()
          // A journal recovery test must stop after the disk move, without
          // persisting a new renderer snapshot over the deliberately stale one.
          if (interrupt) process.send({ stopped: true }, () => app.exit(0))
          else {
            send({ stopped: true })
            app.quit()
          }
          return
        }
        if (attach) {
          const deadline = Date.now() + 15000
          const findContents = () =>
            attach.auxiliary
              ? auxiliaries()[0]?.webContents
              : attach.tabId
                ? webContents.fromId(
                    runtime.browserManager.getViewRuntimeIdentity(attach.tabId)?.webContentsId ??
                      -1,
                  )
                : runtime.mainWindow.webContents
          let wc = findContents()
          while (
            (attach.tabId || attach.auxiliary) &&
            (!wc ||
              wc.isDestroyed() ||
              wc.debugger.isAttached() ||
              wc.isLoadingMainFrame() ||
              (attach.tabId && ![attach.url].flat().includes(wc.getURL()))) &&
            Date.now() < deadline
          ) {
            await new Promise((resolve) => setTimeout(resolve, 40))
            wc = findContents()
          }
          assert(wc && !wc.isDestroyed())
          if (attach.tabId) {
            assert.equal(
              runtime.browserManager.getViewRuntimeIdentity(attach.tabId)?.webContentsId ?? -1,
              wc.id,
            )
            assert(
              [attach.url].flat().includes(wc.getURL()),
              'Unexpected native URL: ' + wc.getURL(),
            )
            const url = new URL(wc.getURL())
            assert(url.hostname === '127.0.0.1' || url.protocol === 'file:')
          }
          bind(key, wc, register)
          send({ key, attached: true })
        } else if (close) views.get(key)?.close()
        else {
          const result = await views.get(key).dispatch(packet)
          send({ key, packet: { id: packet.id, sessionId: packet.sessionId, result } })
        }
      } catch (error) {
        if (packet)
          send({
            key,
            packet: {
              id: packet.id,
              sessionId: packet.sessionId,
              error: { code: -32000, message: error.message },
            },
          })
        else send({ key, error: error.message })
      }
    },
  )
  send({ ready: true })
}
require('./out/main/index.js')
