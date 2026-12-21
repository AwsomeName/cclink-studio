import { openPanelCommand, sidebarEntry } from './sidebar-entry-lib.mjs'
// Real Electron: 工作模式 expanded in the Activity Bar (docs/design/work-entry-2026-12-03/agy-plan.md).
// Each 做法 is one entry; its sidebar lists that mode's work on top and the former tool's library
// below; the four former tools are gone from 工具. Isolated home/profile; nothing touches real
// projects.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/work-entry-smoke.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const shots = resolve(process.env.WORK_MODE_SHOTS ?? '.cache/work-entry-shots')
await mkdir(shots, { recursive: true })

const root = await makeRoot('.cclink-work-entry-')
const s = await makeHome(root, 'work-entry', { browserAutomationMode: 'legacy-cdp' })
const project = join(s.home, 'air-app')
const workDir = join(project, '任务', '短工作')
await mkdir(workDir, { recursive: true })
await mkdir(join(project, '.cclink-studio'), { recursive: true })
await writeFile(
  join(project, '.cclink-studio', 'workspace-settings.json'),
  JSON.stringify({ version: 1, name: 'air-app', type: 'general' }),
)
const work = (title, mode, status) =>
  writeFile(
    join(workDir, `${title}.work.md`),
    [
      '---',
      'cclink: work/1',
      `id: ${randomUUID()}`,
      `title: ${title}`,
      `status: ${status}`,
      `mode: ${mode}`,
      'resources: []',
      'requirements: []',
      'on_finish: confirm-then-commit',
      'created: 2026-12-03 09:00',
      '---',
      '',
      '## 要做什么',
      '',
      `${title}。`,
      '',
      '## 记录',
      '',
      '<!-- 以下由 Studio 追加，请勿手改 -->',
      '',
    ].join('\n'),
  )
await mkdir(join(project, '主板'), { recursive: true })
await writeFile(join(project, '主板', 'bom.md'), '| 位号 | 值 |\n| --- | --- |\n')
await work('宣传片 30 秒版', 'ai-video', 'draft')
await work('产品开箱 15 秒', 'ai-video', 'waiting')
await work('发布：项目日志设计', 'publishing', 'waiting')
await work('整理需求说明', 'writing', 'draft')
await work('外壳卡扣加厚', 'part-edit', 'done')

const settings = JSON.parse(await readFile(join(s.profile, 'settings.json'), 'utf8'))
await writeFile(
  join(s.profile, 'settings.json'),
  JSON.stringify({ ...settings, lastWorkspacePath: project, recentWorkspacePaths: [project] }),
)
await writeFile(
  join(s.profile, 'workspace-state.json'),
  JSON.stringify({
    version: 2,
    workspaces: {},
    localWorkspaces: {
      smoke: {
        workspaceKey: project,
        workspacePath: project,
        ownerKey: null,
        updatedAt: Date.now(),
        storage: 'fallback',
        projectId: null,
      },
    },
  }),
)

