// Run against the built desktop app, with all fixture data under the worktree.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { sidebarEntry, sidebarGridRows } from './sidebar-entry-lib.mjs'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

const temp = resolve('.cache')
await mkdir(temp, { recursive: true })
const root = await mkdtemp(join(temp, 'sidebar-nav-'))
const s = await makeHome(root, 'studio', { browserAutomationMode: 'legacy-cdp' })
const shots = join(root, 'screenshots')
await mkdir(shots)
console.log('截图目录', shots)
const project = join(s.home, 'sidebar-test')
await mkdir(project)
for (let i = 1; i <= 18; i++) await writeFile(join(project, `note-${i}.md`), '# 示例\n')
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
        '.sidebar > .sidebar-header,.work-task-sidebar > .sidebar-header,.file-tree-toolbar,.remote-tree-toolbar,.project-panel-header',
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
  await entry('模式').waitFor()
  assert.deepEqual(await bar.locator('.activity-grid button').allInnerTexts(), [
    '首页',
    '应用',
    '后台',
    '进度',
    '交办',
    'Bot',
    '文件',
    '浏览器',
    '写作',
    '文章发布',
    '视频创作',
    '结构设计',
    '模式',
    '更多',
  ])
  const bounds = await bar.boundingBox()
  assert(bounds.height >= 137 && bounds.height <= 139)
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
  await page.locator('.dock-filters [aria-label="运行中 1"]').waitFor()
  const tab = () => page.locator('.tab.active').first().getAttribute('data-workbench-tab-id')
  const original = await tab()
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
  const grid = bar.locator('.activity-grid[aria-label="项目功能"]')
  for (const width of [500, 360, 359, 316, 315, 272, 271, 250, 228, 227, 184, 183, 160]) {
    await resizeSidebar(width)
    const columns = Math.min(14, Math.floor((width - 8) / 44))
    const rows = await sidebarGridRows(grid.locator('button'))
    const expected = Array.from({ length: Math.ceil(14 / columns) }, (_, i) =>
      Math.min(columns, 14 - i * columns),
    )
    assert.deepEqual(rows, expected, width + 'px')
    assert.equal(await entry('文件').getAttribute('aria-pressed'), 'true')
    await checkPanelControls()
  }
  for (const element of [
    bar,
    bar.locator('.activity-mode'),
    bar.locator('.activity-mode-label'),
    page.locator('#project-sessions header'),
  ]) {
    assert(await element.evaluate((el) => el.scrollWidth <= el.clientWidth), '160px 侧栏横向溢出')
  }
  await resizeSidebar(bounds.width)
  await entry('文件').click()
  assert.equal(await close.count(), 0)
  assert.equal(await dock.getAttribute('aria-expanded'), 'true')
  assert.equal(await tab(), original)
  await entry('文件').click()
  await checkPanelControls()
  await close.click()
  assert.equal(await tab(), original)
  await entry('模式').click()
  await page
    .locator('.activity-popup')
    .getByRole('button', { name: '文章发布', exact: true })
    .click()
  await page.locator('.activity-panel .work-task-sidebar[aria-label="文章发布"]').waitFor()
  assert.match(await entry('文章发布').getAttribute('class'), /active/)
  await checkPanelControls()
  await shot('03-文章发布')
  await close.click()
  const botList = page.locator('[data-bot-list-button]')
  await botList.click()
  await checkPanelControls()
  await botList.click()
  await page.waitForFunction(() => document.querySelector('#workspace-sidebar').inert)
  await page.locator('[data-project-nav-button]').click()
  for (const name of [
    '交办',
    '写作',
    '视频创作',
    '结构设计',
    '浏览器',
    '终端记录',
    '定时调度',
    '网站与账号',
    '数据源',
  ]) {
    await (await sidebarEntry(page, name)).click()
    await checkPanelControls()
    assert(await entry('文件').isVisible(), name + ' 打开时入口不可见')
    if (name === '浏览器') {
      assert.equal(await panel.getAttribute('data-panel'), 'browser')
      assert.equal(await entry('更多').getAttribute('aria-pressed'), 'false')
    }
    await close.click()
  }
  await firstUse(s)
  for (const name of [
    '今天',
    '主页',
    '日记',
    '计划',
    '事务',
    '文件',
    '科技日报',
    '定时整理',
    '财务',
    '健康',
    '饮食',
    '心理',
    '同步',
    '交办',
    'Bot',
    '浏览器',
    '更多',
  ])
    assert(await entry(name).isVisible(), name)
  await entry('文件').click()
  await checkPanelControls()
  await close.click()
  await shot('04-我的空间')
  await s.pickDirectory(s.home)
  await chooser.click()
  await page.getByRole('button', { name: /新建项目…/ }).click()
  await page.locator('.wo-types').getByRole('button', { name: '公司' }).click()
  await page.getByLabel('新项目名称', { exact: true }).fill('公司示例')
  await page.getByRole('button', { name: '选择父目录', exact: true }).click()
  await page.getByRole('button', { name: '仅在本机创建', exact: true }).click()
  for (const name of ['业务项目', '推广', '客户与售后', '公司账目']) {
    await entry(name).click()
    await page.waitForFunction(
      (label) =>
        document
          .querySelector(`.company-grid [aria-label="${label}"]`)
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
    () => !document.querySelector('.activity-mode') && document.querySelector('.activity-grid'),
  )
  for (const name of ['项目首页', '交办', 'Bot', '文件', '更多'])
    assert(await entry(name).isVisible(), name)
  if ((await entry('文件').getAttribute('aria-pressed')) !== 'true') await entry('文件').click()
  await checkPanelControls()
  await shot('06-远程项目')
  console.log('sidebar-nav smoke passed')
} finally {
  await s.close()
}
