#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- Standalone CommonJS Electron fixture. */

const { spawn, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { chromium } = require('playwright-core')

const rootDir = path.resolve(__dirname, '..')
const electronPath = require('electron')
const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'cclink-cdp-recovery-smoke-'))
const offline = process.argv.includes('--offline')
const smokeToken = randomUUID()
let tabId = null
let child = null
let fixtureServer = null
let externalBrowser = null
let studioLogs = { stdout: '', stderr: '' }

void main()
  .catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    )
    process.exitCode = 1
  })
  .finally(async () => {
    await externalBrowser?.close().catch(() => undefined)
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      const stopped = once(child, 'close')
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
      try {
        await stopped
      } finally {
        clearTimeout(timer)
      }
    }
    if (fixtureServer) await new Promise((resolve) => fixtureServer.close(resolve))
    fs.rmSync(userDataPath, { recursive: true, force: true, maxRetries: 4 })
    if (offline) console.log('Removed', userDataPath)
  })

async function main() {
  if (offline) console.log('Temporary root', userDataPath)
  const fixture = await startFixtureServer()
  fixtureServer = fixture.server
  const logs = studioLogs
  const args = [path.join(rootDir, 'out/main/index.js')]
  if (offline) {
    const build = path.join(userDataPath, 'build')
    execFileSync(
      path.join(rootDir, 'node_modules/.bin/electron-vite'),
      ['build', '--outDir', build, '--logLevel', 'error'],
      { cwd: rootDir, stdio: 'inherit' },
    )
    fs.symlinkSync(
      path.join(rootDir, 'node_modules'),
      path.join(userDataPath, 'node_modules'),
      'dir',
    )
    const launcher = path.join(userDataPath, 'offline.cjs')
    fs.writeFileSync(
      launcher,
      `require(${JSON.stringify(require.resolve('./browser-on-demand-workbench.cjs'))})(__dirname,${JSON.stringify(new URL(fixture.url).origin)})
      require('./build/main/index.js')`,
    )
    args.splice(
      0,
      1,
      '--user-data-dir=' + userDataPath,
      '--disable-background-networking',
      '--disable-sync',
      '--disable-component-update',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      launcher,
    )
  }
  fs.writeFileSync(
    path.join(userDataPath, 'settings.json'),
    JSON.stringify({ browserAutomationMode: 'legacy-cdp' }),
  )
  child = spawn(electronPath, args, {
    cwd: rootDir,
    env: {
      ...(offline
        ? {
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            HOME: userDataPath,
            TMPDIR: userDataPath,
            CFFIXED_USER_HOME: userDataPath,
            CODEX_HOME: path.join(userDataPath, 'codex'),
            CLAUDE_CONFIG_DIR: path.join(userDataPath, 'claude'),
            LANG: 'en_US.UTF-8',
            SHELL: '/bin/sh',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_CONFIG_NOSYSTEM: '1',
          }
        : process.env),
      ELECTRON_RUN_AS_NODE: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: userDataPath,
      CCLINK_STUDIO_BROWSER_CDP_RECOVERY_SMOKE: '1',
      CCLINK_STUDIO_BROWSER_CDP_RECOVERY_SMOKE_TOKEN: smokeToken,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  if (offline) console.log('Started offline port control', child.pid)
  child.stdout.on('data', (chunk) => {
    logs.stdout += chunk.toString()
  })
  child.stderr.on('data', (chunk) => {
    logs.stderr += chunk.toString()
  })

  const cdpPort = await waitForCdpPort(userDataPath, logs)
  externalBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, {
    timeout: 10_000,
  })
  const renderer = await waitForPage(
    externalBrowser,
    (page) => page.url().includes('/renderer/index.html'),
    'Studio renderer',
  )
  await renderer.waitForFunction(() => Boolean(window.cclinkStudio?.browser), undefined, {
    timeout: 20_000,
  })

  // A fresh profile shows the first-use dialog over the settings page; close both, set up nothing.
  const firstUse = renderer.getByRole('button', { name: '关闭首次使用' })
  await firstUse.click({ timeout: 10_000 }).catch(() => undefined)
  const back = renderer.getByRole('button', { name: '返回工作台', exact: true })
  await back.click({ timeout: 10_000 }).catch(() => undefined)
  // Without a project the conversation fills the workbench, so pages are created from the sidebar.
  await (await import('./sidebar-entry-lib.mjs')).selectCapability(renderer, '浏览器')
  // The empty browser panel creates the first tab itself.
  await renderer.locator('.browser-new-tab').waitFor({ state: 'visible' })
  const activeTab = renderer.locator('.tab.active[data-workbench-tab-id]')
  const blanks = []
  const blankCount = offline ? process.argv.filter((arg) => arg === '--with-blank').length : 0
  for (let i = 0; i < blankCount; i++) {
    const first = await activeTab.getAttribute('data-workbench-tab-id')
    assert(first, 'first tab missing')
    blanks.push(
      await waitForDiagnostics(renderer, first, (d) =>
        Boolean(d.webContentsId && d.visibleUrl === 'about:blank'),
      ),
    )
    await renderer.getByRole('button', { name: '新建网页', exact: true }).click()
    await renderer.waitForFunction((id) => {
      const active = document.querySelector('.tab.active[data-workbench-tab-id]')
      return active && active.getAttribute('data-workbench-tab-id') !== id
    }, first)
    assert(await renderer.locator(`[data-workbench-tab-id="${first}"]`).count(), 'blank tab lost')
  }
  await activeTab.waitFor({ state: 'visible', timeout: 10_000 })
  tabId = await activeTab.getAttribute('data-workbench-tab-id')
  assert(tabId, 'new Browser tab id is missing')
  const address = renderer.locator('.url-input')
  await address.fill(fixture.url)
  await address.press('Enter')
  const target = await waitForPage(
    externalBrowser,
    (page) => page.url().startsWith(fixture.url),
    'Browser WebContents target',
  )
  await target.waitForLoadState('domcontentloaded')
  await waitFor(
    () =>
      target.evaluate(() => {
        const draft = document.querySelector('#draft')
        if (!draft || !window.__bootId) return false
        draft.value = 'unsaved-smoke-draft'
        document.cookie = 'cclink_smoke_session=preserved; SameSite=Lax'
        window.scrollTo(0, 640)
        return true
      }),
    10_000,
    'fixture page state',
  )

  const baselineDiagnostics = await waitForDiagnostics(renderer, tabId, (value) => isBound(value))
  const checkBlanks = async (generation) => {
    for (const blank of blanks) {
      const current = await waitForDiagnostics(
        renderer,
        blank.requestedTabId,
        (d) => isBound(d) && d.automationConnection.connectionGeneration === generation,
      )
      assert(current.webContentsId === blank.webContentsId, 'blank view replaced')
      assert(current.profileId === blank.profileId, 'blank profile changed')
      assert(current.playwrightUrl === 'about:blank', 'blank tab left its local document')
      assert(
        current.recentUrls.every((url) => url === 'about:blank'),
        'unexpected blank history',
      )
      console.log('Blank preserved', generation, current.webContentsId)
    }
  }
  const baselinePageState = await readPageState(target)
  const baselineTargetId = await resolveTargetId(externalBrowser, fixture.url)

  const assistantFrame = target.frames().find((frame) => frame.url().endsWith('/assistant'))
  assert(assistantFrame, 'assistant iframe missing')
  await assistantFrame.evaluate(() =>
    history.replaceState({}, '', '/assistant?articleId=164148817'),
  )
  await renderer.waitForTimeout(300)
  assert(
    (await address.inputValue()) === fixture.url,
    'iframe navigation replaced the main tab URL',
  )

  await disconnectInternalTransport(
    child,
    baselineDiagnostics.automationConnection.connectionGeneration,
  )
  const externalDuringDisconnect = await readPageState(target)
  assertSamePageState(
    baselinePageState,
    externalDuringDisconnect,
    'external observer after disconnect',
  )

  const recoveredDiagnostics = await waitForDiagnostics(renderer, tabId, (value) =>
    isBound(value, baselineDiagnostics),
  )
  await checkBlanks(recoveredDiagnostics.automationConnection.connectionGeneration)
  await assertIdentityPreserved({
    renderer,
    target,
    fixtureUrl: fixture.url,
    beforeDiagnostics: baselineDiagnostics,
    afterDiagnostics: recoveredDiagnostics,
    beforePageState: baselinePageState,
    beforeTargetId: baselineTargetId,
  })

  const moved = await renderer.evaluate(
    async ({ id, url }) => {
      const projection = await window.cclinkStudio.workbenchWindow.getProjection()
      const placement = projection.placements.find((item) => item.tabId === id)
      return window.cclinkStudio.workbenchWindow.moveTabToNewWindow({
        tabId: id,
        workspaceKey: null,
        ownerKey: null,
        sourceWindowId: placement?.windowId ?? 'main',
        expectedGeneration: placement?.generation ?? 0,
        transientTabSeed: {
          title: 'CDP recovery smoke',
          icon: '🌐',
          initialUrl: url,
          browserProfile: null,
        },
      })
    },
    { id: tabId, url: fixture.url },
  )
  assert(moved.success, `move to auxiliary failed: ${JSON.stringify(moved)}`)
  const detachedDiagnostics = await waitForDiagnostics(renderer, tabId, (value) =>
    Boolean(value.ownerWindowId && value.ownerWindowId !== 'main'),
  )
  let auxiliaryRenderer = await waitForOwnedAuxiliaryPage(
    externalBrowser,
    tabId,
    detachedDiagnostics.ownerWindowId,
  )
  await auxiliaryRenderer.waitForFunction(() => Boolean(window.cclinkAuxiliary), undefined, {
    timeout: 10_000,
  })
  await disconnectInternalTransport(
    child,
    detachedDiagnostics.automationConnection.connectionGeneration,
  )
  const detachedRecovered = await waitForDiagnostics(
    renderer,
    tabId,
    (value) =>
      value.ownerWindowId === detachedDiagnostics.ownerWindowId &&
      isBound(value, detachedDiagnostics),
  )
  await checkBlanks(detachedRecovered.automationConnection.connectionGeneration)
  await assertIdentityPreserved({
    renderer,
    target,
    fixtureUrl: fixture.url,
    beforeDiagnostics: baselineDiagnostics,
    afterDiagnostics: detachedRecovered,
    beforePageState: baselinePageState,
    beforeTargetId: baselineTargetId,
  })

  // 辅助 renderer 可能在原生 host 恢复时被对称重建；返回命令必须重新解析当前 owner，
  // 不能把外部观察连接先前持有的 Page 句柄当作窗口身份。
  auxiliaryRenderer = await waitForOwnedAuxiliaryPage(
    externalBrowser,
    tabId,
    detachedRecovered.ownerWindowId,
  )
  const returnInput = await auxiliaryRenderer.evaluate(async (id) => {
    const projection = await window.cclinkAuxiliary.getProjection()
    const placement = projection.placements.find((item) => item.tabId === id)
    if (!placement) throw new Error('detached placement missing')
    return {
      tabId: id,
      sourceWindowId: placement.windowId,
      expectedGeneration: placement.generation,
    }
  }, tabId)
  await auxiliaryRenderer.evaluate((input) => {
    void window.cclinkAuxiliary.returnTabToMain(input)
  }, returnInput)
  const returnedDiagnostics = await waitForDiagnostics(
    renderer,
    tabId,
    (value) => value.ownerWindowId === 'main' && isBound(value),
  )
  await assertIdentityPreserved({
    renderer,
    target,
    fixtureUrl: fixture.url,
    beforeDiagnostics: baselineDiagnostics,
    afterDiagnostics: returnedDiagnostics,
    beforePageState: baselinePageState,
    beforeTargetId: baselineTargetId,
  })

  if (blanks.length) {
    const id = blanks[0].requestedTabId
    await renderer.locator(`.tab[data-workbench-tab-id="${id}"]`).click()
    await renderer.locator('.browser-new-tab').waitFor({ state: 'visible' })
    const next = new URL('/after-recovery', fixture.url).href
    await address.fill(next)
    await address.press('Enter')
    // A first visit to an already open site can replace an empty draft with
    // a new tab in that site's shared profile. Follow the visible tab only.
    const openedId = await waitFor(
      async () => {
        const active = await activeTab.getAttribute('data-workbench-tab-id')
        if (!active || active === tabId) return null
        const state = await renderer.evaluate(
          (key) => window.cclinkStudio.browser.getRuntimeDiagnostics(key),
          active,
        )
        return isBound(state) && state.playwrightUrl === next ? active : null
      },
      20000,
      'first navigation after reconnect',
    )
    if (openedId !== id) {
      const opened = await waitForDiagnostics(renderer, openedId, (d) => isBound(d))
      assert(opened.profileId === baselineDiagnostics.profileId, 'wrong site profile')
      await renderer.locator(`.tab[data-workbench-tab-id="${id}"]`).waitFor({ state: 'detached' })
    }
    assert(fixture.hits.after === 1, 'first navigation after recovery did not run exactly once')
    assertSamePageState(baselinePageState, await readPageState(target), 'other tab navigated')
    console.log('Blank first navigation requests', fixture.hits.after)
  }
  assert(fixture.hits.editor === 1, 'editor navigation replayed')
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        generations: [
          baselineDiagnostics.automationConnection.connectionGeneration,
          recoveredDiagnostics.automationConnection.connectionGeneration,
          detachedRecovered.automationConnection.connectionGeneration,
        ],
        webContentsId: baselineDiagnostics.webContentsId,
        targetId: baselineTargetId,
        ownerMigration: ['main', detachedDiagnostics.ownerWindowId, 'main'],
        preserved: [
          'main tab URL during iframe SPA navigation',
          'url',
          'webContentsId',
          'targetId',
          'profile',
          'sessionCookie',
          'form',
          'scroll',
          'bootId',
          'performance.timeOrigin',
        ],
      },
      null,
      2,
    )}\n`,
  )
}

async function startFixtureServer() {
  const hits = { editor: 0, after: 0 }
  const server = http.createServer((_request, response) => {
    if (_request.url === '/editor') hits.editor++
    if (_request.url === '/after-recovery') hits.after++
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Set-Cookie': 'fixture_login=authenticated; SameSite=Lax',
    })
    if (_request.url?.startsWith('/assistant')) {
      response.end('<!doctype html><title>AI assistant fixture</title><p>Read-only assistant</p>')
      return
    }
    response.end(`<!doctype html>
      <title>CCLink CDP Recovery Smoke</title>
      <script>window.__bootId = crypto.randomUUID()</script>
      <input id="draft" value="initial">
      <iframe src="/assistant"></iframe>
      <div style="height:2400px">recovery fixture</div>`)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fixture address unavailable')
  return { server, hits, url: `http://127.0.0.1:${address.port}/editor` }
}

