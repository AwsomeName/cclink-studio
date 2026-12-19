#!/usr/bin/env node
// 真实 Electron 验收：切页栏（标签）与本页栏（当前页操作）两行顶栏。
// 使用隔离 userData 与临时项目目录，网页来自本机临时 HTTP 服务，不访问外网。
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { rmSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'
import { createFromTabMenu, openTabCreateMenu } from './tab-create-menu.mjs'

const { logFile, rendererOrigin, runDir, runRestart } = createSmokeRuntime(import.meta.url)
const keepRunning = process.argv.includes('--keep-running')
const screenshotDir = process.env.CCLINK_TAB_TWO_ROWS_SCREENSHOTS || join(runDir, 'screenshots')
const results = []
let browserRef = null
let pageRef = null
let workspaceDir = null
let server = null
let startedBySmoke = false

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function readLog() {
  return readFile(logFile, 'utf8').catch(() => '')
}

/** 本次隔离运行目录启动的 Electron 主进程（按环境变量识别，不碰用户自己的实例）。 */
function smokeElectronPids() {
  let pids = []
  try {
    pids = execFileSync('pgrep', ['-f', 'electron-dev/.*/MacOS/Electron \\.'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
  } catch {
    return []
  }
  return pids.filter((pid) => {
    try {
      return execFileSync('ps', ['eww', '-p', pid], { encoding: 'utf8' }).includes(
        `CCLINK_STUDIO_RUN_DIR=${runDir}`,
      )
    } catch {
      return false
    }
  })
}

function killSmokeElectron() {
  for (const pid of smokeElectronPids()) {
    try {
      process.kill(Number(pid), 'SIGTERM')
    } catch {
      // 已退出。
    }
  }
}

async function probeCdpPort() {
  for (const pid of smokeElectronPids()) {
    let output = ''
    try {
      output = execFileSync('lsof', ['-a', '-p', pid, '-iTCP', '-sTCP:LISTEN', '-Fn'], {
        encoding: 'utf8',
      })
    } catch {
      continue
    }
    for (const line of output.split('\n')) {
      const port = line.startsWith('n') ? line.split(':').pop() : null
      if (!port) continue
      const ok = await fetch(`http://127.0.0.1:${port}/json/version`)
        .then((response) => response.ok)
        .catch(() => false)
      if (ok) return port
    }
  }
  return null
}

/** 先看日志里的 CDP 行；本机日志未收到 Electron 输出时，直接探测本次 Electron 的监听端口。 */
async function waitForCdpPort(previousLog) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < 120_000) {
    const completeLog = await readLog()
    const log =
      previousLog && completeLog.startsWith(previousLog)
        ? completeLog.slice(previousLog.length)
        : completeLog
    const match =
      log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//) ||
      log.match(/\[CCLink Studio\] CDP .*?:\s*(\d+)/)
    if (match) return match[1]
    const probed = await probeCdpPort()
    if (probed) return probed
    await sleep(1_000)
  }
  throw new Error(`CDP port not found in ${logFile} or by probing the smoke Electron`)
}

function restartFresh() {
  runRestart('stop')
  killSmokeElectron()
  runRestart('start')
}

async function connectRenderer(previousLog) {
  const port = await waitForCdpPort(previousLog)
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  const startedAt = Date.now()
  let page = null
  while (!page && Date.now() - startedAt < 20_000) {
    page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => candidate.url().startsWith(`${rendererOrigin}/`))
    if (!page) await sleep(500)
  }
  assert(page, `Renderer page ${rendererOrigin}/ not found`)
  await page.waitForSelector('.main-window', { timeout: 20_000 })
  browserRef = browser
  pageRef = page
  return page
}

async function restartAndReconnect() {
  const previousLog = await readLog()
  if (browserRef) await browserRef.close().catch(() => {})
  restartFresh()
  return connectRenderer(previousLog)
}

