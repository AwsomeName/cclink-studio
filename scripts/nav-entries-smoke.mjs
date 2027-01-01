import {
  openAffairHistory,
  pinnedNames,
  selectCapability,
  sidebarEntry,
  openCapabilityList,
} from './sidebar-entry-lib.mjs'
// Real renderer, local HTTP origin and a private Studio profile.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

const temp = resolve(process.env.CAP_SMOKE_DIR ?? '.cache')
await mkdir(temp, { recursive: true })
const root = await mkdtemp(join(temp, 'nav-entries-'))
const shots = process.env.CAP_SMOKE_DIR
  ? join(temp, 'nav-entries-screenshots')
  : resolve('docs/design/navigation-review-2026-12-14/acceptance')
await mkdir(shots, { recursive: true })
console.log('截图目录', shots)
const s = await makeHome(root, 'studio', { browserAutomationMode: 'legacy-cdp' })
const project = join(s.home, '页面验收')
for (const dir of ['alpha', 'beta']) {
  await mkdir(join(project, dir), { recursive: true })
  await writeFile(join(project, dir, 'same.md'), dir)
}
for (let i = 1; i <= 20; i++) await writeFile(join(project, 'note-' + i + '.md'), '# 本地测试')
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end('<title>Page ' + req.url.slice(1) + '</title><h1>Local page</h1>')
})
let origin
let page
let seq = 0
const shot = (name, target = page) =>
  target.screenshot({ path: join(shots, String(++seq).padStart(2, '0') + '-' + name + '.png') })
const button = (name) => page.getByRole('button', { name, exact: true })
const activeProject = (path) =>
  page
    .locator('.project-strip-item[aria-current="page"]')
    .and(page.locator('[data-project-path="' + path + '"]'))