async function waitForCdpPort(directory, logs) {
  const file = path.join(directory, 'DevToolsActivePort')
  return waitFor(
    async () => {
      if (child?.exitCode !== null) {
        throw new Error(`Studio exited early: ${logs.stderr || logs.stdout}`)
      }
      if (!fs.existsSync(file)) return null
      const port = Number(fs.readFileSync(file, 'utf8').split(/\r?\n/)[0])
      return Number.isInteger(port) && port > 0 ? port : null
    },
    30_000,
    'Studio CDP port',
  )
}

async function waitForPage(browser, predicate, label) {
  return waitFor(
    () => {
      return browser
        .contexts()
        .flatMap((context) => context.pages())
        .find(predicate)
    },
    20_000,
    label,
  )
}

async function waitForOwnedAuxiliaryPage(browser, id, ownerWindowId) {
  return waitFor(
    async () => {
      const candidates = browser
        .contexts()
        .flatMap((context) => context.pages())
        .filter((page) => !page.isClosed() && page.url().endsWith('#auxiliary'))
      for (const page of candidates) {
        try {
          const projection = await page.evaluate(() => window.cclinkAuxiliary?.getProjection())
          const placement = projection?.placements?.find((item) => item.tabId === id)
          if (placement?.windowId === ownerWindowId) return page
        } catch {
          // Renderer 正在销毁或尚未 ready；下一轮从 live target 重新解析。
        }
      }
      return null
    },
    20_000,
    `Studio auxiliary renderer owner=${ownerWindowId}`,
  )
}

