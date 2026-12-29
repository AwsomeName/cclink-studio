/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Node driver and disposable Electron entry. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { once } = require('node:events')
const { createRequire } = require('node:module')
const { spawn, execFileSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { randomUUID } = require('node:crypto')

async function terminalCheck(adapter, wait, dir) {
  const sessionId = randomUUID()
  const cwd = path.join(dir, 'workspace')
  let text = ''
  const off = adapter.onEvent((e) => {
    if (e.sessionId === sessionId && e.kind === 'output') text += e.data
  })
  try {
    await adapter.start({
      sessionId,
      requireCwd: true,
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'local-shell',
        workspaceRef: { kind: 'local', path: cwd },
        cwd,
        shell: '/bin/sh',
      },
    })
    await adapter.write({
      sessionId,
      actor: 'user',
      data: 'printf \'offline-%s-%s\\n\' terminal "$PWD"\r',
    })
    await wait(() => text.includes('offline-terminal-' + cwd), 'no local PTY output')
  } finally {
    await adapter.terminate(sessionId)
    off()
  }
  console.log('STAGE6 terminal local command in isolated workspace')
}

async function controlCheck({ host, wc, tasks, task, call, wait, idle }) {
  const ui = (code) => host.webContents.executeJavaScript(code)
  const click = (selector) =>
    wait(
      () =>
        ui(`(()=>{
    const button=document.querySelector(${JSON.stringify(selector)})
    if(!button || button.disabled || !button.getClientRects().length)return false
    button.click()
    return true
  })()`),
      'button unavailable ' + selector,
    )
  await click('.browser-task-controls [aria-label="暂停任务"]')
  await wait(
    () => tasks.getTask(task.id)?.status === 'paused' && !wc.debugger.isAttached(),
    'pause not effective',
  )
  await wc.executeJavaScript(
    "field.value='changed-during-pause';console.warn('private-fixture-warning')",
  )
  // Keep the system clipboard untouched. Exercise the real command up to its write boundary.
  await ui(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
    writeText:async text=>{window.fixtureReport=text}
  }});true`)
  await click('.framework-diagnostics-status')
  await wait(() => ui('!!window.fixtureReport'), 'no framework report')
  assert(
    await ui(`window.fixtureReport.includes('自动化按需连接，当前接管 0 页') &&
    !window.fixtureReport.includes('changed-during-pause') && !window.fixtureReport.includes('private-fixture-warning')`),
  )
  idle()
  assert(!wc.debugger.isAttached())
  await click('.browser-task-controls [aria-label="继续任务"]')
  await wait(() => tasks.getTask(task.id)?.status === 'running', 'resume not effective')
  assert.equal((await call('input_value', { selector: '#field' })).value, 'changed-during-pause')
  await click('.browser-task-controls .task-stop')
  await click('.browser-action-footer .danger')
  await wait(
    () => tasks.getTask(task.id)?.status === 'cancelled' && !wc.debugger.isAttached(),
    'cancel not effective',
  )
  assert.equal(await wc.executeJavaScript("field.value='after-stop';field.value"), 'after-stop')
  console.log('STAGE6 pause, diagnostic copy, resumed read, confirmed stop and manual edit')
}

async function checkModeSettings(host, wait, current, next) {
  const ui = (code) => host.webContents.executeJavaScript(code)
  const click = (selector) =>
    wait(
      () =>
        ui(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if(!el || el.disabled || !el.getClientRects().length) return false
    el.click()
    return true
  })()`),
      'missing ' + selector,
    )
  await click('button[aria-controls="studio-settings-page"]')
  await wait(
    () =>
      ui(`(() => {
    const item = [...document.querySelectorAll('.settings-nav-item')].find(b=>b.textContent.trim()==='浏览器')
    item?.click()
    return !!item
  })()`),
    'browser settings unavailable',
  )
  const active = '[data-active-mode="' + current + '"]'
  const button = (mode) => '[data-automation-mode="' + mode + '"]'
  const verify = (mode) =>
    wait(
      () =>
        ui(`!!document.querySelector('${active}') &&
    !!document.querySelector('${button(mode)}[aria-pressed="true"]:enabled') &&
    !!document.querySelector('.browser-automation-change') === ${mode !== current}`),
      'expected active ' + current + ', selected ' + mode,
    )
  await verify(current)
  if (next) {
    await click(button(next))
    await verify(next)
    await click('.browser-automation-change button')
    await verify(current)
    await click(button(next))
    await verify(next)
    assert.equal((await ui('window.cclinkStudio.settings.getAll()')).browserAutomationMode, next)
  }
  console.log('STAGE6 settings active', current, 'next', next ?? current)
}