const size = async (h) => {
  await s.app.evaluate(
    ({ BrowserWindow }, h) => BrowserWindow.getAllWindows()[0].setContentSize(1240, h),
    h,
  )
  await page.waitForFunction((h) => innerHeight === h, h)
}
const file = async (path) => {
  await page
    .locator('.file-tree-item')
    .and(page.getByTitle(join(project, path), { exact: true }))
    .click()
  await page
    .getByRole('tab', { name: path, exact: true })
    .and(page.locator('.tab.active'))
    .waitFor()
}
const checkSections = async (remote = false) => {
  assert.equal(await page.locator('.open-pages,[data-open-page]').count(), 0)
  assert.equal(await page.locator('.project-sessions-dock').count(), 1)
  const labels = await pinnedNames(page)
  assert(labels.includes('浏览器'))
  assert.equal(labels.includes('写作'), !remote)
  assert.equal(await page.locator('.activity-tools-row').count(), 0)
  assert.equal(await button('工作模式').count(), 0)
  assert.equal(await page.locator('.activity-bar .activity-all').count(), 1)
}
const openDirectory = () => page.locator('.activity-bar .activity-all').click()
const checkDirectory = async (limited = false) => {
  await openDirectory()
  const directory = page.locator('.activity-popup')
  for (const name of ['终端', '网站与账号', '数据源'])
    await directory.getByRole('button', { name, exact: true }).waitFor()
  assert.equal(
    await directory.getByRole('button', { name: '定时任务', exact: true, disabled: false }).count(),
    limited ? 0 : 1,
  )
  await page.keyboard.press('Escape')
}
const resizeSidebar = async (width) => {
  const shell = page.locator('#workspace-sidebar')
  const handle = await page.getByRole('separator', { name: '侧栏宽度', exact: true }).boundingBox()
  const x = handle.x + handle.width / 2,
    y = handle.y + handle.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + width - (await shell.boundingBox()).width, y, { steps: 8 })
  await page.mouse.up()
  await page.waitForFunction(
    (width) =>
      Math.abs(document.querySelector('#workspace-sidebar').getBoundingClientRect().width - width) <
      1,
    width,
  )
}
const checkGrid = async (company = false) => {
  await resizeSidebar(250)
  assert.deepEqual(await pinnedNames(page), [
    '默认能力',
    ...(company ? ['App 开发'] : []),
    '文件',
    ...(company ? ['进度'] : []),
    '交办',
    '终端',
    '浏览器',
    '前端',
    '后端',
    '云盘',
    '写作',
    ...(company ? ['视频创作', '业务项目', '推广', '客户与售后', '公司账目', '看板'] : []),
  ])
  const list = await openCapabilityList(page)
  assert(
    await list.getByRole('option', { name: '浏览器' }).evaluate((n) => {
      const label = n.querySelector('span'),
        range = document.createRange()
      range.selectNodeContents(label)
      const text = range.getBoundingClientRect(),
        box = n.getBoundingClientRect()
      return (
        range.getClientRects().length === 1 &&
        text.left >= box.left &&
        text.right <= box.right &&
        label.scrollWidth <= label.clientWidth
      )
    }),
  )
  await page.keyboard.press('Escape')
}
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  page = await s.launch()
  await size(650)
  await button('新建或打开项目').waitFor()
  const wizard = button('关闭首次使用')
  if (await wizard.isVisible()) await wizard.click()
  await s.pickDirectory(project)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await activeProject(project).waitFor()
  await checkSections()
  await checkGrid()
  await openDirectory()
  for (const name of ['App 开发', '进度', '视频创作'])
    await page.getByRole('button', { name: '固定到常用：' + name, exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await checkDirectory()
  await selectCapability(page, '浏览器')
  await page.locator('.browser-new-tab').waitFor()
  assert.equal(await page.locator('.tab:not([data-home-tab])').count(), 1)
  await selectCapability(page, '浏览器')
  const panel = page.locator('.activity-panel[data-panel=browser]')
  await panel.waitFor()
  await panel.getByText('项目收藏', { exact: true }).waitFor()
  await panel.getByText('浏览记录', { exact: true }).waitFor()
  assert.equal(await panel.getByText('已打开', { exact: true }).count(), 0)
  await panel.getByRole('button', { name: '新建网页' }).waitFor()
  const addr = page.locator('input.url-input')
  if (!(await addr.isVisible())) await page.keyboard.press('Meta+l')
  await addr.fill(origin + '/Two')
  await addr.press('Enter')
  const web = page.locator('.tab.active')
  await page.waitForFunction(() =>
    document.querySelector('.tab.active')?.textContent.includes('Page Two'),
  )
  const browserId = await web.getAttribute('data-workbench-tab-id')
  await selectCapability(page, '浏览器')
  await selectCapability(page, '浏览器')
  assert.equal(await web.getAttribute('data-workbench-tab-id'), browserId)
  const filter = panel.getByRole('searchbox')
  await filter.fill('nonexistent')
  await panel.getByText('没有匹配的浏览记录').waitFor()
  await filter.fill('Two')
  await panel.locator('.browser-sidebar-history-list button').first().waitFor()
  await filter.fill(origin)
  await panel.locator('.browser-sidebar-history-list button').first().waitFor()
  await shot('浏览器与浏览记录')
  // The shortcut is deliberately ignored while typing in a field.
  await filter.evaluate((input) => input.blur())
  await page.keyboard.press('Meta+b')
  await page.waitForFunction(() => document.querySelector('#workspace-sidebar').inert)
  await page.keyboard.press('Meta+b')
  await panel.waitFor()
  await page.waitForFunction(async (id) => {
    const result = await window.cclinkStudio.browser.getRuntimeDiagnostics(id)
    const pane = document.querySelector('.workbench-content').getBoundingClientRect()
    const bounds = result.layout?.nativeBounds
    return (
      result.visibleTitle === 'Page Two' &&
      bounds &&
      !result.layout.overlapsProtectedTop &&
      Math.abs(bounds.width - pane.width) <= 2 &&
      Math.abs(bounds.x - pane.x) <= 2
    )
  }, browserId)
  const zoom = await s.app.evaluate(async ({ webContents }, url) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL() === url)
    return [wc.getZoomFactor(), await wc.executeJavaScript('visualViewport.scale')]
  }, origin + '/Two')
  assert.deepEqual(zoom, [1, 1])
  // Compact controls need at least 700px of workbench width.
  await page.keyboard.press('Meta+b')
  await page.waitForFunction(() => document.querySelector('.workbench-content').clientWidth >= 700)
  await page.getByRole('button', { name: '更多浏览器操作' }).click()
  await page.getByRole('button', { name: /显示与设备/ }).click()
  await page.getByRole('button', { name: '并入标签行' }).click()
  await page.locator('.browser-strip-controls').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('[data-project-nav-button]').click()
  await selectCapability(page, '文件')
  await file('note-1.md')
  const fileId = await web.getAttribute('data-workbench-tab-id')
  await selectCapability(page, '浏览器')
  await panel.waitFor()
  assert.equal(await web.getAttribute('data-workbench-tab-id'), fileId)
  await page.locator('.tab[data-workbench-tab-id="' + browserId + '"]').click({ button: 'right' })
  const [auxiliary] = await Promise.all([
    s.app.waitForEvent('window'),
    page.getByRole('menuitem', { name: '移至新窗口' }).click(),
  ])
  const trigger = page.locator('.tab-overflow-trigger')
  assert.match(await trigger.innerText(), /独立窗口 1/)
  if (await panel.isVisible()) await panel.locator('.activity-panel-close').click()
  const currentBeforePanel = await page.locator('.tab.active').getAttribute('data-workbench-tab-id')
  await selectCapability(page, '浏览器')
  await panel.waitFor()
  assert.equal(
    await page.locator('.tab.active').getAttribute('data-workbench-tab-id'),
    currentBeforePanel,
  )
  assert.equal(await page.locator('.browser-new-tab').count(), 0)
  const detached = page.getByRole('menuitemradio', { name: 'Page Two', exact: true })
  const returnTab = auxiliary.getByRole('button', { name: '送回主窗口', exact: true })
  await returnTab.waitFor()
  // macOS only gives real focus to the app in use, so check the window is restored and asked to focus.
  const auxNative = await s.app.browserWindow(auxiliary)
  const until = (handle, minimized) =>
    handle.evaluate(async (win, expected) => {
      const deadline = Date.now() + 5000
      while (win.isMinimized() !== expected && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 25))
      return win.isMinimized() === expected
    }, minimized)
  await auxNative.evaluate((win) => {
    const focus = win.focus.bind(win)
    win.focusCalls = 0
    win.focus = () => {
      win.focusCalls += 1
      focus()
    }
    win.minimize()
  })
  assert(await until(auxNative, true), '辅助窗口应先最小化')
  for (const overflow of [false, true]) {
    if (overflow) {
      await selectCapability(page, '文件')
      for (let i = 2; i <= 20; i++) await file('note-' + i + '.md')
      assert.match(await trigger.innerText(), /^\+\d+/)
      await auxNative.evaluate((win) => win.minimize())
      assert(await until(auxNative, true))
    }
    await trigger.click()
    await page.getByRole('searchbox', { name: '搜索已打开的标签' }).fill(origin)
    await shot(overflow ? '溢出独立窗口列表' : '独立窗口列表')
    await detached.click()
    assert(await until(auxNative, false))
    await shot(overflow ? '溢出找回窗口' : '独立窗口找回')
  }
  assert.equal(await auxNative.evaluate((win) => win.focusCalls), 2)
  await button('向右拆分').click()
  const left = page.locator('[data-group-side="left"]')
  await left.locator('.tab-overflow-trigger').click()
  assert.equal(await page.locator('.detached-heading').count(), 1)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('[data-group-side="right"] .detached-trigger-measure').count(), 0)
  await button('合并分栏').first().click()
  // Pin enough files to force pin overflow while the only webpage is detached.
  for (let i = 1; i <= 20; i++) {
    const tab = page.getByRole('tab', { name: 'note-' + i + '.md', exact: true })
    await tab.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '固定标签', exact: true }).click()
  }
  await page.locator('.tab-pin-overflow').waitFor()
  await trigger.click()
  await detached.waitFor()
  await page.keyboard.press('Escape')
  await returnTab.click()
  await openDirectory()
  await page.locator('.activity-popup').getByRole('button', { name: '终端', exact: true }).click()
  const terminal = page.locator('.activity-panel[data-panel=terminal]')
  await terminal.getByRole('button', { name: '新建终端' }).click()
  await terminal
    .getByRole('region', { name: '已打开' })
    .locator('.terminal-sidebar-session')
    .first()
    .waitFor()
  await page.locator('.tab.active').waitFor()
  assert.equal(
    await terminal
      .locator('.project-panel-row:not(.terminal-sidebar-session,.terminal-sidebar-history)')
      .count(),
    0,
  )
  await openAffairHistory(page)
  assert.equal(await button('新建事务').count(), 0)
  await page.getByText('当前项目没有历史网页事务记录。').waitFor()
  await resizeSidebar(160)
  await openDirectory()
  await page.locator('.activity-popup').waitFor()
  await page.keyboard.press('Escape')
  assert(
    await page
      .locator('.activity-nav')
      .evaluate((el) => el.clientWidth >= el.scrollWidth && el.offsetHeight === 36),
  )
  // Only the sidebar: the terminal prompt beside it names the local account.
  await shot('窄侧栏', page.locator('#workspace-sidebar'))
  const personal = await firstUse(s)
  await activeProject(personal).waitFor()
  await checkSections()
  await checkDirectory(true)
  await shot('我的空间')
  await selectCapability(page, '浏览器')
  await page.locator('.browser-new-tab').waitFor()
  const personalWeb = page.locator('.tab.active:not([data-home-tab])')
  await personalWeb.click({ button: 'right' })
  const [personalAux] = await Promise.all([
    s.app.waitForEvent('window'),
    page.getByRole('menuitem', { name: '移至新窗口' }).click(),
  ])
  const personalNative = await s.app.browserWindow(personalAux)
  await personalNative.evaluate((win) => win.minimize())
  assert(await until(personalNative, true))
  await page.locator('.tab-overflow-trigger').click()
  await page.locator('.tab-overflow-row').last().getByRole('menuitemradio').click()
  assert(await until(personalNative, false))
  await personalAux.getByRole('button', { name: '送回主窗口' }).click()

  for (const activePanel of ['affairs', 'browser']) {
    await page.evaluate(
      async ({ project, activePanel }) => {
        const api = window.cclinkStudio.workspaceState
        const owner = 'local:' + (await window.cclinkStudio.identity.getLocalIdentity()).localId
        const saved = (await api.get(project, owner)).sections.layout
        const result = await api.setSection(
          project,
          'layout',
          {
            ...saved,
            activePanel,
            sidebarVisible: true,
            pinnedTools: ['terminal'],
            openPagesExpanded: false,
          },
          owner,
        )
        if (!result.success) throw Error(JSON.stringify(result))
      },
      { project, activePanel },
    )
    await page.locator('.project-strip-item[data-project-path="' + project + '"]').click()
    await activeProject(project).waitFor()
    if (activePanel === 'browser') await panel.waitFor()
    else await page.locator('.activity-panel').waitFor({ state: 'hidden' })
    await checkSections()
    await page.locator('.project-strip-item[data-project-path="' + personal + '"]').click()
    await activeProject(personal).waitFor()
  }
  await s.pickDirectory(s.home)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /新建项目…/ }).click()
  await page.locator('.wo-types').getByRole('button', { name: '公司' }).click()
  await page.getByLabel('新项目名称', { exact: true }).fill('公司示例')
  await button('选择父目录').click()
  await button('仅在本机创建').click()
  await (await sidebarEntry(page, '业务项目')).waitFor()
  await page.keyboard.press('Escape')
  await checkSections()
  await checkGrid(true)
  await checkDirectory()
  await shot('公司')
  // A restored offline CodexHost project exercises remote navigation without a live account.
  await page.evaluate(async () => {
    const api = window.cclinkStudio.workspaceState
    const strip = (await api.get(null, null)).sections.projectStrip
    const ref = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'sidebar-offline',
      workspaceId: 'fixture',
      path: '/fixture',
      label: '离线远程示例',
    }
    const result = await api.setSection(
      null,
      'projectStrip',
      { ...strip, version: 3, openRemoteWorkspaceRefs: [ref], recentWorkspaceRefs: [ref] },
      null,
    )
    if (!result.success) throw Error(JSON.stringify(result))
  })
  await page.reload()
  const remote = page
    .locator('.project-strip-remote-item .project-strip-item')
    .filter({ hasText: '离线远程示例' })
  await remote.click()
  await remote.and(page.locator('[aria-current="page"]')).waitFor()
  await checkSections(true)
  const dock = page.locator('.project-sessions-dock')
  const heading = dock.locator('.dock-heading')
  if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click()
  const sessions = dock.locator('.dock-session-list')
  await sessions.waitFor()
  await heading.click()
  await sessions.waitFor({ state: 'detached' })
  await heading.click()
  await sessions.waitFor()
  await dock.getByRole('button', { name: '新建项目会话' }).click()
  await page.locator('.agent-workspace[data-agent-navigation="chat"]').waitFor()
  assert(await page.locator('.app-topbar-right [aria-label="项目 Bot"]').isDisabled())
  await checkDirectory(true)
  await selectCapability(page, '终端')
  const offline = page.locator('.activity-panel[data-panel=terminal]')
  await offline.getByRole('button', { name: '新建终端', disabled: true }).waitFor()
  await offline.locator('.project-operations-message').waitFor()
  await shot('远程项目')
  console.log('nav-entries smoke passed')
} catch (error) {
  // Kept outside the committed acceptance pictures.
  await page?.screenshot({ path: join(temp, 'nav-entries-failed.png') }).catch(() => {})
  throw error
} finally {
  try {
    await s.close()
  } finally {
    server.closeAllConnections()
    if (server.listening) server.close()
    await rm(root, { recursive: true, force: true })
  }
}
