// Local test pages only. Uses the internal executor to verify actions denied to ordinary MCP tasks.
/* eslint-disable @typescript-eslint/no-require-imports -- Synchronous CommonJS fixture. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { ORIGIN, PROFILE, TLS_ORIGIN } = process.env
const project = '11111111-1111-4111-8111-111111111111'

async function pointerChecks(host, page, act, until) {
  await page.evaluate(() => {
    document.body.style.height = '3000px'
    window.hits = []
    for (const [i, y] of [110, 1500, 2920].entries()) {
      for (const kind of ['plain', 'closed']) {
        const el = document.createElement('div')
        el.style.cssText =
          'position:absolute;top:' + y + 'px;left:' + (kind === 'plain' ? 80 : 220) + 'px'
        const button = document.createElement('button')
        button.style.cssText = 'width:96px;height:40px'
        button.textContent = kind
        button.onclick = () => window.hits.push([i, kind, scrollY])
        const owner = kind === 'plain' ? el : el.attachShadow({ mode: 'closed' })
        owner.append(button)
        document.body.append(el)
      }
    }
  })
  host.minimize()
  await until(() => host.isMinimized(), 'window did not minimize')
  try {
    const hits = []
    for (const [i, top] of [110, 1500, 2920].entries()) {
      const scroll = await page.evaluate((y) => {
        window.scrollTo(0, y - innerHeight / 2)
        return scrollY
      }, top)
      if (i) assert(scroll > 0)
      for (const [kind, x] of [
        ['plain', 120],
        ['closed', 260],
      ]) {
        await act('mouseClick', { x, y: top - scroll + 20 })
        hits.push([i, kind, scroll])
        assert.deepEqual(await page.evaluate('window.hits'), hits)
        assert(host.isMinimized())
      }
    }
  } finally {
    host.restore()
    await until(() => !host.isMinimized(), 'restore failed')
  }
  console.log('PASS minimized native and closed shadow targets at top, middle, bottom')
}

async function popupChecks(manager, source, until) {
  const open = async (wc, blank) => {
    const ids = () => manager.listViewsForWorkspace(PROFILE).map((v) => v.tabId)
    const before = new Set(ids())
    await wc.executeJavaScript(
      blank
        ? '(()=>{const w=window.open("about:blank");w.document.write("<title>Written</title>");w.document.close()})()'
        : 'void window.open("/other","_blank")',
    )
    const latest = () => ids().find((id) => !before.has(id))
    await until(latest, 'child was not created')
    const id = latest()
    const child = require('electron').webContents.fromId(
      manager.getViewRuntimeIdentity(id).webContentsId,
    )
    await until(
      () => child.getTitle() === (blank ? 'Written' : 'Other page'),
      'popup content not preserved',
    )
    assert.equal(child.session, source.session)
    assert(!child.debugger.isAttached())
    manager.acceptPopup(id)
    return { id, child }
  }
  const blank = await open(source, true)
  const nested = await open(blank.child, false)
  assert(await nested.child.executeJavaScript('!!window.opener'))
  await manager.closeAgentView(blank.id)
  assert(!nested.child.isDestroyed())
  assert.equal(await nested.child.executeJavaScript('document.title'), 'Other page')
  const sibling = await open(source, false)
  await sibling.child.executeJavaScript('setTimeout(()=>window.close(),0);true')
  await until(() => !manager.getViewRuntimeIdentity(sibling.id), 'self-closed popup was retained')
  assert(!source.isDestroyed() && !nested.child.isDestroyed())
  await manager.closeAgentView(nested.id)
  console.log('PASS blank document, nested popup, opener-first and sibling self-close')
}

async function fitChecks(manager, wc, host) {
  const bounds = (width) => manager.updateBounds({ x: 0, y: 0, width, height: 400 })
  const fit = async (width, previous = -1) => {
    const end = Date.now() + 6000
    let info
    do {
      await delay(60)
      info = (await manager.getRuntimeDiagnostics('A')).fitWidth
      if (
        info?.documentGeneration > previous &&
        info.paneWidth === width &&
        info.samples.length === 3 &&
        info.rejectionReason === 'auto-fit-too-small' &&
        info.actualVisualScale === 1 &&
        info.appliedFactor === 1 &&
        info.actualZoomFactor === 1
      )
        return info
    } while (Date.now() < end)
    console.log(
      'Final live viewport',
      await wc.executeJavaScript(
        '[innerWidth,visualViewport.width,visualViewport.scale,document.visibilityState,document.body.clientWidth]',
      ),
      wc.getBackgroundThrottling(),
    )
    assert.fail('Expected three samples and 100% fallback ' + JSON.stringify(info))
  }
  bounds(633)
  manager.setFitWidth('A')
  await manager.navigate('A', ORIGIN + '/overflow')
  const first = await fit(633)
  assert(Math.abs(first.rawFactor - 0.3) < 0.01)
  await wc.executeJavaScript('location.hash="fit"')
  await fit(633, first.documentGeneration)
  host.hide()
  bounds(840)
  const wide = await fit(840)
  assert.equal(wc.getBackgroundThrottling(), true)
  console.log(
    'PASS occluded resize',
    wide.trigger,
    wide.samples.map((s) => s.viewportWidth),
  )
  host.showInactive()
  assert.equal(await wc.executeJavaScript('innerWidth'), 840)
  manager.setZoom('A', 0.3)
  for (let i = 0; i < 100 && Math.abs(wc.getZoomFactor() - 0.3) > 0.01; i++) await delay(20)
  assert(Math.abs(wc.getZoomFactor() - 0.3) < 0.01)
  manager.setFitWidth('A')
  await fit(840)
  assert.equal(await wc.executeJavaScript('visualViewport.scale'), 1)
  assert.equal(wc.getZoomFactor(), 1)
  console.log('PASS zoom, in-page navigation, wider bounds and recovery from manual 30%')
}

module.exports = async ({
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
}) => {
  const { browserManager: manager, playwrightBridge: bridge, browserTaskRuntime: tasks } = runtime
  if (restart) {
    assert.equal(resources.resolveAccountIdByProfile(tabs[0].profileId), binding.accountId)
    await fitChecks(manager, a.wc, host)
    return
  }
  const mirror = { tabId: 'mirror', profileId: tabs[0].profileId }
  manager.reconcileViews({ workspaceKey: PROFILE, views: [...tabs, mirror], activeTabId: 'A' })
  await manager.createView(mirror.tabId, ORIGIN + '/echo', {
    workspaceKey: PROFILE,
    profileId: mirror.profileId,
  })
  await manager.navigate(mirror.tabId, ORIGIN + '/echo')
  const mirrorView = require('electron').webContents.fromId(
    manager.getViewRuntimeIdentity(mirror.tabId).webContentsId,
  )
  assert.equal(mirrorView.session, a.wc.session)
  assert.equal(await mirrorView.executeJavaScript('document.body.innerText'), 'A')
  assert.equal(a.wc.session.listenerCount('will-download'), 1)
  await mirrorView.executeJavaScript('fetch("/status?token=private").then(r=>r.text())')
  await until(
    () => manager.getPassivePageDiagnostics('mirror').networkIssues.some((i) => i.status === 404),
    'missing native 404',
  )
  assert(!JSON.stringify(manager.getPassivePageDiagnostics('mirror')).includes('private'))
  assert(!manager.getPassivePageDiagnostics('A').networkIssues.some((i) => i.status === 404))
  manager.destroyView(mirror.tabId)
  console.log('PASS same-session sharing and passive diagnostic ownership')
  const start = (t, i) => {
    const task = tasks.startTask({
      tabId: tabs[i].tabId,
      goal: 'fixture',
      correlation: {
        conversationId: tabs[i].tabId,
        agentRunId: tabs[i].tabId,
        workspaceKey: PROFILE,
        profileId: tabs[i].profileId,
      },
    })
    t.grant = tasks.grantAutomation(
      task.id,
      {
        conversationId: tabs[i].tabId,
        agentRunId: tabs[i].tabId,
        workspaceKey: PROFILE,
        session: t.controller.signal,
      },
      manager.getViewRuntimeIdentity(tabs[i].tabId),
    )
    return task
  }
  const taskA = start(a, 0),
    taskB = start(b, 1)
  const acquire = (t) => manager.acquirePlaywrightView(t.grant)
  const [one, two] = await Promise.all([acquire(a), acquire(b)])
  for (const page of [one, two]) page.setDefaultTimeout(3500)
  const run = (page, type, args = {}) =>
    fixture.executePlaywrightAction(page, { type, ...args }, bridge)
  const act = (type, args) => run(one, type, args)
  const stamp = (await act('evaluate', { expression: 'window.stamp' })).result
  const fetchText = (page, url) => page.evaluate(async (url) => (await fetch(url)).text(), url)
  assert.equal(await fetchText(one, '/echo'), 'A')
  assert.equal(await fetchText(two, '/echo'), 'B')
  const set = (page, path, value) =>
    run(page, 'setCookie', {
      name: 'fixture',
      value,
      url: ORIGIN + path,
      path,
      httpOnly: true,
      sameSite: 'Lax',
    })
  await set(one, '/', 'root')
  await set(one, '/echo', 'nested')
  await set(two, '/', 'B')
  assert.deepEqual(await act('getCookies', { urls: [ORIGIN + '/echo'] }), {
    cookieCount: 3,
    persistentCookieCount: 0,
  })
  const clear = () => act('clearCookies', { names: ['fixture'], domain: '127.0.0.1', path: '/' })
  assert.deepEqual(await Promise.all([clear(), set(one, '/echo', 'new')]), [
    { cleared: 1 },
    { set: true },
  ])
  assert.deepEqual(await clear(), { cleared: 0 })
  assert.deepEqual(
    (await a.wc.session.cookies.get({ name: 'fixture' })).map((c) => [c.path, c.value]),
    [['/echo', 'new']],
  )
  assert.equal((await b.wc.session.cookies.get({ name: 'fixture' }))[0].value, 'B')
  assert.equal(await fetchText(one, '/echo'), 'A')
  await act('setCookie', {
    name: 'secure',
    value: 'local',
    url: TLS_ORIGIN + '/',
    httpOnly: true,
    secure: true,
    expires: Math.floor(Date.now() / 1000) + 3600,
  })
  assert.deepEqual(await act('getCookies', { urls: [TLS_ORIGIN + '/'] }), {
    cookieCount: 1,
    persistentCookieCount: 1,
  })
  assert.deepEqual(await act('getCookies'), { cookieCount: 3, persistentCookieCount: 1 })
  assert.equal((await run(two, 'getCookies')).cookieCount, 2)
  await act('setCookie', {
    name: 'expired',
    value: 'test',
    url: ORIGIN + '/',
    expires: Math.floor(Date.now() / 1000) - 100,
  })
  assert.equal((await act('getCookies')).cookieCount, 3)
  console.log('PASS profile, HttpOnly, exact paths and concurrent update')

  const urlPattern = '**/route*'
  await act('mockResponse', { urlPattern, body: 'mock-A' })
  await run(two, 'mockResponse', { urlPattern, body: 'mock-B' })
  assert.equal(await fetchText(one, '/route'), 'mock-A')
  assert.equal(await fetchText(two, '/route'), 'mock-B')
  await act('interceptRequest', { urlPattern, action: 'block' })
  await assert.rejects(fetchText(one, '/route'))
  await act('interceptRequest', { urlPattern, action: 'modify', headers: { 'x-test': 'modified' } })
  assert.equal(await fetchText(one, '/route'), 'modified')
  assert.equal((await act('clearIntercepts')).cleared, 1)
  assert.equal(await fetchText(one, '/route'), 'original')
  assert.equal(await fetchText(two, '/route'), 'mock-B')
  await one.evaluate('console.warn("fixture-canary")')
  const response = one.waitForResponse((r) => r.url().includes('/status'))
  await fetchText(one, '/status?secret=fixture-canary')
  assert.equal(await (await response).text(), 'offline')
  await delay(50)
  const logs = await act('getNetworkLogs'),
    messages = await act('getConsoleLogs')
  assert(logs.logs.some((l) => l.status === 404 && l.url.endsWith('/status')))
  assert(messages.logs.some((l) => l.type === 'warn'))
  assert(!JSON.stringify([logs, messages]).includes('fixture-canary'))
  assert(!(await run(two, 'getNetworkLogs')).logs.some((l) => l.status === 404))
  await assert.rejects(fetchText(one, '/dropped'))
  await until(
    () => manager.getPassivePageDiagnostics('A').networkIssues.some((i) => i.failed),
    'missing failed request',
  )
  // Force this synthetic loopback destination through the local, non-forwarding test server.
  await a.wc.session.setProxy({
    mode: 'fixed_servers',
    proxyRules: ORIGIN,
    proxyBypassRules: '<-loopback>',
  })
  assert.equal(await fetchText(one, '/proxy-test'), 'local-proxy')
  await a.wc.session.setProxy({ mode: 'direct' })
  assert.equal(await fetchText(one, '/route'), 'original')
  console.log('PASS scoped proxy, failed request and direct recovery')
  console.log('PASS page-local routes, response body, logs and redaction')
  await act('setAutoDialog', { action: 'accept', text: 'accepted' })
  await run(two, 'setAutoDialog', { action: 'dismiss' })
  assert.equal(await one.evaluate('confirm("test")'), true)
  assert.equal(await two.evaluate('confirm("test")'), false)
  const [override, accepted] = await Promise.all([
    run(two, 'handleDialog', { action: 'accept' }),
    two.evaluate('confirm("explicit handler wins")'),
  ])
  assert.equal(override.type, 'confirm')
  assert.equal(accepted, true)
  assert.equal(await two.evaluate('confirm("test")'), false)
  await act('setAutoDialog', { action: null })
  const file = path.join(PROFILE, 'bytes.bin')
  fs.writeFileSync(file, Buffer.from([0, 1, 2, 255]))
  await act('uploadFile', { selector: '#upload', paths: [file] })
  assert.equal(
    await one.evaluate('fetch("/upload",{method:"POST",body:upload.files[0]}).then(r=>r.text())'),
    'checked',
  )
  const chooser = one.waitForEvent('filechooser')
  await one.click('#upload')
  await (await chooser).setFiles(file)
  assert.equal(await one.evaluate('upload.files[0].size'), 4)
  console.log('PASS isolated dialogs, upload bytes and file chooser')

  await one.evaluate((url) => {
    const el = document.createElement('iframe')
    el.id = 'remote'
    el.src = url
    document.body.append(el)
  }, TLS_ORIGIN)
  const remote = one.frameLocator('#remote')
  await remote.locator('#inside').waitFor()
  assert(
    a.wc.mainFrame.frames.some(
      (f) => f.url.startsWith(TLS_ORIGIN) && f.processId !== a.wc.mainFrame.processId,
    ),
  )
  assert.equal(await remote.frameLocator('iframe').locator('b').textContent(), 'nested')
  await act('frameExecute', {
    frameSelector: '#remote',
    frameAction: 'fill',
    selector: '#edit',
    value: 'in frame',
  })
  assert.equal(await remote.locator('#edit').inputValue(), 'in frame')
  assert.equal(await one.inputValue('#edit'), '')
  await one.evaluate(() => {
    const el = document.getElementById('remote')
    el.name = 'same'
    const replacement = el.cloneNode()
    replacement.id = 'twin'
    el.after(replacement)
  })
  await one.frameLocator('#twin').locator('#inside').waitFor()
  await assert.rejects(
    act('frameContent', { frameUrl: TLS_ORIGIN, selector: '#inside' }),
    /多个 iframe/,
  )
  await one.evaluate(
    'document.getElementById("remote").remove();document.getElementById("twin").id="remote"',
  )
  assert.equal(await remote.locator('#edit').inputValue(), '')
  await one.evaluate('document.getElementById("remote").remove()')
  await until(() => !one.frames().some((f) => f.url().startsWith(TLS_ORIGIN)), 'stale iframe')
  console.log('PASS isolated cross-origin iframe, nested frame and removal')
  await one.evaluate('document.body.style.height="1200px";window.scrollTo(0,0)')
  const visible = await manager.previewScreenshot(host.webContents, 'A', 'visible')
  const full = await manager.previewScreenshot(host.webContents, 'A', 'full')
  assert(full.height > visible.height)
  assert.equal(await acquire(a), one)
  await one.evaluate('document.querySelector("#record").onclick=()=>window.hit=true')
  const box = await one.locator('#record').boundingBox()
  await act('mouseClick', { x: box.x + 5, y: box.y + 5 })
  assert(await one.evaluate('window.hit'))
  console.log('PASS full and visible screenshots, coordinate hit')
  await pointerChecks(host, one, act, until)
  assert.equal(await one.evaluate('window.stamp'), stamp)
  const aux = new (require('electron').BrowserWindow)({
    show: false,
    width: 850,
    height: 550,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  try {
    await aux.loadURL('about:blank')
    aux.showInactive()
    manager.registerHost('aux', aux, PROFILE)
    manager.updateBoundsForWindow('aux', { x: 0, y: 0, width: 705, height: 420 })
    manager.transferViewToHost('A', 'main', 'aux')
    assert.equal(manager.getActiveViewIdForWindow('aux'), 'A')
    assert.equal(await acquire(a), one)
    assert.equal(await one.evaluate('window.stamp'), stamp)
    await one.fill('#edit', 'auxiliary')
    manager.transferViewToHost('A', 'aux', 'main')
    assert.equal(await one.inputValue('#edit'), 'auxiliary')
    assert.equal(manager.getActiveViewIdForWindow('main'), 'A')
    assert.equal(await one.evaluate('window.stamp'), stamp)
    assert.deepEqual(manager.unregisterHost('aux'), [])
  } finally {
    aux.destroy()
  }
  console.log('PASS main and auxiliary window round trip')
  const expired = manager.waitForTaskPopup('A', a.grant.signal, 30)
  await assert.rejects(expired, /超时/)
  const popup = manager.waitForTaskPopup('A', a.grant.signal, 6000)
  await one.evaluate(() => {
    const form = document.createElement('form')
    form.action = '/post'
    form.method = 'post'
    form.target = 'offlinechild'
    form.innerHTML = '<input name=v value=offline>'
    document.body.append(form)
    form.submit()
  })
  const child = () =>
    manager.listViewsForWorkspace(PROFILE).find((v) => v.tabId.startsWith('browser-popup-'))
  await until(() => child()?.url === ORIGIN + '/post', 'missing POST popup')
  const childId = child().tabId
  const childWc = require('electron').webContents.fromId(
    manager.getViewRuntimeIdentity(childId).webContentsId,
  )
  await until(() => childWc.getTitle() === 'Posted once', 'popup POST/referrer lost')
  assert.equal(await childWc.executeJavaScript('!!window.opener'), true)
  assert.equal(childWc.session, a.wc.session)
  assert(!childWc.debugger.isAttached())
  manager.acceptPopup(childId)
  assert.equal((await popup).tabId, childId)
  await manager.closeAgentView(childId)
  console.log('PASS native POST popup, opener, referrer and original session')
  await popupChecks(manager, a.wc, until)
  const nativeDownload = bridge.waitForDownload(one, 6000)
  await one.evaluate(() => {
    const link = document.createElement('a')
    link.href = '/download'
    link.download = 'offline.txt'
    document.body.append(link)
    link.click()
  })
  const nativeRecord = await nativeDownload
  assert.equal(nativeRecord.taskRunId, taskA.id)
  assert.throws(() => bridge.getDownload(two, nativeRecord.id), /下载不存在/)
  const savedFile = path.join(PROFILE, 'verified.txt')
  await bridge.saveDownload(one, nativeRecord.id, savedFile)
  assert.equal(fs.readFileSync(savedFile, 'utf8'), 'offline-download')
  assert(nativeRecord.tempPath && !fs.existsSync(nativeRecord.tempPath))
  const waiting = assert.rejects(bridge.waitForDownload(two, 5000))
  b.controller.abort()
  await waiting
  await until(() => two.isClosed(), 'B not closed')
  assert.equal(await b.wc.executeJavaScript('fetch("/route").then(r=>r.text())'), 'original')
  tasks.finishTask(taskB.id)
  console.log('PASS click download, temporary file removal and cancelled waiter')
  manager.setRendererProjectionActive('B')
  await b.wc.session.closeAllConnections()
  const challenged = { ...b, controller: new AbortController() }
  const second = start(challenged, 1)
  const preAuth = await acquire(challenged)
  await run(preAuth, 'mockResponse', { urlPattern: '**/unused', body: 'unused' })
  let challenges = 0
  manager.attachBrowserHttpAuthRequestHandler((request, complete) => {
    challenges++
    assert(manager.isBrowserHttpAuthCurrent(request))
    manager.recordHttpAuthOutcome(request, 'submitted', 1)
    complete('local', 'synthetic')
  })
  await manager.navigate('B', ORIGIN + '/basic')
  assert.equal(tasks.getTask(second.id).status, 'paused')
  assert.equal(challenges, 0)
  await until(() => preAuth.isClosed(), 'challenge did not release page')
  assert.equal(manager.getPassivePageDiagnostics('B'), null)
  await manager.navigate('B', ORIGIN + '/basic')
  await until(() => b.wc.getTitle() === 'Authenticated', 'Basic handoff failed')
  assert.equal(challenges, 1)
  assert.equal((await manager.getRuntimeDiagnostics('B')).httpAuth.outcome, 'authenticated')
  tasks.resumeTask(second.id)
  const basicController = new AbortController()
  const basic = await acquire({
    grant: tasks.grantAutomation(
      second.id,
      {
        workspaceKey: PROFILE,
        agentRunId: 'B',
        conversationId: 'B',
        session: basicController.signal,
      },
      manager.getViewRuntimeIdentity('B'),
    ),
  })
  assert.equal(await basic.title(), 'Authenticated')
  tasks.finishTask(second.id)
  assert(!b.wc.debugger.isAttached())
  manager.setRendererProjectionActive('A')
  console.log('PASS HTTP Basic pauses, manual fixture response and re-observation')
  await manager.navigate('B', ORIGIN + '/other')
  const device = { ...b, controller: new AbortController() }
  const switching = start(device, 1)
  const devicePage = await acquire(device)
  const desktop = await devicePage.evaluate('navigator.userAgent')
  for (const mode of ['mobile', 'desktop']) {
    const loaded = require('node:events').once(b.wc, 'did-finish-load', {
      signal: AbortSignal.timeout(5000),
    })
    manager.setDeviceMode('B', mode)
    await loaded
    assert.equal(await acquire(device), devicePage)
    const ua = await devicePage.evaluate('navigator.userAgent')
    if (mode === 'mobile') assert.match(ua, /iPhone/)
    else assert.equal(ua, desktop)
    assert.equal(await fetchText(devicePage, '/echo'), 'B')
    assert.equal(await one.evaluate('window.stamp'), stamp)
  }
  tasks.finishTask(switching.id)
  console.log('PASS device round trip keeps task, partition and other document')
  a.controller.abort()
  await until(() => one.isClosed(), 'A not closed')
  tasks.finishTask(taskA.id)
  await a.wc.executeJavaScript('window.scrollTo(0,320)')
  const scroll = await a.wc.executeJavaScript('scrollY')
  assert(scroll > 0)
  const counts = () => ['detach', 'message'].map((name) => a.wc.debugger.listenerCount(name))
  const listeners = counts()
  const cycles = process.env.PACKED === '1' ? 3 : 100
  for (let i = 0; i < cycles; i++) {
    const t = { ...a, controller: new AbortController() }
    const task = start(t, 0)
    const current = await acquire(t)
    assert.deepEqual(await current.evaluate('[window.stamp,draft.value,scrollY]'), [
      stamp,
      'draft',
      scroll,
    ])
    tasks.finishTask(task.id)
    assert(!a.wc.debugger.isAttached())
    assert.equal(bridge.getConnectionDiagnostics().pageCount, 0)
    assert.deepEqual(counts(), listeners)
  }
  console.log('PASS acquire and release cycles', cycles)
  const pending = { ...a, controller: new AbortController() }
  const promotion = start(pending, 0)
  const borrowed = await acquire(pending)
  const saved = await resources.saveDraft(
    project,
    {
      workspaceRef: { kind: 'local', path: PROFILE },
      tabId: 'A',
      draftId: binding.draftId,
      displayName: 'Offline A',
    },
    { url: ORIGIN + '/work', title: 'Local form', profileId: tabs[0].profileId },
  )
  assert(saved.success, saved.error?.message)
  tabs[0].accountId = saved.data.account.id
  manager.reconcileViews({ workspaceKey: PROFILE, views: tabs, activeTabId: 'A' })
  assert.equal(await a.wc.executeJavaScript('window.stamp'), stamp)
  assert.equal(manager.getViewAccountId('A'), tabs[0].accountId)
  assert(!a.wc.debugger.isAttached())
  await until(() => borrowed.isClosed(), 'stale binding after save')
  await assert.rejects(acquire(pending), /授权/)
  tasks.finishTask(promotion.id)
  const bound = tasks.startTask({
    tabId: 'A',
    goal: 'saved',
    correlation: {
      conversationId: 'saved',
      agentRunId: 'run',
      workspaceKey: PROFILE,
      accountId: tabs[0].accountId,
      profileId: tabs[0].profileId,
    },
  })
  const savedGrant = tasks.grantAutomation(
    bound.id,
    {
      conversationId: 'saved',
      agentRunId: 'run',
      workspaceKey: PROFILE,
      session: new AbortController().signal,
    },
    manager.getViewRuntimeIdentity('A'),
  )
  const savedPage = await manager.acquirePlaywrightView(savedGrant)
  assert.equal(await savedPage.evaluate('window.stamp'), stamp)
  assert.equal(await fetchText(savedPage, '/echo'), 'A')
  const inFlight = manager.previewScreenshot(host.webContents, 'A', 'full')
  manager.setZoom('A', 1)
  await inFlight
  assert.equal(await manager.acquirePlaywrightView(savedGrant), savedPage)
  tasks.finishTask(bound.id)
  console.log('PASS draft promotion in place and rejection of stale identity')
  const concurrent = manager.previewScreenshot(host.webContents, 'A', 'full')
  const next = tasks.startTask({
    tabId: 'A',
    goal: 'concurrent',
    correlation: {
      conversationId: 'next',
      agentRunId: 'next',
      workspaceKey: PROFILE,
      accountId: tabs[0].accountId,
      profileId: tabs[0].profileId,
    },
  })
  const grant = tasks.grantAutomation(
    next.id,
    {
      conversationId: 'next',
      agentRunId: 'next',
      workspaceKey: PROFILE,
      session: new AbortController().signal,
    },
    manager.getViewRuntimeIdentity('A'),
  )
  const [, captured] = await Promise.all([concurrent, manager.acquirePlaywrightView(grant)])
  assert.equal(await captured.evaluate('window.stamp'), stamp)
  await a.wc.debugger.sendCommand('Emulation.setPageScaleFactor', { pageScaleFactor: 1.6 })
  manager.resetZoom('A')
  for (let i = 0; i < 60 && (await captured.evaluate('visualViewport.scale')) !== 1; i++)
    await delay(20)
  assert.equal(await captured.evaluate('visualViewport.scale'), 1)
  tasks.finishTask(next.id)
  console.log('PASS concurrent capture, visual scale reset and attachment')
  const alternate = await resources.beginDraft(project, null, true)
  assert(alternate.success)
  const extra = await resources.saveDraft(
    project,
    {
      workspaceRef: { kind: 'local', path: PROFILE },
      tabId: 'isolated',
      draftId: alternate.data.draftId,
      displayName: 'Offline alternate',
    },
    { url: ORIGIN + '/work', title: 'Other', profileId: alternate.data.browserProfileId },
  )
  assert(extra.success, extra.error?.message)
  const other = '22222222-2222-4222-8222-222222222222'
  const lookup = (workspaceId, selectedAccountId) =>
    resources.resolveSiteLogin(workspaceId, { origin: ORIGIN, selectedAccountId })
  assert.equal((await lookup(other)).data.kind, 'choose')
  assert.equal((await lookup(other)).data.kind, 'choose')
  const selected = extra.data.account.id
  assert.equal(
    (await lookup(other, selected)).data.browserProfileId,
    alternate.data.browserProfileId,
  )
  assert.equal((await lookup(project)).data.accountId, tabs[0].accountId)
  assert((await resources.archiveAccount(selected)).success)
  assert.equal((await lookup(other, selected)).success, false)
  assert.equal((await lookup(project)).data.accountId, tabs[0].accountId)
  assert.equal(await a.wc.executeJavaScript('window.stamp'), stamp)
  console.log('PASS project defaults, unconfirmed choice, isolated account and stale archive')
  await fitChecks(manager, a.wc, host)
}
