// Real renderer, local HTTP origin and a private Studio profile.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

await mkdir('.cache', { recursive: true })
const root = await mkdtemp(resolve('.cache/open-pages-'))
const shots = join(root, 'screenshots')
await mkdir(shots)
console.log('截图目录', shots)
const s = await makeHome(root, 'studio')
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
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
let page
let seq = 0
const shot = (name) =>
  page.screenshot({ path: join(shots, String(++seq).padStart(2, '0') + '-' + name + '.png') })
const button = (name) => page.getByRole('button', { name, exact: true })
const heading = () => page.locator('.open-pages-heading')
const rows = () => page.locator('[data-open-page]')
const checkSections = async (remote = false) => {
  assert.equal(await page.locator('.open-pages').count(), 1, '项目切换后页面节数量')
  assert.equal(
    await page.locator('.project-sessions-dock').count(),
    remote ? 0 : 1,
    '项目切换后会话区数量',
  )
}
const activeProject = (path) =>
  page
    .locator('.project-strip-item[aria-current="page"]')
    .and(page.locator('[data-project-path="' + path + '"]'))
const menu = async (name) => {
  await button('新建页面').click()
  await page.locator('.activity-popup').getByRole('button', { name, exact: true }).click()
}
const size = async (h) => {
  await s.app.evaluate(
    ({ BrowserWindow }, h) => BrowserWindow.getAllWindows()[0].setContentSize(1240, h),
    h,
  )
  await page.waitForFunction((h) => innerHeight === h, h)
}
const file = async (path) =>
  page
    .locator('.file-tree-item')
    .and(page.getByTitle(join(project, path), { exact: true }))
    .click()
