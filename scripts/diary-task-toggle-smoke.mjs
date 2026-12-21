// Real workbench and scheduler. Keep the user's profile and task definitions out of the run.
import { pinSidebarEntries } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { firstUse, makeHome } from './diary-acceptance-lib.mjs'

const root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-diary-toggle-')))
console.log('Disposable home:', root)
let s
try {
  s = await makeHome(root, 'toggle', { browserAutomationMode: 'legacy-cdp' })
  const launch = () =>
    s.launch({ HOME: s.home, CFFIXED_USER_HOME: s.home, CODEX_HOME: join(root, 'codex') })
  const button = (parent, name) => parent.getByRole('button', { name, exact: true })
  const visit = (name) => button(s.page.locator('.workspace-sidebar-shell'), name).first().click()
  const panel = () => s.page.locator('.diary-tasks')
  const toggle = (name) => button(panel(), name)
  const page = await launch()
  const workspace = await firstUse(s, { disableAutomation: true })
  await pinSidebarEntries(s.page, '定时整理')
  const list = async () => {
    const result = await s.page.evaluate(
      (path) => window.cclinkStudio.scheduledTasks.list(path),
      workspace,
    )
    assert(result.success, result.error?.message)
    return result.tasks
      .filter((t) => t.activation.enabled)
      .map((t) => t.definition.title)
      .sort()
  }
  await visit('定时整理')
  await toggle('开启周度计划').waitFor()
  assert.deepEqual(await list(), [])
  const dialogs = []
  let accept = false
  page.on('dialog', async (d) => {
    dialogs.push(d.message())
    if (accept && d.message().includes('周度计划')) await d.accept()
    else await d.dismiss()
  })
  await toggle('开启周度计划').click()
  await toggle('开启周度计划').and(page.locator(':enabled')).waitFor()
  assert.match(dialogs[0], /在此设备启用.*周度计划/)
  assert.deepEqual(await list(), [])
  accept = true
  await toggle('开启周度计划').press('Enter')
  await toggle('关闭周度计划').waitFor()
  await panel()
    .locator('.diary-task-row')
    .filter({ hasText: '周度计划' })
    .getByText(/已启用 · 下次/)
    .first()
    .waitFor()
  assert.deepEqual(await list(), ['周度计划'])
  await page.mouse.move(0, 0)
  if (process.env.DIARY_TOGGLE_SHOT)
    await page
      .locator('.personal-diary-home')
      .first()
      .screenshot({ path: process.env.DIARY_TOGGLE_SHOT, scale: 'css' })
  await panel().evaluate((el) => {
    el.style.width = '275px'
  })
  assert(
    await panel()
      .locator('.diary-task-item')
      .evaluateAll((rows) =>
        rows.every(
          (row) =>
            row.scrollWidth <= row.clientWidth &&
            row.querySelector('.diary-task-toggle').getBoundingClientRect().right <=
              row.getBoundingClientRect().right,
        ),
      ),
  )
  await panel().evaluate((el) => {
    el.style.removeProperty('width')
  })
  console.log(
    'PASS shared cancellation, keyboard enable, next run, other tasks unchanged, narrow layout',
  )
  await panel().locator('.diary-task-row').filter({ hasText: '周度计划' }).click()
  await button(page.locator('.scheduled-task-tab-actions'), '暂停').click()
  await button(page.locator('.scheduled-task-tab-actions'), '在此设备启用').waitFor()
  await visit('定时整理')
  await toggle('开启周度计划').waitFor()
  await visit('计划')
  await page.locator('.diary-plan-layout .plan-options summary').click()
  await button(page.locator('.diary-plan-info'), '启用').click()
  await button(page.locator('.diary-plan-info'), '停用').waitFor()
  assert.equal(dialogs.length, 3)
  await visit('定时整理')
  await toggle('关闭周度计划').waitFor()
  console.log('PASS details and plan controls update the same task')
  await s.close()
  await launch()
  if (!(await button(s.page.locator('.workspace-sidebar-shell'), '定时整理').first().isVisible()))
    await button(s.page, '我的空间').first().click()
  await visit('定时整理')
  await toggle('关闭周度计划').press('Space')
  await toggle('开启周度计划').waitFor()
  assert.deepEqual(await list(), [])
  console.log('PASS restart, keyboard disable')

  const local = await s.page.evaluate(
    (workspacePath) =>
      window.cclinkStudio.scheduledTasks.save({
        workspacePath,
        title: '本机测试',
        instruction: '记录测试结果',
        definitionSource: 'local',
        enable: false,
        schedule: { kind: 'weekly', weekdays: [3], time: '12:00', timezone: 'Asia/Shanghai' },
        resources: [{ kind: 'workspace' }],
        outputPolicy: {
          directory: '测试',
          fileNameTemplate: '{date}-测试-{runId}.md',
          mode: 'create-only',
        },
      }),
    workspace,
  )
  assert(local.success, local.error?.message)
  await toggle('开启本机测试').click()
  await toggle('关闭本机测试').waitFor()
  assert.deepEqual(await list(), ['本机测试'])
  await toggle('关闭本机测试').click()
  await toggle('开启本机测试').waitFor()
  assert.deepEqual(await list(), [])
  console.log('PASS direct local enable and disable without a prompt')
  // A synced schedule can change while the user is looking at the old confirmation.
  const task = (
    await s.page.evaluate((path) => window.cclinkStudio.scheduledTasks.list(path), workspace)
  ).tasks.find((t) => t.definition.title === '周度计划')
  const file = join(
    workspace,
    '.cclink-studio/shared/scheduled-tasks',
    task.definition.id + '.json',
  )
  const data = JSON.parse(await readFile(file, 'utf8'))
  s.page.once('dialog', async (d) => {
    data.schedule.time = '20:30'
    data.revision++
    await writeFile(file, JSON.stringify(data))
    await d.accept()
  })
  await toggle('开启周度计划').click()
  await panel().getByRole('alert').filter({ hasText: '任务已更新，未开启' }).waitFor()
  await panel().locator('.diary-task-row').filter({ hasText: '20:30' }).waitFor()
  assert.deepEqual(await list(), [])
  console.log('PASS changed schedule is rejected, row error and refresh')
} catch (error) {
  console.error(
    await s?.page
      ?.locator('body')
      .innerText({ timeout: 1500 })
      .then((t) => t.slice(0, 1400))
      .catch(() => ''),
  )
  throw error
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
