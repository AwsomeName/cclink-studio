#!/usr/bin/env node
// Only the disposable build receives the observer. No shared profile.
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
  response.end(`<!doctype html><title>语音控制栏测试页</title>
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

async function until(label, read, ok = Boolean) {
  let value
  for (let i = 0; i < 300; i++) {
    value = await read()
    if (ok(value)) return value
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw Error(label + ': ' + JSON.stringify(value))
}

// Serialized into the isolated Electron entry below. Exercise Studio's actual renderer and manager.
async function observe(runtime, options, require) {
  const assert = require('node:assert/strict')
  const { app, webContents, BrowserWindow } = require('electron')
  const { profile, workspace, url, enabled, restore, manual } = options
  assert.equal(app.getPath('userData'), profile)
  assert.equal(app.isPackaged, false)
  const win = runtime.mainWindow
  const manager = runtime.browserManager
  const main = win.webContents
  main.setBackgroundThrottling(false)
  const evaluate = (fn, arg) => main.executeJavaScript(`(${fn})(${JSON.stringify(arg)})`)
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

  const bars = () =>
    webContents.getAllWebContents().filter((w) => w.getURL().endsWith('/voice-bar.html'))
  const mode = () => runtime.settingsService.getAll().voiceBarMode
  if (!restore) {
    assert.equal(mode(), 'off')
    assert.equal(bars().length, 0)
    if (enabled) {
      await evaluate(async () => {
        const { useAppPageStore } = await import('/src/stores/app-page-store.ts')
        useAppPageStore.getState().openSettings('voice-input')
      })
      await until('voice settings', () =>
        evaluate(
          () =>
            !!document.querySelector(
              '[data-setting-key="voiceBarMode"] button[aria-label="静音待命"]',
            ),
        ),
      )
      await evaluate(() =>
        document
          .querySelector('[data-setting-key="voiceBarMode"] button[aria-label="静音待命"]')
          .click(),
      )
      await until('quiet mode', mode, (value) => value === 'quiet')
      await until('projected settings', () =>
        evaluate(() =>
          document
            .querySelector('.app-topbar-voice')
            ?.getAttribute('aria-label')
            ?.includes('静音待命'),
        ),
      )
      await evaluate(() => document.querySelector('.app-topbar-voice').click())
      await until('settings toggle', mode, (value) => value === 'off')
      assert(await evaluate(() => !!document.querySelector('#studio-settings-page')))
      await evaluate(() => document.querySelector('.status-voice-bar').click())
      await until('reopened quiet', mode, (value) => value === 'quiet')
      await evaluate(async () => {
        const { useAppPageStore } = await import('/src/stores/app-page-store.ts')
        useAppPageStore.getState().showWorkbench()
      })
      await until('returned to workbench', () =>
        evaluate(
          () =>
            !document.querySelector('#studio-settings-page') &&
            !!document.querySelector('.workbench')?.offsetWidth,
        ),
      )
      if (!manual) {
        for (const page of ['memory', 'wechat']) {
          await evaluate(async (page) => {
            const { useAppPageStore } = await import('/src/stores/app-page-store.ts')
            const app = useAppPageStore.getState()
            if (page === 'memory') app.openMemory()
            else app.openWechat()
          }, page)
          const stillHere = () =>
            evaluate(async (page) => {
              const { useAppPageStore, waitForSettingsNavigationIdle } =
                await import('/src/stores/app-page-store.ts')
              await waitForSettingsNavigationIdle()
              return (
                useAppPageStore.getState().page === page &&
                !!document.getElementById('studio-' + page + '-page')?.offsetWidth
              )
            }, page)
          await until(page, stillHere)
          for (const next of ['off', 'quiet']) {
            await evaluate(() => document.querySelector('.app-topbar-voice').click())
            await until(
              page + ' toggle ' + next,
              async () =>
                mode() === next &&
                (await evaluate(
                  (open) =>
                    document.querySelector('.app-topbar-voice')?.getAttribute('aria-pressed') ===
                    String(open),
                  next !== 'off',
                )),
            )
            assert(await stillHere(), 'left ' + page)
          }
          process.send({ check: page + ' stays visible after topbar off and on' })
          await evaluate(async () => {
            const { useAppPageStore, waitForSettingsNavigationIdle } =
              await import('/src/stores/app-page-store.ts')
            useAppPageStore.getState().showWorkbench()
            await waitForSettingsNavigationIdle()
          })
        }
        const previous = await evaluate(async () => {
          const { useUIStore } = await import('/src/stores/ui-store.ts')
          const ui = useUIStore.getState()
          ui.setAgentPanelMode('center')
          return [ui.agentPanelMode, ui.agentPanelModeSource]
        })
        const gap = await until(
          'centered Agent composer gap',
          async () => {
            const top = await evaluate(
              () =>
                document
                  .querySelector('.agent-panel-center-shell .agent-composer-wrap')
                  ?.getBoundingClientRect().top,
            )
            const bounds = children()
              .find((v) => v.webContents?.getURL().endsWith('/voice-bar.html') && v.getVisible())
              ?.getBounds()
            return top && bounds ? top - (bounds.y + bounds.height) / main.getZoomFactor() : null
          },
          (gap) => gap !== null && Math.abs(gap - 12) <= 0.5 / main.getZoomFactor(),
        )
        process.send({ check: 'centered Agent composer gap: ' + gap + 'px' })
        await evaluate(async (previous) => {
          const { useUIStore } = await import('/src/stores/ui-store.ts')
          useUIStore.getState().setAgentPanelMode(...previous)
        }, previous)
        await until('restored layout', () =>
          evaluate(() => !!document.querySelector('.workbench')?.offsetWidth),
        )
      }
    }
  }
  const bar = enabled
    ? await until('voice bar', () =>
        children().find(
          (v) => v.webContents?.getURL().endsWith('/voice-bar.html') && v.getVisible(),
        ),
      )
    : null
  if (bar) {
    assert.equal(mode(), 'quiet')
    await until(
      'standby',
      () =>
        bar.webContents.executeJavaScript("document.querySelector('.vb-main strong')?.textContent"),
      (s) => s === '静音待命',
    )
    assert.deepEqual(
      await bar.webContents.executeJavaScript('Object.keys(window.voiceBar).sort()'),
      ['command', 'getSnapshot', 'onChanged'],
    )
    assert.equal(await bar.webContents.executeJavaScript('typeof window.cclinkStudio'), 'undefined')
    assert.equal(bars().length, 1)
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
    children: children().map((v) => (v === view ? 'page' : v === bar ? 'enabled' : 'other')),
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

    const docId = 'voice-enabled-doc'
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
    const contents = bar.webContents
    const before = await snapshot()
    const stateFile = require('node:path').join(profile, 'voice-bar-state.json')
    const position = () =>
      JSON.parse(require('node:fs').readFileSync(stateFile, 'utf8')).accounts.local.position
    const drag = (stage) =>
      contents.executeJavaScript(
        'window.voiceBar.command(' + JSON.stringify({ type: 'drag', stage }) + ')',
      )
    const doubleClick = async () => {
      for (let i = 0; i < 2; i++) {
        await drag('start')
        await drag('end')
      }
    }
    const area = win.getContentBounds()
    const center = await evaluate(() => {
      const r = document.querySelector('.workbench').getBoundingClientRect()
      return { x: r.x + r.width / 2, bottom: r.bottom }
    })
    if (restore) {
      const saved = position()
      assert.equal(saved.mode, 'free')
      assert.equal(bar.getBounds().x, Math.round(saved.xRatio * area.width))
      assert.equal(bar.getBounds().y, Math.round(saved.yRatio * area.height))
    }
    win.show()
    win.focus()
    await until('focused fixture', () => win.isFocused())
    const { screen } = require('electron')
    const readCursor = screen.getCursorScreenPoint
    let cursor = { x: 500, y: 500 }
    // Exercise the real command path with deterministic pointer deltas, without moving the OS cursor.
    screen.getCursorScreenPoint = () => cursor
    try {
      if (restore) await doubleClick()
      await until(
        'anchored',
        () => bar.getBounds(),
        (r) =>
          Math.abs(r.x + r.width / 2 - center.x) <= 1 &&
          Math.abs(r.y + r.height + 16 - center.bottom) <= 1,
      )
      const start = bar.getBounds()
      assert.equal(start.height, 44)
      assert(start.width <= 640)
      const overlay = async (left) =>
        evaluate(
          (x) => {
            const el =
              document.getElementById('test-dialog') ??
              document.body.appendChild(document.createElement('div'))
            el.id = 'test-dialog'
            el.setAttribute('role', 'dialog')
            el.style.cssText =
              'position:fixed;left:' + x.left + 'px;top:' + x.top + 'px;width:12px;height:12px'
          },
          { left, top: start.y + 4 },
        )
      await overlay(start.x + 4)
      await until('intersecting dialog', () => !bar.getVisible())
      assert.equal(mode(), 'quiet')
      await overlay(0)
      await until('disjoint dialog', () => bar.getVisible())
      await evaluate(() => document.getElementById('test-dialog').remove())
      const capture = contents.capturePage
      let captures = 0
      contents.capturePage = (...args) => {
        captures++
        return capture.apply(contents, args)
      }
      try {
        const png = await main.executeJavaScript(
          'window.cclinkStudio.window.captureWorkbenchTab(' + JSON.stringify(id) + ')',
          true,
        )
        assert(png?.startsWith('data:image/png;base64,'), 'no tab capture')
        assert.equal(captures, 0)
      } finally {
        contents.capturePage = capture
      }
      await drag('start')
      cursor = { x: 540, y: 420 }
      await drag('move')
      await drag('end')
      assert.equal(bar.getBounds().x, start.x + 40)
      assert.equal(bar.getBounds().y, start.y - 80)
      assert.equal(position().mode, 'free')
      assert.deepEqual(await snapshot(), before)
      if (restore) {
        await doubleClick()
        assert.deepEqual(bar.getBounds(), start)
        assert.equal(position().mode, 'anchored')
        const barId = contents.id
        await contents.executeJavaScript("document.querySelector('.vb-close').click()")
        await until(
          'voice bar cleanup',
          () =>
            contents.isDestroyed() &&
            !children().includes(bar) &&
            !webContents.fromId(barId) &&
            !bars().length,
        )
        assert.equal(mode(), 'off')
        assert.deepEqual(await snapshot(), { ...before, children: ['page'] })
      }
    } finally {
      screen.getCursorScreenPoint = readCursor
    }
    process.send({
      check: restore
        ? 'restore position, reset and close'
        : 'settings, occlusion, tab capture and drag',
    })
  }
  process.send({ done: id })
  app.quit()
}

// Observe the unmodified production main, preload and renderer bundles in a fresh profile.
async function observeProduction({ out, profile }, require) {
  const { app, BrowserWindow } = require('electron')
  const { join } = require('node:path')
  const { pathToFileURL } = require('node:url')
  const assert = require('node:assert/strict')
  const errors = []
  app.on('web-contents-created', (_, wc) => {
    wc.on('console-message', ({ level, message }) => {
      if (level === 'error') errors.push(message)
    })
    wc.on('preload-error', (_, file, error) => errors.push(file + ': ' + error.message))
  })
  await app.whenReady()
  assert.equal(app.getPath('userData'), profile)
  const url = (page) => pathToFileURL(join(out, 'renderer', page + '.html')).href
  const win = await until('production index', () =>
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url('index')),
  )
  const main = win.webContents
  await until('production workbench', () =>
    main.executeJavaScript(
      "!!document.querySelector('.main-window .app-topbar-voice')?.offsetWidth",
    ),
  )
  assert.equal(
    await main.executeJavaScript("document.querySelectorAll('link[rel=stylesheet]').length"),
    1,
  )
  await main.executeJavaScript("document.querySelector('.app-topbar-voice').click()")
  const view = await until('production voice bar', () =>
    win.contentView.children.find(
      (v) => v.getVisible() && v.webContents?.getURL() === url('voice-bar'),
    ),
  )
  const bar = view.webContents
  const preload = join(out, 'preload', 'voiceBar.js')
  require('node:fs').accessSync(preload)
  // Electron does not expose the sandbox preload path in its public WebContents API.
  // Exercise the bridge installed by the production preload, including trusted IPC.
  assert.equal(
    await bar.executeJavaScript('window.voiceBar.getSnapshot().then(s => s.mode)'),
    'announce',
  )
  assert.deepEqual(await bar.executeJavaScript('Object.keys(window.voiceBar).sort()'), [
    'command',
    'getSnapshot',
    'onChanged',
  ])
  assert.equal(await bar.executeJavaScript('typeof window.cclinkStudio'), 'undefined')
  const inspect = () => {
    const el = document.querySelector('.voice-bar')
    const root = document.documentElement
    const style = getComputedStyle(root)
    return {
      theme: root.dataset.theme,
      token: style.getPropertyValue('--titlebar-top').trim(),
      label: style.getPropertyValue('--titlebar-label').trim(),
      background: el && getComputedStyle(el).backgroundColor,
      display: el && getComputedStyle(el).display,
      height: el?.offsetHeight,
      width: el?.offsetWidth,
      mic: el?.querySelector('.vb-mic')?.offsetWidth,
      standby: el?.querySelector('.vb-standby')?.textContent,
    }
  }
  const read = (wc) => wc.executeJavaScript('(' + inspect + ')()')
  const backgrounds = new Set()
  for (const theme of ['dark', 'light']) {
    await main.executeJavaScript(
      'window.cclinkStudio.settings.set(' + JSON.stringify({ themeSource: theme }) + ')',
    )
    const host = await until(
      'workbench ' + theme,
      () => read(main),
      (s) => s.theme === theme,
    )
    const style = await until(
      'bar ' + theme,
      () => read(bar),
      (s) => s.theme === theme && !!s.width,
    )
    assert(style.token && style.label)
    assert.equal(style.token, host.token)
    assert.equal(style.label, host.label)
    assert.equal(style.display, 'flex')
    assert.equal(style.height, 44)
    assert.equal(style.mic, 28)
    assert.equal(style.standby, '待命')
    assert.notEqual(style.background, 'rgba(0, 0, 0, 0)')
    assert(view.getVisible() && win.isVisible())
    backgrounds.add(style.background)
    process.send({ check: 'production ' + JSON.stringify(style) })
  }
  assert.equal(backgrounds.size, 2)
  assert.deepEqual(errors, [])
  // A caught EvalError verifies actual enforcement, without executing an inline script.
  const blocked = await bar.executeJavaScript(`new Promise(resolve => setTimeout(() => {
    try { window.Function('return 1')(); resolve(false) }
    catch (error) { resolve(error instanceof EvalError && /Content Security Policy/i.test(error.message)) }
  }, 0))`)
  assert(blocked, 'production CSP did not block dynamic compilation')
  assert.deepEqual(errors, [])
  process.send({
    check: 'production file:// index, voice-bar, isolated preload, CSP, zero console errors',
    done: true,
  })
  app.quit()
}

let vite
async function launch(enabled, restore, production = false) {
  const profile = join(root, production ? 'production' : enabled ? 'enabled' : 'default')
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
      CCLINK_STUDIO_PACKAGED_SMOKE: production ? '1' : undefined,
      ELECTRON_RENDERER_URL: production ? undefined : new URL(vite.resolvedUrls.local[0]).origin,
      SMOKE_OPTIONS: JSON.stringify({
        enabled,
        restore,
        workspace,
        url,
        profile,
        manual,
        production,
        out: join(process.cwd(), 'out'),
      }),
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
      console.log('1a + 1b 待真人验收', url, '请在测试窗口中按 Cmd+Q 退出')
      done = true
    }
    if (m.done) done = m.done
    if (m.check) console.log(m.check)
    if (m.label) {
      console.log(enabled ? 'enabled' : 'default', JSON.stringify(m))
      states.push(m.state)
    }
  })
  try {
    const [code] = await once(child, 'exit')
    if (code !== 0 || !done || failure)
      throw Error((failure || 'Electron exit ' + code) + '\n' + tail)
    return { id: done, states }
  } finally {
    clearTimeout(timer)
    process.off('SIGINT', quit)
  }
}

try {
  console.log('isolated profile root', root)
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, '说明.md'), '# 语音控制栏\n')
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
    const options = JSON.parse(process.env.SMOKE_OPTIONS)
    const until = ${until}
    const fail = error => process.send({error:error.stack},()=>app.exit(1))
    if (options.production) {
      // The Electron executable otherwise selects the development CSP for file URLs.
      Object.defineProperty(app,'isPackaged',{value:true})
      ;(${observeProduction})(options,require).catch(fail)
      require(require('node:path').join(options.out,'main/index.js'))
    } else {
      globalThis.observeStudio=runtime=>(${observe})(runtime,options,require).catch(fail)
      require('./out/main/index.js')
    }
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
    await launch(true, undefined, true)
    const baseline = await launch(false)
    {
      const enabled = await launch(true)
      assert.deepEqual(
        enabled.states.map((s) => ({ ...s, children: s.children.filter((c) => c !== 'enabled') })),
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