const checkOrder = async () => {
  await page.waitForFunction(() => {
    const top = Array.from(
      document.querySelectorAll('.tab[data-workbench-tab-id]:not([data-home-tab])'),
      (e) => e.dataset.workbenchTabId,
    )
    const side = Array.from(
      document.querySelectorAll('[data-open-page]'),
      (e) => e.dataset.openPage,
    )
    return top.length > 0 && JSON.stringify(top) === JSON.stringify(side)
  })
}
try {
  page = await s.launch()
  await size(650)
  const wizard = button('关闭首次使用')
  if (await wizard.isVisible()) await wizard.click()
  await s.pickDirectory(project)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await activeProject(project).waitFor()
  await checkSections()
  for (const name of ['One', 'Two']) {
    await menu('网页')
    await page.waitForFunction(() => document.activeElement?.matches('input.url-input'))
    await shot('新网页地址栏')
    await page.keyboard.type(origin + '/' + name)
    await page.keyboard.press('Enter')
    await page.locator('[data-open-page][title^="Page ' + name + '"]').waitFor()
    await shot(name)
  }
  const web = page.locator('[data-open-page][title^="Page Two"]')
  await web.click({ button: 'right' })
  const [auxiliary] = await Promise.all([
    s.app.waitForEvent('window'),
    page.getByRole('menuitem', { name: '移至新窗口' }).click(),
  ])
  const detached = page
    .locator('[data-open-page]')
    .and(page.getByRole('button', { name: 'Page Two（独立窗口）', exact: true }))
  await detached.waitFor()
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
  await detached.click()
  assert(await until(auxNative, false), '侧栏点击应还原拥有该页的辅助窗口')
  assert.equal(await auxNative.evaluate((win) => win.focusCalls), 1)
  await shot('独立窗口聚焦')
  await returnTab.click()
  await detached.waitFor({ state: 'detached' })
  await checkOrder()
  await button('文件').click()
  for (const dir of ['alpha', 'beta']) {
    await file(dir)
    await file(join(dir, 'same.md'))
    await shot(dir)
  }
  await file('note-1.md')
  await shot('文件')
  await menu('终端')
  await checkOrder()
  assert.equal(await rows().count(), 6)
  assert.deepEqual((await page.locator('.open-page-row small').allTextContents()).sort(), [
    'alpha',
    'beta',
  ])
  await shot('顺序')
  const first = rows().first()
  await first.click()
  assert.equal(
    await first.getAttribute('data-open-page'),
    await page.locator('.tab.active').getAttribute('data-workbench-tab-id'),
  )
  assert(await page.locator('.activity-panel[data-panel="files"]').isVisible())
  await shot('切换')
  await first.click({ button: 'right' })
  await page.locator('.browser-context-preview').waitFor()
  const native = await s.app.evaluate(
    ({ BrowserWindow }, url) =>
      BrowserWindow.getAllWindows()[0].contentView.children.some(
        (v) =>
          v.webContents?.getURL().startsWith(url) &&
          v.getVisible() &&
          v.getBounds().width > 0 &&
          v.getBounds().height > 0,
      ),
    origin,
  )
  assert.equal(native, false, '右键菜单打开时原生网页仍可见')
  await shot('右键')
  await page.keyboard.press('Escape')
  const note = page.locator('[data-open-page][title^="note-1.md"]')
  await note.click({ button: 'middle' })
  await note.waitFor({ state: 'detached' })
  await checkOrder()
  await shot('关闭')
  await menu('重新打开关闭的页面')
  await note.waitFor()
  await checkOrder()
  await shot('恢复')
  await button('查找打开的页面').click()
  const search = page.getByRole('textbox', { name: '查找页面' })
  await search.fill('BETA/')
  assert.equal(await rows().count(), 1)
  await search.press('Enter')
  assert.equal(await rows().first().getAttribute('aria-current'), 'page')
  await shot('查找')
  await search.fill('no-result')
  await page.getByText('没有匹配的页面', { exact: true }).waitFor()
  await search.press('Escape')
  assert(await button('查找打开的页面').evaluate((el) => el === document.activeElement))
  await first.click({ button: 'right' })
  await page.locator('.context-menu-item').filter({ hasText: '固定标签' }).click()
  await page.locator('.open-pages-pins [data-open-page]').waitFor()
  await shot('固定')
  await note.click()
  await button('向右拆分').click()
  assert.deepEqual(
    (await page.locator('.open-pages-side').allTextContents()).map((t) => t.trim().split(/\s+/)[0]),
    ['左侧', '右侧'],
  )
  await shot('分栏')
  for (let i = 2; i <= 16; i++) await file('note-' + i + '.md')
  await page.waitForFunction(() => {
    const list = document.querySelector('.open-pages-list'),
      a = list.querySelector('[aria-current=page]')?.getBoundingClientRect(),
      r = list.getBoundingClientRect()
    return list.scrollTop > 0 && a && a.top >= r.top - 1 && a.bottom <= r.bottom + 1
  })
  assert((await rows().count()) >= 20)
  const height = await page.locator('.open-pages').boundingBox()
  assert(height.height <= 118)
  const visible = await page.locator('.file-tree-item.file').evaluateAll((nodes) => {
    const r = nodes[0].closest('[role=tree],.file-tree').getBoundingClientRect()
    return nodes.filter((n) => {
      const b = n.getBoundingClientRect()
      return b.top >= r.top && b.bottom <= r.bottom
    }).length
  })
  assert(visible >= 8)
  await shot('文件与长列表')
  await size(850)
  assert((await page.locator('.open-pages').boundingBox()).height <= 255)
  await shot('高窗口文件面板')
  await button('关闭面板').click()
  const dock = page.locator('#project-sessions')
  const dockHeading = dock.locator('.dock-heading')
  if ((await dockHeading.getAttribute('aria-expanded')) === 'false') await dockHeading.click()
  const sash = page.getByRole('separator', { name: '调整会话分区高度' })
  const before = (await dock.boundingBox()).height
  await sash.press('ArrowUp')
  await page.waitForFunction(
    (h) => document.querySelector('#project-sessions').clientHeight >= h + 12,
    before,
  )
  await shot('会话高度')
  const reserved = (await page.locator('.open-pages').boundingBox()).height
  await dockHeading.click()
  assert((await page.locator('.open-pages').boundingBox()).height > reserved)
  await shot('会话折叠让位')
  await dockHeading.click()
  await size(650)
  await button('文件').click()
  const shell = page.locator('#workspace-sidebar')
  const handle = await page.getByRole('separator', { name: '侧栏宽度', exact: true }).boundingBox()
  const x = handle.x + handle.width / 2,
    y = handle.y + handle.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 160 - (await shell.boundingBox()).width, y, { steps: 8 })
  await page.mouse.up()
  await size(480)
  await page.waitForFunction(
    () => Math.abs(document.querySelector('#workspace-sidebar').clientWidth - 160) < 1,
  )
  for (const selector of [
    '.open-pages header',
    '.activity-panel',
    '.project-sessions-dock header',
  ]) {
    const el = shell.locator(selector)
    assert(
      await el.evaluate((e) => {
        const r = e.getBoundingClientRect()
        return e.scrollWidth <= e.clientWidth && r.height > 0 && r.bottom <= innerHeight
      }),
    )
  }
  await shot('窄矮窗口')
  await size(650)
  await heading().click()
  const personal = await firstUse(s)
  await activeProject(personal).waitFor()
  await checkSections()
  assert.equal(await heading().getAttribute('aria-expanded'), 'true')
  await shot('我的空间')
  await page.locator('.project-strip-item[data-project-path="' + project + '"]').click()
  await activeProject(project).waitFor()
  await checkSections()
  await page.locator('.open-pages-heading[aria-expanded=false]').waitFor()
  await shot('项目恢复折叠')
  await s.close()
  page = await s.launch()
  // Startup may open the configured default space. Revisit the same project before reading its layout.
  const restoredProject = page.locator('.project-strip-item[data-project-path="' + project + '"]')
  await restoredProject.waitFor()
  if ((await restoredProject.getAttribute('aria-current')) !== 'page') await restoredProject.click()
  await activeProject(project).waitFor()
  await checkSections()
  await page.locator('.open-pages-heading[aria-expanded=false]').waitFor()
  await shot('重启恢复折叠')
  await s.pickDirectory(s.home)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /新建项目…/ }).click()
  await page.getByLabel('项目类型', { exact: true }).selectOption('company')
  await page.getByLabel('新项目名称', { exact: true }).fill('公司示例')
  await button('选择父目录').click()
  await button('创建并打开').click()
  await page
    .locator('.company-grid')
    .getByRole('button', { name: '业务项目', exact: true })
    .waitFor()
  await checkSections()
  await heading().waitFor()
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
  await heading().waitFor()
  await shot('远程项目')
  console.log('open-pages smoke passed')
} finally {
  try {
    await s.close()
  } finally {
    server.closeAllConnections()
    server.close()
  }
}
