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

const shots = resolve('docs/design/work-entry-2026-12-03/acceptance')
await mkdir(shots, { recursive: true })

const root = await makeRoot('.cclink-work-entry-')
const s = await makeHome(root, 'work-entry')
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
  const modes = bar.getByRole('group', { name: '工作模式' })
  // Inside a 工作模式 the left column shows that mode; the top bar's「项目导览」 brings the entries back.
  const entry = async (name) => {
    const button = modes.getByRole('button', { name, exact: true })
    if (!(await button.isVisible().catch(() => false))) {
      await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').click()
      await button.waitFor({ timeout: 10_000 })
    }
    await button.click()
  }
  await modes.getByRole('button', { name: '视频创作', exact: true }).waitFor()

  // W8: 项目首页 lists every unfinished work across 做法, waiting ones first; a row opens it.
  const ongoing = page.getByRole('region', { name: '进行中的工作' })
  await ongoing.getByText('4 件 · 2 件等你确认').waitFor()
  const rows = await ongoing.locator('.ongoing-work-title').allInnerTexts()
  assert.deepEqual(rows.slice(2).sort(), ['宣传片 30 秒版', '整理需求说明'].sort())
  assert.deepEqual(rows.slice(0, 2).sort(), ['产品开箱 15 秒', '发布：项目日志设计'].sort())
  assert.equal(await ongoing.getByText('外壳卡扣加厚').count(), 0)
  await page.screenshot({ path: join(shots, '5-home.png') })

  // W1: the 7 entries in order; the time-based definitions are not entry names.
  const labels = await modes
    .locator('.activity-bar-icon')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
  assert.deepEqual(labels, [
    '写作',
    '文章发布',
    '视频创作',
    '产品造型',
    '硬件生产',
    '周期值守',
    'Owner',
  ])
  const barText = await bar.innerText()
  for (const old of ['短工作', '长期任务']) assert.ok(!barText.includes(old), `左栏仍有「${old}」`)

  // W2: badges count unfinished work per 做法; waiting ones are marked.
  const badge = (name) =>
    modes.getByRole('button', { name, exact: true }).locator('.activity-bar-badge')
  await badge('视频创作').filter({ hasText: '2' }).waitFor()
  assert.match(await badge('视频创作').getAttribute('class'), /activity-bar-badge-waiting/)
  assert.equal(
    await badge('视频创作').getAttribute('aria-label'),
    '视频创作：2 件未完成，1 件等你确认',
  )
  assert.equal(await badge('文章发布').innerText(), '1')
  assert.equal(await badge('写作').innerText(), '1')
  assert.equal(await badge('写作').getAttribute('class'), 'activity-bar-badge')
  assert.equal(await badge('产品造型').count(), 0)

  // W3: 工具 holds only general tools; the four former tool entries are gone.
  const tools = bar.locator('details.activity-more')
  if ((await tools.getAttribute('open')) === null) await tools.locator('summary').click()
  const toolLabels = await tools
    .locator('.activity-bar-icon')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
  for (const name of ['网页事务', '定时调度', '网站与账号', '数据源', '浏览器'])
    assert.ok(toolLabels.includes(name), `工具里缺「${name}」：${toolLabels}`)
  for (const name of ['文章发布', '视频创作', '硬件生产', '产品造型', '事务', '定时任务'])
    assert.ok(!toolLabels.includes(name), `工具里仍有「${name}」`)
  await page.screenshot({ path: join(shots, '1-bar.png') })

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

  // W7: 写作 has no library; 周期值守 keeps its own list under the new name.
  await entry('写作')
  await page.locator('.work-task-sidebar[aria-label="写作"]').getByText('整理需求说明').waitFor()
  assert.equal(await page.locator('.work-mode-library').count(), 0)
  await entry('周期值守')
  await page.locator('.work-task-sidebar[aria-label="周期值守"]').waitFor()
  await page.getByText('这个项目还没有周期值守。').waitFor()
  await page.screenshot({ path: join(shots, '4-duty.png') })

  // W9: right-click folds a 做法 into 更多工作模式 for this project, and puts it back.
  if (await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').isVisible())
    await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').click()
  await modes.getByRole('button', { name: '硬件生产', exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /收进「更多工作模式」/ }).click()
  const more = modes.locator('details.activity-more-modes')
  await more.waitFor()
  assert.equal(await modes.locator('> button[aria-label="硬件生产"]').count(), 0)
  await more.locator('summary').click()
  const folded = more.getByRole('button', { name: '硬件生产', exact: true })
  await folded.waitFor()
  await page.screenshot({ path: join(shots, '6-more-modes.png') })
  await folded.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /放回工作模式/ }).click()
  await modes.locator('> button[aria-label="硬件生产"]').waitFor()
  assert.equal(await modes.locator('details.activity-more-modes').count(), 0)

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
  await entry('周期值守')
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
  const toolMenu = bar.locator('details.activity-more')
  if ((await toolMenu.getAttribute('open')) === null) await toolMenu.locator('summary').click()
  await toolMenu.getByRole('button', { name: '定时调度', exact: true }).click()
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
