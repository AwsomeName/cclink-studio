// Real Electron + the real local Codex login, isolated home/profile and simulated data only.
// An older 每日起草 (text in JSON, separate template) is upgraded; the Agent is then asked in plain
// words to add a reminder to the diary template, and the next draft and blank day both carry it.
// Build first; run with DIARY_BUILD=out node scripts/scheduled-task-markdown-smoke.mjs
import { pinSidebarEntries } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { firstUse, makeHome, makeRoot, SPACE_DIARY } from './diary-acceptance-lib.mjs'

const REMINDER = '17:00 之前不找单，专心做自己的产品'
const FILE = '定时任务/每日起草.md'
const OLD_REQUEST =
  `读取 ${SPACE_DIARY} 中昨天的日记、本周计划和「模板/日记模板.md」（如有），为今天起草日记。` +
  '顶部一级标题为“YYYY-MM-DD 周X”，然后依次写四个二级章节：「昨日总结」「今日待做」「强调事项」「今日打卡」。' +
  '昨日总结只依据昨天日记；今日待做用 - [ ] 任务清单，结合本周计划和昨天未完成事项；' +
  '今日打卡用表格，列为 时间 | 事项 | 详细记录，暂无内容时只保留表头。未知事实写“待核实”，不要编造。'
const OLD_TEMPLATE =
  '# YYYY-MM-DD 周X\n\n今日体重：\n\n## 昨日总结\n\n## 今日待做\n\n## 强调事项\n\n- 喝水\n\n## 今日打卡\n'

const root = await makeRoot('.cclink-task-md-')
const s = await makeHome(root, 'task-md')
const api = (name, ...args) =>
  s.page.evaluate(([n, a]) => window.cclinkStudio.scheduledTasks[n](...a), [name, args])
const until = async (what, check, timeout = 240_000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await s.page.waitForTimeout(1000)
  }
  throw Error('timed out: ' + what)
}
const idle = (p, id) =>
  until('runs to finish', async () =>
    (await api('listRuns', p, id)).runs.every((r) => !['queued', 'running'].includes(r.status)),
  )
let ok = false
try {
  await s.launch()
  s.page.on('dialog', (d) => void d.accept())
  const space = await firstUse(s)
  await pinSidebarEntries(s.page, '定时整理')
  const find = async () =>
    (await api('list', space)).tasks.find((t) => t.definition.title === '每日起草')
  const created = await until('daily task', find)
  const id = created.definition.id
  assert.equal(created.definition.instructionFile, FILE)
  for (const run of (await api('listRuns', space, id)).runs)
    if (['queued', 'running'].includes(run.status))
      await api('cancelRun', { workspacePath: space, runId: run.id })
  await idle(space, id)
  await s.close()

  // Put the space back to what an earlier Studio left behind, enabled on this device.
  const json = join(space, '.cclink-studio/shared/scheduled-tasks', id + '.json')
  const old = { ...JSON.parse(await readFile(json, 'utf8')), instruction: OLD_REQUEST }
  await writeFile(json, JSON.stringify(old, null, 2) + '\n')
  await rm(join(space, FILE))
  await mkdir(join(space, SPACE_DIARY, '模板'), { recursive: true })
  await writeFile(join(space, SPACE_DIARY, '模板/日记模板.md'), OLD_TEMPLATE)
  const store = join(s.profile, 'scheduled-tasks/activations.json')
  const activations = JSON.parse(await readFile(store, 'utf8'))
  const { instruction, schedule, resources, outputPolicy } = old
  Object.values(activations.activations).find((a) => a.taskId === id).confirmedExecutionDigest =
    createHash('sha256')
      .update(
        JSON.stringify({
          id,
          instruction,
          schedule: { kind: schedule.kind, time: schedule.time, timezone: schedule.timezone },
          resources,
          outputPolicy: {
            directory: outputPolicy.directory,
            fileNameTemplate: outputPolicy.fileNameTemplate,
            mode: outputPolicy.mode,
          },
        }),
      )
      .digest('hex')
  await writeFile(store, JSON.stringify(activations, null, 2))

  await s.launch()
  s.page.on('dialog', (d) => void d.accept())
  const moved = await until('upgrade', async () => {
    const task = await find()
    return task?.definition.instructionFile && task
  })
  assert.equal(moved.activation.enabled, true, JSON.stringify(moved.activation))
  assert((await readFile(join(space, FILE), 'utf8')).includes('- 喝水'))
  assert.deepEqual(await readdir(join(space, SPACE_DIARY, '模板')), [
    '旧日记模板（已并入 定时任务-每日起草）.md',
  ])
  console.log('PASS upgrade keeps the task enabled and merges the old template')
  await idle(space, id)

  // The task page shows the file, then follows what the Agent writes while it stays open.
  await s.page
    .locator('.workspace-sidebar-shell')
    .getByRole('button', { name: '定时整理', exact: true })
    .first()
    .click()
  await s.page.locator('.diary-task-row').filter({ hasText: '每日起草' }).click()
  const box = s.page.getByLabel('任务内容')
  await box.waitFor()
  await s.page.getByText(`保存在 ${FILE}`).waitFor()
  await s.page.screenshot({ path: join(root, 'task-page.png') })

  const composer = s.page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  if (!(await composer.isVisible().catch(() => false)))
    await s.page.keyboard.press(process.platform === 'darwin' ? 'Meta+L' : 'Control+L')
  await composer.fill(`把「${REMINDER}」作为每天的固定提醒，记到我的日记模板里`)
  await composer.press('Enter')
  const text = await until('Agent edit', async () => {
    const value = await readFile(join(space, FILE), 'utf8')
    return value.includes(REMINDER) && value
  })
  assert(text.split(/\n---\n/)[1]?.includes(REMINDER), 'the reminder belongs in the template part')
  await until(
    'open task page follows',
    async () => (await box.inputValue()).includes(REMINDER),
    15_000,
  )
  await s.page.screenshot({ path: join(root, 'after-agent.png') })
  assert.equal((await find()).activation.enabled, true)
  console.log('PASS Agent edited the template from a plain request; the task stays enabled')

  const clearToday = async () => {
    for (const name of await readdir(join(space, SPACE_DIARY), { recursive: true }))
      if (/\/\d{4}_周.\.md$/.test('/' + name)) await rm(join(space, SPACE_DIARY, name))
  }
  await idle(space, id)
  await clearToday()
  const started = await api('runNow', { workspacePath: space, taskId: id })
  assert(started.success, JSON.stringify(started.error))
  const run = await until('draft', async () =>
    (await api('listRuns', space, id)).runs.find(
      (r) => r.id === started.run.id && !['queued', 'running'].includes(r.status),
    ),
  )
  assert.equal(run.status, 'completed', JSON.stringify(run))
  const draft = await readFile(join(space, run.artifact.relativePath), 'utf8')
  await writeFile(join(root, 'draft.md'), draft)
  assert(draft.includes(REMINDER) && draft.includes('喝水'), draft)
  assert(!draft.includes('分隔线以下') && !draft.includes('YYYY-MM-DD'), draft)
  console.log('PASS the next AI draft carries the reminder')

  await clearToday()
  const blank = await s.page.evaluate(
    (workspacePath) =>
      window.cclinkStudio.workspaceState.diaryDocument({ action: 'prepare', workspacePath }),
    space,
  )
  assert(blank.content.includes(REMINDER), blank.content)
  console.log('PASS the blank diary carries the reminder')
  ok = true
} catch (error) {
  await s.fail(error)
} finally {
  await s.close()
  if (ok && !process.env.KEEP_ARTIFACTS) await rm(root, { recursive: true, force: true })
}
