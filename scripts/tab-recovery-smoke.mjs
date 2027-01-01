#!/usr/bin/env node
// 真实 Electron 验收：批量关闭可撤销、最近关闭可找回、⌘⇧T、重启后仍可恢复。
// 使用隔离 userData 与临时项目目录，网页来自本机临时 HTTP 服务，不访问外网。
import { createServer } from 'node:http'
import { rmSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import { selectCapability } from './sidebar-entry-lib.mjs'
import { createFromTabMenu, openTabCreateMenu } from './tab-create-menu.mjs'

const studio = createDevelopmentSmoke(import.meta.url)
const { runDir } = studio
const keepRunning = process.argv.includes('--keep-running')
const screenshotDir = process.env.CCLINK_TAB_RECOVERY_SCREENSHOTS || join(runDir, 'screenshots')
const results = []
let browserRef = null
let pageRef = null
let workspaceDir = null
let server = null

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function restartAndReconnect() {
  browserRef = await studio.launch()
  pageRef = browserRef.page
  await pageRef.waitForSelector('.main-window', { timeout: 20000 })
  return pageRef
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
      const name = request.url?.includes('member') ? 'Smoke Member' : 'Smoke Order'
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(
        `<!doctype html><title>${name}</title><body><h1>${name}</h1>` +
          `<script>if (location.pathname.includes('order')) document.cookie = 'smoke_login=yes; path=/'</script>`,
      )
    })
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

async function prepareWorkspace(path) {
  await mkdir(path, { recursive: true })
  await writeFile(join(path, 'a.md'), '# A\n', 'utf8')
  await writeFile(join(path, 'b.md'), '# B\n', 'utf8')
  const userDataPath = join(runDir, 'user-data')
  await mkdir(userDataPath, { recursive: true })
  const statePath = join(userDataPath, 'workspace-state.json')
  const state = await readFile(statePath, 'utf8')
    .then((value) => JSON.parse(value))
    .catch(() => ({ version: 2, workspaces: {}, localWorkspaces: {} }))
  state.version = 2
  state.workspaces ??= {}
  state.localWorkspaces ??= {}
  state.localWorkspaces['tab-recovery-smoke'] = {
    workspaceKey: path,
    workspacePath: path,
    ownerKey: null,
    updatedAt: Date.now(),
    storage: 'fallback',
    projectId: null,
  }
  await writeFile(statePath, JSON.stringify(state), 'utf8')
}

async function tabTitles(page) {
  return page.$$eval('.tab-strip .tab', (tabs) =>
    tabs.map((tab) => tab.querySelector('.tab-title')?.textContent?.trim() ?? '(固定)'),
  )
}

async function waitForTabs(page, expected, timeout = 20_000) {
  const startedAt = Date.now()
  let last = []
  while (Date.now() - startedAt < timeout) {
    last = await tabTitles(page)
    if (JSON.stringify(last) === JSON.stringify(expected)) return last
    await sleep(300)
  }
  throw new Error(`Tab 顺序不符：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(last)}`)
}

function tabByTitle(page, title) {
  return page.locator('.tab-strip .tab', { has: page.locator('.tab-title', { hasText: title }) })
}

async function openBrowser(page, url, title) {
  await createFromTabMenu(page, '网页')
  const input = page.locator('.editor-group.focused .url-input:focus')
  await input.waitFor({ timeout: 10_000 })
  await input.fill(url)
  await input.press('Enter')
  await tabByTitle(page, title).first().waitFor({ timeout: 20_000 })
}

async function openFile(page, name) {
  const expand = page.locator('[title="展开项目导览"]').first()
  if ((await expand.count()) > 0) await expand.click()
  const fileItem = page.locator('.file-tree-item.file', { hasText: name }).first()
  if (!(await fileItem.isVisible().catch(() => false))) {
    await selectCapability(page, '文件')
  }
  await fileItem.waitFor({ timeout: 10_000 })
  await fileItem.evaluate((element) => element.click())
  await tabByTitle(page, name).first().waitFor({ timeout: 15_000 })
}

async function contextMenuClick(page, tabTitle, labelPrefix) {
  await tabByTitle(page, tabTitle).first().click({ button: 'right' })
  const item = page.locator('.context-menu-item', { hasText: labelPrefix }).first()
  await item.waitFor({ timeout: 10_000 })
  const label = (await item.innerText()).trim()
  await item.click()
  return label
}