async function check(name, fn) {
  try {
    const detail = await fn()
    results.push({ name, status: 'pass' })
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } catch (error) {
    results.push({ name, status: 'fail' })
    console.error(`FAIL ${name} - ${error instanceof Error ? error.message : String(error)}`)
    await pageRef
      ?.screenshot({ path: join(screenshotDir, `fail-${results.length}.png`) })
      .catch(() => {})
  }
}

function startPageServer() {
  return new Promise((resolve) => {
    server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      const name = decodeURIComponent(request.url ?? '/').slice(1) || '首页'
      // /wide 重现 30% 缩放事故的横向溢出页面。
      const wide = name === 'wide' ? '<div style="width:2110px;height:20px">wide</div>' : ''
      response.end(
        `<!doctype html><title>${name}</title><body><h1>${name}</h1><input id="i">${wide}`,
      )
    })
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

/** 旧版设置：单行是旧默认值，没有迁移标记。 */
async function writeOldSettings() {
  const path = join(runDir, 'user-data', 'settings.json')
  const settings = await readFile(path, 'utf8')
    .then((value) => JSON.parse(value))
    .catch(() => ({ componentSetupPageSeenVersion: 1 }))
  // 其余设置保留，否则首次引导弹窗会再次出现并挡住操作。
  delete settings.macShortcutLayout
  delete settings.macNewTabTarget
  delete settings.tabTwoRowsMigrated
  delete settings.tabTwoRowsNoticePending
  settings.browserAddressBarAutoHide = true
  await writeFile(path, JSON.stringify(settings))
}

async function prepareWorkspace(path) {
  await mkdir(path, { recursive: true })
  await writeFile(join(path, '说明.md'), '# A\n\n| 列 | 列 |\n| --- | --- |\n| 1 | 2 |\n', 'utf8')
  await mkdir(join(path, 'docs'), { recursive: true })
  await writeFile(join(path, 'docs', '说明.md'), '# B\n', 'utf8')
  await writeFile(join(path, 'app.ts'), 'export const a = 1\n', 'utf8')
  await writeFile(
    join(path, 'pic.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
  )
  const userDataPath = join(runDir, 'user-data')
  await mkdir(userDataPath, { recursive: true })
  await writeOldSettings()
  const statePath = join(userDataPath, 'workspace-state.json')
  const state = await readFile(statePath, 'utf8')
    .then((value) => JSON.parse(value))
    .catch(() => ({ version: 2, workspaces: {}, localWorkspaces: {} }))
  state.version = 2
  state.workspaces ??= {}
  state.localWorkspaces ??= {}
  state.localWorkspaces['tab-two-rows-smoke'] = {
    workspaceKey: path,
    workspacePath: path,
    ownerKey: null,
    updatedAt: Date.now(),
    storage: 'fallback',
    projectId: null,
  }
  await writeFile(statePath, JSON.stringify(state), 'utf8')
}

const strip = (page) => page.locator('.tab-strip').first()
const tabs = (page) => page.locator('.tab-strip .tab')
const bar = (page) => page.getByRole('toolbar', { name: '本页栏' })

async function shot(page, name) {
  await page.screenshot({ path: join(screenshotDir, `${name}.png`) })
}

async function newWeb(page, url, title) {
  await createFromTabMenu(page, '网页')
  const input = page.locator('.url-input').first()
  await input.waitFor({ timeout: 15_000 })
  await page.waitForFunction(() => document.activeElement?.matches('.url-input'), null, {
    timeout: 5_000,
  })
  await input.fill(url)
  await input.press('Enter')
  await page
    .locator('.tab-strip .tab.active .tab-title', { hasText: title })
    .waitFor({ timeout: 20_000 })
}

function openPath(page, path, type = 'editor') {
  return page.evaluate(
    async ([filePath, tabType]) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      useTabStore.getState().openTab({
        type: tabType,
        title: filePath.split('/').pop(),
        icon: '📄',
        filePath,
      })
    },
    [path, type],
  )
}

const activeTab = (page) =>
  page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const tab = useTabStore.getState().getActiveTab()
    return tab && { id: tab.id, type: tab.type, title: tab.title }
  })

