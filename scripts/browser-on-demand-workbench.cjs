/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Node driver and disposable Electron entry. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { once } = require('node:events')
const { createRequire } = require('node:module')
const { spawn, execFileSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { randomUUID } = require('node:crypto')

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
  const legacy = MODE === 'rollback'
  const broken = MODE === 'missing' || MODE === 'incompatible'
  assert.equal(app.getPath('userData'), PROFILE)
  assert.equal(app.isPackaged, MODE === 'packaged' || broken)
  if (app.isPackaged)
    assert(require.resolve('playwright-core/package.json').startsWith(app.getAppPath() + '/'))
  assert.equal(app.commandLine.hasSwitch('remote-debugging-port'), legacy)
  const portFile = path.join(PROFILE, 'DevToolsActivePort')
  const idle = () => {
    if (legacy) return
    assert(!fs.existsSync(portFile))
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
  const saved = path.join(PROFILE, 'fixture.json')
  const file = path.join(PROFILE, 'workspace', 'offline.txt')
  const previous = legacy ? JSON.parse(fs.readFileSync(saved, 'utf8')) : null
  const tabId = previous?.tabId ?? (await manager.openWorkspaceTab(workspaceKey, ORIGIN + '/form'))
  const show = async () => {
    await wait(
      () =>
        host.webContents.executeJavaScript(`(()=>{
      const tab=document.querySelector('[data-workbench-tab-id="${tabId}"]')
      const button=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='查看网页')
      const target=tab||button
      target?.click()
      return !!target
    })()`),
      'no workbench control to show web page',
    )
    await wait(() => manager.isViewVisible(tabId), 'workbench tab not shown')
  }
  if (legacy) {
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
  if (broken) {
    assert(!bridge && runtime.capabilities.get('browser').state === 'failed')
    assert(!tools.getAllTools().some((t) => t.name === 'browser_click'))
    assert.equal(await wc.executeJavaScript('document.querySelector("input").value'), 'manual')
    assert.equal(runtime.capabilities.get('editor').state, 'ready')
  } else if (legacy) {
    assert(bridge.isConnected() && !bridge.onDemand && fs.existsSync(portFile))
    const record = runtime.browserDownloadStore
      .listDownloads()
      .find((item) => item.id === previous.downloadId)
    assert.equal(record?.savedPath, file)
    assert.equal(fs.readFileSync(file, 'utf8'), 'offline-file')
    assert.equal(await wc.executeJavaScript('localStorage.getItem("offline")'), 'saved')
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
      await show()
      const binding = bridge.getGrantedViewBinding(tabId, tasks.getTaskAutomationSignal(task.id))
      wc.debugger.detach()
      await wait(() => binding.page.isClosed(), 'unexpected detach not observed')
      await call('title')
      assert(
        bridge.getGrantedViewBinding(tabId, tasks.getTaskAutomationSignal(task.id)).generation >
          binding.generation,
      )
      assert.equal(await wc.executeJavaScript('window.stamp'), stamp)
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
    } finally {
      tools.releaseToolSession(token)
      tasks.finishTask(task.id)
    }
    await wait(() => !wc.debugger.isAttached(), 'debugger not released')
    idle()
  }
  console.log('STAGE6 PASS', MODE)
  app.quit()
}

function boot() {
  const { app } = require('electron')
  const { PROFILE, ORIGIN } = process.env
  assert.match(PROFILE, /^\/private\/tmp\/studio-wb-\w+\/profile-\w+$/)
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
  assert.equal(require('node:os').homedir(), PROFILE)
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
  require('./out/main/index.js')
}

async function run() {
  const root = fs.mkdtempSync('/private/tmp/studio-wb-')
  console.log('Temporary root', root)
  const electron = require('electron')
  const writes = []
  const server = require('node:http').createServer(async (req, res) => {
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
    const build = (legacy = false) => {
      execFileSync(
        'node_modules/.bin/electron-vite',
        [
          'build',
          '--outDir',
          path.join(appDir, 'out'),
          '--logLevel',
          'error',
          ...(legacy ? [] : ['--config', 'scripts/vite/browser-on-demand.config.ts']),
        ],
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
      console.log('STAGE6 build', legacy ? 'legacy' : 'candidate')
    }
    build()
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
          permissionMode: 'auto-except-destructive',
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
          ORIGIN: origin,
          CCLINK_STUDIO_TEST_USER_DATA_PATH: dir,
          CCLINK_STUDIO_PACKAGED_SMOKE: '1',
        },
      })
      console.log('Started', mode, child.pid)
      const before = writes.length
      let log = ''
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
        assert.deepEqual(
          writes.slice(before),
          ['dev', 'packaged'].includes(mode) ? ['offline'] : [],
        )
      } finally {
        clearTimeout(timeout)
        if (child.pid && child.exitCode === null && !child.signalCode) {
          child.kill('SIGKILL')
          await once(child, 'close')
        }
      }
    }
    await test('dev', fixture)
    if (process.argv.includes('--dev-only')) return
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
    ]) {
      assert.equal(normal.split(marker).length, 2)
      fs.writeFileSync(entry, normal.replace(marker, change))
      await pack()
      await test(mode, profile(), binary)
    }
    build(true)
    await test('rollback', fixture)
  } finally {
    server.closeAllConnections()
    server.close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 })
    assert(!fs.existsSync(root))
    console.log('Removed', root)
  }
}

if (process.versions.electron) boot()
else
  run().catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
