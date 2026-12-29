#!/usr/bin/env node
import { closeFirstUseDialog } from './first-use-dialog.mjs'
import { sidebarEntry, selectCapability } from './sidebar-entry-lib.mjs'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { createSmokeRuntime } from './smoke-runtime.mjs'
import { runActivityCountSmoke } from './activity-count-smoke.mjs'
import { runAgentNavigationSmoke } from './agent-navigation-smoke.mjs'

// 所有布局和 Browser 回归都在独立 userData 与临时工作空间中运行。
const evidenceDir = await mkdtemp(join(tmpdir(), 'cclink-workspace-layout-'))
const workspaceRoot = await mkdtemp(join(homedir(), '.cclink-workspace-layout-'))
const a = join(workspaceRoot, 'layout-a')
const b = join(workspaceRoot, 'layout-b')
const c = join(workspaceRoot, 'layout-default')
const settingsDefault = join(workspaceRoot, 'settings-default')
await Promise.all([a, b, c, settingsDefault].map((path) => mkdir(path)))
const treeDirectory = join(a, 'navigation-fixture')
await mkdir(treeDirectory)
await Promise.all(
  Array.from({ length: 80 }, (_, index) =>
    writeFile(
      join(treeDirectory, `document-${String(index).padStart(2, '0')}.md`),
      '# Layout fixture',
    ),
  ),
)
// 沿用 restore-smoke 的测试登记：只授权本次创建的目录，不修改应用权限入口。
await mkdir(join(evidenceDir, 'user-data'))
// Playwright 需要 DevTools 端口；默认的按需自动化模式不会打开它。
const automationSettings = JSON.stringify({ browserAutomationMode: 'legacy-cdp' })
await writeFile(join(evidenceDir, 'user-data', 'settings.json'), automationSettings)
await writeFile(
  join(evidenceDir, 'user-data', 'workspace-state.json'),
  JSON.stringify({
    version: 2,
    workspaces: {},
    localWorkspaces: Object.fromEntries(
      [a, b, c, settingsDefault].map((path, index) => [
        `layout-smoke-${index}`,
        {
          workspaceKey: path,
          workspacePath: path,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      ]),
    ),
  }),
)
const fixture = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(`<!doctype html><html><head></head>
    <body style="margin:0;width:100%;height:3000px"><h1>Layout ${request.url}</h1><input id="draft">
    <div style="position:absolute;left:3500px;width:10px;height:10px">overflow</div></body></html>`)
})
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve))
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`
const portProbe = createServer()
await new Promise((resolve) => portProbe.listen(0, '127.0.0.1', resolve))
const rendererPort = portProbe.address().port
await new Promise((resolve) => portProbe.close(resolve))
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = evidenceDir
process.env.CCLINK_STUDIO_SCREEN_NAME = basename(evidenceDir)
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT = String(rendererPort)
const { logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const controlledUserData = join(evidenceDir, 'controlled-user-data')
await mkdir(controlledUserData)
await writeFile(join(controlledUserData, 'settings.json'), automationSettings)
await writeFile(
  join(controlledUserData, 'workspace-state.json'),
  await readFile(join(evidenceDir, 'user-data', 'workspace-state.json')),
)
let electronApp
let browser
let page
let browserATabId
let runtimeChild
const results = []

function startRuntime() {
  const fd = openSync(logFile, 'w')
  try {
    runtimeChild = spawn('bash', ['scripts/dev.sh'], {
      cwd: rootDir,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: join(evidenceDir, 'user-data'),
        CCLINK_STUDIO_RENDERER_PORT: String(rendererPort),
      },
      detached: true,
      stdio: ['ignore', fd, fd],
    })
  } finally {
    closeSync(fd)
  }
}

async function stopRuntime() {
  if (!runtimeChild) return
  // 只清理本次创建的进程组，禁止 restart.sh 按整个仓库复用或停止其他开发实例。
  const pid = runtimeChild.pid
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    return
  }
  await new Promise((resolve) => setTimeout(resolve, 1000))
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    /* 本次隔离运行已经退出。 */
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function until(operation, predicate, description, timeout = 20_000) {
  const deadline = Date.now() + timeout
  let observed
  while (Date.now() < deadline) {
    observed = await operation()
    if (predicate(observed)) return observed
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`${description}: ${JSON.stringify(observed)}`)
}

async function connect(previousLog = '') {
  await until(
    async () => {
      const all = await readFile(logFile, 'utf8').catch(() => '')
      const latest =
        previousLog && all.startsWith(previousLog) ? all.slice(previousLog.length) : all
      return (
        latest.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1] ??
        latest.match(/\[CCLink Studio\] CDP .*?:\s*(\d+)/)?.[1]
      )
    },
    Boolean,
    'Electron CDP port',
    45_000,
  )
  // 完整 Studio；主进程测试接口仅用于窗口 resize 和受控故障注入。
  electronApp = await _electron.launch({
    executablePath: electronPath,
    args: [rootDir],
    cwd: rootDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: rendererOrigin,
      CCLINK_STUDIO_TEST_USER_DATA_PATH: controlledUserData,
    },
    timeout: 30_000,
  })
  browser = { contexts: () => [electronApp.context()], close: () => electronApp.close() }
  page = await electronApp.firstWindow()
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await closeFirstUseDialog(page)
  await resizeWindow(1440)
}

async function resizeWindow(width, height = 920) {
  await electronApp.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0]
      const zoom = window.webContents.getZoomFactor()
      window.setContentSize(Math.round(size.width * zoom), Math.round(size.height * zoom))
    },
    { width, height },
  )
  await until(
    () => page.evaluate(() => window.innerWidth),
    (value) => Math.abs(value - width) < 2,
    `window width ${width}`,
  )
}

async function open(path) {
  await page.evaluate(async (targetPath) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path: targetPath })
  }, path)
  await page.waitForFunction(async () => {
    const { useFsStore } = await import('/src/stores/fs-store.ts')
    const state = useFsStore.getState()
    return !state.loading && !state.switchingPath
  })
}

async function layout() {
  return page.evaluate(async () => {
    const { captureWorkspaceLayout } = await import('/src/stores/ui-store.ts')
    const captured = captureWorkspaceLayout()
    return {
      ...captured.snapshot,
      workspaceKey: captured.target.ref.kind === 'local' ? captured.target.ref.path : null,
    }
  })
}

async function flush() {
  await page.evaluate(async () => {
    const { flushPendingWorkspaceStateWrites } = await import('/src/utils/workspace-state.ts')
    await flushPendingWorkspaceStateWrites()
  })
}

async function stored(path) {
  await flush()
  return page.evaluate(async (target) => {
    const { getWorkspaceStateOwnerKey } = await import('/src/utils/workspace-state.ts')
    return (await window.cclinkStudio.workspaceState.get(target, getWorkspaceStateOwnerKey()))
      .sections.layout
  }, path)
}

async function setLayout(value) {
  await page.evaluate(async (next) => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    const ui = useUIStore.getState()
    ui.showPanel(next.activePanel ?? 'files')
    ui.setSidebarWidth(next.sidebarWidth)
    ui.setAgentPanelWidth(next.agentPanelWidth)
    ui.setAgentPanelMode(next.agentPanelMode, 'user')
    ui.setAgentContentMode(next.agentContentMode ?? 'chat')
    ui.setAgentListWidth(next.agentListWidth ?? 220)
    if (!next.sidebarVisible) ui.hideSidebar()
  }, value)
  await flush()
}

async function assertLayout(path, expected) {
  const current = await layout()
  assert(current.workspaceKey === path, `Wrong workspace: ${JSON.stringify(current)}`)
  for (const [key, value] of Object.entries(expected))
    assert(current[key] === value, `Layout ${key}: ${current[key]} != ${value}`)
  await until(
    () =>
      page.evaluate(() => ({
        sidebar:
          document.querySelector('.workspace-sidebar-shell')?.getBoundingClientRect().width ?? 0,
        agent: document.querySelector('.agent-side-shell')?.getBoundingClientRect().width ?? 0,
      })),
    (widths) =>
      Math.abs(widths.sidebar - (expected.sidebarVisible ? expected.sidebarWidth : 0)) < 1 &&
      (expected.agentPanelMode === 'hidden' ? widths.agent < 1 : widths.agent > 0),
    'Visible layout',
  )
  return current
}

async function browserPage(url) {
  return until(
    async () =>
      browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url().startsWith(url)),
    Boolean,
    `native Browser ${url}`,
  )
}

async function openBrowser(url) {
  const id = await page.evaluate(async (target) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
    useTabStore.getState().openTab({
      type: 'browser',
      title: 'Layout regression',
      icon: '🌐',
      initialUrl: target,
      workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
      forceNew: true,
    })
    return useTabStore.getState().activeTabId
  }, url)
  await browserPage(url)
  return id
}

async function measure(id, url, name, fitRequired = true) {
  const webPage = await browserPage(url)
  let stableKey = null
  let stableSince = 0
  const evidence = await until(
    async () => ({
      diagnostic: await page.evaluate(
        (tabId) => window.cclinkStudio.browser.getRuntimeDiagnostics(tabId),
        id,
      ),
      pane: await page
        .locator('.workbench-content')
        .evaluate((element) => element.getBoundingClientRect().width),
      actual: await webPage.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
        visualScale: visualViewport.scale,
      })),
    }),
    ({ diagnostic: value, pane, actual }) => {
      const width = value?.layout?.nativeBounds?.width
      const fit = value?.fitWidth
      const matches =
        (fit?.samples?.length >= 3 || (!fitRequired && fit?.status === 'manual')) &&
        fit.actualZoomFactor === 1 &&
        fit.actualVisualScale === 1 &&
        Math.abs(actual.visualScale - 1) < 0.001 &&
        Math.abs(actual.viewport - width) <= 2 &&
        Math.abs(pane - value.layout.rendererBounds.width) <= 2 &&
        Math.abs(fit.paneWidth - width) <= 2
      const key = JSON.stringify([width, fit?.timestamp, actual.viewport, pane])
      if (!matches || stableKey !== key) {
        stableKey = matches ? key : null
        stableSince = Date.now()
        return false
      }
      return Date.now() - stableSince >= 500
    },
    `Browser diagnostics ${name}`,
  )
  const { diagnostic, actual } = evidence
  const bounds = diagnostic.layout
  assert(!bounds.overlapsProtectedTop, `Native view overlaps toolbar: ${JSON.stringify(bounds)}`)
  assert(
    Math.abs(bounds.nativeBounds.width - actual.viewport) <= 2,
    `Native bounds/viewport mismatch: ${JSON.stringify({ bounds, actual })}`,
  )
  assert(Math.abs(actual.visualScale - 1) < 0.001, `Visual scale is ${actual.visualScale}`)
  if (fitRequired)
    assert(
      diagnostic.fitWidth.rawFactor !== null &&
        diagnostic.fitWidth.rawFactor < 0.5 &&
        diagnostic.fitWidth.appliedFactor === 1,
      `Overflow was not rejected: ${JSON.stringify(diagnostic.fitWidth)}`,
    )
  await writeFile(join(evidenceDir, `${name}.json`), JSON.stringify({ name, ...evidence }, null, 2))
  return evidence
}

async function injectVisual30(id, url) {
  // 切到已有手动 100% 入口，结束上一轮自动适宽测量，再建立独立 visual scale 前置。
  await page.evaluate((tabId) => window.cclinkStudio.browser.setZoom(tabId, 1), id)
  const diagnostic = await page.evaluate(
    (tabId) => window.cclinkStudio.browser.getRuntimeDiagnostics(tabId),
    id,
  )
  // 生产下限为 1；仅本次故障注入临时放开，以复现历史 visual scale 30% 异常。
  await electronApp.evaluate(async ({ webContents }, wcId) => {
    await webContents.fromId(wcId).setVisualZoomLevelLimits(0.1, 3)
  }, diagnostic.webContentsId)
  const webPage = await browserPage(url)
  const session = await webPage.context().newCDPSession(webPage)
  await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 0.3 })
  const scale = await webPage.evaluate(() => visualViewport.scale)
  console.log(`Visual scale before test CDP release: ${scale}`)
  if (Math.abs(scale - 0.3) >= 0.001) {
    await session.detach()
    throw new Error(`30% visual scale precondition failed while CDP attached: ${scale}`)
  }
  // 保留注入会话直到产品复位被实测确认，避免 detach 自动清除 Emulation 状态冒充产品恢复。
  return {
    before: scale,
    release: async () => {
      await session.detach().catch(() => {})
      await electronApp
        .evaluate(async ({ webContents }, wcId) => {
          const wc = webContents.fromId(wcId)
          if (wc && !wc.isDestroyed()) await wc.setVisualZoomLevelLimits(1, 3)
        }, diagnostic.webContentsId)
        .catch(() => {})
    },
  }
}

async function check(name, operation) {
  try {
    const detail = await operation()
    results.push({ name, ok: true, detail })
    console.log(`PASS ${name}${detail ? ` ${JSON.stringify(detail)}` : ''}`)
    return true
  } catch (error) {
    results.push({ name, ok: false, error: error.message })
    console.error(`FAIL ${name}: ${error.stack}`)
    return false
  }
}

const layoutA = {
  activePanel: 'files',
  sidebarWidth: 180,
  agentPanelWidth: 260,
  sidebarVisible: false,
  agentPanelMode: 'right',
  agentPanelModeSource: 'user',
}
const layoutB = {
  activePanel: 'company-accounts',
  sidebarWidth: 420,
  agentPanelWidth: 600,
  sidebarVisible: true,
  agentPanelMode: 'hidden',
  agentPanelModeSource: 'user',
}
const urlA = `${fixtureOrigin}/a`
const urlB = `${fixtureOrigin}/b`

try {
  startRuntime()
  await connect()
  const setupReady = await check('default workspace and create A/B layouts', async () => {
    await open(c)
    const defaults = await layout()
    assert(
      defaults.sidebarWidth === 250 && defaults.agentPanelWidth === 350 && defaults.sidebarVisible,
      'Missing layout did not use defaults',
    )
    await open(a)
    await setLayout(layoutA)
    browserATabId = await openBrowser(urlA)
    await measure(browserATabId, urlA, 'new-tab-a')
    await open(b)
    await setLayout(layoutB)
    const id = await openBrowser(urlB)
    await measure(id, urlB, 'new-tab-b')
  })
  if (!setupReady) throw new Error('Smoke fixture setup failed; dependent checks skipped')
  await check('A → B → A after full open completion and persisted isolation', async () => {
    for (const path of [a, b, a]) {
      await open(path)
      await assertLayout(path, path === a ? layoutA : layoutB)
    }
    const values = { a: await stored(a), b: await stored(b) }
    for (const [key, value] of Object.entries(layoutA))
      assert(values.a[key] === value, `A stored ${key}`)
    for (const [key, value] of Object.entries(layoutB))
      assert(values.b[key] === value, `B stored ${key}`)
    return values
  })
  await check('native View bounds follow sidebar and Agent layout', async () => {
    await measure(browserATabId, urlA, 'returned-a')
    await setLayout({ ...layoutA, sidebarVisible: true, sidebarWidth: 420, agentPanelWidth: 600 })
    await measure(browserATabId, urlA, 'panels-wide')
    await setLayout(layoutA)
    await measure(browserATabId, urlA, 'panels-restored')
  })
  await check('right Agent navigation, widths, drafts and controlled background IPC', async () =>
    runAgentNavigationSmoke({ page, electronApp, resizeWindow, evidenceDir }),
  )
  await check('unified left toggle retains tree position, widths and right Agent', async () => {
    const measurements = []
    const geometry = () =>
      page.evaluate(() => {
        const bounds = (selector) => {
          const rect = document.querySelector(selector).getBoundingClientRect()
          return { x: rect.x, width: rect.width }
        }
        return {
          navigation: document.querySelector('.activity-bar')
            ? bounds('.activity-bar')
            : { width: 0 },
          sidebar: bounds('.workspace-sidebar-shell'),
          workbench: bounds('.workbench'),
          agent: bounds('.agent-side-shell'),
          scroll: document.querySelector('[data-layout-scroll-fixture]')?.scrollTop,
          expanded: document
            .querySelector('.file-tree-item.directory')
            ?.getAttribute('aria-expanded'),
          inert: document.querySelector('.workspace-sidebar-shell').inert,
        }
      })
    for (const viewport of [1440, 900]) {
      await resizeWindow(1440)
      await setLayout({ ...layoutA, sidebarVisible: true, sidebarWidth: 300, agentPanelWidth: 350 })
      const directory = page.getByRole('treeitem').filter({ hasText: 'navigation-fixture' }).first()
      if ((await directory.getAttribute('aria-expanded')) !== 'true') await directory.click()
      await page.waitForFunction(
        () => document.querySelectorAll('.file-tree-item.file').length >= 80,
      )
      await resizeWindow(viewport)
      await page.evaluate(() => {
        const scroller = ['.file-tree', '.sidebar-content']
          .map((selector) => document.querySelector(selector))
          .find((el) => el.scrollHeight > el.clientHeight + 620)
        if (!scroller) throw new Error('No scrollable tree container')
        scroller.dataset.layoutScrollFixture = 'true'
        scroller.scrollTop = 620
      })
      await page.waitForTimeout(300)
      const before = await geometry()
      const saved = await stored(a)
      assert(before.scroll >= 600, 'Scrollable file tree fixture not established')
      await page.keyboard.press('ControlOrMeta+B')
      await until(
        geometry,
        (value) => value.navigation.width === 0 && value.sidebar.width === 0,
        'hidden project navigation',
      )
      const collapsed = await geometry()
      assert(
        collapsed.agent.width === before.agent.width && collapsed.agent.x === before.agent.x,
        'Left toggle moved the Agent',
      )
      assert(collapsed.inert, 'Hidden sidebar remains keyboard-accessible')
      assert(
        collapsed.scroll === before.scroll && collapsed.expanded === 'true',
        'Collapse discarded tree state',
      )
      assert(
        collapsed.workbench.width >= before.workbench.width + before.sidebar.width - 1,
        'Released width did not reach workbench',
      )
      assert(
        await page
          .locator('.activity-bar-label')
          .evaluateAll((labels) =>
            labels.every((label) => getComputedStyle(label).display === 'none'),
          ),
        'Compact navigation still shows text',
      )
      await measure(browserATabId, urlA, `unified-collapsed-${viewport}`)
      await page.screenshot({ path: join(evidenceDir, `unified-collapsed-${viewport}.png`) })
      await page.keyboard.press('ControlOrMeta+B')
      await until(
        geometry,
        (value) =>
          value.sidebar.width === before.sidebar.width &&
          value.navigation.width === before.navigation.width,
        'Previous sidebar width restored',
      )
      const expanded = await geometry()
      assert(
        expanded.scroll === before.scroll && expanded.expanded === 'true',
        'Expand lost tree position',
      )
      assert(
        expanded.agent.width === before.agent.width && expanded.agent.x === before.agent.x,
        'Expand moved the Agent',
      )
      assert(!expanded.inert, 'Expanded sidebar remains inert')
      assert(
        JSON.stringify(await stored(a)) === JSON.stringify(saved),
        'Toggle changed saved width preferences',
      )
      await measure(browserATabId, urlA, `unified-expanded-${viewport}`)
      await page.screenshot({ path: join(evidenceDir, `unified-expanded-${viewport}.png`) })
      await page.keyboard.press('ControlOrMeta+B')
      await page.locator('[data-project-nav-button]').click()
      await (await sidebarEntry(page, '文件')).click()
      await until(
        geometry,
        (value) => value.sidebar.width === before.sidebar.width,
        'Compact icon opens left group',
      )
      measurements.push({ viewport, before, collapsed, expanded })
    }
    await resizeWindow(1440)
    await setLayout(layoutA)
    return measurements
  })
  await check(
    'compact Agent drag returning to origin retains display and saved target',
    async () => {
      await setLayout({ ...layoutA, sidebarVisible: true, sidebarWidth: 250, agentPanelWidth: 350 })
      await resizeWindow(900, 560)
      await page.keyboard.press('ControlOrMeta+B')
      const agentWidth = () =>
        page.locator('.agent-side-shell').evaluate((el) => el.getBoundingClientRect().width)
      // 900 - 250 sidebar - 2 × 4 handles - 320 minimum workbench.
      await until(agentWidth, (width) => width === 322, 'Compact Agent stays at 322px')
      const box = await page.getByRole('separator', { name: 'Agent 面板宽度' }).boundingBox()
      await page.mouse.move(box.x + 2, box.y + 50)
      await page.mouse.down()
      await page.mouse.move(box.x - 18, box.y + 50)
      await until(agentWidth, (width) => Math.abs(width - 342) < 1, 'Retained Agent previews drag')
      await page.mouse.move(box.x + 2, box.y + 50)
      await until(
        agentWidth,
        (width) => Math.abs(width - 322) < 1,
        'Returning pointer restores retained display',
      )
      await page.mouse.up()
      assert(
        (await stored(a)).agentPanelWidth === 350,
        'Return-to-origin overwrote saved Agent target',
      )
      await page.mouse.move(box.x + 2, box.y + 50)
      await page.mouse.down()
      await page.mouse.move(box.x - 18, box.y + 50)
      await page.mouse.up()
      await until(agentWidth, (width) => Math.abs(width - 342) < 1, 'Explicit Agent resize commits')
      assert((await stored(a)).agentPanelWidth === 342, 'Explicit resize not saved')
      await page.keyboard.press('ControlOrMeta+B')
      await until(
        agentWidth,
        (width) => Math.abs(width - 342) < 1,
        'Expansion retains explicitly resized Agent',
      )
      await resizeWindow(1440)
      await setLayout(layoutA)
      return { before: 322, preview: 342, returned: 322, savedAfterReturn: 350, committed: 342 }
    },
  )
  await check('window shrink/grow never overwrites the saved target width', async () => {
    await setLayout({ ...layoutA, agentPanelWidth: 700 })
    const before = await stored(a)
    await resizeWindow(900)
    await until(
      () =>
        page
          .locator('.agent-side-shell')
          .evaluate((element) => element.getBoundingClientRect().width),
      (width) => width < 700,
      'Agent display clamp',
    )
    assert((await layout()).agentPanelWidth === 700, 'Small window changed store target')
    assert(
      JSON.stringify(await stored(a)) === JSON.stringify(before),
      'Small window changed persisted target',
    )
    await resizeWindow(1440)
    await until(
      () =>
        page
          .locator('.agent-side-shell')
          .evaluate((element) => element.getBoundingClientRect().width),
      (width) => Math.abs(width - 700) < 1,
      'Expanded Agent target',
    )
    await setLayout(layoutA)
  })
  await check('text navigation, all pointer and keyboard menu opens, and settings', async () => {
    await setLayout({ ...layoutA, sidebarVisible: true })
    const entries = [
      '文件',
      '交办',
      '写作',
      '素材库',
      '选题排期',
      '多平台写稿',
      '投稿管理',
      '视频创作',
      '结构设计',
      '浏览器',
      '终端记录',
      '定时任务',
      '网站与账号',
      '数据源',
    ]
    for (const name of entries) {
      await page.evaluate(async () =>
        (await import('/src/stores/ui-store.ts')).useUIStore.getState().showProjectNav(),
      )
      await (await sidebarEntry(page, name)).click()
      const check = async () =>
        assert(
          (await (await sidebarEntry(page, name)).getAttribute('aria-pressed')) === 'true',
          name,
        )
      await check()
      for (const keyboard of [false, true]) {
        const button = await sidebarEntry(page, name)
        if (keyboard) await button.press('Shift+F10')
        else await button.click({ button: 'right' })
        const menu = page.locator('.unified-context-menu')
        // An open panel shows its entry as a checked item.
        await menu.locator('[role^="menuitem"]', { hasText: /打开/ }).first().click()
        if (name === '浏览器' && !keyboard)
          assert((await page.locator('.activity-panel[data-panel=browser]').count()) === 0, name)
        else await check()
      }
      await page.keyboard.press('Escape')
    }
    await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
    await page.locator('#studio-settings-page').waitFor({ state: 'visible' })
    // 三栏模式下，左栏开关在设置页内收起/展开设置导航，不退出设置。
    await page.locator('[data-project-nav-button]').click()
    assert(
      await page.locator('#studio-settings-page').isVisible(),
      'Toggling sidebar inside settings must stay on settings',
    )
    await page.locator('[data-project-nav-button]').click()
    await page.locator('#studio-settings-page').getByRole('button', { name: '返回工作台' }).click()
    await page.locator('#studio-settings-page').waitFor({ state: 'detached' })
    await page.evaluate(async () =>
      (await import('/src/stores/ui-store.ts')).useUIStore.getState().showProjectNav(),
    )
    await selectCapability(page, '文件')
    await selectCapability(page, '文件')
    assert(
      await page.locator('.activity-panel[data-panel=files]').isVisible(),
      'Reselection keeps the panel open',
    )
    await page.locator('.activity-panel-close').click()
    assert(
      (await page.locator('.cap-select-btn').isVisible()) &&
        !(await page.locator('.activity-panel').count()),
      'Close only the panel',
    )
    await selectCapability(page, '文件')
    assert(
      await page.locator('.activity-panel[data-panel=files]').isVisible(),
      'Repeated ordinary click must reopen',
    )
    await setLayout(layoutA)
    await page.evaluate(
      async (id) =>
        (await import('/src/stores/tab-store.ts')).useTabStore.getState().activateTab(id),
      browserATabId,
    )
  })
  await check(
    'compressed sidebar gestures preview without saving and commit only final changes',
    async () => {
      const targets = { ...layoutA, sidebarWidth: 250, agentPanelWidth: 350, sidebarVisible: true }
      await setLayout(targets)
      await resizeWindow(780, 560)
      await until(
        () =>
          page
            .locator('.workspace-sidebar-shell')
            .evaluate((el) => el.getBoundingClientRect().width),
        (width) => Math.abs(width - 232) < 1,
        'Sidebar 232px clamp',
      )
      const expectedWidths = { navigation: 232, sidebar: 232, agent: 220, workbench: 320 }
      const widths = await until(
        () =>
          page.evaluate(() =>
            Object.fromEntries(
              [
                ['navigation', '.activity-bar'],
                ['sidebar', '.workspace-sidebar-shell'],
                ['agent', '.agent-side-shell'],
                ['workbench', '.workbench'],
              ].map(([key, selector]) => [
                key,
                document.querySelector(selector).getBoundingClientRect().width,
              ]),
            ),
          ),
        (widths) =>
          Object.entries(expectedWidths).every(
            ([key, expected]) => Math.abs(widths[key] - expected) < 1,
          ),
        'Complete real 900px layout after transitions',
      )
      await page.screenshot({ path: join(evidenceDir, 'compressed-three-columns.png') })
      await writeFile(
        join(evidenceDir, 'compressed-three-columns.json'),
        JSON.stringify(widths, null, 2),
      )
      const before = await stored(a)
      const handle = page.getByRole('separator', { name: '侧栏宽度', exact: true })
      const box = await handle.boundingBox()
      const x = box.x + 2,
        y = box.y + 50
      const start = async () => {
        await page.mouse.move(x, y)
        await page.mouse.down()
      }
      await start()
      await page.mouse.move(x - 16, y)
      await until(
        () =>
          page
            .locator('.workspace-sidebar-shell')
            .evaluate((el) => el.getBoundingClientRect().width),
        (width) => Math.abs(width - 216) < 1,
        'live preview 216',
      )
      assert(
        JSON.stringify(await stored(a)) === JSON.stringify(before),
        'Preview wrote persistent layout',
      )
      await page.mouse.move(x, y)
      await page.mouse.up()
      assert(
        JSON.stringify(await stored(a)) === JSON.stringify(before),
        'Round trip overwrote target',
      )
      await start()
      await page.mouse.move(x + 40, y)
      await page.mouse.up()
      assert(
        JSON.stringify(await stored(a)) === JSON.stringify(before),
        'Clamped gesture overwrote target',
      )
      await start()
      await page.mouse.move(x - 16, y)
      await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      await page.mouse.up()
      assert(
        JSON.stringify(await stored(a)) === JSON.stringify(before),
        'Cancelled gesture overwrote target',
      )
      await start()
      await page.mouse.move(x - 16, y)
      await resizeWindow(920, 560)
      await page.mouse.up()
      const afterResize = await stored(a)
      assert(
        JSON.stringify(afterResize) === JSON.stringify(before),
        `Window resize committed preview: ${JSON.stringify({ before, afterResize })}`,
      )
      await resizeWindow(780, 560)
      await until(
        () =>
          page
            .locator('.workspace-sidebar-shell')
            .evaluate((el) => el.getBoundingClientRect().width),
        (width) => Math.abs(width - 232) < 1,
        'Clamp after resize cancellation',
      )
      await start()
      await page.mouse.move(x - 16, y)
      await page.mouse.up()
      assert((await stored(a)).sidebarWidth === 216, 'Final target not committed')
      await resizeWindow(1440)
      assert((await layout()).sidebarWidth === 216, 'Grow lost committed target')
      await setLayout(layoutA)
    },
  )
  await check('sidebar toggle cancels Agent drag without saving stale budget', async () => {
    const agentWidth = () =>
      page.locator('.agent-side-shell').evaluate((el) => el.getBoundingClientRect().width)
    const snapshot = async () => ({
      saved: await stored(a),
      displayedAgentWidth: await agentWidth(),
      activeDrag: await page.evaluate(() => document.body.classList.contains('is-resizing-panels')),
    })
    try {
      await setLayout({ ...layoutA, sidebarWidth: 250, agentPanelWidth: 700 })
      await resizeWindow(900, 560)
      await until(agentWidth, (width) => Math.abs(width - 576) < 1, 'Agent 576px clamp')
      const before = await snapshot()
      assert(before.saved.agentPanelWidth === 700, 'Agent target precondition not 700px')
      const box = await page.getByRole('separator', { name: 'Agent 面板宽度' }).boundingBox()
      const x = box.x + 2,
        y = box.y + 50
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 20, y)
      await until(agentWidth, (width) => Math.abs(width - 556) < 1, 'Agent 556px preview')
      const preview = await snapshot()
      assert(preview.activeDrag, 'Agent preview has no active gesture')
      assert(preview.saved.agentPanelWidth === 700, 'Preview overwrote Agent target')
      await page.keyboard.press('Meta+b')
      await page.waitForFunction(async () => {
        const { useUIStore } = await import('/src/stores/ui-store.ts')
        return useUIStore.getState().sidebarVisible
      })
      await until(
        agentWidth,
        (width) => Math.abs(width - 576) < 1,
        'Agent returns to its pre-drag width after sidebar toggle',
      )
      const cancelled = await snapshot()
      assert(!cancelled.activeDrag, 'Sidebar budget change did not cancel the gesture')
      await page.mouse.up()
      const after = await snapshot()
      assert(after.saved.sidebarVisible, 'Sidebar toggle was discarded')
      assert(after.saved.agentPanelWidth === 700, 'Stale drag candidate overwrote Agent target')
      await resizeWindow(1440)
      await until(agentWidth, (width) => Math.abs(width - 700) < 1, 'Agent restored to 700px')
      const restored = await snapshot()
      const evidence = { before, preview, cancelled, after, restored }
      await writeFile(
        join(evidenceDir, 'drag-budget-change.json'),
        JSON.stringify(evidence, null, 2),
      )
      return evidence
    } finally {
      await page.mouse.up()
      await resizeWindow(1440)
      await setLayout(layoutA)
    }
  })
  await check('active drag cancels on workspace switch and ignores the old pointer', async () => {
    const handle = page.getByRole('separator', { name: 'Agent 面板宽度' })
    const bounds = await handle.boundingBox()
    await page.mouse.move(bounds.x + 2, bounds.y + 50)
    await page.mouse.down()
    await open(b)
    await page.mouse.move(bounds.x - 200, bounds.y + 50)
    await page.mouse.up()
    await assertLayout(b, layoutB)
    assert(
      !(await page.evaluate(() => document.body.classList.contains('is-resizing-panels'))),
      'Drag CSS not released',
    )
    await open(a)
    await assertLayout(a, layoutA)
  })
  await check('page zoom 30% restores to 100% through production fit', async () => {
    await page.evaluate((id) => window.cclinkStudio.browser.setZoom(id, 0.3), browserATabId)
    const before = await page.evaluate(
      (id) => window.cclinkStudio.browser.getRuntimeDiagnostics(id),
      browserATabId,
    )
    assert(
      Math.abs(before.fitWidth.actualZoomFactor - 0.3) < 0.001,
      'Page zoom precondition not 30%',
    )
    await page.evaluate((id) => window.cclinkStudio.browser.fitWidth(id), browserATabId)
    await measure(browserATabId, urlA, 'page-zoom-restored')
  })
  await check(
    'visual scale 30% restores to 100% without reload through production fit',
    async () => {
      const webPage = await browserPage(urlA)
      await webPage.locator('#draft').fill('preserve-through-fit')
      const injected = await injectVisual30(browserATabId, urlA)
      try {
        await page.evaluate((id) => window.cclinkStudio.browser.fitWidth(id), browserATabId)
        const evidence = await measure(browserATabId, urlA, 'visual-scale-restored')
        assert(
          (await webPage.locator('#draft').inputValue()) === 'preserve-through-fit',
          'Fit reloaded the page',
        )
        return {
          before: injected.before,
          after: evidence.actual.visualScale,
          pageZoom: evidence.diagnostic.fitWidth.actualZoomFactor,
        }
      } finally {
        await injected.release()
      }
    },
  )
  await check(
    'visual scale 30% resets across A → B → A through existing View lifecycle',
    async () => {
      const injected = await injectVisual30(browserATabId, urlA)
      try {
        await open(b)
        await open(a)
        await assertLayout(a, layoutA)
        const evidence = await measure(browserATabId, urlA, 'visual-activation-restored', false)
        return { before: injected.before, after: evidence.actual.visualScale }
      } finally {
        await injected.release()
      }
    },
  )
  await check('in-page navigation and browser history preserve 100% zoom', async () => {
    await page.evaluate((id) => window.cclinkStudio.browser.fitWidth(id), browserATabId)
    const webPage = await browserPage(urlA)
    await webPage.evaluate(() => history.pushState({}, '', '#layout-navigation'))
    await measure(browserATabId, urlA, 'in-page-navigation')
    await webPage.goto(`${urlA}?navigation=2`)
    await measure(browserATabId, urlA, 'full-navigation')
    await page.evaluate((id) => window.cclinkStudio.browser.goBack(id), browserATabId)
    await measure(browserATabId, urlA, 'history-back')
  })
  await check(
    'restart restores workspace-specific Agent columns, widths and native Browser zoom',
    async () => {
      const navigationA = {
        ...layoutA,
        agentPanelWidth: 700,
        agentContentMode: 'chat',
        agentListWidth: 240,
      }
      const navigationB = {
        ...layoutB,
        agentPanelMode: 'right',
        agentContentMode: 'list',
        agentListWidth: 200,
      }
      try {
        await open(b)
        await setLayout(navigationB)
        await open(a)
        await setLayout(navigationA)
        await flush()
        await browser.close()
        await connect()
        await assertLayout(a, navigationA)
        await page.waitForSelector('[data-agent-navigation="chat"]')
        await measure(browserATabId, urlA, 'restart-a')
        await open(b)
        // The conversation list is a temporary view: reopening a project returns to the chat.
        await assertLayout(b, { ...navigationB, agentContentMode: 'chat' })
        await page.waitForSelector('[data-agent-navigation="chat"]')
        const restoredWidth = await until(
          () => page.locator('.agent-side-shell').evaluate((element) => element.clientWidth),
          (width) => Math.abs(width - navigationB.agentPanelWidth) < 2,
          'B restored Agent width after layout transition',
        )
        await open(a)
        await assertLayout(a, navigationA)
        await page.waitForSelector('[data-agent-navigation="chat"]')
        await page.screenshot({ path: join(evidenceDir, 'restored-layout.png') })
        return { widthA: 700, widthB: restoredWidth }
      } finally {
        await open(b)
        await setLayout(layoutB)
        await open(a)
        await setLayout(layoutA)
      }
    },
  )
  await check(
    'real window sizes, complete text, states, themes and non-default app zoom',
    async () => {
      await setLayout({ ...layoutA, sidebarVisible: true, sidebarWidth: 250, agentPanelWidth: 350 })
      for (const zoom of [1, 1.25]) {
        await electronApp.evaluate(
          ({ BrowserWindow }, factor) =>
            BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor),
          zoom,
        )
        for (const [width, height] of [
          [1400, 900],
          [900, 560],
          [800, 560],
        ]) {
          await resizeWindow(width, height)
          for (const theme of ['dark', 'light']) {
            await page.evaluate(async () =>
              (await import('/src/stores/ui-store.ts')).useUIStore.getState().showPanel('files'),
            )
            await page.locator('.activity-nav').waitFor()
            await page.evaluate(
              async (value) =>
                (await import('/src/stores/theme-store.ts')).useThemeStore
                  .getState()
                  .setTheme(value),
              theme,
            )
            const geometry = await page.locator('.activity-bar').evaluate((bar) => {
              const nav = bar.getBoundingClientRect()
              const labels = [
                ...bar.querySelectorAll('.activity-nav-current, .activity-all .activity-bar-label'),
              ].map((label) => {
                const rect = label.getBoundingClientRect(),
                  button = label.parentElement.getBoundingClientRect()
                const range = document.createRange()
                range.selectNodeContents(label)
                return {
                  text: label.textContent,
                  fits:
                    !rect.width ||
                    (range.getBoundingClientRect().width <= rect.width + 0.5 &&
                      rect.left >= button.left &&
                      rect.right <= button.right),
                  font: getComputedStyle(label).fontSize,
                }
              })
              const settings = document
                .querySelector('.project-sidebar-footer')
                .getBoundingClientRect()
              return {
                width: nav.width,
                labels,
                settingsBottom: settings.bottom,
                viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
              }
            })
            assert(
              geometry.width >= 160 &&
                geometry.labels.length === 2 &&
                geometry.labels.every((label) => label.fits && parseFloat(label.font) >= 12),
              `Text does not fit: ${JSON.stringify(geometry)}`,
            )
            assert(
              geometry.settingsBottom <= geometry.viewport.height,
              'Settings outside real window',
            )
            await page.locator('.activity-panel-close').click()
            assert(
              (await page.locator('.cap-select-btn').isVisible()) &&
                !(await page.locator('.activity-panel').count()),
              'Files panel closes independently',
            )
            await selectCapability(page, '文件')
            const bot = page.locator('[aria-label="主机 Bot"]')
            await bot.hover()
            await bot.focus()
            assert(
              (await page.locator('.activity-nav-current').innerText()) === '文件',
              'Hover/focus changed selection',
            )
            const mode = await sidebarEntry(page, '结构设计')
            await mode.focus()
            const rect = await mode.boundingBox()
            assert(
              rect &&
                rect.y >= 0 &&
                rect.y + rect.height <= (await page.evaluate(() => innerHeight)),
              'Keyboard focus clipped',
            )
            await page.keyboard.press('Escape')
            await page.locator('.activity-all').focus()
            // Every expanded file row is a Tab stop, and the tree fixture has 80 of them.
            for (
              let index = 0;
              index < 250 &&
              !(await page
                .locator('.project-sidebar-footer button')
                .evaluate((el) => el === document.activeElement));
              index++
            )
              await page.keyboard.press('Tab')
            assert(
              await page
                .locator('.project-sidebar-footer button')
                .evaluate((el) => el === document.activeElement),
              'Tab order lost settings',
            )
            const windowBounds = await electronApp.evaluate(({ BrowserWindow }) => ({
              content: BrowserWindow.getAllWindows()[0].getContentBounds(),
              zoom: BrowserWindow.getAllWindows()[0].webContents.getZoomFactor(),
            }))
            await writeFile(
              join(evidenceDir, `navigation-${width}-${theme}-${zoom}.json`),
              JSON.stringify({ geometry, windowBounds }, null, 2),
            )
            const screenshot = await electronApp.evaluate(async ({ BrowserWindow }) =>
              (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'),
            )
            await writeFile(
              join(evidenceDir, `navigation-${width}-${theme}-${zoom}.png`),
              Buffer.from(screenshot, 'base64'),
            )
          }
        }
        await resizeWindow(1400, 900)
        await setLayout(layoutA)
        await page.evaluate(
          async (id) =>
            (await import('/src/stores/tab-store.ts')).useTabStore.getState().activateTab(id),
          browserATabId,
        )
        const native = await measure(browserATabId, urlA, `browser-app-zoom-${zoom}`)
        const { rendererBounds, nativeBounds } = native.diagnostic.layout
        for (const key of ['x', 'y', 'width', 'height'])
          assert(
            Math.abs(nativeBounds[key] - rendererBounds[key] * zoom) <= 1,
            `Browser DIP conversion ${key} at ${zoom}`,
          )
      }
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1),
      )
      await resizeWindow(1440)
      await setLayout(layoutA)
    },
  )
  await check('Studio settings cover the workbench without touching project layouts', async () => {
    await open(settingsDefault)
    await page.waitForFunction(async () => {
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      const ui = useUIStore.getState()
      return ui.agentPanelMode === 'right' && ui.agentPanelModeSource === 'system'
    })
    const systemLayout = await layout()
    const settings = page.locator('#studio-settings-page')
    await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
    await settings.waitFor({ state: 'visible' })
    await page.screenshot({ path: join(evidenceDir, 'settings-open.png') })
    // Picking a project in the top bar leaves the settings page, as a user would.
    await page.locator('.app-topbar').getByText(basename(b), { exact: true }).click()
    await settings.waitFor({ state: 'detached' })
    await until(layout, (current) => current.workspaceKey === b, 'Project B opened')
    await assertLayout(b, layoutB)
    const userLayout = await layout()
    assert(userLayout.agentPanelModeSource === 'user', 'Settings overwrote the user layout')
    await open(settingsDefault)
    const reopened = await layout()
    assert(
      reopened.agentPanelMode === systemLayout.agentPanelMode &&
        reopened.sidebarWidth === systemLayout.sidebarWidth,
      'Settings changed the default project layout',
    )
    return { systemLayout, userLayout }
  })
  await check('real scheduled Runtime query/event counter without Agent calls', async () =>
    runActivityCountSmoke({ evidenceDir, workspaceRoot, rootDir }),
  )
} finally {
  await writeFile(
    join(evidenceDir, 'results.json'),
    JSON.stringify({ results, evidenceDir }, null, 2),
  )
  await browser?.close().catch(() => {})
  await stopRuntime()
  await new Promise((resolve) => fixture.close(resolve))
  await rm(workspaceRoot, { recursive: true, force: true })
  console.log(`Evidence: ${evidenceDir}`)
  console.log(`Temporary smoke workspaces removed: ${workspaceRoot}`)
}
if (results.some((result) => !result.ok)) process.exitCode = 1