// Binding generations count individual pages, while a connection can bind many pages.
function isBound(diagnostics, previous) {
  const c = diagnostics.automationConnection
  return Boolean(
    c?.isConnected &&
    c.boundConnectionGeneration === c.connectionGeneration &&
    c.boundWebContentsId === diagnostics.webContentsId &&
    c.boundGeneration > 0 &&
    (!previous ||
      (c.connectionGeneration === previous.automationConnection.connectionGeneration + 1 &&
        c.boundGeneration > previous.automationConnection.boundGeneration)),
  )
}

async function waitForDiagnostics(renderer, id, predicate) {
  let lastDiagnostics = null
  let lastConnection = ''
  try {
    return await waitFor(
      async () => {
        const diagnostics = await renderer.evaluate(
          (tabIdValue) => window.cclinkStudio.browser.getRuntimeDiagnostics(tabIdValue),
          id,
        )
        lastDiagnostics = diagnostics
        if (offline) {
          const c = diagnostics.automationConnection
          const state = JSON.stringify([
            c?.connectionGeneration,
            c?.boundConnectionGeneration,
            c?.boundGeneration,
            c?.isConnected,
          ])
          if (state !== lastConnection) {
            console.log('Connection', state)
            lastConnection = state
          }
        }
        return predicate(diagnostics) ? diagnostics : null
      },
      20_000,
      'Playwright recovery diagnostics',
    )
  } catch (error) {
    throw new Error(
      `${error.message}\nlastDiagnostics=${JSON.stringify(lastDiagnostics)}\n` +
        `studio.stderr=${studioLogs.stderr.slice(-4000)}\nstudio.stdout=${studioLogs.stdout.slice(-4000)}`,
    )
  }
}