async function memberPage() {
  const tab = tabByTitle(pageRef, 'Smoke Member')
  assert((await tab.count()) === 1, '会员页标签不唯一')
  const id = await tab.getAttribute('data-workbench-tab-id')
  assert(id, '找不到会员页 Tab')
  return browserRef.view(id, memberUrl)
}
let memberUrl

/** 未激活的网页 Tab 不会加载，切过去再读 Cookie。 */
async function memberCookieAfterActivate(page) {
  await tabByTitle(page, 'Smoke Member').first().click()
  const startedAt = Date.now()
  const target = await memberPage()
  let cookie = null
  while (Date.now() - startedAt < 15_000 && !cookie?.includes('smoke_login=yes')) {
    cookie = await target.evaluate(() => document.cookie)
    await sleep(500)
  }
  return cookie
}

async function main() {
  await mkdir(screenshotDir, { recursive: true })
  const port = await startPageServer()
  const orderUrl = `http://127.0.0.1:${port}/order`
  memberUrl = `http://127.0.0.1:${port}/member`
  workspaceDir = join(studio.home, `cclink-studio-tab-recovery-smoke-${Date.now()}`)
  await prepareWorkspace(workspaceDir)
  let page = await restartAndReconnect()
  await page.evaluate(async (path) => {
    const result = await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(path)
    if (!result.success) throw new Error(result.error || '无法打开测试项目')
  }, workspaceDir)
  page = await restartAndReconnect()
  await page.waitForFunction(
    (name) => document.querySelector('.app-topbar-title')?.textContent?.includes(name) ?? true,
    basename(workspaceDir),
    { timeout: 20_000 },
  )
  await page.setViewportSize({ width: 1440, height: 900 })

  const allTabs = ['Smoke Order', 'Smoke Member', 'a.md', 'b.md']

  await check('准备 2 个网页 Tab 和 2 个文件 Tab', async () => {
    await openBrowser(page, orderUrl, 'Smoke Order')
    await openBrowser(page, memberUrl, 'Smoke Member')
    await openFile(page, 'a.md')
    await openFile(page, 'b.md')
    await waitForTabs(page, allTabs)
    assert(
      (await (await memberPage()).evaluate(() => document.cookie))?.includes('smoke_login=yes'),
      '同站登录环境未共享',
    )
    return (await tabTitles(page)).join(' | ')
  })

  await check('右键“关闭其他 Tab”显示数量，关闭后出现撤销提示', async () => {
    const label = await contextMenuClick(page, 'a.md', '关闭其他 Tab')
    assert(label.includes('（3 个）'), `菜单文案没有数量：${label}`)
    await waitForTabs(page, ['a.md'])
    const toast = page.locator('.toast')
    await toast.waitFor({ timeout: 5_000 })
    const text = await toast.innerText()
    const detail = (await toast.getAttribute('title')) ?? ''
    assert(text.includes('已关闭 3 个 Tab'), `提示文案不符：${text}`)
    assert(detail.includes('2 个网页、1 个文件'), `悬停说明不符：${detail}`)
    const clipped = await toast
      .locator('.toast-message')
      .evaluate((element) => element.scrollWidth > element.clientWidth)
    assert(!clipped, '状态栏提示文字被截断')
    assert(await toast.locator('.toast-action', { hasText: '撤销' }).isVisible(), '缺少撤销按钮')
    await page.screenshot({ path: join(screenshotDir, '1-undo-toast.png') })
    return label
  })

  await check('点“撤销”按原顺序恢复，登录状态还在', async () => {
    await page.locator('.toast-action', { hasText: '撤销' }).click()
    await waitForTabs(page, allTabs)
    const cookie = await memberCookieAfterActivate(page)
    assert(cookie?.includes('smoke_login=yes'), `撤销后登录 Cookie 丢失：${cookie}`)
    return `cookie=${cookie}`
  })

  await check('提示消失后从“最近关闭”整批恢复，登录状态还在', async () => {
    await contextMenuClick(page, 'a.md', '关闭其他 Tab')
    await waitForTabs(page, ['a.md'])
    await sleep(12_500)
    assert(
      !(await page
        .locator('.toast-action')
        .isVisible()
        .catch(() => false)),
      '提示未消失',
    )
    await page.locator('.tab-more-button .recently-closed-dot').waitFor()
    const more = await openTabCreateMenu(page)
    await page.locator('.tab-more-button .recently-closed-dot').waitFor({ state: 'detached' })
    const batch = more
      .locator('.tab-create-menu-item')
      .filter({ has: page.locator('.tab-batch-count') })
      .first()
    await batch.waitFor()
    await more.getByRole('menuitem', { name: '全部关闭记录与浏览历史…', exact: true }).click()
    const popover = page.locator('.recently-closed-popover')
    await popover.waitFor({ timeout: 5_000 })
    const batchTitle = await popover.locator('.recently-closed-batch-title').first().innerText()
    assert(batchTitle.includes('关闭其他 Tab'), `批次标题不符：${batchTitle}`)
    const historyText = await popover.innerText()
    assert(historyText.includes('浏览历史'), '下拉里没有浏览历史')
    await page.screenshot({ path: join(screenshotDir, '2-recently-closed-popover.png') })
    await page.keyboard.press('Escape')
    await popover.waitFor({ state: 'hidden' })
    await openTabCreateMenu(page)
    await batch.click()
    await waitForTabs(page, allTabs)
    const cookie = await memberCookieAfterActivate(page)
    assert(cookie?.includes('smoke_login=yes'), `撤销窗口外恢复后登录 Cookie 丢失：${cookie}`)
    return `cookie=${cookie}`
  })

  await check('⌘W 关闭单个文件后 ⌘⇧T 恢复', async () => {
    await tabByTitle(page, 'b.md').first().locator('.tab-close').click()
    await waitForTabs(page, ['Smoke Order', 'Smoke Member', 'a.md'])
    await tabByTitle(page, 'Smoke Order').first().focus()
    await page.keyboard.press('Meta+Shift+KeyT')
    await waitForTabs(page, allTabs)
  })

  await check('重启后“最近关闭”仍保留本项目的记录，恢复后登录状态还在', async () => {
    await contextMenuClick(page, 'Smoke Order', '关闭右侧 Tab')
    await waitForTabs(page, ['Smoke Order'])
    await sleep(1_500)
    page = await restartAndReconnect()
    await page.setViewportSize({ width: 1440, height: 900 })
    await createFromTabMenu(page, '全部关闭记录与浏览历史…')
    const popover = page.locator('.recently-closed-popover')
    await popover.waitFor({ timeout: 10_000 })
    const batchTitle = await popover.locator('.recently-closed-batch-title').first().innerText()
    assert(batchTitle.includes('关闭右侧 Tab'), `重启后批次不符：${batchTitle}`)
    await popover.locator('.recently-closed-restore-all').first().click()
    await waitForTabs(page, allTabs)
    const cookie = await memberCookieAfterActivate(page)
    assert(cookie?.includes('smoke_login=yes'), `重启后恢复的登录 Cookie 丢失：${cookie}`)
    return `cookie=${cookie}`
  })

  await check('“查看全部历史”打开左侧浏览器面板的访问历史', async () => {
    await createFromTabMenu(page, '全部关闭记录与浏览历史…')
    await page
      .locator('.recently-closed-popover .recently-closed-text-action', {
        hasText: '查看全部历史',
      })
      .click()
    await page.locator('.browser-sidebar-history-section').waitFor({ timeout: 10_000 })
    const text = await page.locator('.browser-sidebar-history-section').innerText()
    assert(text.includes('/member'), `访问历史里没有测试页：${text.slice(0, 200)}`)
  })
}

try {
  await main()
} catch (error) {
  results.push({ name: 'setup', status: 'fail' })
  console.error(`FAIL setup - ${error instanceof Error ? error.message : String(error)}`)
} finally {
  if (keepRunning) await browserRef?.close()
  else await studio.stop()
  server?.close()
  if (workspaceDir && !keepRunning) rmSync(workspaceDir, { recursive: true, force: true })
  const failed = results.filter((result) => result.status === 'fail')
  console.log(
    `\n${results.length - failed.length}/${results.length} passed; screenshots: ${screenshotDir}`,
  )
  process.exitCode = failed.length > 0 ? 1 : 0
}
