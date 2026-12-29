import { selectCapability } from './sidebar-entry-lib.mjs'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, rm, realpath, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
const root = await realpath(await mkdtemp(join(tmpdir(), 'bot-project-')))
console.log('隔离项目 Bot', root)
let s, page
try {
  s = await makeHome(root, 'desktop', {
    background: true,
    browserAutomationMode: 'legacy-cdp',
    launchTimeout: 60000,
  })
  const bin = join(root, 'bin'),
    config = join(root, 'codex'),
    project = join(s.home, '测试项目')
  for (const d of [bin, config, project]) await mkdir(d)
  const fixture = new URL('./fixtures/project-affair-codex.cjs', import.meta.url)
  await writeFile(
    join(bin, 'codex'),
    '#!' + process.execPath + '\n' + (await readFile(fixture, 'utf8')),
    { mode: 0o700 },
  )
  await copyFile(
    new URL('./fixtures/bot-supervisor.cjs', import.meta.url),
    join(bin, 'bot-supervisor.cjs'),
  )
  await writeFile(join(config, 'scenario.json'), JSON.stringify({ botSupervisor: true }))
  await writeFile(join(config, 'trace'), '')
  const env = { CODEX_HOME: config, PATH: bin + ':' + process.env.PATH }
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: project,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    })
  git('init', '-q')
  const file = join(project, 'sum.js')
  await writeFile(file, 'initial\n')
  git('add', '--', 'sum.js')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const field = (name) => page.getByLabel(name, { exact: true })
  const text = (name) =>
    page.locator('.bot-center').getByText(name, { exact: true }).first().waitFor({ timeout: 60000 })
  const decisions = async () =>
    ((await readFile(join(config, 'trace'), 'utf8')).match(/decide /g) ?? []).length
  const enter = async () => {
    await page
      .locator('.project-strip-item[data-project-path="' + project + '"][aria-current="page"]')
      .first()
      .waitFor()
    if (!(await page.locator('.bot-workspace').isVisible()))
      await selectCapability(page, '项目 Bot')
  }
  page = await s.launch(env)
  await s.pickDirectory(project)
  await click('新建或打开项目')
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await enter()
  await button('开启项目 Bot').waitFor()
  await click('项目 Bot')
  await page.locator('.bot-workspace').waitFor({ state: 'detached' })
  await enter()
  await button('开启项目 Bot').waitFor()
  await assert.rejects(realpath(join(project, 'Bot')), { code: 'ENOENT' })
  await click('开启项目 Bot')
  const slot = page.getByRole('combobox', { name: '工作算力位' })
  await slot.selectOption('agy')
  await text('算力位已保存，新会话生效，已有会话保持原算力位')
  await slot.selectOption('codex')
  await page.waitForFunction(() => document.querySelector('.bot-list select')?.value === 'codex')
  await click('排除出 Git 提交')
  await text('已在 .git/info/exclude 排除 Bot/')
  assert.match(await readFile(join(project, '.git/info/exclude'), 'utf8'), /Bot\//)
  const create = async (goal, gate) => {
    await click('＋ 新建事务')
    await field('督导目标').fill(goal)
    if (gate) {
      const summary = page.locator('.bot-bar summary')
      if (!(await field('验收命令').isVisible())) await summary.click()
      await field('验收命令').fill(gate)
    }
    await click('创建事务')
    if (gate) await click('确认范围与命令')
  }
  await create(
    '复合修复',
    'grep -qx fixed sum.js && { test ! -f sum.test.js || node sum.test.js; }',
  )
  await click('账本 Markdown')
  const raw = field('账本原文')
  await raw.fill((await raw.inputValue()).replace('复合修复', '复合修复与核验'))
  const draft = await raw.inputValue()
  await click('Studio 设置')
  await page.locator('.settings-nav-item').first().waitFor()
  await click('Studio 设置')
  await raw.waitFor()
  assert.equal(await raw.inputValue(), draft)
  await click('保存账本')
  await text('账本已保存')
  await click('督导步骤')
  await click('开始督导')
  await click('确认范围与命令')
  await click('恢复督导')
  await text('待审阅')
  await page.getByRole('status', { name: '1 件督导事务待处理' }).waitFor()
  await click('审阅 Diff')
  const diff = await field('完整 Diff').innerText()
  assert.match(diff, /\+fixed/)
  await text('门禁退出码 · 0')
  const log = await page.locator('.bot-audit').innerText()
  assert.match(log, /exit=1/)
  assert.match(log, /steer_retry/)
  const replies = page.locator('.bot-stream article').filter({ hasText: '工作已返回' })
  assert.equal(await replies.count(), 2)
  assert.doesNotMatch(
    await page.locator('.bot-stream').innerText(),
    /工作已返回工作已返回|你好！我是 CCLink Studio/,
  )
  assert.equal(await readFile(file, 'utf8'), 'initial\n')
  await click('确认合入主工作区')
  await page
    .locator('.bot-step[aria-pressed="true"]')
    .filter({ hasText: 'S3' })
    .waitFor({ timeout: 60000 })
  await text('待审阅')
  await click('审阅 Diff')
  const second = await field('完整 Diff').innerText()
  assert.match(second, /sum\.test\.js/)
  assert.doesNotMatch(second, /diff --git a\/sum\.js /)
  await assert.rejects(realpath(join(project, 'sum.test.js')), { code: 'ENOENT' })
  await click('确认合入主工作区')
  await text('已完成')
  assert.equal(git('diff', '--cached'), '')
  execFileSync(process.execPath, ['sum.test.js'], { cwd: project })
  assert.equal(await readFile(file, 'utf8'), 'fixed\n')
  console.log('✓ 启用、账本直编、复合拆步、纠偏、门禁和 Diff 合入')
  await create('熔断测试', 'exit 7')
  const before = await decisions()
  await click('开始督导')
  await click('确认范围与命令')
  await click('恢复督导')
  await text('已熔断')
  await button('跳入接管').waitFor()
  await page.getByRole('status', { name: '1 件督导事务待处理' }).waitFor()
  assert.equal((await decisions()) - before, 3)
  console.log('✓ 两次失败后不再唤醒')
  await field('单次督导指令').fill('暂停等待核对')
  await click('发送指令')
  await page.locator('.bot-center .bot-warning').filter({ hasText: '请核对现场' }).waitFor()
  assert.equal((await decisions()) - before, 4)
  assert.equal(await field('单次督导指令').inputValue(), '')
  console.log('✓ 单次指令只唤醒一次并清空输入')
  const hold = async (goal) => {
    await create(goal)
    await click('开始督导')
    await text('0 Token · 监听子任务事件')
    await button('跳入接管').waitFor()
    const panels = await page
      .locator('.bot-list,.bot-center,.bot-inspector')
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().toJSON()))
    assert.equal(panels.length, 3)
    assert.ok(panels.every((p) => p.height > 100 && p.width > 150))
    assert.ok(panels[0].right <= panels[1].left + 1 && panels[1].right <= panels[2].left + 1)
    const n = await decisions()
    const deadline = Date.now() + 15000
    while (!(await readFile(join(config, 'trace'), 'utf8')).endsWith('hold\n')) {
      assert.ok(Date.now() < deadline, '未收到托管会话派发')
      await new Promise((r) => setTimeout(r, 100))
    }
    await new Promise((r) => setTimeout(r, 1200))
    assert.equal(await decisions(), n)
    assert.match(await readFile(join(config, 'trace'), 'utf8'), /hold\n$/)
  }
  await hold('人工接管')
  await click('跳入接管')
  await field('本人消息').fill('本人完成核查')
  await click('发送本人消息')
  await page.locator('.bot-stream').getByText('工作已返回').first().waitFor()
  await click('交回 Bot 督导')
  await text('已完成')
  console.log('✓ 子会话 0 Token 监听、本人接管和交回')
  await hold('重启对账')
  const count = await decisions()
  await s.close()
  page = await s.launch(env)
  await enter()
  await page.locator('.bot-list .bot-row').filter({ hasText: '重启对账' }).first().click()
  await button('确认中断并恢复').waitFor()
  assert.equal(await decisions(), count)
  console.log('✓ 重启中断待确认，无自动重派')
} catch (e) {
  console.error(
    await page
      ?.locator('body')
      .innerText({ timeout: 2000 })
      .catch(() => ''),
    await readFile(join(root, 'codex', 'fixture-errors'), 'utf8').catch(() => ''),
  )
  throw e
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
