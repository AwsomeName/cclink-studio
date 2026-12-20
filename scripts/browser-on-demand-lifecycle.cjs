// Loaded only by the isolated Electron smoke process. No app profile or external navigation.
/* eslint-disable @typescript-eslint/no-require-imports -- The CommonJS Electron entry loads the fixture synchronously before app.ready. */
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { session, BrowserWindow, webContents } = require('electron')

async function until(check, description) {
  // Activation queues its native visual-scale reset in a microtask. Observe it before testing idle.
  await new Promise((resolve) => setImmediate(resolve))
  const end = Date.now() + 8000
  while (!check()) {
    assert(Date.now() < end, description)
    await delay(20)
  }
}

module.exports = async function lifecycleTest(fixture, host, checkNoPort, metrics) {
  const { MODE, PROFILE, ORIGIN } = process.env
  const {
    BrowserManager,
    BrowserDownloadStore,
    RuntimeCapabilityRegistry,
    startBrowserAutomation,
    stopBrowserAutomation,
    browserProfilePartition,
  } = fixture
  const workspaceKey = PROFILE
  const pages = MODE.startsWith('lifecycle-pages')
  const restart = MODE === 'lifecycle-pages-restart'
  let resources, binding
  if (pages) {
    resources = new fixture.WebResourceService()
    await resources.load()
    const resolve = () =>
      resources.resolveSiteLogin('11111111-1111-4111-8111-111111111111', { origin: ORIGIN })
    const [first, second] = await Promise.all([resolve(), resolve()])
    assert.deepEqual(first, second)
    assert(first.success, first.error?.message)
    binding = first.data
    assert.equal(binding.kind, restart ? 'account' : 'draft')
  }
  let foreign = 0
  const tabs = ['A', 'B'].map((tabId) => ({ tabId, profileId: 'test-' + tabId }))
  if (pages) tabs[0].profileId = binding.browserProfileId
  const sessions = tabs.map(({ profileId }) => {
    const s = session.fromPartition(browserProfilePartition(profileId))
    assert(s.storagePath.startsWith(PROFILE + '/'))
    if (pages)
      s.setCertificateVerifyProc((request, done) => {
        const cert = new (require('node:crypto').X509Certificate)(request.certificate.data)
        done(
          request.hostname === 'localhost' && cert.fingerprint256 === process.env.TLS_FINGERPRINT
            ? 0
            : -2,
        )
      })
    s.webRequest.onBeforeRequest((d, cb) => {
      const local =
        d.url.startsWith(ORIGIN + '/') ||
        (pages && d.url.startsWith(process.env.TLS_ORIGIN + '/')) ||
        (['lifecycle', 'lifecycle-restart'].includes(MODE) &&
          (d.url.startsWith('devtools://devtools/bundled/') ||
            (d.resourceType === 'stylesheet' && d.url.startsWith('devtools://theme/'))))
      if (!local) foreign++
      cb({ cancel: !local })
    })
    return s
  })
  const runtime = { capabilities: new RuntimeCapabilityRegistry() }
  function windowSetup(win) {
    const manager = new BrowserManager(win, { zoomMode: 'manual' })
    runtime.browserManager = manager
    runtime.browserDownloadStore = new BrowserDownloadStore(win)
    runtime.browserTaskRuntime = new fixture.BrowserTaskRuntime(win)
    manager.attachTaskRuntime(runtime.browserTaskRuntime)
    manager.attachDownloads(runtime.browserDownloadStore, runtime.browserTaskRuntime)
    manager.onViewDestroyed((tabId) => runtime.browserTaskRuntime.cancelTasksForTab(tabId))
    manager.reconcileViews({ workspaceKey, views: tabs, activeTabId: null })
    manager.updateBounds({ x: 0, y: 0, width: 760, height: 400 })
    return manager
  }
  const manager = windowSetup(host)
  async function open(owner, index, signIn = true) {
    const { tabId, profileId } = tabs[index]
    await owner.createView(tabId, ORIGIN + '/login', { workspaceKey, profileId })
    const identity = owner.getViewRuntimeIdentity(tabId)
    const wc = webContents.fromId(identity.webContentsId)
    assert.equal(wc.session, sessions[index])
    await owner.navigate(tabId, ORIGIN + '/login')
    owner.setRendererProjectionActive(tabId)
    if (signIn) {
      if (index === 0) {
        const old = await wc.executeJavaScript('localStorage.getItem("offline")')
        assert.equal(old, MODE === 'lifecycle-restart' || restart ? 'retained' : null)
        await wc.executeJavaScript('localStorage.setItem("offline","retained")')
        wc.session.flushStorageData()
      }
      await wc.executeJavaScript(
        'fetch("/login",{method:"POST",body:' + JSON.stringify(tabId) + '}).then(r=>r.text())',
      )
      await owner.navigate(tabId, ORIGIN + '/work')
      assert(
        await wc.executeJavaScript('document.querySelector("#draft").value="draft";window.stamp'),
      )
    }
    await until(() => !wc.debugger.isAttached(), 'native zoom did not release the debugger')
    const controller = new AbortController()
    const grant = {
      ...identity,
      profileId,
      workspaceKey,
      accountId: null,
      signal: controller.signal,
      isCurrent: () => true,
    }
    return { wc, grant, controller }
  }

  // One view exists before startup. Another finishes loading after the bridge is installed.
  const a = await open(manager, 0)
  const start = Date.now()
  await startBrowserAutomation(runtime)
  metrics.automationMs = Date.now() - start
  const bridge = runtime.playwrightBridge
  assert.equal(runtime.capabilities.get('browser').state, 'ready')
  assert(bridge.availableOnDemand)
  await assert.rejects(bridge.connect(1), /不允许端口/)
  const idle = () => {
    assert.equal(bridge.getConnectionDiagnostics().pageCount, 0)
    assert.equal(bridge.getConnectionDiagnostics().reconnectInFlight, false)
    assert.equal(bridge.getActiveTabId(), null)
    checkNoPort()
  }
  idle()
  const b = await open(manager, 1)
  manager.setRendererProjectionActive('A')
  await until(() => !a.wc.debugger.isAttached() && !b.wc.debugger.isAttached(), 'idle debugger')
  assert.equal(sessions[0].listenerCount('will-download'), 1)
  await assert.rejects(manager.ensurePlaywrightPage('A'), /授权/)
  await assert.rejects(bridge.ensureConnected('legacy-retry', true), /授权/)
  await assert.rejects(
    manager.acquirePlaywrightView({ ...a.grant, profileId: b.grant.profileId }),
    /授权/,
  )
  idle()

  if (MODE === 'lifecycle-tasks' || pages || MODE === 'lifecycle-publishing') {
    if (MODE === 'lifecycle-publishing')
      await require('./publishing-test.cjs')({ fixture, runtime, a, b, tabs, until })
    else if (pages)
      await require('./pages-test.cjs')({
        fixture,
        runtime,
        host,
        a,
        b,
        tabs,
        until,
        binding,
        resources,
        restart,
      })
    else await require('./tasks-test.cjs')({ fixture, runtime, host, a, b, tabs, until })
    await stopBrowserAutomation(runtime)
    manager.destroy()
    assert.equal(foreign, 0)
    checkNoPort()
    host.destroy()
    return
  }

  // Never-presented tab: no force-click, no activation, no second document.
  const never = { tabId: 'never', profileId: tabs[0].profileId }
  const children = [...host.contentView.children]
  const focus = webContents.getFocusedWebContents()
  manager.reconcileViews({ workspaceKey, views: [...tabs, never], activeTabId: 'A' })
  await manager.createView(never.tabId, ORIGIN + '/other', {
    workspaceKey,
    profileId: never.profileId,
  })
  await manager.navigate(never.tabId, ORIGIN + '/other')
  const native = manager.getViewRuntimeIdentity(never.tabId)
  const wc = webContents.fromId(native.webContentsId)
  const controller = new AbortController()
  const page = await manager.acquirePlaywrightView({
    ...a.grant,
    ...native,
    signal: controller.signal,
  })
  await page.locator('input').click({ timeout: 3500 })
  assert(await wc.executeJavaScript('document.activeElement===document.querySelector("input")'))
  assert.equal(webContents.getFocusedWebContents(), focus)
  assert.equal(manager.getActiveViewId(), 'A')
  assert(!manager.isViewVisible(never.tabId))
  assert.deepEqual(host.contentView.children, children)
  assert.equal(
    manager.getViewRuntimeIdentity(never.tabId).documentGeneration,
    native.documentGeneration,
  )
  controller.abort()
  manager.destroyView(never.tabId)
  console.log('PASS never-presented background click without focus transfer')

  // DevTools has its own inspector session. Neither opening it nor revoking
  // Studio's task grant may close the user's inspector or reload its page.
  const inspectorGrant = new AbortController()
  const inspected = await manager.acquirePlaywrightView({
    ...a.grant,
    signal: inspectorGrant.signal,
  })
  const stamp = await inspected.evaluate('window.stamp')
  a.wc.openDevTools({ mode: 'detach', activate: false })
  try {
    await until(() => a.wc.isDevToolsOpened(), 'native DevTools did not open')
    assert.equal(await inspected.evaluate('window.stamp'), stamp)
    inspectorGrant.abort()
    await until(() => inspected.isClosed(), 'inspected target was not released')
    assert(a.wc.isDevToolsOpened())
    assert(!a.wc.debugger.isAttached())
    assert.equal(await a.wc.executeJavaScript('window.stamp'), stamp)
    checkNoPort()
  } finally {
    a.wc.closeDevTools()
    await until(() => !a.wc.isDevToolsOpened(), 'native DevTools was not closed')
  }
  console.log('PASS native DevTools survives task release on same document')

  // A foreign owner must survive a rejected acquisition. Another page remains usable.
  a.wc.debugger.attach('1.3')
  await assert.rejects(manager.acquirePlaywrightView(a.grant), /占用/)
  assert(a.wc.debugger.isAttached())
  const status = async (id) =>
    (await bridge.getPageBindingDiagnostics(id)).automationConnection.view
  assert.equal((await status('A')).failure, 'conflict')
  const initialB = await manager.acquirePlaywrightView(b.grant)
  b.controller.abort()
  assert(!b.wc.debugger.isAttached())
  assert.equal((await status('B')).releaseReason, 'revoked')
  assert.equal((await status('B')).debuggerListeners, 0)
  await assert.rejects(manager.acquirePlaywrightView(b.grant), /授权/)
  const pageB = await manager.acquirePlaywrightView({
    ...b.grant,
    signal: new AbortController().signal,
  })
  await until(() => initialB.isClosed(), 'aborted Page not released')
  assert.equal(bridge.getConnectionDiagnostics().pageCount, 1)
  assert.equal(await pageB.inputValue('#draft'), 'draft')
  assert(a.wc.debugger.isAttached())
  a.wc.debugger.detach()
  const [pageA, duplicate] = await Promise.all([
    manager.acquirePlaywrightView(a.grant),
    manager.acquirePlaywrightView(a.grant),
  ])
  assert.equal(duplicate, pageA)
  assert.equal(bridge.getConnectionDiagnostics().pageCount, 2)
  await assert.rejects(
    manager.acquirePlaywrightView({
      ...a.grant,
      signal: new AbortController().signal,
    }),
    /占用/,
  )
  manager.setRendererProjectionActive('B')
  assert.equal(bridge.getActiveTabId(), null)
  assert.equal(await pageA.inputValue('#draft'), 'draft')
  checkNoPort()
  assert.equal(bridge.getPageById('A'), null)
  assert.equal(bridge.getActivePage(), null)
  manager.destroyView('A')
  await until(() => pageA.isClosed(), 'closing A left its Page open')
  assert.equal(await pageB.inputValue('#draft'), 'draft')
  assert.equal(sessions[0].listenerCount('will-download'), 0)

  await stopBrowserAutomation(runtime)
  assert(!bridge.availableOnDemand)
  assert(!b.wc.debugger.isAttached())
  assert(pageB.isClosed())
  assert.equal(await b.wc.executeJavaScript('document.querySelector("#draft").value'), 'draft')
  idle()
  manager.destroy()
  assert.equal(sessions[1].listenerCount('will-download'), 0)
  const replacement = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  await replacement.loadURL('about:blank')
  host.destroy()
  const rebuilt = windowSetup(replacement)
  await startBrowserAutomation(runtime)
  assert.notEqual(runtime.playwrightBridge, bridge)
  const fresh = await open(rebuilt, 0, false)
  await assert.rejects(rebuilt.acquirePlaywrightView(a.grant), /授权/)
  assert.equal(runtime.playwrightBridge.getConnectionDiagnostics().pageCount, 0)
  const opening = rebuilt.acquirePlaywrightView(fresh.grant)
  const rejected = assert.rejects(opening)
  await stopBrowserAutomation(runtime)
  await rejected
  assert(!fresh.wc.debugger.isAttached())
  await stopBrowserAutomation(runtime)
  rebuilt.destroy()
  assert.equal(sessions[0].listenerCount('will-download'), 0)
  assert.equal(foreign, 0)
  checkNoPort()
  console.log('RESULT', JSON.stringify(metrics))
  replacement.destroy()
}