try {
  const page = await s.launch()
  const bar = page.locator('.activity-bar')
  const modes = page.locator('.activity-popup')
  const entry = async (name) => (await sidebarEntry(page, name)).click()
  await page.getByRole('navigation', { name: '快速开工' }).waitFor()
  assert.equal(await page.getByRole('region', { name: '进行中的工作' }).count(), 0)
  await page.screenshot({ path: join(shots, '5-home.png') })

  // W1: local project modes are directly available in the grid.
  const direct = (name) => bar.getByRole('button', { name, exact: true })
  const manage = () => direct('全部').click()
  const checkPlacement = () =>
    page.waitForFunction(
      () => {
        const grid = document.querySelector('.project-grid')?.getBoundingClientRect()
        const popup = document.querySelector('.activity-popup')?.getBoundingClientRect()
        return (
          grid &&
          popup &&
          popup.left >= 0 &&
          popup.right <= innerWidth &&
          popup.top >= 0 &&
          popup.bottom <= innerHeight
        )
      },
      undefined,
      { timeout: 3000 },
    )
  const pin = (name, show) =>
    modes.getByRole('button', { name: (show ? '固定到常用：' : '移出常用：') + name, exact: true })
  await direct('写作').waitFor()
  await manage()
  await modes.getByRole('button', { name: /视频创作 · 产品开箱 15 秒/ }).click()
  await page.locator('.work-task-header h2').filter({ hasText: '产品开箱 15 秒' }).waitFor()
  await manage()
  for (const name of ['文章发布', '视频创作', '结构设计']) await pin(name, true).click()
  await page.keyboard.press('Escape')
  // W2: pending dots on visible modes, counts in the manager. Hiding doesn't close a panel.
  const dot = (name) => direct(name).locator('.project-mode-dot')
  await dot('视频创作').waitFor()
  assert.equal(await dot('写作').count(), 0)
  assert.equal(await dot('全部').count(), 0)
  await direct('写作').click()
  await page.locator('.work-task-sidebar[aria-label="写作"]').getByText('整理需求说明').click()
  const writing = page.locator('.work-task-header h2').filter({ hasText: '整理需求说明' })
  await writing.waitFor()
  await page.screenshot({ path: join(shots, 'expanded.png'), scale: 'css' })
  await manage()
  for (const [name, count] of [
    ['写作', '1'],
    ['文章发布', '1'],
    ['视频创作', '2'],
    ['结构设计', null],
  ]) {
    const badge = modes.getByRole('button', { name, exact: true }).locator('small')
    if (count) assert.equal(await badge.innerText(), count + ' 未完成')
    else assert.equal(await badge.count(), 0)
  }
  await pin('写作', false).click()
  await pin('视频创作', false).click()
  assert.equal(await direct('写作').count(), 0)
  assert.equal(await direct('全部').getAttribute('aria-pressed'), 'true')
  assert.match(await dot('全部').getAttribute('aria-label'), /1 件等你确认/)
  assert(await page.locator('.work-task-sidebar[aria-label="写作"]').isVisible())
  assert(await writing.isVisible())
  await checkPlacement()
  await page.screenshot({ path: join(shots, 'modes.png'), scale: 'css' })
  await modes.getByRole('button', { name: '视频创作', exact: true }).click()
  await page.locator('.work-task-sidebar[aria-label="视频创作"]').waitFor()
  assert.equal(await direct('视频创作').count(), 0)
  await manage()
  for (const name of ['文章发布', '结构设计']) await pin(name, false).click()
  await checkPlacement()
  assert.match(await dot('全部').getAttribute('aria-label'), /2 件等你确认/)
  for (const name of ['文章发布', '视频创作', '结构设计', '写作']) await pin(name, true).click()
  assert.equal(await dot('全部').count(), 0)
  await page.keyboard.press('Escape')
  await direct('写作').click()

  // W3: project tools and working modes share the directory.
  await sidebarEntry(page, '终端记录')
  const tools = page.locator('.activity-popup')
  const toolLabels = await tools
    .locator('.activity-bar-icon')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
  for (const name of [
    '终端记录',
    '定时调度',
    '网站与账号',
    '数据源',
    '文章发布',
    '视频创作',
    '硬件生产',
    '结构设计',
    '浏览器',
  ])
    assert.ok(toolLabels.includes(name), `工具里缺「${name}」：${toolLabels}`)
  for (const name of ['事务', '定时任务', 'Terminal'])
    assert.ok(!toolLabels.includes(name), `工具里仍有「${name}」`)
  await page.screenshot({ path: join(shots, '1-bar.png') })

  await page.keyboard.press('Escape')
  // W4: 视频创作 = this mode's work on top, all video projects below.
  await entry('视频创作')
  const sidebar = page.locator('.work-mode-sidebar')
  const current = sidebar.locator('.work-task-sidebar[aria-label="视频创作"]')
  await current.waitFor()
  await current.getByRole('radio', { name: '全部' }).click()
  const tree = current.getByRole('tree', { name: '视频创作列表' })
  await tree.getByText('宣传片 30 秒版').waitFor()
  await tree.getByText('产品开箱 15 秒').waitFor()
  for (const other of ['发布：项目日志设计', '整理需求说明', '外壳卡扣加厚'])
    assert.equal(await tree.getByText(other).count(), 0, `视频创作里出现了「${other}」`)
  await sidebar.getByRole('region', { name: '全部视频项目' }).waitFor()
  await page.screenshot({ path: join(shots, '2-video.png') })

  // W5: 新建 from an entry fixes the 做法; the form does not ask for it.
  await current.getByRole('button', { name: '新建视频创作' }).first().click()
  const form = page.getByRole('form', { name: '新建视频创作' })
  await form.getByRole('heading', { name: '新建视频创作' }).waitFor()
  assert.equal(await form.getByText('做法', { exact: true }).count(), 0)
  assert.equal(await form.getByRole('radio').count(), 0)
  await page.screenshot({ path: join(shots, '3-new-video.png') })

  // W6: 文章发布 lists its work above its 发布记录.
  await entry('文章发布')
  const publishing = page.locator('.work-task-sidebar[aria-label="文章发布"]')
  await publishing.getByRole('radio', { name: '全部' }).click()
  await publishing.getByText('发布：项目日志设计').waitFor()
  assert.equal(await publishing.getByText('宣传片 30 秒版').count(), 0)
  await page.locator('.work-mode-sidebar').getByRole('region', { name: '发布记录' }).waitFor()

  // W7: 写作 has no library. Former modes remain reachable from the command palette.
  await entry('写作')
  await page.locator('.work-task-sidebar[aria-label="写作"]').getByText('整理需求说明').waitFor()
  assert.equal(await page.locator('.work-mode-library').count(), 0)
  await openPanelCommand(page, '打开硬件生产')
  await page.locator('.work-task-sidebar[aria-label="硬件生产"]').waitFor()
  await page.locator('.hardware-production-section').waitFor()
  await openPanelCommand(page, '打开周期值守')
  await page.locator('.work-task-sidebar[aria-label="周期值守"]').waitFor()
  await page.getByText('这个项目还没有周期值守。').waitFor()
  await page.screenshot({ path: join(shots, '4-duty.png') })

  // W9: the shared context menu and the manager use the same project preference.
  if (await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').isVisible())
    await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').click()
  await direct('结构设计').click({ button: 'right' })
  await page.getByRole('menuitem', { name: /移出常用/ }).click()
  await direct('结构设计').waitFor({ state: 'detached' })
  await manage()
  await pin('结构设计', true).waitFor()
  await modes.getByRole('button', { name: '结构设计', exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /固定到常用/ }).click()
  await direct('结构设计').waitFor()
  await page.keyboard.press('Escape')
  await entry('结构设计')
  const design = page.locator('.work-task-sidebar[aria-label="结构设计"]')
  await design.getByRole('button', { name: '新建结构设计' }).first().waitFor()
  await page.getByRole('region', { name: '设计工具' }).waitFor()

  // W10: 周期值守 owns the definition: edit it there, 定时调度 follows and shows it read-only.
  const created = await page.evaluate(() =>
    window.cclinkStudio.workTask.createLongterm({
      title: '主板资料周检',
      duty: '确认 BOM 和坐标一致',
      resources: ['主板'],
      schedule: { kind: 'daily', time: '09:00', timezone: 'Asia/Shanghai' },
      rules: [],
      trialRun: false,
    }),
  )
  assert.equal(created.success, true, JSON.stringify(created))
  assert.equal(created.data.problem, null)
  const dutyPath = created.data.snapshot.path
  // Enabled on this device first: editing the definition in 周期值守 must not pause it here.
  const taskId = created.data.snapshot.document.properties.scheduled_task
  const enabled = await page.evaluate(
    ({ root, id }) =>
      window.cclinkStudio.scheduledTasks.setEnabled({
        workspacePath: root,
        taskId: id,
        enabled: true,
      }),
    { root: project, id: taskId },
  )
  assert.equal(enabled.success, true, JSON.stringify(enabled))
  await openPanelCommand(page, '打开周期值守')
  await page.locator('.work-task-sidebar[aria-label="周期值守"]').getByText('主板资料周检').click()
  const view = page.getByTestId('longterm-view')
  await view.getByRole('button', { name: '修改职责和计划' }).click()
  const edit = view.getByRole('form', { name: '修改周期值守' })
  await edit.getByLabel('职责').fill('确认 BOM、坐标和 Gerber 一致')
  await edit.getByLabel('运行时刻').fill('10:30')
  await edit.getByRole('button', { name: '保存' }).click()
  // The form closes only after the file is written and the schedule re-registered.
  await edit.waitFor({ state: 'detached' })
  await view.getByText('确认 BOM、坐标和 Gerber 一致').waitFor()
  const dutyFile = await readFile(dutyPath, 'utf8')
  assert.match(dutyFile, /duty: 确认 BOM、坐标和 Gerber 一致/)
  assert.match(dutyFile, /10:30/)
  assert.match(dutyFile, /修改了职责、计划/)
  const tasks = await page.evaluate(
    (root) => window.cclinkStudio.scheduledTasks.inspect(root),
    project,
  )
  const linked = tasks.tasks.find((task) => task.definition.title === '周期值守 · 主板资料周检')
  assert.ok(linked, '定时调度里没有周期值守登记的条目')
  assert.match(linked.definition.instruction, /确认 BOM、坐标和 Gerber 一致/)
  assert.equal(linked.definition.schedule.time, '10:30')
  assert.equal(linked.activation.enabled, true, '修改定义后本机被停用了')
  await page.screenshot({ path: join(shots, '7-duty-edit.png') })

  if (await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').isVisible())
    await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').click()
  await entry('定时调度')
  await page.locator('.sidebar').getByText('周期值守 · 主板资料周检').first().click()
  const note = page.getByRole('note').filter({ hasText: '来自周期值守「主板资料周检」' })
  assert.equal(await page.getByText('本机已暂停').count(), 0)
  await note.waitFor()
  const scheduler = page.locator('.scheduled-task-tab')
  assert.equal(await scheduler.getByRole('button', { name: '保存', exact: true }).count(), 0)
  assert.equal(await scheduler.getByRole('button', { name: '删除', exact: true }).count(), 0)
  assert.equal(await scheduler.getByLabel('任务内容').isDisabled(), true)
  await page.screenshot({ path: join(shots, '8-scheduler-readonly.png') })
  await scheduler.getByRole('button', { name: '去周期值守 ↗' }).click()
  await page.getByTestId('longterm-view').getByRole('heading', { name: '主板资料周检' }).waitFor()

  console.log('work-entry smoke: OK')
} finally {
  await s.close?.()
}
