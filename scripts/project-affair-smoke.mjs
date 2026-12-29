import { selectCapability } from './sidebar-entry-lib.mjs'
import { execFileSync } from 'node:child_process'
// Run against an isolated electron-vite build via DIARY_BUILD. No live account or model.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
const root = await mkdtemp(join(tmpdir(), 'project-affair-'))
console.log('交办测试目录', root)
let s
try {
  s = await makeHome(root, 'desktop', { browserAutomationMode: 'legacy-cdp', background: true })
  const bin = join(root, 'bin'),
    config = join(root, 'codex')
  await mkdir(bin)
  await mkdir(config)
  const fixture = await readFile(
    new URL('./fixtures/project-affair-codex.cjs', import.meta.url),
    'utf8',
  )
  await writeFile(join(bin, 'codex'), '#!' + process.execPath + '\n' + fixture, { mode: 0o700 })
  await writeFile(join(config, 'scenario.json'), JSON.stringify({ projectAffair: true }))
  const env = { CODEX_HOME: config, PATH: bin + ':' + process.env.PATH }
  const page = await s.launch(env)
  const project = join(s.home, '眼镜')
  await mkdir(project)
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: project,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    })
  const sum = join(project, 'sum.js')
  const other = join(project, 'notes.txt')
  git('init', '-q')
  await writeFile(sum, 'module.exports = 1\n')
  await writeFile(other, 'baseline')
  await writeFile(
    join(project, 'package.json'),
    JSON.stringify({ scripts: { typecheck: 'node --check sum.js', test: 'node verify.cjs' } }),
  )
  await writeFile(join(project, 'verify.cjs'), "if(require('./sum.js')!==3)process.exit(9)")
  git('add', '--', 'package.json', 'sum.js', 'notes.txt', 'verify.cjs')
  git(
    '-c',
    'user.email=example@example.invalid',
    '-c',
    'user.name=example',
    'commit',
    '-qm',
    'fixture',
  )
  await writeFile(other, 'staged')
  git('add', '--', 'notes.txt')
  await writeFile(other, 'untouched')
  await s.pickDirectory(project)
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  await selectCapability(page, '交办')
  const create = async (title) => {
    await button('交办一件新事').click()
    await page.getByLabel('标题', { exact: true }).fill(title)
    assert.equal(await page.getByLabel('周期交办', { exact: true }).count(), 0)
    await page.getByLabel('要做什么', { exact: true }).fill('比较实测值')
    await button('创建交办').click()
    await page.locator('.project-affair strong').filter({ hasText: title }).waitFor()
    await page.getByLabel('方案.md', { exact: true }).waitFor()
    await page.waitForFunction(async (title) => {
      const api = window.cclinkStudio.workTask
      const r = await api.listProjectAffairs()
      const item = r.data?.find((x) => x.title === title)
      return item && (await api.getSession({ path: item.path })).data
    }, title)
  }
  await create('镜片透过率')
  const plan = page.getByLabel('方案.md', { exact: true })
  const file = join(project, '交办', '镜片透过率', '方案.md')
  await plan.fill('# 只核对可见光波段 400–700nm')
  await button('保存方案').click()
  await page.getByText('方案已保存', { exact: true }).waitFor()
  assert.equal(await readFile(file, 'utf8'), '# 只核对可见光波段 400–700nm')
  console.log('✓ 无 Bot 新建、落盘')
  const input = page
    .locator('[data-agent-panel-runtime="local"] textarea.agent-input:visible')
    .last()
  await input.fill('请复述波段')
  await input.press('Enter')
  await page
    .getByText('已读到交办方案中的可见光波段', { exact: true })
    .first()
    .waitFor({ timeout: 25000 })
  console.log('✓ 离线 Codex 替身收到当前方案')
  await input.fill('追问草稿')
  await plan.fill('未保存的方案')
  await create('镜腿温升')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('textarea.agent-input')].some(
      (x) => x.offsetWidth && x.value === '',
    ),
  )
  await page.locator('[data-project-affair] button').filter({ hasText: '镜片透过率' }).click()
  await page.waitForFunction(() =>
    [...document.querySelectorAll('textarea.agent-input')].some(
      (x) => x.offsetWidth && x.value === '追问草稿',
    ),
  )
  assert.equal(await plan.inputValue(), '未保存的方案')
  await writeFile(file, '外部保存的方案')
  await page.locator('.project-affair header button').filter({ hasText: '刷新' }).click()
  await page.getByText('磁盘版本', { exact: true }).waitFor()
  assert(await button('保存方案').isDisabled())
  assert.equal(await plan.inputValue(), '未保存的方案')
  await button('采用磁盘版本').click()
  assert.equal(await plan.inputValue(), '外部保存的方案')
  console.log('✓ 对话与方案草稿隔离、冲突保留')
  const approved =
    '# 原始数据核对\n\n## 执行计划\n1. 提取测量值\n2. 交付实测简报\n\n## 验收清单\n- [ ] 逐字引用'
  await writeFile(
    join(project, '交办', '镜片透过率', '证据', '报告.md'),
    '测试一\n实测可见光透过率为百分之九十',
  )
  await plan.fill(approved)
  await button('保存方案').click()
  await button('确认方案并开始').click()
  const card = page.locator('.agent-workspace .affair-decision')
  await card.filter({ hasText: '连续两次无新增核验成果' }).waitFor({ timeout: 35000 })
  const calls = async () =>
    (await readFile(join(config, 'affair-trace'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  const attempts = await calls()
  assert.deepEqual(
    attempts.map((c) => [c.step, c.exec]),
    [
      [1, true],
      [1, false],
      [2, true],
      [2, true],
    ],
  )
  assert.equal(new Set(attempts.map((c) => c.thread)).size, 4)
  assert.match(await card.innerText(), /待你决定/)
  console.log('✓ 自动推进、独立上下文、引文硬门禁及第二步两次无进展停止')
  const taskPath = join(project, '交办', '镜片透过率', '事务.md')
  const sessionId = async (p) =>
    p.evaluate(
      async (path) => (await window.cclinkStudio.workTask.getSession({ path })).data,
      taskPath,
    )
  const original = await sessionId(page)
  assert.ok(original)
  await s.close()
  const historical = join(project, '交办', '镜腿温升', '方案.md')
  const oldPlan = '# 历史巡检\n\n## 周期\n\n每天 09:00 · UTC\n'
  await writeFile(historical, oldPlan)
  const reopened = await s.launch(env)
  await reopened
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  if (!(await reopened.locator('.project-affair-sidebar').isVisible()))
    await reopened.getByRole('button', { name: '交办', exact: true }).first().click()
  await reopened.locator('[data-project-affair] button').filter({ hasText: '镜片透过率' }).click()
  await reopened.getByLabel('方案.md', { exact: true }).waitFor()
  assert.equal(await reopened.getByLabel('方案.md', { exact: true }).inputValue(), approved)
  assert.equal(await sessionId(reopened), original)
  console.log('✓ 重启后仍能打开原方案并找回原会话')
  await reopened
    .locator('.affair-decision[data-status="decision"]')
    .filter({ hasText: '无进展 2/2' })
    .waitFor()
  assert.equal((await calls()).length, 4)
  await writeFile(join(project, '交办', '镜片透过率', '证据', '校准.txt'), '校准日期为十二月三日')
  await reopened.locator('.project-affair header button').filter({ hasText: '刷新' }).click()
  await reopened.locator('.affair-decision').filter({ hasText: '新增只读资料' }).waitFor()
  assert.equal((await calls()).length, 4)
  await reopened.getByRole('button', { name: '确认并继续自动推进' }).click()
  await reopened.getByRole('button', { name: '查看报告' }).click({ timeout: 35000 })
  await reopened.locator('.project-affair pre').filter({ hasText: '报告.md · 第 2 行' }).waitFor()
  await reopened.locator('.project-affair pre').filter({ hasText: '校准.txt · 第 1 行' }).waitFor()
  assert.deepEqual(
    (await calls()).slice(4).map((c) => [c.step, c.exec]),
    [
      [2, true],
      [2, false],
    ],
  )
  console.log('✓ 重启保留两次失败，仅重试未完成步骤，验收通过后可查原文和行号')
  const click = async (name) =>
    reopened.getByRole('button', { name, exact: true }).first().click({ timeout: 55000 })
  await click('交办一件新事')
  await reopened.getByLabel('标题', { exact: true }).fill('修复求和')
  await reopened.getByLabel('要做什么', { exact: true }).fill('将返回值改为 3')
  await reopened.getByLabel(/隔离改代码/).fill('sum.js')
  await click('创建交办')
  await click('确认方案并开始')
  await click('审阅变更 Diff')
  assert.equal(await readFile(sum, 'utf8'), 'module.exports = 1\n')
  const merge = reopened.getByRole('button', { name: '确认合入主目录', exact: true })
  assert.ok(await merge.isDisabled())
  assert.match(await reopened.locator('.affair-patch').innerText(), /\+module.exports = 3/)
  await click('我已审阅全部差异')
  await click('确认合入主目录')
  await reopened
    .locator('.affair-decision[data-status="done"]')
    .filter({ hasText: '已核对合入结果' })
    .waitFor({ timeout: 35000 })
  assert.equal(await readFile(sum, 'utf8'), 'module.exports = 3\n')
  assert.equal(await readFile(other, 'utf8'), 'untouched')
  assert.equal(git('show', ':notes.txt'), 'staged')
  assert.equal(git('show', ':sum.js'), 'module.exports = 1\n')
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1)
  const trace = (await readFile(join(config, 'code-trace'), 'utf8'))
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x))
  assert.deepEqual(
    trace.map((r) => r.evaluate),
    [false, false, true],
  )
  assert.equal(new Set(trace.map((r) => r.thread)).size, 3)
  console.log('✓ 隔离改代码、真实命令失败与重试、独立验收、审阅后确认合入，原修改及暂存区完整')
  const before = await calls()
  await reopened.locator('[data-project-affair] button').filter({ hasText: '镜腿温升' }).click()
  await reopened
    .locator('.project-affair [role="status"]')
    .filter({ hasText: '历史周期交办只读' })
    .waitFor()
  await reopened.locator('.project-affair pre').filter({ hasText: '每天 09:00 · UTC' }).waitFor()
  assert.equal(await reopened.getByRole('button', { name: '保存方案' }).count(), 0)
  assert.equal(await reopened.locator('.affair-decision:visible').count(), 0)
  assert.equal(await readFile(historical, 'utf8'), oldPlan)
  assert.deepEqual(await calls(), before)
  console.log('✓ 历史周期方案重启后只读，无保存和执行入口，原件保留')
} catch (e) {
  if (s?.page && !s.page.isClosed())
    console.error((await s.page.locator('body').innerText()).slice(-1400))
  throw e
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true })
}