async function exercise(runtime) {
  const { app, webContents } = require('electron')
  const { PROFILE, ORIGIN, MODE } = process.env
  const {
    browserManager: manager,
    browserTaskRuntime: tasks,
    playwrightBridge: bridge,
    toolHost: tools,
    mainWindow: host,
  } = runtime
  const seed = MODE === 'seed'
  const legacy = seed || MODE === 'rollback'
  const installed = process.env.INSTALLED === '1'
  const broken = ['missing', 'incompatible', 'incompatible-dialog'].includes(MODE)
  assert.equal(app.getPath('userData'), PROFILE)
  assert.equal(app.isPackaged, MODE === 'packaged' || broken || installed)
  if (app.isPackaged)
    assert(require.resolve('playwright-core/package.json').startsWith(app.getAppPath() + '/'))
  assert.equal(app.commandLine.hasSwitch('remote-debugging-port'), legacy)
  const portFile = path.join(PROFILE, 'DevToolsActivePort')
  const idle = () => {
    if (legacy) return
    if (MODE === 'restored') {
      if (fs.existsSync(portFile))
        assert(fs.readFileSync(portFile).equals(fs.readFileSync(path.join(PROFILE, 'prior.port'))))
    } else if (installed) {
      assert(fs.readFileSync(portFile).equals(fs.readFileSync(path.join(PROFILE, 'prior.port'))))
    } else assert(!fs.existsSync(portFile))
    assert(!app.commandLine.hasSwitch('remote-debugging-pipe'))
    assert(!host.webContents.debugger.isAttached())
    assert.equal(bridge?.getConnectionDiagnostics().pageCount ?? 0, 0)
  }
  const wait = async (check, label) => {
    const end = Date.now() + 20000
    while (!(await check())) {
      if (Date.now() > end) throw new Error(label)
      await delay(100)
    }
  }
  await wait(
    () => host.webContents.executeJavaScript("!!document.querySelector('.main-window')"),
    'workbench not ready',
  )
  idle()
  console.log('STAGE6 renderer ready', MODE)
  await host.webContents.executeJavaScript(
    `document.querySelector('[aria-label="关闭首次使用"]')?.click(); true`,
  )
  await delay(900)
  const workspaceKey = manager.getHostWorkspaceKey()
  if (MODE === 'restored') {
    assert(bridge.availableOnDemand)
    await checkModeSettings(host, wait, 'on-demand')
    idle()
    console.log('STAGE6 PASS restored')
    app.quit()
    return
  }
  if (MODE === 'review') {
    const ui = (code) => host.webContents.executeJavaScript(code)
    await wait(
      () =>
        ui(`(()=>{
      const button=document.querySelector('[data-workbench-tab-id="fixture-review"]')
      if (!button) return false
      button.click()
      return true
    })()`),
      'restored review tab missing',
    )
    await wait(
      () => ui("!!document.querySelector('.article-publishing-checkpoints')"),
      'plan did not load',
    )
    const summary = await ui(`(()=>{
      const steps=[...document.querySelectorAll('.article-publishing-detail')]
      return {
        action:document.querySelector('.article-publishing-footer .primary')?.innerText,
        complete:steps.filter(s=>s.classList.contains('completed')).length,
        unknown:steps.filter(s=>s.classList.contains('unknown')).length,
        evidence:steps.every(s=>s.querySelector('summary strong')?.textContent && s.querySelector('summary small')?.textContent && s.querySelectorAll('dd').length>=3),
        total:steps.length
      }
    })()`)
    console.log('STAGE6 plan after lost receipt', JSON.stringify(summary))
    assert.equal(summary.action, '核验发布结果')
    assert(summary.complete > 0 && summary.unknown > 0 && summary.evidence)
    idle()
    await checkModeSettings(host, wait, 'on-demand', 'legacy-cdp')
    idle()
    assert(!app.commandLine.hasSwitch('remote-debugging-port'))
    console.log('STAGE6 PASS review')
    app.quit()
    return
  }
  if (!installed) await terminalCheck(runtime.terminalExecutionAdapter, wait, PROFILE)
  const saved = path.join(PROFILE, 'fixture.json')
  const file = path.join(PROFILE, 'workspace', 'offline.txt')
  let blank
  if (MODE === 'dev' && process.env.WITH_BLANK === '1') {
    await host.webContents.executeJavaScript("document.querySelector('.activity-all').click()")
    await host.webContents.executeJavaScript(
      `document.querySelector('.cap-directory .activity-bar-icon[aria-label="浏览器"]').click(); true`,
    )
    await wait(async () => {
      const id = await host.webContents.executeJavaScript(
        `document.querySelector('.browser-new-tab') && document.querySelector('.tab.active[data-workbench-tab-id]')?.dataset.workbenchTabId`,
      )
      const identity = id && manager.getViewRuntimeIdentity(id)
      if (!identity) return false
      blank = webContents.fromId(identity.webContentsId)
      return !!blank
    }, 'new tab not ready')
    assert.equal(blank.getURL(), '')
  }
  const previous = legacy && !seed ? JSON.parse(fs.readFileSync(saved, 'utf8')) : null
  const tabId = previous?.tabId ?? (await manager.openWorkspaceTab(workspaceKey, ORIGIN + '/form'))
  const show = async (id = tabId) => {
    await wait(
      () =>
        host.webContents.executeJavaScript(`(()=>{
      const tab=document.querySelector('[data-workbench-tab-id="${id}"]')
      const button=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='查看网页')
      const target=tab||button
      target?.click()
      return !!target
    })()`),
      'no workbench control to show web page',
    )
    await wait(() => manager.isViewVisible(id), 'workbench tab not shown')
  }
  if (seed) await show()
  if (previous) {
    await wait(
      () =>
        manager.getViewRuntimeIdentity(tabId) ||
        host.webContents.executeJavaScript(
          `!!document.querySelector('[data-workbench-tab-id="${tabId}"]')`,
        ),
      'tab history not restored',
    )
    if (!manager.isViewVisible(tabId)) await show()
    assert.equal(manager.getViewProfileId(tabId), previous.profileId)
  }
  const identity = manager.getViewRuntimeIdentity(tabId)
  const wc = webContents.fromId(identity.webContentsId)
  await wait(
    () => wc.getURL() === ORIGIN + '/form' && !wc.isLoading() && !wc.debugger.isAttached(),
    'manual load',
  )
  assert(wc.session.storagePath.startsWith(PROFILE + '/'))
  const stamp = await wc.executeJavaScript(
    "document.querySelector('input').value='manual'; window.stamp",
  )
  assert(stamp)
  idle()
  console.log('STAGE6 manual ready', MODE)
  if (installed) {
    const store = runtime.webAffairService
    const meta = JSON.parse(fs.readFileSync(path.join(PROFILE, 'recovery.json'), 'utf8'))
    const state = store
      .getProjectSnapshot(meta.workspaceId)
      .data.affairs.find((x) => x.id === meta.args[0])?.articlePublishing
    assert.equal(state?.publication.status, 'result-unknown')
    assert.equal(state.sideEffects.at(-1).key, meta.key)
    assert.equal(state.sideEffects.at(-1).status, 'result-unknown')
    assert.equal(
      (
        await store.reserveArticlePublishingSideEffect(
          ...meta.args,
          'publish',
          'retry',
          meta.taskId,
          meta.workspaceId,
        )
      ).success,
      false,
    )
    assert.equal(fs.readFileSync(path.join(PROFILE, 'workspace/reset.md'), 'utf8'), '# Article')
    assert.equal(
      runtime.webResourceService.resolveAccountIdByProfile(meta.profileId),
      meta.resources.accounts[0].id,
    )
    if (seed) {
      await manager.navigate(tabId, ORIGIN + '/history')
      await manager.navigate(tabId, ORIGIN + '/form')
      assert.equal(wc.getURL(), ORIGIN + '/form')
      await wc.executeJavaScript("localStorage.setItem('prior','original')")
      await wc.session.cookies.set({
        url: ORIGIN,
        name: 'fixture',
        value: 'offline',
        httpOnly: true,
        expirationDate: Date.now() / 1000 + 3600,
      })
      await wc.session.cookies.flushStore()
      wc.session.flushStorageData()
      fs.writeFileSync(
        path.join(PROFILE, 'prior.json'),
        JSON.stringify({ tabId, profileId: manager.getViewProfileId(tabId) }),
      )
    } else {
      const prior = JSON.parse(fs.readFileSync(path.join(PROFILE, 'prior.json'), 'utf8'))
      if (!manager.getViewRuntimeIdentity(prior.tabId)) await show(prior.tabId)
      assert.equal(manager.getViewProfileId(prior.tabId), prior.profileId)
      const original = webContents.fromId(manager.getViewRuntimeIdentity(prior.tabId).webContentsId)
      await wait(
        () => original.getURL() === ORIGIN + '/form' && !original.isLoading(),
        'prior page not restored',
      )
      assert(original.session.storagePath.startsWith(PROFILE + '/'))
      assert.equal(await original.executeJavaScript("localStorage.getItem('prior')"), 'original')
      for (const [method, route] of [
        ['goBack', '/history'],
        ['goForward', '/form'],
      ]) {
        manager[method](prior.tabId)
        await wait(
          () => original.getURL() === ORIGIN + route && !original.isLoading(),
          'restored navigation failed: ' + method,
        )
        assert.equal(manager.getViewProfileId(prior.tabId), prior.profileId)
        assert.equal(await original.executeJavaScript("localStorage.getItem('prior')"), 'original')
      }
      console.log('STAGE6 restored history back and forward', MODE)
      assert.equal(
        await original.executeJavaScript("fetch('/identity').then(r=>r.text())"),
        'known',
      )
      // openWorkspaceTab explicitly allocates an isolated task draft, even for the same URL.
      assert.notEqual(manager.getViewProfileId(tabId), prior.profileId)
      assert.notEqual(wc.session, original.session)
      assert.equal(await wc.executeJavaScript("localStorage.getItem('prior')"), null)
      assert.equal(await wc.executeJavaScript("fetch('/identity').then(r=>r.text())"), 'unknown')
      if (previous && !manager.isViewVisible(tabId)) await show()
    }
    console.log(
      'STAGE6 verified session, prior tab, profile, original draft and unknown transaction',
      MODE,
    )
  }
  if (broken) {
    assert(!bridge && runtime.capabilities.get('browser').state === 'failed')
    assert(!tools.getAllTools().some((t) => t.name === 'browser_click'))
    assert.equal(await wc.executeJavaScript('document.querySelector("input").value'), 'manual')
    assert.equal(runtime.capabilities.get('editor').state, 'ready')
  } else if (legacy) {
    assert(bridge.isConnected() && !bridge.onDemand && fs.existsSync(portFile))
    if (!seed) {
      const record = runtime.browserDownloadStore
        .listDownloads()
        .find((item) => item.id === previous.downloadId)
      assert.equal(record?.savedPath, file)
      assert.equal(fs.readFileSync(file, 'utf8'), 'offline-file')
      assert.equal(await wc.executeJavaScript('localStorage.getItem("offline")'), 'saved')
    }
  } else {
    assert(bridge.availableOnDemand)
    const conversationId = await host.webContents.executeJavaScript(
      `document.querySelector('[data-agent-command-conversation]')?.getAttribute('data-agent-command-conversation')`,
    )
    const context = {
      conversationId: conversationId || randomUUID(),
      agentRunId: randomUUID(),
      workspaceKey,
    }
    const task = tasks.startTask({
      tabId,
      goal: 'Offline smoke',
      correlation: {
        ...context,
        agentSessionRef: null,
        profileId: manager.getViewProfileId(tabId),
        browserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
        webContentsId: wc.id,
      },
    })
    const token = tools.createToolSession(context)
    const call = async (name, args = {}) => {
      console.log(
        'STAGE6 MCP',
        name,
        manager.isViewVisible(tabId),
        runtime.permissionManager.getMode(),
      )
      const res = await fetch('http://127.0.0.1:' + tools.getPort() + '/mcp?session=' + token, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'browser_' + name, arguments: args },
        }),
        signal: AbortSignal.timeout(16000),
      })
      const { result } = await res.json()
      console.log('STAGE6 result', name, !!result, !result?.isError)
      assert(result && !result.isError, name + ' ' + result?.content?.[0]?.text?.slice(0, 140))
      return JSON.parse(result.content[0].text)
    }
    try {
      const beforeFocus = webContents.getFocusedWebContents()
      const beforeActive = manager.getActiveViewId()
      await call('title')
      assert.equal(bridge.getConnectionDiagnostics().pageCount, 1)
      await call('fill', { selector: '#field', value: 'offline' })
      assert(!manager.isViewVisible(tabId))
      await call('click', { selector: '#submit' })
      await wait(
        () => wc.executeJavaScript('document.querySelector("output").textContent==="ok"'),
        'server receipt missing',
      )
      assert.equal(webContents.getFocusedWebContents(), beforeFocus)
      assert.equal(manager.getActiveViewId(), beforeActive)
      if (!installed) {
        await wc.executeJavaScript(`(() => {
          const button = document.createElement('button')
          button.textContent = 'Details'
          button.id = 'question'
          button.style.cssText = 'position:fixed;left:20px;top:60px;z-index:10000'
          button.onclick = () => { window.answer = confirm('offline') }
          document.body.append(button)
        })()`)
        let blurred = false
        const onBlur = () => {
          blurred = true
        }
        host.on('blur', onBlur)
        try {
          await assert.rejects(call('click', { selector: '#question' }), /结果未知/)
        } finally {
          host.off('blur', onBlur)
        }
        assert.equal(await wc.executeJavaScript('window.answer'), false)
        assert.equal(tasks.getTask(task.id).status, 'paused')
        assert(!blurred, 'background dialog took window focus')
        assert.equal(webContents.getFocusedWebContents()?.id, beforeFocus?.id)
        assert.equal(manager.getActiveViewId(), beforeActive)
        idle()
      }
      await show()
      if (!installed) {
        const ui = (code) => host.webContents.executeJavaScript(code)
        await wait(
          () => ui('!!document.querySelector(".browser-task-controls.paused .task-info")'),
          'no paused task control',
        )
        await ui('document.querySelector(".browser-task-controls.paused .task-info").click()')
        await wait(
          () =>
            ui(
              'document.querySelector(".browser-action-panel")?.innerText.includes("已取消后台网页对话框")',
            ),
          'no dialog handoff reason',
        )
        await ui('document.querySelector(".browser-action-footer button:last-child").click()')
        await wait(() => tasks.getTask(task.id).status === 'running', 'handoff not resumed')
        assert.equal((await call('input_value', { selector: '#field' })).value, 'offline')
        console.log('STAGE6 background dialog, visible reason, resumed observation')
      }
      const binding = bridge.getGrantedViewBinding(tabId, tasks.getTaskAutomationSignal(task.id))
      wc.debugger.detach()
      await wait(() => binding.page.isClosed(), 'unexpected detach not observed')
      await call('title')
      assert(
        bridge.getGrantedViewBinding(tabId, tasks.getTaskAutomationSignal(task.id)).generation >
          binding.generation,
      )
      assert.equal(await wc.executeJavaScript('window.stamp'), stamp)
      if (blank) {
        assert.equal(blank.getURL(), '')
        assert(!blank.debugger.isAttached())
        console.log('STAGE6 restored task without navigating or attaching blank tab')
      }
      assert.equal(await wc.executeJavaScript("document.querySelector('input').value"), 'manual')
      await wc.executeJavaScript("localStorage.setItem('offline','saved')")
      wc.session.flushStorageData()
      const current = bridge.getGrantedViewBinding(tabId, tasks.getTaskAutomationSignal(task.id))
      const pending = bridge.waitForDownload(current.page, 8000)
      wc.downloadURL(ORIGIN + '/download')
      const record = await pending
      await bridge.saveDownload(current.page, record.id, file)
      assert.equal(fs.readFileSync(file, 'utf8'), 'offline-file')
      fs.writeFileSync(
        saved,
        JSON.stringify({
          tabId,
          profileId: manager.getViewProfileId(tabId),
          downloadId: record.id,
        }),
      )
      if (!installed) await controlCheck({ host, wc, tasks, task, call, wait, idle })
    } finally {
      tools.releaseToolSession(token)
      if (tasks.getTask(task.id)?.status === 'running') tasks.finishTask(task.id)
    }
    await wait(() => !wc.debugger.isAttached(), 'debugger not released')
    idle()
  }
  if (!installed && MODE === 'rollback') {
    await checkModeSettings(host, wait, 'legacy-cdp', 'on-demand')
    assert(
      bridge.isConnected() &&
        !bridge.onDemand &&
        app.commandLine.hasSwitch('remote-debugging-port'),
    )
  }
  console.log('STAGE6 PASS', MODE)
  app.quit()
}