/** 网页必须从本页栏正下方开始，缩放不得被压低。 */
async function nativeBounds(page) {
  const { id } = await activeTab(page)
  const startedAt = Date.now()
  let last = null
  while (Date.now() - startedAt < 10_000) {
    last = await page.evaluate(async (tabId) => {
      const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
      const shell = document
        .querySelector('.editor-group.focused .browser-toolbar-shell')
        ?.getBoundingClientRect()
      return {
        shellBottom: shell?.bottom ?? null,
        y: runtime.layout?.rendererBounds?.y ?? null,
        overlaps: runtime.layout?.overlapsProtectedTop,
        zoom: runtime.viewState?.zoomFactor,
        active: (await window.cclinkStudio.browser.getActiveViewId()) === tabId,
      }
    }, id)
    if (
      last.active &&
      last.overlaps === false &&
      last.y !== null &&
      Math.abs(last.y - last.shellBottom) <= 1
    )
      return last
    await sleep(200)
  }
  throw new Error(`网页位置不对：${JSON.stringify(last)}`)
}

/** 两行都不得横向溢出，本页栏恒为 36px 且紧贴切页栏。 */
async function rowGeometry(page, label) {
  const result = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.editor-group')).map((group) => {
      const tabBar = group.querySelector('.tab-bar').getBoundingClientRect()
      const row = group.querySelector('.page-bar')
      const rowRect = row?.getBoundingClientRect()
      const over = (root) =>
        Array.from(root?.querySelectorAll('button, input, select, .page-bar-text') ?? [])
          .filter((el) => !el.closest('.tab-strip') && el.getClientRects().length)
          .filter((el) => {
            const r = el.getBoundingClientRect()
            const p = root.getBoundingClientRect()
            return r.right > p.right + 1 || r.left < p.left - 1
          })
          .map((el) => el.getAttribute('aria-label') || el.className)
      const buttons = Array.from(row?.querySelectorAll('.page-bar-right > *, .page-bar-main') ?? [])
        .filter((el) => el.getClientRects().length)
        .map((el) => el.getBoundingClientRect())
      return {
        tabBarHeight: tabBar.height,
        rowHeight: rowRect?.height ?? null,
        gap: rowRect ? rowRect.top - tabBar.bottom : null,
        overTop: over(group.querySelector('.tab-bar')),
        overRow: over(row),
        mainWidth: row?.querySelector('.page-bar-main')?.getBoundingClientRect().width ?? null,
        overlap: buttons.some((r, i) => i > 0 && r.left < buttons[i - 1].right - 1),
      }
    }),
  )
  for (const group of result) {
    assert(
      group.overTop.length === 0 &&
        group.overRow.length === 0 &&
        !group.overlap &&
        (group.rowHeight === null || (group.rowHeight === 36 && Math.abs(group.gap) <= 1)),
      `${label} 布局不对：${JSON.stringify(group)}`,
    )
  }
  return result
}

