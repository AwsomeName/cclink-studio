// Run against the built desktop app, with all fixture data under the worktree.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { sidebarEntry, sidebarGridRows } from './sidebar-entry-lib.mjs'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

const temp = resolve(process.env.CAP_SMOKE_DIR ?? '.cache')
await mkdir(temp, { recursive: true })
const root = await mkdtemp(join(temp, 'sidebar-nav-'))
const s = await makeHome(root, 'studio', { browserAutomationMode: 'legacy-cdp' })
const shots = join(root, 'screenshots')
await mkdir(shots)
console.log('截图目录', shots)
const project = join(s.home, 'sidebar-test')
await mkdir(project)
for (let i = 1; i <= 48; i++) await writeFile(join(project, `note-${i}.md`), '# 示例\n')
try {
  const page = await s.launch()
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1240, 650),
  )
  await page.waitForFunction(() => innerWidth === 1240 && innerHeight === 650)
  const shot = (name) => page.screenshot({ path: join(shots, name + '.png') })
  const bar = page.locator('.activity-bar')
  const entry = (name) => bar.getByRole('button', { name, exact: true })
  const close = page.getByRole('button', { name: '关闭面板', exact: true })
  const panel = page.locator('.activity-panel')
  async function checkPanelControls() {
    await close.waitFor()
    const header = panel
      .locator(
        '.video-switcher,.sidebar > .sidebar-header,.work-task-sidebar > .sidebar-header,.file-tree-toolbar,.remote-tree-toolbar,.project-panel-header',
      )
      .first()
    await header.waitFor()
    const failures = await header.evaluate((el) => {
      const button = el.closest('.activity-panel').querySelector('.activity-panel-close')
      const box = button.getBoundingClientRect()
      const row = el.getBoundingClientRect()
      const errors = []
      if (box.top < row.top - 1 || box.bottom > row.bottom + 1) errors.push('关闭按钮不在标题行')
      for (const control of [button, ...el.querySelectorAll('button')]) {
        const r = control.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        const name = control.title || control.getAttribute('aria-label') || control.textContent
        if (!control.contains(hit)) errors.push(name + ' 中心被挡')
        if (
          control !== button &&
          box.left < r.right &&
          box.right > r.left &&
          box.top < r.bottom &&
          box.bottom > r.top
        )
          errors.push(name + ' 与关闭按钮重叠')
      }
      return errors
    })
    assert.deepEqual(failures, [], await panel.getAttribute('data-panel'))
  }
  async function resizeSidebar(width) {
    const shell = page.locator('#workspace-sidebar')
    const handle = await page
      .getByRole('separator', { name: '侧栏宽度', exact: true })
      .boundingBox()
    const x = handle.x + handle.width / 2,
      y = handle.y + handle.height / 2
    const delta = width - (await shell.boundingBox()).width
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + delta, y, { steps: 8 })
    await page.mouse.up()
    await page.waitForFunction(
      (target) =>
        Math.abs(
          document.querySelector('#workspace-sidebar').getBoundingClientRect().width - target,
        ) < 1,
      width,
    )
  }
  const chooser = page.getByRole('button', { name: '新建或打开项目', exact: true })
  const wizard = page.getByRole('button', { name: '关闭首次使用' })
  if (await wizard.isVisible()) await wizard.click()
  await s.pickDirectory(project)
  await chooser.click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await entry('写作').waitFor()
  const expectedTiles = ['首页', '文件', '交办', '终端', '浏览器', '写作']
  assert.deepEqual(await bar.locator('.activity-grid button').allInnerTexts(), expectedTiles)
  const bounds = await bar.boundingBox()
  const nav = bar.locator('.activity-nav')
  assert.equal((await nav.boundingBox()).height, 36)
  const barHeight = (columns) => Math.min(247, Math.ceil(expectedTiles.length / columns) * 50 + 47)
  assert.equal(bounds.height, barHeight(Math.floor((bounds.width - 8) / 56)))
  const dock = page.locator('.dock-heading')
  if ((await dock.getAttribute('aria-expanded')) === 'false') await dock.click()
  await entry('项目首页').click()
  await page.locator('.tab.active[data-workbench-tab-id]').first().waitFor()
  await shot('01-项目导览')
  // Seed a running status through the same renderer event used by the Agent runtime.
  await page
    .locator('#project-sessions')
    .getByRole('button', { name: '新建项目会话', exact: true })
    .click()
  const row = page.locator('.dock-session-open').first()
  await row.waitFor()
  const id = await row.getAttribute('data-conversation-id')
  await s.app.evaluate(
    ({ BrowserWindow }, { conversationId, workspaceKey }) => {
      const now = Date.now()
      BrowserWindow.getAllWindows()[0].webContents.send('agent:runStatus', {
        conversationId,
        workspaceKey,
        runId: 'sidebar-run',
        startedAt: now,
        updatedAt: now,
        completedAt: null,
        status: 'running',
      })
    },
    { conversationId: id, workspaceKey: project },
  )
  await row.locator('..').locator('.dock-track.running').waitFor({ state: 'attached' })
  const tab = () => page.locator('.tab.active').first().getAttribute('data-workbench-tab-id')
  const original = await tab()
  async function checkOriginalTab(step) {
    const active = page.locator('.tab.active').first()
    assert.equal(await tab(), original, step + ' 后中栏变为 ' + (await active.innerText()))
  }
  await entry('文件').click()
  await checkPanelControls()
  assert.deepEqual(await bar.boundingBox(), bounds)
  assert.equal(await dock.getAttribute('aria-expanded'), 'false')
  assert(await page.locator('.dock-counts [aria-label="运行中 1"]').isVisible())
  await s.app.evaluate(({ BrowserWindow }, conversationId) => {
    BrowserWindow.getAllWindows()[0].webContents.send('agent:requestConfirmation', {
      conversationId,
      id: 'sidebar-request',
      toolName: 'edit',
      riskLevel: 'write',
      runId: 'sidebar-run',
      summary: [{ label: '操作', value: '侧栏验收用确认' }],
    })
  }, id)
  await page.locator('.dock-counts [aria-label="待确认 1"]').waitFor()
  await page.locator('.file-tree-item.file').nth(9).waitFor({ state: 'attached' })
  const visibleFiles = await page.locator('.file-tree-item').evaluateAll((rows) => {
    const panel = document.querySelector('.activity-panel').getBoundingClientRect()
    return rows.filter((el) => {
      const r = el.getBoundingClientRect()
      return r.height > 0 && r.top >= panel.top && r.bottom <= panel.bottom
    }).length
  })
  assert(visibleFiles >= 8, `完整文件行数 ${visibleFiles}`)
  await shot('02-文件和会话')
  await checkOriginalTab('打开文件侧栏')
  const grid = bar.locator('.activity-grid[aria-label="项目功能"]')
  const toggle = nav.locator('.activity-nav-toggle')
  const files = panel.locator('.sidebar-content')
  const bottom = await files.evaluate((el) => {
    el.scrollTop = el.scrollHeight
    return el.scrollTop
  })
  const dockTop = (await dock.boundingBox()).y
  const panelHeight = (await panel.boundingBox()).height
  await toggle.click()
  assert.equal(await grid.isVisible(), false)
  assert.equal(await bar.evaluate((el) => el.offsetHeight), 36)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.match(await toggle.innerText(), /文件/)
  assert.equal((await dock.boundingBox()).y, dockTop)
  assert.equal((await panel.boundingBox()).height, panelHeight + bounds.height - 36)
  assert((await files.evaluate((el) => el.scrollTop)) < bottom)
  await toggle.press('Enter')
  assert.equal(await files.evaluate((el) => el.scrollTop), bottom)
  await toggle.press('Space')
  await files.evaluate((el) => (el.scrollTop = 25))
  await toggle.click()
  assert.equal(await files.evaluate((el) => el.scrollTop), 25)
  await checkOriginalTab('收起再展开导航')
  for (const width of [
    500, 456, 455, 400, 399, 344, 343, 320, 288, 287, 268, 250, 232, 231, 200, 176, 175, 160,
  ]) {
    await resizeSidebar(width)
    await checkOriginalTab('拖动至 ' + width + 'px')
    const columns = Math.floor((width - 8) / 56)
    const rows = await sidebarGridRows(grid.locator('button'))
    const all = await nav.locator('.activity-all').boundingBox()
    const viewport = await nav.boundingBox()
    assert(
      all.y >= viewport.y - 1 && all.y + all.height <= viewport.y + viewport.height + 1,
      '全部应始终可见',
    )
    const expected = Array.from({ length: Math.ceil(expectedTiles.length / columns) }, (_, i) =>
      Math.min(columns, expectedTiles.length - i * columns),
    )
    assert.deepEqual(rows, expected, width + 'px')
    assert.equal((await bar.boundingBox()).height, barHeight(columns))
    assert.deepEqual(
      await grid
        .locator('.activity-bar-label')
        .evaluateAll((labels) =>
          labels.filter((l) => l.scrollWidth > l.clientWidth).map((l) => l.textContent),
        ),
      [],
      width + 'px 标签截断',
    )
    assert.equal(await entry('文件').getAttribute('aria-pressed'), 'true')
    await checkPanelControls()
  }
  for (const element of [
    bar,
    bar.locator('.activity-all'),
    bar.locator('.activity-all .activity-bar-label'),
    page.locator('#project-sessions header'),
  ]) {
    assert(await element.evaluate((el) => el.scrollWidth <= el.clientWidth), '160px 侧栏横向溢出')
  }
  await resizeSidebar(bounds.width)
  await checkOriginalTab('恢复原宽度')
  await entry('文件').click()
  assert.equal(await close.count(), 0)
  assert.equal(await dock.getAttribute('aria-expanded'), 'true')
  assert.equal(await tab(), original)
  await entry('文件').click()
  await checkPanelControls()
  await close.click()
  assert.equal(await tab(), original)
  await (await sidebarEntry(page, '视频创作')).click()
  await panel.locator('.promotional-video-sidebar').waitFor()
  const videoTab = await tab()
  const sidebar = page.locator('#workspace-sidebar')
  await sidebar.screenshot({ path: join(shots, 'video-expanded.png') })
  await toggle.click()
  assert.match(await toggle.innerText(), /视频创作/)
  assert.equal(await tab(), videoTab)
  assert(await panel.locator('.promotional-video-sidebar').isVisible())
  await sidebar.screenshot({ path: join(shots, 'video-folded.png') })
  await entry('全部').click()
  await page.locator('.cap-directory').getByRole('button', { name: '文件', exact: true }).click()
  await panel.locator('.file-tree').waitFor()
  assert.match(await toggle.innerText(), /文件/)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await toggle.click()
  await close.click()
  console.log('Sidebar fold, scroll restoration and video panel switch passed')
  for (const name of ['素材库', '选题排期', '多平台写稿', '投稿管理']) {
    assert.equal(await entry(name).count(), 0)
    await (await sidebarEntry(page, name)).waitFor()
    await page.keyboard.press('Escape')
  }
  await (await sidebarEntry(page, '素材库')).click()
  assert.equal(await entry('全部').getAttribute('aria-pressed'), 'true')
  await checkPanelControls()
  const promotion = panel.locator('.promotion-sidebar')
  await promotion.locator('.sidebar-header-title').click({ button: 'right' })
  const resetWidth = page.getByRole('menuitem', { name: '重置侧栏宽度' })
  await resetWidth.waitFor()
  await page.keyboard.press('Escape')
  await resetWidth.waitFor({ state: 'hidden' })
  await promotion.press('Shift+F10')
  await resetWidth.waitFor()
  await page.keyboard.press('Escape')
  await resetWidth.waitFor({ state: 'hidden' })
  assert.equal(await promotion.locator('.promotion-stages').count(), 0)
  await (await sidebarEntry(page, '投稿管理')).click()
  const platforms = promotion.locator('.submission-platforms')
  await platforms.getByRole('button', { name: '全部投稿记录' }).waitFor()
  const platformGrid = await platforms.evaluate((node) => ({
    fits: node.scrollWidth <= node.clientWidth,
    rows: new Set([...node.children].map((item) => item.getBoundingClientRect().top)).size,
    icons: node.children.length,
  }))
  assert.equal(platformGrid.fits, true)
  assert.equal(platformGrid.icons, 10)
  assert(platformGrid.rows >= 1 && platformGrid.rows <= 2)
  await (await sidebarEntry(page, '多平台写稿')).click()
  await promotion.locator('.file-tree-item.file').first().click()
  await promotion.getByRole('button', { name: '新建运营稿' }).click()
  const selected = promotion.locator('.file-tree-item.file.selected').filter({ hasText: '运营稿-' })
  await selected.waitFor()
  const path = await selected.getAttribute('title')
  assert.equal(path.startsWith(join(project, '运营', '原稿', '运营稿-')), true)
  await page
    .getByRole('tab', { name: path.split('/').at(-1), exact: true })
    .and(page.locator('.tab.active'))
    .waitFor()
  await close.click()
  console.log('Promotion sidebar menus and first operations draft reveal passed')
  const divider = page.getByRole('separator', { name: '侧栏宽度', exact: true })
  await divider.dblclick()
  await page.waitForFunction(() => document.querySelector('#workspace-sidebar').clientWidth === 400)
  await entry('全部').click()
  await page.getByRole('button', { name: '固定到常用：结构设计' }).click()
  await page.keyboard.press('Escape')
  await entry('结构设计').click()
  await page.locator('.work-task-sidebar[aria-label="结构设计"]').waitFor()
  const checkActive = () =>
    page.waitForFunction(() => {
      const grid = document.querySelector('.standard-project-grid')
      const box = grid.getBoundingClientRect()
      const selected = grid.querySelector('.active')?.getBoundingClientRect()
      return selected && selected.top >= box.top && selected.bottom <= box.bottom
    })
  for (const width of [400, 399, 268, 160]) {
    await resizeSidebar(width)
    await checkActive()
    await checkPanelControls()
    const selected = entry('结构设计')
    assert.equal(await selected.evaluate((b) => getComputedStyle(b, '::before').content), 'none')
    assert(
      await page
        .locator('.work-task-sidebar .sidebar-header-title')
        .first()
        .evaluate((e) => e.scrollWidth <= e.clientWidth),
    )
    await bar.screenshot({ path: join(shots, 'grid-' + width + '.png'), scale: 'css' })
  }
  await entry('全部').click()
  const popup = page.locator('.activity-popup')
  await popup.getByRole('button', { name: '移出常用：结构设计' }).click()
  assert.equal(await grid.locator('button').count(), expectedTiles.length)
  assert.equal(await entry('全部').getAttribute('aria-pressed'), 'true')
  await popup.getByRole('button', { name: '固定到常用：结构设计' }).click()
  await page.keyboard.press('Escape')
  await checkActive()
  await resizeSidebar(bounds.width)
  await close.click()
  await entry('全部').click()
  for (const name of ['文章发布', '宣发', '项目 Bot'])
    assert.equal(await popup.getByRole('button', { name, exact: true }).count(), 0)
  await popup.getByRole('button', { name: '投稿管理', exact: true }).click()
  await promotion.getByRole('button', { name: '选择 Markdown' }).waitFor()
  assert.equal(await promotion.getByRole('button', { name: '新建文章发布' }).count(), 0)
  assert.match(await entry('全部').getAttribute('class'), /active/)
  await checkPanelControls()
  await shot('03-投稿管理')
  await close.click()
  const projectBot = page
    .locator('.app-topbar-right')
    .getByRole('button', { name: '项目 Bot', exact: true })
  assert.equal(await page.getByRole('button', { name: '项目 Bot', exact: true }).count(), 1)
  await projectBot.click()
  await page.locator('.bot-workspace').waitFor()
  assert.equal(await projectBot.getAttribute('aria-pressed'), 'true')
  await toggle.click()
  assert.doesNotMatch(await toggle.innerText(), /Bot/)
  await toggle.click()
  await projectBot.click()
  await page.locator('.bot-workspace').waitFor({ state: 'detached' })
  assert.equal(await projectBot.getAttribute('aria-pressed'), 'false')
  for (const name of [
    '交办',
    '写作',
    '视频创作',
    '结构设计',
    '浏览器',
    '终端记录',
    '定时任务',
    '网站与账号',
    '数据源',
  ]) {
    await (await sidebarEntry(page, name)).click()
    await checkPanelControls()
    assert(await entry('文件').isVisible(), name + ' 打开时入口不可见')
    if (name === '浏览器') {
      assert.equal(await panel.getAttribute('data-panel'), 'browser')
      assert.equal(await entry('全部').getAttribute('aria-pressed'), 'false')
    }
    await close.click()
  }
  await firstUse(s)
  const checkSpaceModes = async (space) => {
    await toggle.click()
    assert.equal(await grid.isVisible(), false, space)
    assert.equal(await entry('全部').isVisible(), true)
    await toggle.click()
    const tiles = grid.locator('button')
    for (const label of ['交办', '写作', '全部']) assert(await entry(label).isVisible())
    assert(await projectBot.isDisabled())
    assert.equal(await entry('项目 Bot').count(), 0)
    assert.equal(await bar.locator('.activity-tools-row').count(), 0)
    await entry('全部').click()
    await page.getByRole('button', { name: '固定到常用：结构设计' }).click()
    await page.keyboard.press('Escape')
    await entry('结构设计').click()
    await page.locator('.work-task-sidebar[aria-label="结构设计"]').waitFor()
    for (const width of [400, 399, 250, 160]) {
      await resizeSidebar(width)
      await checkActive()
      const rows = await sidebarGridRows(tiles)
      assert.equal(rows[0], Math.floor((width - 8) / 56), space + width)
      if (width === 400 || width === 160)
        await grid.screenshot({ path: join(shots, space + '-' + width + '.png'), scale: 'css' })
    }
    await entry('全部').click()
    await popup.getByRole('button', { name: '移出常用：结构设计' }).click()
    assert.equal(await entry('结构设计').count(), 0)
    assert.equal(await entry('全部').getAttribute('aria-pressed'), 'true')
    await popup.getByRole('button', { name: '固定到常用：结构设计' }).click()
    await page.keyboard.press('Escape')
    await checkActive()
    await close.click()
    await resizeSidebar(400)
  }
  for (const name of ['今天', '日记', '计划', '文件', '同步', '交办', '浏览器', '全部'])
    assert(await entry(name).isVisible(), name)
  await entry('全部').click()
  for (const name of [
    '主页',
    '事务',
    '科技日报',
    '定时整理',
    '财务',
    '健康',
    '饮食',
    '心理',
    '个性化',
  ])
    await popup.getByRole('button', { name, exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await checkSpaceModes('personal')
  await entry('文件').click()
  await checkPanelControls()
  await close.click()
  await bar.locator('.activity-calendar[open] .diary-calendar').waitFor()
  await shot('04-我的空间')
  await s.pickDirectory(s.home)
  await chooser.click()
  await page.getByRole('button', { name: /新建项目…/ }).click()
  await page.locator('.wo-types').getByRole('button', { name: '公司' }).click()
  await page.getByLabel('新项目名称', { exact: true }).fill('公司示例')
  await page.getByRole('button', { name: '选择父目录', exact: true }).click()
  await page.getByRole('button', { name: '仅在本机创建', exact: true }).click()
  await entry('公司账目').waitFor()
  await checkSpaceModes('company')
  for (const name of ['业务项目', '推广', '客户与售后', '公司账目']) {
    await entry(name).click()
    await page.waitForFunction(
      (label) =>
        document
          .querySelector(`.activity-grid [aria-label="${label}"]`)
          ?.getAttribute('aria-pressed') === 'true',
      name,
    )
  }
  await shot('05-公司项目')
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
  await page
    .locator('.project-strip-remote-item button')
    .filter({ hasText: '离线远程示例' })
    .first()
    .click()
  await page.waitForFunction(
    () =>
      !document.querySelector('.activity-grid [aria-label="公司账目"]') &&
      document.querySelector('.activity-all'),
  )
  for (const name of ['项目首页', '交办', '文件', '全部'])
    assert(await entry(name).isVisible(), name)
  if ((await entry('文件').getAttribute('aria-pressed')) !== 'true') await entry('文件').click()
  await checkPanelControls()
  await entry('全部').click()
  for (const name of ['新建能力', '后台', '结构设计', '定时任务'])
    assert(await popup.getByRole('button', { name, exact: true }).isDisabled())
  await page.keyboard.press('Escape')
  await toggle.click()
  assert.match(await toggle.innerText(), /文件/)
  assert(await panel.isVisible())
  await toggle.click()
  await shot('06-远程项目')
  console.log('sidebar-nav smoke passed')
} catch (error) {
  await s.page?.screenshot({ path: join(shots, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await s.close()
}