function boot() {
  const { app } = require('electron')
  const { PROFILE, ORIGIN } = process.env
  assert.match(PROFILE, /^\/private\/tmp\/studio-wb-\w+\/profile-\w+$/)
  installOfflineGuard(PROFILE, ORIGIN)
  globalThis.offlineWorkbench = (runtime) =>
    exercise(runtime).catch((error) => {
      console.error('STAGE6 ERROR', error.stack)
      app.exit(1)
    })
  process.on('unhandledRejection', (e) =>
    console.error('STAGE6 rejection', e?.stack?.slice(0, 370)),
  )
  process.on('uncaughtException', (e) => {
    console.error('STAGE6 crash', e.stack)
    app.exit(1)
  })
  require(process.env.INSTALLED === '1' ? './main/index.js' : './out/main/index.js')
}

function installOfflineGuard(PROFILE, ORIGIN) {
  const { app } = require('electron')
  assert.equal(fs.realpathSync(require('node:os').homedir()), fs.realpathSync(PROFILE))
  assert.match(ORIGIN, /^http:\/\/127\.0\.0\.1:\d+$/)
  for (const name of [
    'home',
    'appData',
    'userData',
    'sessionData',
    'downloads',
    'documents',
    'desktop',
    'crashDumps',
  ])
    app.setPath(name, PROFILE)
  app.setAppLogsPath(PROFILE)
  // Test process only. Keep Chromium's renderer sandbox, and deny Node connections
  // outside loopback and launch of any local CLI, including logged-in Agent CLIs.
  const net = require('node:net')
  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0]
    const host = typeof options === 'object' ? options.host : args[1]
    if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
      process.nextTick(() => this.destroy(new Error('Offline fixture')))
      return this
    }
    return connect.apply(this, args)
  }
  const cp = require('node:child_process')
  for (const name of [
    'spawn',
    'exec',
    'execFile',
    'spawnSync',
    'execSync',
    'execFileSync',
    'fork',
  ]) {
    cp[name] = () => {
      throw new Error('CLI disabled in offline fixture')
    }
  }
  require('node:module').syncBuiltinESMExports()
  require('electron').shell.openExternal = async () => {
    throw new Error('external URLs disabled')
  }
  app.on('session-created', (s) =>
    s.webRequest.onBeforeRequest(({ url }, cb) => {
      cb({ cancel: /^(https?|wss?):/i.test(url) && !url.startsWith(ORIGIN + '/') })
    }),
  )
}

