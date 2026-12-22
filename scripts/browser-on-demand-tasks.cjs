// Runs inside the isolated Electron fixture with two synthetic local sessions.
/* eslint-disable @typescript-eslint/no-require-imports -- Synchronous CommonJS fixture entry. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { ipcMain, webContents } = require('electron')

module.exports = async function testTasks({ fixture, runtime, host, a, b, tabs, until }) {
  const { PROFILE, ORIGIN } = process.env
  const { browserManager: manager, browserTaskRuntime: tasks, playwrightBridge: bridge } = runtime
  const originalDialogs = b.wc.rawListeners('-run-dialog')
  const [nativeDialog] = a.wc.rawListeners('-run-dialog')
  let foregroundNativePrompts = 0
  // Observe the real Electron handler. An explicitly awaited dialog must
  // have one respondent, even if the native prompt would close very quickly.
  a.wc.off('-run-dialog', nativeDialog)
  a.wc.on('-run-dialog', function observe(details, answer) {
    foregroundNativePrompts++
    return nativeDialog.call(this, details, answer)
  })
  const files = new fixture.FileService({ getActiveWorkspace: () => PROFILE })
  const project = '11111111-1111-4111-8111-111111111111'
  const service = new fixture.WebResourceService()
  await service.load()
  const module = new fixture.BrowserToolModule(
    bridge,
    tasks,
    manager,
    service,
    null,
    files,
    async () => project,
  )
  let confirmFixture = false
  const tools = new fixture.McpToolHost({
    needsConfirmation: () => false,
    requestConfirmation: async () => confirmFixture,
  })
  tools.registerModule(module)
  const port = await tools.start()
  const session = (name, run = name, workspaceKey = PROFILE) =>
    tools.createToolSession({
      conversationId: name,
      agentRunId: run,
      workspaceKey,
      trustedWorkspace: { kind: 'local', workspaceKey, rootPath: PROFILE },
    })
  const start = (tabId) =>
    tasks.startTask({
      tabId,
      goal: 'local test',
      correlation: {
        workspaceKey: PROFILE,
        conversationId: tabId,
        agentRunId: tabId,
        agentSessionRef: 'local-' + tabId,
        profileId: manager.getViewProfileId(tabId),
      },
    })
  const rpc = async (token, method, params) => {
    const response = await fetch('http://127.0.0.1:' + port + '/mcp?session=' + token, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    const { result, error } = await response.json()
    assert(result, error?.message)
    return result
  }
  const passed = new Set(),
    denied = new Set()
  const call = async (token, name, args = {}, reject = false) => {
    const result = await rpc(token, 'tools/call', { name: 'browser_' + name, arguments: args })
    if (reject) {
      assert(result.isError, name + ' should be denied')
      denied.add(name)
      return result.content[0].text
    }
    assert(!result.isError, name + ' ' + result.content[0].text)
    passed.add(name)
    return result.content[0].type === 'image'
      ? result.content[0]
      : JSON.parse(result.content[0].text)
  }
  const ta = session('A'),
    tb = session('B')
  const act = (name, args) => call(ta, name, args)
  const refuse = (name, args) => call(ta, name, args, true)
  const working = (task, action) =>
    tasks.listActionLogs(task.id).some((l) => l.action === action && l.status === 'started')
  const receive = (event, id, profileId, accountId) => {
    assert(event.sender === host.webContents)
    console.log('Received isolated renderer request')
    assert.match(id, /^browser-request-/)
    tabs.push({ tabId: id, profileId: profileId ?? 'test-A', accountId })
    manager.reconcileViews({ workspaceKey: PROFILE, views: tabs, activeTabId: 'A' })
  }
  ipcMain.on('fixture:tab', receive)
  try {
    const inventory = (await rpc(ta, 'tools/list')).tools.map((t) => t.name.slice(8)).sort()
    assert.equal(inventory.length, 44)
    const unbound = session('unbound')
    assert.equal((await call(unbound, 'list_tabs')).tabs.length, 2)
    await call(unbound, 'title', {}, true)
    // Both sibling hosts are pinned to the local HTTP fixture, with a synthetic domain login.
    const register = ORIGIN.replace('127.0.0.1', 'register.example.com.cn')
    const home = ORIGIN.replace('127.0.0.1', 'www.example.com.cn')
    const draft = await service.resolveSiteLogin(project, { origin: register })
    assert.equal(draft.data.kind, 'draft')
    const first = await call(session('registration'), 'navigate', { url: register + '/site-login' })
    const profileId = manager.getViewProfileId(first.tabId)
    assert.equal(profileId, draft.data.browserProfileId)
    const savedAccount = await service.saveDraft(
      project,
      {
        workspaceRef: { kind: 'local', path: PROFILE },
        tabId: first.tabId,
        draftId: draft.data.draftId,
        displayName: 'Test account',
      },
      { url: manager.getCurrentURL(first.tabId), title: 'Registered', profileId },
    )
    assert(savedAccount.success, savedAccount.error?.message)
    const accountId = savedAccount.data.account.id
    tabs.find((t) => t.tabId === first.tabId).accountId = accountId
    manager.reconcileViews({ workspaceKey: PROFILE, views: tabs, activeTabId: 'A' })
    tasks.finishTask(tasks.getActiveTaskForConversation('registration').id)
    const local = session('site')
    const homepage = await call(local, 'navigate', { url: home + '/site-home' })
    assert.equal(manager.getViewAccountId(homepage.tabId), accountId)
    assert.equal((await call(local, 'title')).title, 'Signed in')
    await call(local, 'fill', { selector: '#edit', value: 'checked' })
    const beforeClick = [...host.contentView.children]
    const beforeFocus = webContents.getFocusedWebContents()
    await call(local, 'click', { selector: '#read' })
    assert.equal((await call(local, 'title')).title, 'checked')
    assert.deepEqual(host.contentView.children, beforeClick)
    assert.equal(webContents.getFocusedWebContents(), beforeFocus)
    assert(!manager.isViewVisible(homepage.tabId))
    const childPage = await call(local, 'new_tab', { url: register + '/site-home' })
    assert.equal(manager.getViewProfileId(childPage.tabId), profileId)
    assert.equal((await call(local, 'title')).title, 'Signed in')
    const publicPage = await call(local, 'navigate', { url: ORIGIN + '/site-home' })
    assert.notEqual(manager.getViewProfileId(publicPage.tabId), profileId)
    assert.equal(manager.getViewAccountId(publicPage.tabId), null)
    assert.equal((await call(local, 'title')).title, 'Guest')
    assert.equal(manager.getCurrentURL(childPage.tabId), register + '/site-home')
    assert.equal(manager.getActiveViewId(), 'A')
    tasks.assertAccountAvailable(accountId)
    const inheritedBlank = await call(local, 'new_tab')
    assert.equal(
      manager.getViewProfileId(inheritedBlank.tabId),
      manager.getViewProfileId(publicPage.tabId),
    )
    const back = await call(local, 'navigate', { url: home + '/site-home' })
    assert.equal(
      manager.getViewAccountId(back.tabId),
      accountId,
      'cross-site navigation from a derived blank',
    )
    assert.equal((await call(local, 'title')).title, 'Signed in')
    const pinnedBlank = await call(local, 'new_tab')
    const sibling = await call(local, 'new_tab', { url: register + '/site-home' })
    assert.equal(manager.getViewAccountId(sibling.tabId), accountId)
    assert.equal(manager.getCurrentURL(pinnedBlank.tabId), 'about:blank')
    assert.equal((await call(local, 'title')).title, 'Signed in')
    const siteTask = tasks.getActiveTaskForConversation('site')
    const pendingHover = call(local, 'hover', { selector: '#missing' }, true)
    await until(() => working(siteTask, 'hover'), 'hover not waiting')
    await tools.cancelToolSession(local)
    await pendingHover
    assert.deepEqual(host.contentView.children, beforeClick)
    assert.equal(manager.getActiveViewId(), 'A')
    tasks.cancelTask(siteTask.id)
    console.log(
      'PASS saved subdomain login → sibling title/fill/click → child → separate public site',
    )
    const taskA = start('A'),
      taskB = start('B')
    const stale = session('A', 'old')
    await call(session('A', 'A', '/another'), 'title', {}, true)
    assert.match(await refuse('evaluate', { expression: '1' }), /拒绝/)
    confirmFixture = true
    for (const name of inventory) {
      const wrong = await rpc(stale, 'tools/call', { name: 'browser_' + name, arguments: {} })
      assert(wrong.isError, 'stale run accepted ' + name)
    }
    assert.equal(tasks.listActionLogs(taskA.id).length, 0)
    console.log('PASS 44 stale-run denials')
    assert.equal((await act('get_tab_info')).tabId, 'A')
    for (const name of [
      'evaluate',
      'get_network_logs',
      'get_console_logs',
      'intercept_request',
      'mock_response',
      'clear_intercepts',
      'clear_cookies',
      'set_auto_dialog',
      'mouse_click',
      'frame_execute',
    ]) {
      assert.match(await refuse(name, {}), /不开放/)
    }
    await a.wc.executeJavaScript('console.warn("fixture-private-text")')
    const diag = manager.getPassivePageDiagnostics('A')
    assert.equal(diag.collectionScope, 'native-network')
    assert(diag.consoleErrors.some((e) => e.type === 'warn'))
    assert(!JSON.stringify(diag).includes('fixture-private-text'))
    assert(!a.wc.debugger.isAttached() && !b.wc.debugger.isAttached())
    console.log('PASS task scope, native diagnostics and denied actions')
    const [titleA, titleB] = await Promise.all([act('title'), call(tb, 'title')])
    assert.equal(titleA.title, 'Local form')
    assert.equal(titleB.title, 'Local form')
    assert.equal(bridge.getConnectionDiagnostics().pageCount, 2)
    const initial = (await bridge.getPageBindingDiagnostics('A')).automationConnection
    const original = initial.boundGeneration
    assert.equal(initial.view.reconnects, 0)
    assert(original)
    await act('fill', { selector: '#edit', value: 'offline' })
    assert.equal((await act('input_value', { selector: '#edit' })).value, 'offline')
    await act('click', { selector: '#record' })
    await act('wait_for_selector', { selector: 'output:not(:empty)' })
    assert.equal((await act('extract', { selector: 'output' })).text, 'A/offline')
    assert.equal((await act('screenshot')).mimeType, 'image/png')
    await act('select', { selector: '#choice', value: 'two' })
    await act('check', { selector: '#box' })
    assert(await a.wc.executeJavaScript('choice.value==="two" && box.checked'))
    await act('uncheck', { selector: '#box' })
    await act('press', { selector: '#edit', key: 'End' })
    await act('press_key', { key: 'x' })
    assert.equal((await act('input_value', { selector: '#edit' })).value, 'offlinex')
    await act('hover', { selector: '#record' })
    await act('mouse_move', { x: 20, y: 18 })
    await act('scroll', { selector: '#scroller', direction: 'down', amount: 14 })
    await act('drag_drop', { sourceSelector: '#from', targetSelector: '#to' })
    assert.equal(
      await a.wc.executeJavaScript('document.querySelector("#to").textContent'),
      'dropped',
    )
    assert.equal((await act('list_frames')).length, 1)
    assert.equal(
      (await act('frame_content', { frameSelector: '#frame', selector: 'p' })).text,
      'inside',
    )
    await act('wait_for_navigation', { timeout: 1000 })
    assert.equal(
      (await bridge.getPageBindingDiagnostics('A')).automationConnection.boundGeneration,
      original,
    )
    console.log('PASS page, form, pointer, frame and screenshot')
    const upload = path.join(PROFILE, 'fixture-upload.txt')
    fs.writeFileSync(upload, 'offline-upload')
    await act('upload_file', { selector: '#upload', paths: [upload] })
    assert.equal(await a.wc.executeJavaScript('upload.files[0].text()'), 'offline-upload')
    const download = act('wait_for_download', { timeout: 8000 })
    await until(() => working(taskA, 'waitForDownload'), 'download not waiting')
    a.wc.downloadURL(ORIGIN + '/download')
    const { downloadId } = await download
    assert.equal((await act('download_info', { downloadId })).suggestedFilename, 'offline.txt')
    await call(tb, 'download_info', { downloadId }, true)
    const saved = path.join(PROFILE, 'fixture-saved.txt')
    await act('save_download', { downloadId, path: saved })
    assert.equal(fs.readFileSync(saved, 'utf8'), 'offline-download')
    console.log('PASS file selection, download ownership and save')
    // A new-tab screen can own a WebContents without a first navigation.
    // A different task must reconnect without initializing that idle target.
    const blank = { tabId: 'unloaded', profileId: 'test-A' }
    manager.reconcileViews({ workspaceKey: PROFILE, views: [...tabs, blank], activeTabId: 'A' })
    await manager.createView(blank.tabId, 'about:blank', {
      workspaceKey: PROFILE,
      profileId: blank.profileId,
    })
    const idle = webContents.fromId(manager.getViewRuntimeIdentity(blank.tabId).webContentsId)
    assert.equal(idle.getURL(), '')
    assert(!idle.debugger.isAttached())
    await a.wc.executeJavaScript(
      'document.body.insertAdjacentHTML("beforeend", "<input id=hiddenEdit hidden>")',
    )
    const interrupted = refuse('fill', { selector: '#hiddenEdit', value: 'never replay' })
    await until(() => working(taskA, 'fill'), 'fill not dispatched')
    a.wc.debugger.detach()
    assert.match(await interrupted, /结果未知/)
    assert(tasks.getTask(taskA.id).actionResultUnknown)
    await refuse('fill', { selector: '#edit', value: 'premature' })
    assert.equal((await act('input_value', { selector: '#hiddenEdit' })).value, '')
    assert(!tasks.getTask(taskA.id).actionResultUnknown)
    const trace = (await bridge.getPageBindingDiagnostics('A')).automationConnection.view
    assert.equal(trace.source, 'task')
    assert.notEqual(trace.grant, initial.view.grant)
    assert.equal(trace.reconnects, 1)
    assert.equal(trace.state, 'attached')
    assert.equal(trace.debuggerListeners, 2)
    assert(trace.readyMs >= 0)
    assert.equal(idle.getURL(), '')
    assert(!idle.debugger.isAttached())
    manager.reconcileViews({ workspaceKey: PROFILE, views: tabs, activeTabId: 'A' })
    console.log('PASS task reconnect with a never-navigated sibling')
    console.log('PASS interrupted write, observation and no replay')
    const waiting = refuse('wait_for_selector', { selector: '#never', timeout: 12000 })
    await until(() => working(taskA, 'waitForSelector'), 'not waiting')
    tasks.pauseTask(taskA.id)
    assert(!a.wc.debugger.isAttached() && b.wc.debugger.isAttached())
    await waiting
    await refuse('fill', { selector: '#edit', value: 'late' })
    await a.wc.executeJavaScript('edit.value="human"')
    tasks.resumeTask(taskA.id)
    await refuse('fill', { selector: '#edit', value: 'premature' })
    assert.equal((await act('input_value', { selector: '#edit' })).value, 'human')
    assert(
      (await bridge.getPageBindingDiagnostics('A')).automationConnection.boundGeneration > original,
    )
    await refuse('fill', { selector: '#secret', value: 'never' })
    assert.equal(tasks.getTask(taskA.id).status, 'paused')
    assert.equal(await a.wc.executeJavaScript('secret.value'), '')
    tasks.resumeTask(taskA.id)
    await act('title')
    assert.equal(b.wc.getBackgroundThrottling(), false)
    await call(tb, 'fill', { selector: '#edit', value: 'background' })
    assert.equal(manager.getActiveViewId(), 'A')
    assert.equal((await act('input_value', { selector: '#edit' })).value, 'human')
    assert.equal((await call(tb, 'input_value', { selector: '#edit' })).value, 'background')
    const focus = webContents.getFocusedWebContents()
    const background = bridge.getGrantedViewBinding(
      'B',
      tasks.getTaskAutomationSignal(taskB.id),
    ).page
    const explicit = call(tb, 'handle_dialog', { action: 'dismiss' })
    await until(() => working(taskB, 'handleDialog'), 'background handler not waiting')
    const declined = b.wc.executeJavaScript('confirm("expected")')
    assert.equal((await explicit).type, 'confirm')
    assert.equal(await declined, false)
    assert.equal(tasks.getTask(taskB.id).status, 'running')
    await assert.rejects(bridge.waitForDialog(background), /Timeout/)
    await b.wc.executeJavaScript(`(() => {
      window.attempts = 0
      const button = document.createElement('button')
      button.id = 'fixture-confirm'
      button.textContent = 'Details'
      button.style.cssText = 'position:fixed;left:30px;top:50px;z-index:10000'
      button.onclick = () => {
        window.attempts++
        window.answer = confirm('fixture-private-question')
        if (window.answer) fetch('/submit', { method: 'POST', body: 'unexpected' })
      }
      document.body.prepend(button)
    })()`)
    const click = call(tb, 'click', { selector: '#fixture-confirm' }, true)
    await until(() => tasks.getTask(taskB.id).status === 'paused', 'unattended dialog stalled')
    assert.match(await click, /结果未知/)
    const paused = tasks.getTask(taskB.id)
    assert.match(paused.takeoverReason, /已取消后台网页对话框/)
    assert(!JSON.stringify(paused).includes('fixture-private-question'))
    assert(paused.reobservationRequired && paused.actionResultUnknown)
    assert(!b.wc.debugger.isAttached() && a.wc.debugger.isAttached())
    assert.deepEqual(b.wc.rawListeners('-run-dialog'), originalDialogs)
    assert.equal(manager.getActiveViewId(), 'A')
    assert.equal(webContents.getFocusedWebContents(), focus)
    assert.equal((await act('input_value', { selector: '#edit' })).value, 'human')
    assert.equal(await b.wc.executeJavaScript('window.answer'), false)
    await call(tb, 'click', { selector: '#fixture-confirm' }, true)
    await b.wc.executeJavaScript('edit.value="checked"')
    tasks.resumeTask(taskB.id)
    await call(tb, 'click', { selector: '#fixture-confirm' }, true)
    assert.equal((await call(tb, 'input_value', { selector: '#edit' })).value, 'checked')
    assert.equal(await b.wc.executeJavaScript('window.attempts'), 1)
    assert(!tasks.getTask(taskB.id).reobservationRequired)
    console.log('PASS background confirm, explicit handler, timeout, handoff, no replay')
    // Revoke while Chromium is waiting, before Playwright receives the event.
    b.wc.once('-run-dialog', () => tools.releaseToolSession(tb))
    assert.equal(await b.wc.executeJavaScript('confirm("session ended")'), false)
    assert.deepEqual(b.wc.rawListeners('-run-dialog'), originalDialogs)
    assert.equal(b.wc.getBackgroundThrottling(), true)
    assert(!b.wc.debugger.isAttached())
    tasks.finishTask(taskB.id)
    console.log('PASS pause, handoff, resumed observation, background and session release')
    const dialog = act('handle_dialog', { action: 'dismiss' })
    await until(() => working(taskA, 'handleDialog'), 'dialog not waiting')
    const confirmed = a.wc.executeJavaScript('confirm("local fixture")')
    assert.equal((await dialog).type, 'confirm')
    assert.equal(await confirmed, false)
    assert.equal(foregroundNativePrompts, 0, 'native handler raced explicit handle_dialog')
    console.log('PASS foreground explicit dialog has one respondent')
    const popupWait = act('wait_for_popup', { timeout: 8000 })
    await until(() => working(taskA, 'waitForPopup'), 'popup not waiting')
    await a.wc.executeJavaScript('void window.open("/other","_blank")')
    const child = () =>
      manager.listViewsForWorkspace(PROFILE).find((v) => v.tabId.startsWith('browser-popup-'))
    await until(() => child()?.url === ORIGIN + '/other', 'popup not opened')
    const popupId = child().tabId
    manager.acceptPopup(popupId)
    assert.equal((await popupWait).tabId, popupId)
    await refuse('switch_tab', { tabId: 'B' })
    await refuse('close_tab', { tabId: 'B' })
    await act('close_tab', { tabId: popupId })
    await act('navigate', { url: ORIGIN + '/other' })
    await act('reload')
    await until(() => !a.wc.isLoading(), 'reload did not finish')
    await act('go_back')
    await until(
      () => !a.wc.isLoading() && a.wc.getURL() === ORIGIN + '/work',
      'back did not finish',
    )
    await act('go_forward')
    await until(
      () => !a.wc.isLoading() && a.wc.getURL() === ORIGIN + '/other',
      'forward did not finish',
    )
    console.log('PASS native navigation and popup')
    const fresh = await act('new_tab', { url: ORIGIN + '/other' })
    assert(fresh.tabId.startsWith('browser-request-'))
    console.log('PASS new tab')
    const second = await act('new_tab', { url: ORIGIN + '/work' })
    assert.notEqual(second.tabId, fresh.tabId)
    assert.equal((await act('get_tab_info')).tabId, second.tabId)
    assert.equal((await act('switch_tab', { tabId: fresh.tabId })).activeTabId, fresh.tabId)
    assert.equal((await act('get_tab_info')).tabId, fresh.tabId)
    assert.equal((await act('title')).title, 'Other page')
    await act('close_tab', { tabId: second.tabId })
    console.log('PASS switch tab')
    await act('fill', { selector: '#edit', value: 'never shown' })
    assert.equal((await act('input_value', { selector: '#edit' })).value, 'never shown')
    assert.equal(manager.getActiveViewId(), 'A')
    await act('close_tab', { tabId: fresh.tabId })
    console.log('PASS close tab')
    assert.equal(bridge.getConnectionDiagnostics().pageCount, 0)
    const newlyBound = await call(unbound, 'navigate', { url: ORIGIN + '/site-home' })
    assert.notEqual(newlyBound.tabId, 'A')
    assert.equal((await call(unbound, 'title')).title, 'Guest')
    const running = tasks.getActiveTaskForConversation('unbound')
    const pending = call(
      unbound,
      'wait_for_selector',
      { selector: '#missing', timeout: 12000 },
      true,
    )
    await until(() => working(running, 'waitForSelector'), 'cancel not waiting')
    await tools.cancelToolSession(unbound)
    await pending
    assert.equal(bridge.getConnectionDiagnostics().pageCount, 0)
    assert.equal(manager.getActiveViewId(), 'A')
    tasks.cancelTask(running.id)
    console.log('PASS unbound navigation and cancellation')
    assert.equal(passed.size, 34)
    assert.deepEqual([...new Set([...denied, ...passed])].sort(), inventory)
    console.log(
      'RESULT',
      JSON.stringify({
        passed: [...passed],
        deniedOnly: [...denied].filter((n) => !passed.has(n)),
      }),
    )
  } finally {
    ipcMain.removeListener('fixture:tab', receive)
    console.log('Closing MCP fixture')
    await tools.stop()
    await fixture.stopBrowserAutomation(runtime)
    manager.destroy()
  }
}
