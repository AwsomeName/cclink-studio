#!/usr/bin/env node
// Only the disposable build receives the observer. No debugger port, app IPC or shared profile.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from 'electron-vite'
import { build, createServer as createVite } from 'vite'

const require = createRequire(import.meta.url)
const manual = process.argv.includes('--manual')
const root = await mkdtemp(join(await realpath(tmpdir()), 'studio-voice-bar-'))
const home = join(root, 'home')
const workspace = join(home, 'workspace')
const server = createServer((_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  response.end(`<!doctype html><title>语音探针测试页</title>
    <style>body{margin:0;min-height:350vh;font:18px system-ui}
    body.dark{background:#15181c;color:white}a{color:#4994ff}
    html:after{content:"";position:absolute;left:2109px;top:0;width:1px;height:1px}
    section{position:fixed;inset:auto 0 0;display:flex;justify-content:space-between;padding:0 12px}
    </style>
    <button onclick="document.body.classList.toggle('dark')">深浅切换</button>
    <input placeholder="焦点测试"><a href="#bottom">跳到底部</a>
    <p>向下滚动，测试浮条周围的链接与输入焦点。</p>
    <p style="margin-top:290vh" id="bottom">底部</p>
    <section><a href="#left">左侧链接</a><a href="#below">下方链接</a><a href="#right">右侧链接</a></section>`)
})

