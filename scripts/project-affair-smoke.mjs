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
    new URL('./fixtures/owner-identity-codex.cjs', import.meta.url),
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
  await button('交办').click()
  const create = async (title) => {
    await button('交办一件新事').click()
    await page.getByLabel('标题', { exact: true }).fill(title)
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
  const reopened = await s.launch(env)
  await reopened
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  if (!(await reopened.locator('.own-exec-tree').isVisible()))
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
  await click('交办一件新事')
  await reopened.getByLabel('标题', { exact: true }).fill('周期巡检')
  await reopened.getByLabel('要做什么', { exact: true }).fill('周期异常样本，透过率低于95%请预警')
  await reopened.getByLabel('周期交办', { exact: true }).check()
  await click('创建交办')
  await reopened.locator('.project-affair header strong').filter({ hasText: '周期巡检' }).waitFor()
  const periodic = join(project, '交办', '周期巡检')
  await writeFile(join(periodic, '证据', '报告.md'), '实测可见光透过率为百分之九十')
  await reopened.locator('.project-affair header button').filter({ hasText: '刷新' }).click()
  await click('立即试跑一轮')
  const decision = reopened.locator('.affair-decision')
  await decision.filter({ hasText: '透过率低于预警线' }).waitFor({ timeout: 35000 })
  await reopened
    .locator('[data-project-affair]')
    .filter({ hasText: '周期巡检' })
    .filter({ hasText: '待你决定' })
    .waitFor()
  assert.match(await decision.innerText(), /本机未启用/)
  assert.match(await readFile(join(periodic, '轮次', 'R1', '报告.md'), 'utf8'), /透过率/)
  await click('进度与轮次')
  await reopened.locator('.project-affair pre').filter({ hasText: '手动试跑' }).waitFor()
  await click('已处理异常')
  await decision.getByRole('button', { name: '在本机启用' }).waitFor()
  console.log('✓ 周期交办试跑、异常待决、核对轮次和本人处理')
  await click('方案')
  const editor = reopened.getByLabel('方案.md', { exact: true })
  const due = new Date(Math.ceil((Date.now() + 20000) / 60000) * 60000)
  const next = '每天 ' + due.toISOString().slice(11, 16) + ' · UTC'
  await editor.fill((await editor.inputValue()).replace(/每周一 09:00 · \S+/, next))
  await click('保存方案')
  await click('确认更新并启用')
  await decision.filter({ hasText: '下次触发' }).waitFor()
  console.log('等待实际定时触发', due.toISOString())
  await click('进度与轮次')
  await reopened
    .locator('.project-affair pre')
    .filter({ hasText: '轮次/R2/报告.md' })
    .waitFor({ timeout: 125000 })
  assert.match(
    await reopened
      .locator('.project-affair pre')
      .filter({ hasText: '轮次/R2/报告.md' })
      .innerText(),
    /第 2 轮 · 定时触发/,
  )
  assert.match(await decision.innerText(), /周期值守中/)
  await decision.getByRole('button', { name: '立即试跑一轮' }).waitFor()
  const beforeRestart = await calls()
  await s.close()
  const again = await s.launch(env)
  await again
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  if (!(await again.locator('.own-exec-tree').isVisible()))
    await again.getByRole('button', { name: '交办', exact: true }).first().click()
  await again.locator('[data-project-affair] button').filter({ hasText: '周期巡检' }).click()
  await again.locator('.affair-decision').filter({ hasText: '下次触发' }).waitFor()
  await again.getByRole('button', { name: '进度与轮次', exact: true }).click()
  const rounds = again.locator('.project-affair pre').filter({ hasText: '轮次/R2/报告.md' })
  await rounds.waitFor()
  assert.doesNotMatch(await rounds.innerText(), /第 3 轮/)
  assert.deepEqual(await calls(), beforeRestart)
  await again.getByRole('button', { name: '暂停定时', exact: true }).click()
  await again.locator('.affair-decision').filter({ hasText: '本机未启用' }).waitFor()
  console.log('✓ 真实定时触发、正常报告、重启不重跑和本机暂停')
} catch (e) {
  if (s?.page && !s.page.isClosed())
    console.error((await s.page.locator('body').innerText()).slice(-1400))
  throw e
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true })
}
