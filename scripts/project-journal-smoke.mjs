// Real Electron + real Git: 进度 board of an ordinary project (docs/features/project-journal.md,
// J1–J4). Isolated home/profile and a simulated project; nothing touches real projects.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/project-journal-smoke.mjs
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const exec = promisify(execFile)
const shots = resolve('docs/design/project-journal-2026-12-02/acceptance')
await mkdir(shots, { recursive: true })
const pad = (n) => String(n).padStart(2, '0')
const localDay = (back = 0) => {
  const d = new Date(Date.now() - back * 86400000)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const today = localDay()
const yesterday = localDay(1)
const JOURNAL = '.cclink-studio/shared/journal'

const root = await makeRoot('.cclink-journal-')
const s = await makeHome(root, 'journal')
const project = join(s.home, 'air-app')
await mkdir(join(project, 'hardware'), { recursive: true })
await mkdir(join(project, '.cclink-studio'), { recursive: true })
await writeFile(
  join(project, '.cclink-studio', 'workspace-settings.json'),
  JSON.stringify({ version: 1, name: 'air-app', type: 'general' }),
)
await writeFile(join(project, 'AGENTS.md'), '# air-app\n\n项目规则：保持简单。\n')
await writeFile(join(project, 'hardware', 'bom.md'), '| 位号 | 值 |\n| --- | --- |\n')
const git = async (...args) =>
  (await exec('git', ['-c', 'core.quotepath=false', ...args], { cwd: project })).stdout.trim()
await git('init', '-q', '-b', 'main')
await git('config', 'user.name', 'Smoke')
await git('config', 'user.email', 'smoke@example.invalid')
await git('add', 'AGENTS.md', 'hardware')
await git('commit', '-q', '-m', '初始化')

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

const todayFile = join(project, JOURNAL, `${today}.md`)
try {
  const page = await s.launch()
  const bar = page.getByRole('group', { name: '项目功能' })

  // J1: first visit offers to turn the journal on; AGENTS.md gets the block only once chosen.
  await bar.getByRole('button', { name: '进度', exact: true }).click()
  await page.getByRole('tab', { name: '进度', exact: true }).waitFor()
  await page.locator('[data-home-tab]').click()
  await page
    .getByRole('navigation', { name: '快速开工' })
    .getByRole('button', { name: '进度' })
    .click()
  assert.equal(await page.getByRole('tab', { name: '进度', exact: true }).count(), 1)
  const enable = page.locator('.project-journal-enable')
  await enable.getByRole('heading', { name: '开启项目日志' }).waitFor()
  const agents = enable.getByRole('checkbox', { name: '在 AGENTS.md 里写入日志约定' })
  assert.equal(await agents.isChecked(), true)
  assert.equal(await enable.getByRole('checkbox', { name: /CLAUDE\.md/ }).count(), 0)
  await page.screenshot({ path: join(shots, '1-enable.png') })
  await enable.getByRole('button', { name: '开启项目日志' }).click()
  const view = page.locator('.diary-affairs.journal')
  await view.getByRole('form', { name: '新增事项' }).waitFor()
  assert.match(await readFile(todayFile, 'utf8'), /## 今天做了什么\n\n## 项目进度与计划/)
  const agentsText = await readFile(join(project, 'AGENTS.md'), 'utf8')
  assert.equal(agentsText.split('<!-- cclink:journal -->').length, 2)
  assert.match(agentsText, /^# air-app\n\n项目规则：保持简单。\n\n<!-- cclink:journal -->/)

  // J2: add an item from the empty board; it becomes a row of today's journal.
  const form = view.getByRole('form', { name: '新增事项' })
  await form.getByLabel('事项').fill('主板 v2 改版')
  await form.getByLabel('分组').fill('硬件')
  await form.getByLabel('目标').fill('12/10 前投板')
  await form.getByLabel('进展').fill('Layout 已完成')
  await form.getByLabel('计划').fill('出 Gerber')
  await form.getByRole('button', { name: '写入今天日志' }).click()
  const list = view.getByRole('region', { name: '硬件的事项' })
  const row = list.getByRole('button', { name: /主板 v2 改版/ })
  await row.waitFor()
  assert.match(await row.innerText(), /目标12\/10 前投板/)
  assert.match(
    await readFile(todayFile, 'utf8'),
    /### 硬件\n\n\| 事项 \| 目标 \| 进展 \| 计划 \|\n\| --- \| --- \| --- \| --- \|\n\| 主板 v2 改版 \| 12\/10 前投板 \| Layout 已完成 \| 出 Gerber \|/,
  )

  // A second item through the list's own form.
  await list.getByRole('button', { name: /新增事项/ }).click()
  const second = list.getByRole('form', { name: '新增事项' })
  await second.getByLabel('事项').fill('FPC 走线')
  await second.getByLabel('目标').fill('弯折 1 万次不断线')
  await second.getByLabel('进展').fill('等结构确认弯折半径')
  await second.getByRole('button', { name: '写入今天日志' }).click()
  await list.getByRole('button', { name: /FPC 走线/ }).waitFor()

  // Edit 目标 and 进展 in place; only that row changes.
  await list.getByRole('button', { name: /主板 v2 改版/ }).click()
  const detail = view.getByRole('region', { name: '进度：主板 v2 改版' })
  await detail.getByRole('button', { name: /^目标：/ }).click()
  await detail.getByRole('textbox', { name: '目标' }).fill('12/12 前投板')
  await detail.getByRole('button', { name: /^进展：/ }).click()
  await detail.getByRole('textbox', { name: '进展' }).fill('Layout 已完成，DRC 通过')
  await detail.getByLabel('将改动').waitFor()
  await detail.getByRole('button', { name: '写入今天日志' }).click()
  await detail.getByRole('status').filter({ hasText: '已写入' }).waitFor()
  const written = await readFile(todayFile, 'utf8')
  assert.match(
    written,
    /\| 主板 v2 改版 \| 12\/12 前投板 \| Layout 已完成，DRC 通过 \| 出 Gerber \|/,
  )
  assert.match(written, /\| FPC 走线 \| 弯折 1 万次不断线 \| 等结构确认弯折半径 \| {2}\|/)

  // J4 (simulated earlier day): yesterday's journal had an older 目标 and 进展; the board picks
  // the new file up live and the 经过 shows what changed, with that day's 今天做了什么.
  await writeFile(
    join(project, JOURNAL, `${yesterday}.md`),
    [
      `# ${yesterday}`,
      '',
      '## 今天做了什么',
      '',
      '- 新建主板 v2 工程',
      '',
      '## 项目进度与计划',
      '',
      '### 硬件',
      '',
      '| 事项 | 目标 | 进展 | 计划 |',
      '| --- | --- | --- | --- |',
      '| 主板 v2 改版 | 12/10 前投板 | 开始 Layout | 出 Gerber |',
      '',
    ].join('\n'),
  )
  await detail.getByText('新建主板 v2 工程').waitFor({ timeout: 20000 })
  const timeline = detail.getByRole('list', { name: '进展记录' })
  await timeline.locator('li.changed').first().waitFor()
  assert.match(await timeline.locator('li.changed').first().innerText(), /目标/)
  assert.match(await row.innerText(), /今天/)
  await page.screenshot({ path: join(shots, '2-board.png') })

  // J3: committing in Studio's Git window offers the journal line and commits it together.
  const trigger = page.locator('.git-status-trigger')
  await trigger.click()
  await page
    .locator('.git-status-popover')
    .getByRole('button', { name: '提交…', exact: true })
    .click()
  const dialog = page.locator('.git-operation-dialog')
  const commitView = dialog.locator('.git-commit-view')
  await commitView.waitFor()
  // Everything (code, journal days, AGENTS.md) included by default: no prompt.
  assert.equal(await commitView.locator('.git-journal-prompt').count(), 0)
  await commitView.getByPlaceholder('提交信息（留空将自动生成）').fill('开启项目日志')
  await commitView.getByRole('button', { name: '提交', exact: true }).click()
  await dialog.locator('.git-operation-notice.success', { hasText: '提交成功' }).waitFor()
  const first = await git('show', '--name-only', '--format=', 'HEAD')
  assert.match(first, new RegExp(`${JOURNAL}/${today}\\.md`))
  assert.match(first, /AGENTS\.md/)
  assert.doesNotMatch(first, /workspace-settings|state\//)
  await page.keyboard.press('Escape')

  await writeFile(
    join(project, 'hardware', 'bom.md'),
    '| 位号 | 值 |\n| --- | --- |\n| C12 | 10uF |\n',
  )
  await trigger.click()
  await page
    .locator('.git-status-popover')
    .getByRole('button', { name: '提交…', exact: true })
    .click()
  await commitView.waitFor()
  await commitView.getByPlaceholder('提交信息（留空将自动生成）').fill('更新 BOM：补 C12 位号')
  const prompt = commitView.getByRole('group', { name: '补日志' })
  await prompt.waitFor()
  assert.equal(await prompt.getByLabel('今天做了什么').inputValue(), '更新 BOM：补 C12 位号')
  await page.screenshot({ path: join(shots, '3-commit-prompt.png') })
  let draftedProgress = ''
  // Agent draft: with a usable local Agent the prompt shows its line and 进展 updates; without
  // one (as on a machine with neither Codex nor Claude Code) it says why and the line stays
  // editable by hand.
  await prompt.getByRole('button', { name: '让 Agent 起草' }).click()
  const drafted = prompt.locator('.chip', { hasText: 'Agent 起草' })
  const refused = prompt.getByRole('alert')
  await drafted.or(refused).first().waitFor({ timeout: 200000 })
  await page.screenshot({ path: join(shots, '4-agent-draft.png') })
  if (await refused.isVisible()) {
    console.log('Agent draft unavailable:', await refused.innerText())
    assert.equal(await prompt.getByRole('button', { name: '让 Agent 起草' }).isEnabled(), true)
    await prompt.getByLabel('今天做了什么').fill('更新 BOM：补 C12 位号')
  } else {
    console.log('Agent drafted:', await prompt.getByLabel('今天做了什么').inputValue())
    assert.ok((await prompt.getByLabel('今天做了什么').inputValue()).trim())
    const updates = prompt.getByRole('group', { name: '起草的进展更新' })
    if (await updates.isVisible()) {
      draftedProgress = (await updates.locator('ins').first().innerText()).trim()
      console.log('Agent proposed 进展:', draftedProgress)
    }
  }
  await prompt.getByRole('button', { name: '写入日志并一起提交' }).click()
  await prompt.waitFor({ state: 'detached' })
  await commitView.getByRole('button', { name: '提交', exact: true }).click()
  await dialog.locator('.git-operation-notice.success', { hasText: '提交成功' }).waitFor()
  const second2 = await git('show', '--name-only', '--format=%s', 'HEAD')
  assert.match(second2, /^更新 BOM：补 C12 位号/)
  assert.match(second2, /hardware\/bom\.md/)
  assert.match(second2, new RegExp(`${JOURNAL}/${today}\\.md`))
  assert.match(await readFile(todayFile, 'utf8'), /## 今天做了什么\n\n- \S.*\n\n## 项目进度与计划/)
  // A kept 进展 update lands in its row; 目标 and 计划 stay as they were.
  if (draftedProgress) {
    const row = (await readFile(todayFile, 'utf8'))
      .split('\n')
      .find((line) => line.startsWith('| 主板 v2 改版 |'))
    assert.equal(row, `| 主板 v2 改版 | 12/12 前投板 | ${draftedProgress} | 出 Gerber |`)
  }
  await page.keyboard.press('Escape')

  // Skipping is always possible and commits without touching the journal.
  await writeFile(
    join(project, 'hardware', 'bom.md'),
    '| 位号 | 值 |\n| --- | --- |\n| C13 | 1uF |\n',
  )
  await trigger.click()
  await page
    .locator('.git-status-popover')
    .getByRole('button', { name: '提交…', exact: true })
    .click()
  await commitView.getByRole('group', { name: '补日志' }).waitFor()
  await commitView.getByRole('button', { name: '本次跳过' }).click()
  await commitView.getByRole('button', { name: '提交', exact: true }).click()
  await dialog.locator('.git-operation-notice.success', { hasText: '提交成功' }).waitFor()
  assert.doesNotMatch(await git('show', '--name-only', '--format=', 'HEAD'), /journal/)
  await page.keyboard.press('Escape')
  await stat(todayFile)
  await s.close()
  console.log('project journal smoke passed')
} catch (e) {
  await s.fail(e)
}