async function main() {
  await mkdir(screenshotDir, { recursive: true })
  const port = await startPageServer()
  const origin = `http://127.0.0.1:${port}`
  workspaceDir = join(homedir(), `cclink-studio-tab-two-rows-smoke-${Date.now()}`)
  await prepareWorkspace(workspaceDir)
  const initialLog = await readLog()
  restartFresh()
  startedBySmoke = true
  let page = await connectRenderer(initialLog)

  await page.evaluate(async (path) => {
    const result = await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(path)
    if (!result.success) throw new Error(result.error || '无法打开测试项目')
  }, workspaceDir)
  // 首次启动可能已经提示过并清掉标记：停掉应用，写回旧设置，再验证升级。
  const logBeforeUpgrade = await readLog()
  await browserRef.close().catch(() => {})
  runRestart('stop')
  killSmokeElectron()
  await writeOldSettings()
  runRestart('start')
  page = await connectRenderer(logBeforeUpgrade)
  await check('旧设置升级：单行改为两行，提示一次', async () => {
    await page.locator('.toast', { hasText: '单独一行' }).waitFor({ timeout: 20_000 })
    const settings = await page.evaluate(async () => {
      const { useSettingsStore } = await import('/src/stores/settings-store.ts')
      return useSettingsStore.getState().settings
    })
    assert(settings.browserAddressBarAutoHide === false, '仍是单行')
    await sleep(800)
    const saved = JSON.parse(await readFile(join(runDir, 'user-data', 'settings.json'), 'utf8'))
    assert(saved.tabTwoRowsMigrated === true, '没有写入迁移标记')
    assert(saved.tabTwoRowsNoticePending === false, '提示标记没有清掉')
  })

  page = await restartAndReconnect()
  await page.setViewportSize({ width: 1440, height: 900 })
  await sleep(1_500)
  await check('再次启动不再提示', async () => {
    assert((await page.locator('.toast', { hasText: '单独一行' }).count()) === 0, '重复提示')
  })

  await check('首页没有本页栏', async () => {
    assert((await bar(page).count()) === 0, '首页出现了本页栏')
    await shot(page, '01-home')
  })

  await check('＋菜单：项目齐全，快捷键标在会触发的那一项', async () => {
    const menu = await openTabCreateMenu(page)
    assert((await page.locator('.open-pages').count()) === 0, '左栏仍显示打开的页面')
    const labels = await menu
      .getByRole('menuitem')
      .evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')))
    assert(
      labels.join() === '网页,Markdown,终端,远程桌面,重新打开关闭的标签,最近关闭…',
      labels.join(),
    )
    const markdown = await menu.getByRole('menuitem', { name: 'Markdown' }).innerText()
    assert(markdown.includes('⌘T'), `Markdown 项没有 ⌘T：${markdown}`)
    await shot(page, '02-plus-menu')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    assert(
      await page.evaluate(() => document.activeElement?.matches('.tab-create-plus-button')),
      'Esc 后焦点没有回到＋按钮',
    )
  })

  await check('网页：两行、网页紧贴本页栏、缩放 100%', async () => {
    await newWeb(page, `${origin}/one`, 'one')
    const native = await nativeBounds(page)
    await rowGeometry(page, '网页')
    assert((await page.locator('.tab-browser-controls-slot').count()) === 0, '网页按钮还在标签行')
    await shot(page, '03-web')
    return JSON.stringify(native)
  })

  await check('横向溢出的宽页面不会被缩到 30%', async () => {
    await newWeb(page, `${origin}/wide`, 'wide')
    await sleep(2_500)
    const native = await nativeBounds(page)
    assert(native.zoom >= 0.5, `缩放被压低：${native.zoom}`)
    const visual = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const id = useTabStore.getState().activeTabId
      return window.cclinkStudio.browser.getRuntimeDiagnostics(id)
    })
    return `zoom=${native.zoom} mode=${visual.viewState.zoomMode}`
  })

  await check('焦点在网页里按 ⌘T：新建网页并聚焦网址；在文件里新建 Markdown', async () => {
    const before = await activeTab(page)
    const count = await tabs(page).count()
    // 原生按键进入网页，经主进程 before-input-event 转发。
    await page.evaluate(
      (id) => window.cclinkStudio.browser.dispatchFindShortcutForSmoke(id, 'workbench.newTab'),
      before.id,
    )
    await page.waitForFunction(
      (n) => document.querySelectorAll('.tab-strip .tab').length === n + 1,
      count,
      { timeout: 10_000 },
    )
    const created = await activeTab(page)
    assert(created.type === 'browser' && created.id !== before.id, JSON.stringify(created))
    await page.waitForFunction(() => document.activeElement?.matches('.url-input'), null, {
      timeout: 5_000,
    })
    await page.keyboard.press('Meta+KeyW')
    await openPath(page, join(workspaceDir, '说明.md'))
    await page.locator('.ProseMirror').first().waitFor({ timeout: 15_000 })
    await page.keyboard.press('Meta+KeyT')
    await page.locator('.tab.active .tab-title', { hasText: '未命名' }).waitFor()
    assert((await activeTab(page)).type === 'editor', '文件里 ⌘T 没有新建 Markdown')
  })

  await check('同名文件把目录写在前面', async () => {
    await openPath(page, join(workspaceDir, 'docs', '说明.md'))
    await page.locator('.tab-title', { hasText: 'docs/说明.md' }).waitFor({ timeout: 10_000 })
    const titles = await tabs(page).locator('.tab-title').allInnerTexts()
    return titles.join(' | ')
  })

  await check('Markdown：查找原地替换路径，Esc 还原；未保存显示圆点', async () => {
    await page.locator('.ProseMirror').first().click()
    await page.keyboard.press('Meta+KeyF')
    const find = page.locator('.page-bar .page-bar-find input')
    await find.waitFor({ timeout: 5_000 })
    await rowGeometry(page, 'Markdown 查找')
    await shot(page, '04-markdown-find')
    await find.press('Escape')
    await find.waitFor({ state: 'hidden' })
    await page.locator('.ProseMirror').first().click()
    await page.keyboard.type('x')
    await page.locator('.tab.active.dirty .tab-dirty-dot').waitFor({ timeout: 3_000 })
    await shot(page, '05-markdown')
  })

  await check('源码、图片：一行 36px，查找原地打开', async () => {
    await openPath(page, join(workspaceDir, 'app.ts'))
    await page.locator('.page-bar').first().waitFor()
    await sleep(800)
    await rowGeometry(page, '源码')
    await page.keyboard.press('Meta+KeyF')
    await page.locator('.page-bar .page-bar-find input').waitFor({ timeout: 5_000 })
    await page.keyboard.press('Escape')
    await shot(page, '06-source')
    await openPath(page, join(workspaceDir, 'pic.png'), 'file-preview')
    await page.locator('.page-bar').first().waitFor()
    await sleep(800)
    await rowGeometry(page, '图片')
    await shot(page, '07-image')
  })

  await check('终端：目录在中间，⌘F 查找可循环，结束后显示重新启动', async () => {
    await createFromTabMenu(page, '终端')
    await page.locator('.xterm').first().waitFor({ timeout: 20_000 })
    await sleep(2_000)
    await page.locator('.xterm').first().click()
    await page.keyboard.type('echo 中文abc 中文abc')
    await page.keyboard.press('Enter')
    await sleep(1_200)
    await rowGeometry(page, '终端')
    await page.keyboard.press('Meta+KeyF')
    const find = page.locator('.page-bar .page-bar-find input')
    await find.waitFor({ timeout: 5_000 })
    await find.fill('中文abc')
    const count = page.locator('.page-bar-find-count')
    await page.waitForFunction(
      () => /^\d+\/[2-9]/.test(document.querySelector('.page-bar-find-count')?.textContent ?? ''),
      null,
      { timeout: 5_000 },
    )
    const first = await count.innerText()
    await find.press('Enter')
    const second = await count.innerText()
    assert(first !== second, `下一个没有移动：${first} → ${second}`)
    await shot(page, '08-terminal-find')
    await find.press('Escape')
    await page.locator('.xterm').first().click()
    await page.keyboard.type('exit')
    await page.keyboard.press('Enter')
    await page.locator('.page-bar').getByRole('button', { name: '重新启动终端' }).waitFor({
      timeout: 15_000,
    })
    await shot(page, '09-terminal-ended')
    return `${first} → ${second}`
  })

  await check('标签多时先收窄，再进 +N；当前标签始终完整可见', async () => {
    for (let index = 0; index < 4; index++) await newWeb(page, `${origin}/p${index}`, `p${index}`)
    const read = () =>
      strip(page).evaluate((el) => {
        const box = el.getBoundingClientRect()
        const list = Array.from(el.children, (tab) => tab.getBoundingClientRect())
        const active = el.querySelector('.active').getBoundingClientRect()
        return {
          count: list.length,
          visible: list.filter((r) => r.left >= box.left - 1 && r.right <= box.right + 1).length,
          min: Math.min(...list.map((r) => Math.round(r.width))),
          active: Math.round(active.width),
          activeVisible: active.left >= box.left - 1 && active.right <= box.right + 1,
          more: document.querySelector('.tab-overflow-trigger')?.textContent ?? null,
        }
      })
    const evidence = []
    for (const width of [1440, 1100, 900]) {
      await page.setViewportSize({ width, height: 900 })
      await sleep(500)
      const state = await read()
      assert(state.min >= 95 && state.active >= 159 && state.activeVisible, JSON.stringify(state))
      assert(
        state.more === null
          ? state.visible === state.count
          : state.more.startsWith(`+${state.count - state.visible}`),
        `+N 数量不对：${JSON.stringify(state)}`,
      )
      await rowGeometry(page, `宽 ${width}`)
      await nativeBounds(page)
      await shot(page, `10-many-${width}`)
      evidence.push(`${width}: ${state.visible}/${state.count} ${state.more ?? ''}`)
    }
    return evidence.join('; ')
  })

  await check('+N 菜单：搜索、关闭后菜单不收', async () => {
    const trigger = page.locator('.tab-overflow-trigger')
    await trigger.click()
    const menu = page.locator('.tab-overflow-popover')
    await menu.waitFor()
    const before = await tabs(page).count()
    await page.locator('.tab-overflow-search').fill('p1')
    assert((await menu.locator('.tab-overflow-row').count()) === 1, '搜索没有过滤')
    await shot(page, '11-overflow-search')
    await menu.locator('.tab-overflow-close').click()
    await page.waitForFunction(
      (n) => document.querySelectorAll('.tab-strip .tab').length === n - 1,
      before,
    )
    assert(await menu.isVisible(), '关闭标签后菜单收起了')
    await page.keyboard.press('Escape')
  })

  await check('连续关闭：宽度不跳，鼠标移开后重排；中键可关', async () => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await sleep(500)
    const widths = () =>
      tabs(page).evaluateAll((list) => list.map((tab) => Math.round(tab.offsetWidth)))
    const before = await widths()
    const target = tabs(page).nth(0)
    await target.hover()
    await target.locator('.tab-close').click()
    await page.waitForFunction(
      (n) => document.querySelectorAll('.tab-strip .tab').length === n,
      before.length - 1,
    )
    const locked = await widths()
    assert(JSON.stringify(locked) === JSON.stringify(before.slice(1)), `${before} → ${locked}`)
    await page.mouse.move(600, 600)
    await sleep(400)
    const relaxed = await widths()
    await tabs(page).nth(0).click({ button: 'middle' })
    await page.waitForFunction(
      (n) => document.querySelectorAll('.tab-strip .tab').length === n,
      locked.length - 1,
    )
    return `${before.join()} → ${locked.join()} → ${relaxed.join()}`
  })

  await check('关闭当前标签后激活右邻；新标签插在当前标签右边', async () => {
    const ids = () =>
      tabs(page).evaluateAll((list) => list.map((tab) => tab.dataset.workbenchTabId))
    const order = await ids()
    await tabs(page).nth(1).click()
    await page.keyboard.press('Meta+KeyW')
    await page.waitForFunction(
      (n) => document.querySelectorAll('.tab-strip .tab').length === n,
      order.length - 1,
    )
    assert((await activeTab(page)).id === order[2], '没有激活右邻')
    await createFromTabMenu(page, 'Markdown')
    await page.waitForFunction(
      (n) => document.querySelectorAll('.tab-strip .tab').length === n,
      order.length,
    )
    const next = await ids()
    assert(next.indexOf((await activeTab(page)).id) === next.indexOf(order[2]) + 1, '位置不对')
  })

  await check('左右分栏：每组各有两行，＋在各自组里新建', async () => {
    await page.evaluate(() => document.activeElement?.blur?.())
    await page.locator('.tab-strip .tab', { hasText: 'p3' }).click()
    await nativeBounds(page)
    await page.getByRole('button', { name: '向右拆分', exact: true }).click()
    await page.locator('.editor-groups.split').waitFor()
    await sleep(800)
    await shot(page, '12-split')
    const rows = await rowGeometry(page, '分栏')
    assert(rows.length === 2 && rows.every((row) => row.rowHeight === 36), '有一组没有本页栏')
    // 点未聚焦组的本页栏按钮：一次点击就聚焦并执行。
    await page
      .getByTestId('editor-group-left')
      .getByRole('button', { name: '更多浏览器操作' })
      .click()
    await page.getByTestId('editor-group-left').locator('.browser-options-panel').waitFor()
    await page.keyboard.press('Escape')
    await nativeBounds(page)
    const left = page.getByTestId('editor-group-left')
    const right = page.getByTestId('editor-group-right')
    const before = await left.locator('.tab-strip .tab').count()
    const rightBefore = await right.locator('.tab-strip .tab').count()
    await createFromTabMenu(page, 'Markdown', left)
    await sleep(600)
    assert((await left.locator('.tab-strip .tab').count()) === before + 1, '左组没有新增')
    assert((await right.locator('.tab-strip .tab').count()) === rightBefore, '新标签跑到了右组')
    await page.setViewportSize({ width: 900, height: 900 })
    await sleep(600)
    await rowGeometry(page, '窄分栏')
    await shot(page, '13-split-narrow')
    await page.getByRole('button', { name: '合并分栏', exact: true }).first().click()
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  await check('••• 里开启“并入标签行”变回一行，重启后仍保留', async () => {
    await page.locator('.tab-strip .tab', { hasText: 'p3' }).click()
    await page.getByRole('button', { name: '更多浏览器操作' }).click()
    await shot(page, '14-more-panel')
    await page.getByRole('button', { name: '并入标签行' }).click()
    await page.locator('.browser-strip-controls').waitFor()
    await sleep(800)
    await page.keyboard.press('Escape')
    await shot(page, '15-one-row')
    page = await restartAndReconnect()
    await sleep(1_500)
    const value = await page.evaluate(async () => {
      const { useSettingsStore } = await import('/src/stores/settings-store.ts')
      return useSettingsStore.getState().settings.browserAddressBarAutoHide
    })
    assert(value === true, '重启后又被改回两行')
  })
  await check('浅色主题', async () => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(async () => {
      const { useSettingsStore } = await import('/src/stores/settings-store.ts')
      await useSettingsStore.getState().updateSettings({ browserAddressBarAutoHide: false })
      const { useThemeStore } = await import('/src/stores/theme-store.ts')
      useThemeStore.getState().setTheme('light')
    })
    await page.locator('.tab-strip .tab', { hasText: 'p3' }).click()
    await nativeBounds(page)
    await shot(page, '16-light')
  })
}

try {
  await main()
} catch (error) {
  results.push({ name: 'setup', status: 'fail' })
  console.error(`FAIL setup - ${error instanceof Error ? error.message : String(error)}`)
} finally {
  if (browserRef) await browserRef.close().catch(() => {})
  if (startedBySmoke && !keepRunning) {
    try {
      runRestart('stop')
    } catch {
      // 停止失败不覆盖验收结论。
    }
    killSmokeElectron()
  }
  server?.close()
  if (workspaceDir && !keepRunning) rmSync(workspaceDir, { recursive: true, force: true })
  const failed = results.filter((result) => result.status === 'fail')
  console.log(
    `\n${results.length - failed.length}/${results.length} passed; screenshots: ${screenshotDir}`,
  )
  process.exitCode = failed.length > 0 ? 1 : 0
}