// Serialized into the isolated Electron entry below. Exercise Studio's actual renderer and manager.
async function observe(runtime, options, require) {
  const assert = require('node:assert/strict')
  const { app, webContents, BrowserWindow } = require('electron')
  const { setTimeout: sleep } = require('node:timers/promises')
  const { profile, workspace, url, probe, restore, manual } = options
  assert.equal(app.getPath('userData'), profile)
  assert.equal(app.isPackaged, false)
  const win = runtime.mainWindow
  const manager = runtime.browserManager
  const main = win.webContents
  main.setBackgroundThrottling(false)
  const evaluate = (fn, arg) => main.executeJavaScript(`(${fn})(${JSON.stringify(arg)})`)
  async function until(label, read, ok = Boolean) {
    let value
    for (let i = 0; i < 300; i++) {
      value = await read()
      if (ok(value)) return value
      await sleep(50)
    }
    throw Error(label + ': ' + JSON.stringify(value))
  }
  await until('workbench', () => evaluate(() => !!document.querySelector('.main-window')))
  if (!restore) {
    await evaluate(async (path) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
      await openWorkspaceRef({ kind: 'local', path })
    }, workspace)
  }
  const children = () => win.contentView.children
  const bar = probe
    ? await until('probe', () =>
        children().find((v) => v.webContents?.getURL().startsWith('data:text/html')),
      )
    : null
  if (!restore) assert.equal(children().length, Number(probe))
  const probeContents = () =>
    webContents
      .getAllWebContents()
      .filter((w) => w.getURL().startsWith('data:text/html') && w.getTitle() === '语音探针')
  assert.equal(probeContents().length, Number(probe))
  if (bar) {
    const { width, height } = win.getContentBounds()
    assert.deepEqual(bar.getBounds(), {
      x: Math.round((width - 480) / 2),
      y: height - 92,
      width: 480,
      height: 44,
    })
    assert.equal(await bar.webContents.executeJavaScript('document.title'), '语音探针')
  }
  const open = async (initialUrl) => {
    const result = await evaluate(
      async ({ path, initialUrl }) => {
        const { openDefaultBrowserTab } =
          await import('/src/features/web-resources/open-default-browser-tab.ts')
        return openDefaultBrowserTab({ kind: 'local', path }, { initialUrl, reuseSiteLogin: false })
      },
      { path: workspace, initialUrl },
    )
    assert(result.tabId, result.error)
    return result.tabId
  }
  const activate = async (id) => {
    await until('restored tab', () =>
      evaluate(async (id) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const state = useTabStore.getState()
        if (!state.tabs.some((t) => t.id === id)) return false
        state.activateTab(id)
        return true
      }, id),
    )
  }
  const id = restore || (await open(url))
  if (restore) await activate(id)
  async function mounted(tabId) {
    const view = await until('mounted page', () =>
      children().find(
        (v) =>
          v.webContents?.id === manager.getViewRuntimeIdentity(tabId)?.webContentsId &&
          v.getBounds().width > 1,
      ),
    )
    assert.equal(children().at(-1), bar || view)
    assert(view.getVisible())
    return view
  }
  const view = await mounted(id)
  const wc = view.webContents
  await until(
    'local page',
    () => wc.getURL(),
    (value) => value.split('#')[0] === url,
  )
  if (manual) {
    process.send({ manual: true })
    return
  }
  const snapshot = async () => ({
    bounds: view.getBounds(),
    zoom: wc.getZoomFactor(),
    scale: await wc.executeJavaScript('visualViewport.scale'),
    visible: view.getVisible(),
    children: children().map((v) => (v === view ? 'page' : v === bar ? 'probe' : 'other')),
  })
  async function fit(label, width, generation = -1, since = 0) {
    const diag = await until(
      label,
      async () => (await manager.getRuntimeDiagnostics(id)).fitWidth,
      (d) =>
        d?.paneWidth === width &&
        d.timestamp >= since &&
        d.documentGeneration > generation &&
        d.status === 'rejected' &&
        d.rejectionReason === 'auto-fit-too-small',
    )
    assert.equal(diag.samples.length, 3)
    for (const s of diag.samples.slice(-2))
      assert.deepEqual([s.viewportWidth, s.rootWidth, s.bodyWidth], [width, 2110, width])
    assert.equal(diag.rawFactor, width / 2110)
    assert.equal(diag.appliedFactor, 1)
    assert.equal(diag.actualVisualScale, 1)
    const state = await snapshot()
    assert.equal(state.bounds.width, width)
    assert.equal(state.zoom, 1)
    assert.equal(state.scale, 1)
    assert(state.visible)
    assert.equal(children().at(-1), bar || view)
    process.send({ label, state, raw: diag.rawFactor, reason: diag.rejectionReason })
    return diag
  }
  // Resize the window, letting the workbench report its actual pane through normal IPC.
  await until(
    'initial layout',
    async () => (await manager.getRuntimeDiagnostics(id)).fitWidth,
    (d) => d?.samples.length === 3 && d.contentWidth === 2110,
  )
  const pane = (width) => {
    const [w, h] = win.getContentSize()
    win.setContentSize(w + width - view.getBounds().width, h)
  }
  pane(633)
  const first = await fit(restore ? 'restart' : 'new tab', 633)
  if (!restore) {
    await wc.executeJavaScript("history.pushState(null,'','#fit-check')")
    await fit('pushState', 633, first.documentGeneration)
    pane(800)
    await fit('wider pane', 800)
    manager.setZoom(id, 0.3)
    await until(
      'manual 30%',
      () => wc.getZoomFactor(),
      (z) => Math.abs(z - 0.3) < 0.001,
    )
    const start = Date.now()
    manager.setFitWidth(id)
    await fit('manual to fit', 800, -1, start)
    const other = await open(url + '?second')
    await mounted(other)
    await activate(id)
    assert.equal(await mounted(id), view)
    process.send({ label: 'tab switch', state: await snapshot() })

    const docId = 'voice-probe-doc'
    const text = '<h1>文档预览</h1>'
    const provider = {
      getStatus: async () => ({ state: 'online', capabilities: { file: { read: true } } }),
      readDocumentAsset: async () => Buffer.from(text),
    }
    const preview = async (request) => {
      const result = await manager.documents.control(
        main,
        { id: docId, ...request },
        () => provider,
      )
      assert(result.ok, result.message)
    }
    await preview({
      action: 'open',
      ref: { path: '/fixture', transport: 'local' },
      path: '/fixture/doc.html',
      text,
    })
    await preview({ action: 'bounds', rect: { x: 60, y: 160, width: 500, height: 400 } })
    const doc = children().find((v) => v.webContents?.getURL().startsWith('studio-document:'))
    assert(doc)
    assert.equal(children().at(-1), bar || doc)
    await preview({ action: 'close' })
    assert(!children().includes(doc))
    assert.equal(children().at(-1), bar || view)
    const aux = new BrowserWindow({ show: false, width: 1000, height: 720 })
    manager.registerHost('fixture', aux, manager.getHostWorkspaceKey())
    manager.updateBoundsForWindow('fixture', { x: 50, y: 100, width: 633, height: 500 })
    try {
      for (const recovery of [false, true]) {
        manager.transferViewToHost(id, 'main', 'fixture')
        assert.equal(aux.contentView.children.at(-1), view)
        assert(!children().includes(view))
        if (bar) assert.equal(children().at(-1), bar)
        if (recovery) {
          manager.recoverViewToHost(id, 'fixture', 'main')
          assert.equal(children().at(-1), bar || view)
          manager.setRendererProjectionActive(id)
        } else manager.transferViewToHost(id, 'fixture', 'main')
        assert.equal(await mounted(id), view)
        assert.equal(wc.getZoomFactor(), 1)
        assert.equal(await wc.executeJavaScript('visualViewport.scale'), 1)
      }
    } finally {
      manager.unregisterHost('fixture')
      aux.destroy()
    }
    process.send({ label: 'document, transfer and recovery', state: await snapshot() })
  }
  if (bar) {
    // Toggle only the overlay. Never change the page's visibility or bounds.
    assert(bar.getVisible())
    bar.setVisible(false)
    const before = await snapshot()
    assert.equal(before.zoom, 1)
    assert.equal(before.scale, 1)
    bar.setVisible(true)
    assert.deepEqual(await snapshot(), before)
    const current = bar.getBounds()
    bar.setBounds({ ...current, x: 40, y: 200 })
    assert.equal(bar.getBounds().x, 40)
    assert.deepEqual(await snapshot(), before)
    const contents = bar.webContents
    const probeId = contents.id
    await contents.executeJavaScript("document.querySelector('button').click()")
    assert.equal(
      await contents.executeJavaScript("document.querySelector('button').textContent"),
      '计数 1',
    )
    contents.close()
    await until('probe cleanup', () => contents.isDestroyed() && !children().includes(bar))
    assert(!webContents.fromId(probeId))
    assert.equal(probeContents().length, 0)
    assert.deepEqual(await snapshot(), { ...before, children: ['page'] })
    process.send({ check: 'show, move, counter, cleanup' })
  }
  process.send({ done: id })
  app.quit()
}

