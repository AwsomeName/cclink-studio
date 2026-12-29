import { openPanelCommand, sidebarEntry, openCapabilityList } from './sidebar-entry-lib.mjs'
// Real Electron: 工作模式 in the capability selector (docs/design/work-entry-2026-12-03/agy-plan.md).
// Each 做法 is one entry; its sidebar lists that mode's work on top and the former tool's library
// below; the four former tools are gone from 工具. Isolated home/profile; nothing touches real
// projects.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/work-entry-smoke.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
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

  // W1: local project modes are available in the selector.
  const direct = (name) =>
    name === '全部' ? bar.locator('.activity-all') : page.getByRole('option', { name, exact: true })
  const manage = () => direct('全部').click()
  const checkPlacement = () =>
    page.waitForFunction(
      () => {
        const grid = document.querySelector('.activity-nav')?.getBoundingClientRect()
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
  await entry('新建能力')
  const create = page.locator('.cap-create')
  await create.waitFor()
  assert.equal(await create.locator('select, input[type=radio]').count(), 0)
  assert.equal(await create.locator('input[type=checkbox]').isChecked(), true)
  await create.getByRole('button', { name: '取消' }).click()
  await openCapabilityList(page)
  await direct('写作').waitFor()
  await manage()
  const removeVideo = pin('视频创作', false)
  if (await removeVideo.count()) await removeVideo.click()
  await modes.getByRole('button', { name: /视频创作 · 产品开箱 15 秒/ }).click()
  await page.locator('.work-task-header h2').filter({ hasText: '产品开箱 15 秒' }).waitFor()
  await manage()
  for (const name of ['投稿管理', '视频创作', '结构设计']) await pin(name, true).click()
  await page.keyboard.press('Escape')
  // W2: pending dots on visible modes, counts in the manager. Hiding doesn't close a panel.
  const dot = (name) => direct(name).locator('.project-mode-dot')
  await openCapabilityList(page)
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
    ['投稿管理', null],
    ['视频创作', '2'],
    ['结构设计', null],
  ]) {
    const badge = modes.getByRole('button', { name, exact: true }).locator('small')
    if (count) assert.equal(await badge.innerText(), count + ' 未完成')
    else assert.equal(await badge.count(), 0)
  }
  await pin('写作', false).click()
  await pin('视频创作', false).click()
  assert(await pin('写作', true).isVisible())
  assert.equal(await direct('全部').getAttribute('aria-pressed'), 'true')
  assert.match(await dot('全部').getAttribute('aria-label'), /1 件等你确认/)
  assert(await page.locator('.work-task-sidebar[aria-label="写作"]').isVisible())
  assert(await writing.isVisible())
  await checkPlacement()
  await page.screenshot({ path: join(shots, 'modes.png'), scale: 'css' })
  await modes.getByRole('button', { name: '视频创作', exact: true }).click()
  await page.locator('.promotional-video-sidebar').waitFor()
  assert.equal(await bar.locator('.activity-nav-current').innerText(), '视频创作')
  await manage()
  for (const name of ['投稿管理', '结构设计']) await pin(name, false).click()
  await checkPlacement()
  assert.match(await dot('全部').getAttribute('aria-label'), /1 件等你确认/)
  for (const name of ['投稿管理', '视频创作', '结构设计', '写作']) await pin(name, true).click()
  assert.equal(await dot('全部').count(), 0)
  await page.keyboard.press('Escape')
  await entry('写作')

  // W3: project tools and working modes share the directory.
  await sidebarEntry(page, '终端记录')
  const tools = page.locator('.activity-popup')
  const toolLabels = await tools
    .locator('.activity-bar-icon')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
  for (const name of [
    '终端记录',
    '定时任务',
    '网站与账号',
    '数据源',
    '投稿管理',
    '视频创作',
    '硬件生产',
    '结构设计',
    '浏览器',
  ])
    assert.ok(toolLabels.includes(name), `工具里缺「${name}」：${toolLabels}`)
  for (const name of ['宣发', '文章发布', '项目 Bot', '周期值守', '事务', 'Terminal'])
    assert.ok(!toolLabels.includes(name), `工具里仍有「${name}」`)
  await page.screenshot({ path: join(shots, '1-bar.png') })

  await page.keyboard.press('Escape')
  // The current video workspace opens the project directly. Legacy work remains in files.
  await entry('视频创作')
  await page.locator('.promotional-video-sidebar').waitFor()
  await page.locator('.video-studio').waitFor()
  await page.locator('.bound-video-title').waitFor()
  await page.screenshot({ path: join(shots, '2-video.png') })

  // W6: old publishing work remains accessible through the existing catalog.
  await entry('交办')
  await page.getByRole('button', { name: '刷新交办', exact: true }).first().click()
  await page
    .locator('[data-project-affair] button')
    .filter({ hasText: '发布：项目日志设计' })
    .click()
  await page.locator('.publishing-top').waitFor()

  await entry('投稿管理')
  await page.locator('.submission-platforms').waitFor()
  assert.equal(await page.locator('.promotion-sidebar .work-task-sidebar').count(), 0)

  // W7: 写作 has no library. Former modes remain reachable from the command palette.
  await entry('写作')
  await page.locator('.work-task-sidebar[aria-label="写作"]').getByText('整理需求说明').waitFor()
  assert.equal(await page.locator('.work-mode-library').count(), 0)
  await openPanelCommand(page, '打开硬件生产')
  await page.locator('.work-task-sidebar[aria-label="硬件生产"]').waitFor()
  await page.locator('.hardware-production-section').waitFor()
  await openPanelCommand(page, '打开定时任务')
  await page.getByText('这个工作空间还没有定时任务').waitFor()
  assert.equal(toolLabels.filter((label) => label === '定时任务').length, 1)
  await page.screenshot({ path: join(shots, '4-scheduled.png') })

  // W9: the shared context menu and the manager use the same project preference.
  if (await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').isVisible())
    await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').click()
  await openCapabilityList(page)
  await direct('结构设计').click({ button: 'right' })
  await page.getByRole('menuitem', { name: /移出常用/ }).click()
  await direct('结构设计').waitFor({ state: 'detached' })
  await manage()
  await pin('结构设计', true).waitFor()
  await modes.getByRole('button', { name: '结构设计', exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /固定到常用/ }).click()
  await pin('结构设计', false).waitFor()
  await page.keyboard.press('Escape')
  await entry('结构设计')
  const design = page.locator('.work-task-sidebar[aria-label="结构设计"]')
  await design.getByRole('button', { name: '新建结构设计' }).first().waitFor()
  await page.getByRole('region', { name: '设计工具' }).waitFor()

  // W10: an ordinary project folder opens the same task editor.
  await entry('文件')
  await page
    .locator('.file-tree-shell')
    .getByText('主板', { exact: true })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: /为它建定时任务/ }).click()
  const scheduler = page.locator('.scheduled-task-tab:visible')
  assert.equal(await scheduler.getByLabel('文件或目录，每行一个（可留空）').inputValue(), '主板/')
  assert.match(await scheduler.getByLabel('任务内容').inputValue(), /结论：正常.*结论：发现问题/)
  await scheduler.getByLabel('任务名称').fill('主板资料周检')
  await scheduler.getByRole('button', { name: '保存', exact: true }).click()
  await scheduler.getByText('已保存 · 已暂停').waitFor()
  await openPanelCommand(page, '打开定时任务')
  await page.locator('.scheduled-task-sidebar-item', { hasText: '主板资料周检' }).waitFor()
  await page.screenshot({ path: join(shots, '8-scheduler.png') })

  console.log('work-entry smoke: OK')
} finally {
  try {
    await s.close?.()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