async function disconnectInternalTransport(studio, generation) {
  const response = new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('internal Playwright disconnect acknowledgement timed out')),
      5_000,
    )
    const handler = (message) => {
      if (!message || message.token !== smokeToken) return
      if (message.type === 'cclink-browser-cdp-recovery-error') {
        clearTimeout(timeout)
        studio.removeListener('message', handler)
        reject(new Error(message.error))
      }
      if (
        message.type === 'cclink-browser-cdp-recovery-disconnected' &&
        message.generation === generation
      ) {
        clearTimeout(timeout)
        studio.removeListener('message', handler)
        resolve()
      }
    }
    studio.on('message', handler)
  })
  studio.send({
    type: 'cclink-browser-cdp-recovery-disconnect',
    token: smokeToken,
    generation,
  })
  await response
}

async function readPageState(page) {
  return page.evaluate(() => ({
    url: location.href,
    bootId: window.__bootId,
    timeOrigin: performance.timeOrigin,
    draft: document.querySelector('#draft')?.value,
    scrollY: window.scrollY,
    cookies: document.cookie
      .split(';')
      .map((value) => value.trim())
      .sort(),
  }))
}

async function resolveTargetId(browser, url) {
  const session = await browser.newBrowserCDPSession()
  try {
    const { targetInfos } = await session.send('Target.getTargets')
    const matches = targetInfos.filter(
      (target) => target.type === 'page' && target.url.startsWith(url),
    )
    if (matches.length !== 1)
      throw new Error(`expected one fixture target, found ${matches.length}`)
    return matches[0].targetId
  } finally {
    await session.detach()
  }
}

async function assertIdentityPreserved(input) {
  const currentState = await readPageState(input.target)
  const currentTargetId = await resolveTargetId(externalBrowser, input.fixtureUrl)
  assertSamePageState(input.beforePageState, currentState, 'recovered page')
  assert(
    input.afterDiagnostics.webContentsId === input.beforeDiagnostics.webContentsId,
    'WebContents ID changed during recovery',
  )
  assert(
    input.afterDiagnostics.profileId === input.beforeDiagnostics.profileId,
    'Browser profile changed during recovery',
  )
  assert(currentTargetId === input.beforeTargetId, 'CDP target changed during recovery')
}

function assertSamePageState(before, after, label) {
  for (const key of ['url', 'bootId', 'timeOrigin', 'draft', 'scrollY']) {
    assert(after[key] === before[key], `${label}: ${key} changed`)
  }
  for (const cookie of ['fixture_login=authenticated', 'cclink_smoke_session=preserved']) {
    assert(after.cookies.includes(cookie), `${label}: missing cookie ${cookie}`)
  }
}

async function waitFor(read, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await read()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ''}`)
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}