let vite
async function launch(probe, restore) {
  const profile = join(root, probe ? 'probe' : 'default')
  if (!restore) {
    await mkdir(profile)
    await writeFile(
      join(profile, 'workspace-state.json'),
      JSON.stringify({
        version: 2,
        workspaces: {},
        localWorkspaces: {
          fixture: {
            workspaceKey: workspace,
            workspacePath: workspace,
            ownerKey: null,
            updatedAt: Date.now(),
            storage: 'fallback',
            projectId: null,
          },
        },
      }),
    )
    await writeFile(
      join(profile, 'settings.json'),
      JSON.stringify({
        lastWorkspacePath: workspace,
        recentWorkspacePaths: [workspace],
        componentSetupPageSeenVersion: 99,
      }),
    )
  }
  const url = 'http://127.0.0.1:' + server.address().port + '/overflow'
  const child = spawn(require('electron'), [root], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      HOME: home,
      CFFIXED_USER_HOME: home,
      TMPDIR: home,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      SHELL: '/bin/sh',
      LANG: 'en_US.UTF-8',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      ELECTRON_RENDERER_URL: new URL(vite.resolvedUrls.local[0]).origin,
      SMOKE_OPTIONS: JSON.stringify({ probe, restore, workspace, url, profile, manual }),
      ...(probe ? { CCLINK_STUDIO_VOICE_BAR_PROBE: '1' } : {}),
    },
  })
  let tail = '',
    done,
    failure
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      tail = (tail + chunk).slice(-3000)
    })
  const timer = setTimeout(() => child.kill('SIGKILL'), 120000)
  const quit = () => child.kill('SIGTERM')
  process.once('SIGINT', quit)
  const states = []
  child.on('message', (m) => {
    if (m.error) failure = m.error
    if (m.manual) {
      clearTimeout(timer)
      console.log('G1', url, '请在测试窗口中按 Cmd+Q 退出')
      done = true
    }
    if (m.done) done = m.done
    if (m.check) console.log(m.check)
    if (m.label) {
      console.log(probe ? 'probe' : 'default', JSON.stringify(m))
      states.push(m.state)
    }
  })
  try {
    const [code] = await once(child, 'exit')
    if (code !== 0 || !done || failure)
      throw Error(failure || 'Electron exit ' + code + '\n' + tail)
    return { id: done, states }
  } finally {
    clearTimeout(timer)
    process.off('SIGINT', quit)
  }
}

try {
  console.log('isolated profile root', root)
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, '说明.md'), '# 语音探针\n')
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir')
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'voice-bar-fixture',
      version: require('../package.json').version,
      main: 'index.cjs',
    }),
  )
  await writeFile(
    join(root, 'index.cjs'),
    `
    const {app}=require('electron')
    for(const key of ['home','appData','downloads','desktop','documents','crashDumps']) app.setPath(key,process.env.HOME)
    app.setAppLogsPath(process.env.HOME)
    require(${JSON.stringify(require.resolve('./smoke-view-offline.cjs'))})
    process.on('disconnect',()=>app.exit())
    globalThis.observeStudio=runtime=>(${observe})(runtime,JSON.parse(process.env.SMOKE_OPTIONS),require)
      .catch(error=>process.send({error:error.stack},()=>app.exit(1)))
    require('./out/main/index.js')
  `,
  )
  const { config } = await resolveConfig(
    { build: { outDir: join(root, 'out') }, logLevel: 'error' },
    'serve',
    'development',
  )
  config.main.plugins.unshift({
    name: 'observe-studio',
    enforce: 'pre',
    transform(code, id) {
      if (id !== join(process.cwd(), 'src/main/index.ts')) return
      const marker = 'await bootstrapRuntime(runtime, windowOptions)'
      assert.equal(code.split(marker).length, 2)
      return code.replace(marker, marker + '; globalThis.observeStudio(runtime);')
    },
  })
  await build(config.main)
  await build(config.preload)
  const reservation = createServer().listen(0, 'localhost')
  await once(reservation, 'listening')
  const port = reservation.address().port
  await new Promise((resolve) => reservation.close(resolve))
  vite = await createVite({
    ...config.renderer,
    cacheDir: join(root, 'vite-cache'),
    server: { ...config.renderer.server, host: 'localhost', port, strictPort: true },
  })
  await vite.listen()
  await vite.environments.client.depsOptimizer?.scanProcessing
  await vite.warmupRequest('/src/main.tsx')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  if (manual) await launch(true)
  else {
    const baseline = await launch(false)
    if (!process.argv.includes('--default-only')) {
      const enabled = await launch(true)
      assert.deepEqual(
        enabled.states.map((s) => ({ ...s, children: s.children.filter((c) => c !== 'probe') })),
        baseline.states,
      )
      await launch(true, enabled.id)
    }
  }
} finally {
  server.close()
  await vite?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
