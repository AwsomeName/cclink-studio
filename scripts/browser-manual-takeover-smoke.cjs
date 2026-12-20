// Local Electron fixture. All downloads and browser data live in the disposable profile.
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS loads the isolated Electron fixture before app.ready. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createRequire } = require('node:module')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
function launch() {
  const root = fs.mkdtempSync('/private/tmp/studio-manual-')
  console.log('Temporary profile', root)
  try {
    fs.cpSync(
      path.dirname(require.resolve('playwright-core/package.json')),
      path.join(root, 'node_modules/playwright-core'),
      { recursive: true },
    )
    createRequire(require.resolve('vite'))('esbuild').buildSync({
      stdin: {
        contents: [
          'mcp/modules/browser/index',
          'browser/browser-manager',
          'browser/browser-task-runtime',
          'playwright/playwright-bridge',
          'runtime/app-lifecycle',
          'playwright/browser-automation-mode',
          'cdp/cdp-port-discovery',
        ]
          .map((file) => "export * from './src/main/" + file + "'")
          .join('\n'),
        resolveDir: process.cwd(),
      },
      platform: 'node',
      bundle: true,
      format: 'cjs',
      external: ['electron', 'playwright-core'],
      outfile: path.join(root, 'fixture.cjs'),
    })
    const r = spawnSync(require('electron'), [__filename], {
      stdio: 'inherit',
      timeout: 75000,
      killSignal: 'SIGKILL',
      env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, PROFILE: root },
    })
    assert.equal(r.status, 0, String(r.error || r.signal))
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    assert(!fs.existsSync(root))
    console.log('Removed', root)
  }
}
async function within(p, label, ms = 3500) {
  let timeout
  try {
    return await Promise.race([
      p,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error('Timed out: ' + label)), ms)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}
async function run() {
  const { app, BrowserWindow } = require('electron')
  const root = process.env.PROFILE
  assert.match(root, /^\/private\/tmp\/studio-manual-\w+$/)
  for (const key of ['userData', 'sessionData', 'downloads', 'crashDumps']) app.setPath(key, root)
  app.setAppLogsPath(root)
  const {
    BrowserToolModule,
    BrowserManager,
    BrowserTaskRuntime,
    PlaywrightBridge,
    configureAppCommandLine,
    initializeBrowserAutomationMode,
    discoverCdpPort,
  } = require(path.join(root, 'fixture.cjs'))
  // This legacy bridge fixture explicitly needs CDP. Default-mode checks live in browser-on-demand-smoke.
  fs.writeFileSync(
    path.join(root, 'settings.json'),
    JSON.stringify({ browserAutomationMode: 'legacy-cdp' }),
  )
  initializeBrowserAutomationMode(root)
  configureAppCommandLine(app)
  await app.whenReady()
  let visits = 0
  const server = require('node:http').createServer((req, res) => {
    console.log('Request', req.url)
    if (req.url === '/letter.doc') {
      res.writeHead(200, {
        'Content-Disposition': 'attachment; filename="letter.doc"',
        'Content-Type': 'application/msword',
      })
      res.end('fake document')
      return
    }
    if (req.url === '/') visits++
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(`<style>body{margin:0}button,input{width:300px;height:50px;display:block}</style>
    <input id="draft"><button onclick="window.open('/letter.doc')">下载</button>
    <button id="authorization" onclick="window.open('/child')">添加授权书</button>
    <button onclick="document.title='clicked'">继续</button>`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const host = new BrowserWindow({
    width: 750,
    height: 500,
    show: false,
    title: 'Manual takeover smoke',
  })
  await host.loadURL('about:blank')
  host.show()
  const runtime = new BrowserTaskRuntime(host)
  const bridge = new PlaywrightBridge(
    null,
    null,
    (id) => runtime.getActiveTaskForTab(id)?.status === 'running',
  )
  await bridge.connect(await discoverCdpPort())
  const manager = new BrowserManager(host)
  manager.attachTaskRuntime(runtime)
  manager.attachPlaywright(bridge)

  manager.updateBounds({ x: 0, y: 0, width: 700, height: 400 })
  await manager.createView('source', origin + '/', { profileId: 'test' })
  const wc = manager.views.get('source').view.webContents
  const loaded = once(wc, 'did-finish-load')
  manager.setRendererProjectionActive('source')
  await within(loaded, 'form load', 9000)
  await manager.ensurePlaywrightPage('source')
  const page = bridge.getPageById('source')

  const context = { conversationId: 'test', agentRunId: 'run', workspaceKey: null }
  const task = runtime.startTask({
    tabId: 'source',
    goal: 'test',
    correlation: { ...context, profileId: 'test', agentSessionRef: null },
  })
  const tools = new BrowserToolModule(bridge, runtime, manager, {
    resolveAccountIdByProfile: () => null,
  })
  await tools.execute('browser_fill', { selector: '#draft', value: 'initial' }, context)
  assert(bridge.canHandleDialog(page))
  await assert.rejects(
    tools.execute('browser_click', { selector: '#authorization' }, context),
    /敏感最终动作.*添加授权书/,
  )
  assert.equal(manager.views.size, 1)
  assert.equal(bridge.canHandleDialog(page), false)
  await assert.rejects(
    tools.execute('browser_fill', { selector: '#draft', value: 'blocked' }, context),
    /paused/,
  )
  assert.equal(await wc.executeJavaScript('draft.value'), 'initial')
  const sample = async (label) => {
    const image = await within(wc.capturePage(), 'capture')
    const data = image.toBitmap()
    let yellow = 0
    for (let i = 0; i < data.length; i += 4)
      if (data[i + 2] > 240 && data[i + 1] > 235 && data[i] < 225) yellow++
    assert(data.length > 0)
    assert.equal(data.at(-2), 255, label + ' dimmed')
    assert(yellow < 100, label + ' debugger banner')
  }
  await sample('initial')
  const click = (y) => {
    wc.sendInputEvent({ type: 'mouseMove', x: 75, y })
    for (const type of ['mouseDown', 'mouseUp'])
      wc.sendInputEvent({ type, x: 75, y, button: 'left', clickCount: 1 })
  }
  const download = new Promise((resolve) =>
    wc.session.once('will-download', (_, item, source) => {
      console.log('download from', source.id)
      item.setSavePath(path.join(root, 'letter.doc'))
      item.once('done', (_, state) => resolve(state))
    }),
  )
  const popup = async (y) => {
    click(y)
    await within(
      (async () => {
        while (manager.views.size === 1) await delay(20)
      })(),
      'popup',
    )
    const [id, entry] = Array.from(manager.views.entries())[1]
    console.log('popup', entry.view.webContents.id, entry.popup.disposition)
    manager.acceptPopup(id)
    assert.equal(entry.popup.disposition, 'foreground-tab')
    manager.setRendererProjectionActive(id)
    return id
  }
  const first = await popup(125)
  await manager.ensurePlaywrightPage(first)
  manager.setRendererProjectionActive('source')
  manager.destroyView(first)
  await delay(300)
  await sample('after first')
  const id = await popup(75)
  assert.equal(await within(download, 'download'), 'completed')
  assert.equal(fs.readFileSync(path.join(root, 'letter.doc'), 'utf8'), 'fake document')
  manager.setRendererProjectionActive('source')
  const check = async () => {
    await delay(650)
    await sample('before click')
    click(175)
    await delay(200)
    await sample('after click')
    assert.equal(await within(wc.executeJavaScript('document.title'), 'click'), 'clicked')
    await wc.executeJavaScript('document.title="reset"')
    console.log('source responsive')
  }
  await check()
  manager.destroyView(id)
  await check()
  runtime.resumeTask(task.id)
  runtime.markReobserved(task.id)
  runtime.pauseTask(task.id)
  const child = await popup(125)
  await manager.ensurePlaywrightPage(child)
  manager.setRendererProjectionActive('source')
  await check()
  manager.destroyView(child)
  await check()
  click(25)
  await delay(80)
  await wc.insertText('manual')
  const draft = await wc.executeJavaScript('draft.value')
  assert(draft.includes('manual') && draft.replace('manual', '') === 'initial')
  assert.equal(visits, 1)
  assert.equal(runtime.getTask(task.id).status, 'paused')
  runtime.resumeTask(task.id)
  assert(bridge.canHandleDialog(page))
  assert.equal(await page.inputValue('#draft'), draft)
  await bridge.disconnect()
  manager.destroy()
  host.destroy()
  server.close()
  console.log('PASS')
}
if (process.versions.electron)
  run().then(
    () => require('electron').app.exit(0),
    (e) => {
      console.error(e)
      require('electron').app.exit(1)
    },
  )
else launch()