async function run() {
  const root = fs.mkdtempSync('/private/tmp/studio-wb-')
  console.log('Temporary root', root)
  const electron = require('electron')
  const installed = process.argv.includes('--installed')
  const writes = []
  const server = require('node:http').createServer(async (req, res) => {
    if (req.url === '/identity')
      return res.end(
        req.headers.cookie?.split('; ').includes('fixture=offline') ? 'known' : 'unknown',
      )
    if (req.method !== 'GET' && req.url !== '/record') {
      writes.push('unexpected')
      return res.destroy()
    }
    if (req.url === '/download') {
      res.setHeader('Content-Disposition', 'attachment; filename="offline.txt"')
      return res.end('offline-file')
    }
    if (req.url === '/record' && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) body += chunk
      writes.push(body)
      return res.end('ok')
    }
    res.setHeader('Content-Type', 'text/html')
    res.end(`<!doctype html><title>Offline</title><input><input id=field><button id=submit>Record</button><output></output>
    <script>window.stamp=crypto.randomUUID();document.querySelector('button').onclick=async()=>document.querySelector('output').textContent=await(await fetch('/record',{method:'POST',body:document.querySelector('#field').value})).text()</script>`)
  })
  try {
    const appDir = path.join(root, 'app')
    fs.mkdirSync(appDir)
    if (!installed)
      fs.symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'), 'dir')
    fs.copyFileSync(__filename, path.join(appDir, 'index.cjs'))
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({
        name: 'studio-offline',
        version: require('../package.json').version,
        main: 'index.cjs',
      }),
    )
    if (!installed) {
      execFileSync(
        'node_modules/.bin/electron-vite',
        ['build', '--outDir', path.join(appDir, 'out'), '--logLevel', 'error'],
        { stdio: 'inherit' },
      )
      const entry = path.join(appDir, 'out/main/index.js')
      const code = fs.readFileSync(entry, 'utf8')
      const marker = 'await bootstrapRuntime(runtime, windowOptions);'
      assert.equal(code.split(marker).length, 2, 'unexpected entry')
      fs.writeFileSync(
        entry,
        code.replace(marker, marker + ' globalThis.offlineWorkbench(runtime);'),
      )
      console.log('STAGE6 default build')
    }
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    const profile = () => {
      const dir = fs.mkdtempSync(path.join(root, 'profile-'))
      const workspace = path.join(dir, 'workspace')
      fs.mkdirSync(workspace)
      fs.writeFileSync(
        path.join(dir, 'settings.json'),
        JSON.stringify({
          lastWorkspacePath: workspace,
          recentWorkspacePaths: [workspace],
          componentSetupPageSeenVersion: 99,
          permissionMode: 'auto',
        }),
      )
      return dir
    }
    const fixture = profile()
    const test = async (mode, dir, exe = electron) => {
      const args = [
        '--user-data-dir=' + dir,
        '--no-proxy-server',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ]
      if (exe === electron) args.push(appDir)
      const child = spawn(exe, args, {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          SHELL: '/bin/sh',
          CODEX_HOME: path.join(dir, 'codex'),
          CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          HOME: dir,
          TMPDIR: dir,
          CFFIXED_USER_HOME: dir,
          LANG: 'en_US.UTF-8',
          PROFILE: dir,
          MODE: mode,
          WITH_BLANK: process.argv.includes('--with-blank') ? '1' : '0',
          INSTALLED: installed ? '1' : '0',
          ORIGIN: origin,
          CCLINK_STUDIO_TEST_USER_DATA_PATH: dir,
          CCLINK_STUDIO_PACKAGED_SMOKE: '1',
        },
      })
      console.log('Started', mode, child.pid)
      const before = writes.length
      let log = ''
      const priorPort =
        installed && mode === 'packaged'
          ? Number(fs.readFileSync(path.join(dir, 'prior.port'), 'utf8').split('\n')[0])
          : null
      const listening = new Set()
      let samples = 0
      const monitor =
        priorPort &&
        setInterval(() => {
          const result = require('node:child_process').spawnSync(
            '/usr/sbin/lsof',
            ['-nP', '-a', '-p', String(child.pid), '-iTCP', '-sTCP:LISTEN', '-Fn'],
            { encoding: 'utf8' },
          )
          if (result.status !== 0) return
          samples++
          for (const match of result.stdout.matchAll(/^n.*:(\d+)$/gm))
            listening.add(Number(match[1]))
        }, 160)
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (b) => {
          log = (log + b).slice(-64000)
        })
      const timeout = setTimeout(() => child.kill('SIGKILL'), 50000)
      try {
        const [code] = await once(child, 'close')
        for (const line of log.split('\n').filter((line) => line.startsWith('STAGE6')))
          console.log(line)
        if (code !== 0 || !log.includes('STAGE6 PASS ' + mode)) {
          console.log(
            log
              .split('\n')
              .filter((l) => /PermissionManager|sandbox|error|失败|denied|^ +at |STAGE6/i.test(l))
              .slice(-25)
              .join('\n')
              .slice(-3200),
          )
          throw new Error('Workbench ' + mode + ' failed ' + code)
        }
        if (priorPort) {
          assert(samples > 0 && listening.size > 0)
          assert(!listening.has(priorPort))
          assert(!log.includes('DevTools listening'))
          console.log('STAGE6 no prior listener or new CDP announcement', samples)
        }
        assert.deepEqual(
          writes.slice(before),
          ['dev', 'packaged'].includes(mode) ? ['offline'] : [],
        )
      } finally {
        clearInterval(monitor)
        clearTimeout(timeout)
        if (child.pid && child.exitCode === null && !child.signalCode) {
          child.kill('SIGKILL')
          await once(child, 'close')
        }
      }
    }
    const seedData = async (dir, projectId) =>
      require('./browser-on-demand-smoke.cjs')((source) => {
        const originalId = JSON.parse(
          fs.readFileSync(path.join(source, 'recovery.json'), 'utf8'),
        ).workspaceId
        const workspace = path.join(dir, 'workspace')
        const copy = (name, target) => {
          const file = path.join(dir, target)
          fs.mkdirSync(path.dirname(file), { recursive: true })
          fs.writeFileSync(
            file,
            fs
              .readFileSync(path.join(source, name), 'utf8')
              .replaceAll(source, workspace)
              .replaceAll(originalId, projectId ?? originalId),
          )
        }
        copy('reset.md', 'workspace/reset.md')
        copy('reset.md.json', 'web-affairs/web-affairs.json')
        copy('recovery.json', 'recovery.json')
        const meta = JSON.parse(fs.readFileSync(path.join(dir, 'recovery.json'), 'utf8'))
        fs.mkdirSync(path.join(dir, 'web-resources'), { recursive: true })
        fs.writeFileSync(
          path.join(dir, 'web-resources/web-resources.json'),
          JSON.stringify(meta.resources),
        )
      })
    if (installed) {
      const install = require('./browser-on-demand-install.cjs')
      const prior = install(root, true)
      await seedData(fixture)
      await test('seed', fixture, prior.exe)
      const port = path.join(fixture, 'DevToolsActivePort')
      const old = path.join(fixture, 'prior.port')
      fs.copyFileSync(port, old)
      const modified = fs.statSync(port).mtimeMs
      const candidate = install(root, false)
      await test('packaged', fixture, candidate.exe)
      assert.equal(fs.statSync(port).mtimeMs, modified)
      assert(fs.readFileSync(port).equals(fs.readFileSync(old)))
      prior.verify()
      await test('rollback', fixture, prior.exe)
      prior.verify()
      candidate.verify()
      return
    }
    await test('dev', fixture)
    if (process.argv.includes('--dev-only')) return
    // Restore the synthetic transaction through the workbench's normal project and Tab readers.
    const stateRoot = path.join(fixture, 'workspace/.cclink-studio/state')
    const states = fs.readdirSync(stateRoot).filter((f) => f.endsWith('.json'))
    assert.equal(states.length, 1)
    const statePath = path.join(stateRoot, states[0])
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    await seedData(fixture, state.projectId)
    const { args } = JSON.parse(fs.readFileSync(path.join(fixture, 'recovery.json'), 'utf8'))
    state.snapshot.sections.tabs.tabs.push({
      id: 'fixture-review',
      title: 'Offline review',
      icon: '📰',
      type: 'article-publishing',
      workspaceRef: { kind: 'local', path: path.join(fixture, 'workspace') },
      articlePublishing: { affairId: args[0] },
    })
    fs.writeFileSync(statePath, JSON.stringify(state))
    await test('review', fixture)
    if (process.argv.includes('--review-only')) return
    const dest = path.join(root, 'Offline.app')
    fs.cpSync(path.resolve(path.dirname(electron), '../..'), dest, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (p) => path.basename(p) !== 'default_app.asar',
    })
    fs.symlinkSync(
      path.resolve('node_modules'),
      path.join(dest, 'Contents/Resources/node_modules'),
      'dir',
    )
    const builder = createRequire(
      require.resolve('app-builder-lib', { paths: [require.resolve('electron-builder')] }),
    )
    fs.cpSync(
      path.dirname(require.resolve('playwright-core/package.json')),
      path.join(appDir, 'node_modules/playwright-core'),
      { recursive: true },
    )
    const pack = () =>
      builder('@electron/asar').createPackage(
        appDir,
        path.join(dest, 'Contents/Resources/app.asar'),
      )
    await pack()
    const binary = path.join(dest, 'Contents/MacOS/Offline')
    fs.renameSync(path.join(dest, 'Contents/MacOS/Electron'), binary)
    execFileSync('/usr/bin/plutil', [
      '-replace',
      'CFBundleExecutable',
      '-string',
      'Offline',
      path.join(dest, 'Contents/Info.plist'),
    ])
    await test('packaged', profile(), binary)
    const entry = path.join(appDir, 'out/main/index.js')
    const normal = fs.readFileSync(entry, 'utf8')
    for (const [mode, marker, change] of [
      ['missing', '"playwright-core/lib/coreBundle"', '"playwright-core/lib/missingFixture"'],
      [
        'incompatible',
        'const SUPPORTED_VERSION = "1.60.0"',
        'const SUPPORTED_VERSION = "0.0.0-fixture"',
      ],
      [
        'incompatible-dialog',
        `const SUPPORTED_DIALOG_ELECTRON = "${require('electron/package.json').version}"`,
        'const SUPPORTED_DIALOG_ELECTRON = "0.0.0-fixture"',
      ],
    ]) {
      assert.equal(normal.split(marker).length, 2)
      fs.writeFileSync(entry, normal.replace(marker, change))
      await pack()
      await test(mode, profile(), binary)
    }
    fs.writeFileSync(entry, normal)
    await test('rollback', fixture)
    const port = path.join(fixture, 'DevToolsActivePort')
    if (fs.existsSync(port)) fs.copyFileSync(port, path.join(fixture, 'prior.port'))
    await test('restored', fixture)
  } finally {
    server.closeAllConnections()
    server.close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 })
    assert(!fs.existsSync(root))
    console.log('Removed', root)
  }
}

if (process.versions.electron && process.env.PROFILE && process.env.MODE) boot()
else if (require.main !== module || process.versions.electron) module.exports = installOfflineGuard
else
  run().catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
