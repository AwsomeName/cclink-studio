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
  console.log('PASS never-presented background click without focus transfer')

  // A page that was once visible keeps nonzero dimensions after detaching.
  // Navigating it can suspend the new document's animation frames on macOS.
  manager.setRendererProjectionActive(never.tabId)
  await until(() => !wc.debugger.isAttached(), 'foreground zoom did not finish')
  manager.setRendererProjectionActive('A')
  const before = webContents.getFocusedWebContents()
  const attached = [...host.contentView.children]
  const initialThrottle = wc.getBackgroundThrottling()
  const firstOwner = new AbortController()
  const detachedGrant = { ...a.grant, ...native, signal: firstOwner.signal }
  const detached = await manager.acquirePlaywrightView(detachedGrant)
  await manager.navigate(never.tabId, ORIGIN + '/other')
  const generation = manager.getViewRuntimeIdentity(never.tabId).documentGeneration
  assert(generation > native.documentGeneration)
  await wc.executeJavaScript(
    `window.hits=0;document.querySelector('#edit').addEventListener('click',()=>window.hits++)`,
  )
  const exercise = async (grant, count) => {
    const activePage = await manager.acquirePlaywrightView(grant)
    const size = await activePage.evaluate(() => [innerWidth, innerHeight])
    assert(size.every((n) => n > 0))
    await activePage.locator('#edit').click({ timeout: 3500 })
    assert.equal(await activePage.evaluate(() => window.hits), count)
    assert.deepEqual(await activePage.evaluate(() => [innerWidth, innerHeight]), size)
    assert.equal(manager.getViewRuntimeIdentity(never.tabId).documentGeneration, generation)
    assert.equal(webContents.getFocusedWebContents(), before)
    assert.equal(manager.getActiveViewId(), 'A')
    assert(!manager.isViewVisible(never.tabId))
    assert.deepEqual(host.contentView.children, attached)
  }
  await exercise(detachedGrant, 1)
  firstOwner.abort()
  await until(() => detached.isClosed() && !wc.debugger.isAttached(), 'detached grant not released')
  assert.equal(wc.getBackgroundThrottling(), initialThrottle)
  await assert.rejects(manager.acquirePlaywrightView(detachedGrant), /授权/)
  const secondOwner = new AbortController()
  await exercise({ ...detachedGrant, signal: secondOwner.signal }, 2)
  secondOwner.abort()
  assert(!wc.debugger.isAttached())
  assert.equal(wc.getBackgroundThrottling(), initialThrottle)
  manager.destroyView(never.tabId)
  console.log('PASS detached navigation, stable single clicks and reacquisition')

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
  if (MODE === 'lifecycle') {
    const stamp = await pageA.evaluate('window.stamp')
    const paused = Date.now()
    assert.equal(await pageA.evaluate('fetch("/pause-child").then(r=>r.text())'), 'resumed')
    assert(Date.now() - paused >= 400)
    assert.equal(await pageA.evaluate('window.stamp'), stamp)
    assert.equal(await pageA.inputValue('#draft'), 'draft')
    assert.equal(await pageB.inputValue('#draft'), 'draft')
    assert.equal(await manager.acquirePlaywrightView(a.grant), pageA)
    checkNoPort()
    console.log('PASS isolated process pause/resume with two active pages')
  }
  const recovery = new fixture.BrowserRecoveryHostRegistry(manager)
  const aux = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  try {
    await aux.loadURL('about:blank')
    manager.registerHost('lost', aux, PROFILE)
    manager.transferViewToHost('A', 'main', 'lost')
    const doc = await pageA.evaluate('window.stamp')
    aux.destroy()
    assert(aux.isDestroyed())
    const recoveryId = recovery.recover('A', 'lost', PROFILE)
    assert.deepEqual(manager.unregisterHost('lost'), [])
    assert.equal(manager.getViewOwnerWindowId('A'), recoveryId)
    assert.equal(await pageB.inputValue('#draft'), 'draft')
    recovery.restore('A', 'main')
    assert(!recovery.has('A'))
    assert.equal(manager.getViewOwnerWindowId('A'), 'main')
    assert.equal(await manager.acquirePlaywrightView(a.grant), pageA)
    assert.equal(await pageA.evaluate('window.stamp'), doc)
    assert.equal(await pageA.inputValue('#draft'), 'draft')
    assert.equal(bridge.getConnectionDiagnostics().pageCount, 2)
    checkNoPort()
    console.log('PASS lost auxiliary window, recovered original document, independent second page')
  } finally {
    recovery.destroy()
    if (!aux.isDestroyed()) aux.destroy()
  }
  // Project C displays exactly the same URL as the background page A, signed in as B.
  const otherProject = PROFILE + '/other-workspace'
  const otherTab = { tabId: 'C', profileId: tabs[1].profileId }
  manager.reconcileViews({ workspaceKey: otherProject, views: [otherTab], activeTabId: null })
  await manager.createView('C', ORIGIN + '/work', {
    workspaceKey: otherProject,
    profileId: otherTab.profileId,
  })
  await manager.navigate('C', ORIGIN + '/work')
  manager.setRendererProjectionActive('C')
  const c = webContents.fromId(manager.getViewRuntimeIdentity('C').webContentsId)
  await until(() => !c.debugger.isAttached(), 'project C zoom still active')
  assert.equal(c.getURL(), pageA.url())
  assert.equal(await c.executeJavaScript('fetch("/echo").then(r=>r.text())'), 'B')
  await c.executeJavaScript('draft.value="foreground"')
  const active = webContents.getFocusedWebContents()
  await assert.rejects(manager.acquirePlaywrightView({ ...a.grant, workspaceKey: otherProject }))
  assert.equal(await manager.acquirePlaywrightView(a.grant), pageA)
  assert.equal(await pageA.evaluate('fetch("/echo").then(r=>r.text())'), 'A')
  await pageA.fill('#edit', 'background')
  assert.equal(await pageA.inputValue('#edit'), 'background')
  assert.equal(await c.executeJavaScript('draft.value+":"+edit.value'), 'foreground:')
  assert.equal(await pageB.inputValue('#edit'), '')
  assert.equal(manager.getActiveViewId(), 'C')
  assert.equal(webContents.getFocusedWebContents(), active)
  assert(!c.debugger.isAttached())
  manager.destroyView('C')
  manager.reconcileViews({ workspaceKey, views: tabs, activeTabId: 'A' })
  console.log('PASS cross-project same URL, wrong workspace rejected, foreground unchanged')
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
  const closingAux = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  try {
    await closingAux.loadURL('about:blank')
    const sibling = await open(rebuilt, 1, false)
    rebuilt.registerHost('closing', closingAux, PROFILE)
    rebuilt.transferViewToHost('B', 'main', 'closing')
    const bound = await rebuilt.acquirePlaywrightView(sibling.grant)
    const stopping = runtime.playwrightBridge
    const waiter = assert.rejects(stopping.waitForDownload(bound, 8000), /下载 Tab 已关闭/)
    const rejected = assert.rejects(rebuilt.acquirePlaywrightView(fresh.grant))
    await stopBrowserAutomation(runtime)
    await Promise.all([rejected, waiter])
    assert(!fresh.wc.debugger.isAttached())
    assert(!sibling.wc.debugger.isAttached())
    assert(bound.isClosed())
    assert.equal(stopping.getConnectionDiagnostics().pageCount, 0)
    assert.equal(stopping.getConnectionDiagnostics().reconnectInFlight, false)
    assert.equal(sibling.wc.getURL(), ORIGIN + '/login')
    console.log('PASS shutdown cancels main acquisition and auxiliary download wait')
  } finally {
    rebuilt.unregisterHost('closing')
    closingAux.destroy()
  }
  await stopBrowserAutomation(runtime)
  rebuilt.destroy()
  assert.equal(sessions[0].listenerCount('will-download'), 0)
  assert.equal(sessions[1].listenerCount('will-download'), 0)
  assert.equal(foreign, 0)
  checkNoPort()
  console.log('RESULT', JSON.stringify(metrics))
  replacement.destroy()
}
