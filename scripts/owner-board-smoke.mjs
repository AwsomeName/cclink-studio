#!/usr/bin/env node
// Offline provider, real desktop, grant picker, journal, runtime and workspace switching.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { makeHome, makeRoot, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-board-')
const session = await makeHome(root, 'desktop', { browserAutomationMode: 'legacy-cdp' })
const shots = process.env.OWNER_BOARD_SCREENS
try {
  const bin = join(root, 'bin'),
    config = join(root, 'codex')
  await mkdir(bin)
  await mkdir(config)
  await writeFile(
    join(bin, 'codex'),
    '#!' +
      process.execPath +
      '\n' +
      (await readFile(new URL('./fixtures/owner-identity-codex.cjs', import.meta.url), 'utf8')),
    { mode: 0o700 },
  )
  const scenario = (kind) =>
    writeFile(join(config, 'scenario.json'), JSON.stringify({ boardSmoke: kind }))
  await scenario('hold')
  const page = await session.launch({ PATH: bin + ':' + process.env.PATH, CODEX_HOME: config })
  const snap = async (name) => {
    if (shots) await page.screenshot({ path: join(shots, name + '.png') })
  }
  const project = await firstUse(session)
  await session.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1420, 940),
  )
  const reference = join(project, '参考资料'),
    output = join(project, '简报')
  await mkdir(reference)
  await writeFile(join(reference, '安装说明.md'), '此版本支持离线安装。')
  await mkdir(output)
  const bot = await page.evaluate(() =>
    window.cclinkStudio.ownerProfiles.create({
      name: '资料核对',
      workspaceHome: { kind: 'personal' },
      roleRef: null,
      duty: '核对资料和出处',
      level: 'edits',
      avatar: { glyph: '研', color: 'blue' },
    }),
  )
  await page.getByRole('button', { name: '交办', exact: true }).click()
  const tree = page.locator('.own-exec-tree')
  await tree.getByRole('button', { name: '刷新交办' }).click()
  await tree.getByRole('button', { name: '交办一件新事' }).click()
  await page.getByLabel('交办一件新事务').fill('调研项目安装条件和版本来源，整理成有出处的简报。')
  await page.getByLabel('主负责 Bot').selectOption(bot.id)
  await page.getByRole('button', { name: /^交给/ }).click()
  await page.getByRole('link', { name: /右栏|切换/ }).click()
  const board = page.locator('.own-affair-page'),
    plan = board.locator('[data-owner-agreement]')
  const desk = page.locator('[data-owner-desk]'),
    pending = desk.getByRole('region', { name: '待决', exact: true })
  const confirm = pending.getByRole('button', { name: '确认方案并开始' })
  await confirm.waitFor({ timeout: 45000 })
  const id = await board.locator('[data-owner-id]').getAttribute('data-owner-id')
  const record = () => page.evaluate((id) => window.cclinkStudio.ownerDirectories.get(id), id)
  assert.equal(await board.getByRole('button', { name: '确认方案并开始' }).count(), 0)
  assert.equal(await page.locator('.own-affair-discussion').count(), 0)
  const previous = (await record()).directory.revision
  await pending.getByRole('button', { name: '让 Bot 重拟' }).click()
  await page.waitForFunction(
    async (id) =>
      (await window.cclinkStudio.ownerDirectories.get(id)).research.chat.some(
        (m) => m.text.includes('重新拟定方案') && m.answer,
      ),
    id,
  )
  await confirm.waitFor()
  await assert.rejects(
    page.evaluate(
      ({ id, previous }) => window.cclinkStudio.ownerRuntime.confirmResearch(id, previous),
      { id, previous },
    ),
    /方案已变化/,
  )
  assert.equal((await record()).confirmed, false)
  const field = plan.getByRole('textbox', { name: '验收项 1', exact: true })
  await field.fill('核对发布日期')
  await field.press('Enter')
  await pending.getByText('必需 · 核对发布日期', { exact: true }).waitFor()
  await plan.getByLabel('验收项 1 要求').selectOption('optional')
  await pending.getByText('可选 · 核对发布日期', { exact: true }).waitFor()
  await plan.getByLabel('验收项 1 要求').selectOption('required')
  await plan.getByLabel('新验收项').fill('补充文档地址')
  await plan.getByRole('button', { name: '添加验收项' }).click()
  await pending.getByText('必需 · 补充文档地址').waitFor()
  await plan.getByRole('button', { name: '删除验收项 3' }).click()
  await plan.getByLabel('联网上限').fill('8')
  await plan.getByLabel('联网上限').press('Enter')
  await pending.getByText(/最多 8 次/).waitFor()
  await session.pickDirectory(reference)
  await plan.getByRole('button', { name: '选择本地只读目录' }).click()
  await plan.getByRole('button', { name: '移除只读目录 参考资料' }).click()
  await plan.getByRole('button', { name: '选择本地只读目录' }).click()
  await pending.locator('dd').filter({ hasText: '参考资料' }).waitFor()
  await session.pickDirectory(output)
  await plan.getByRole('button', { name: '选择项目子目录' }).click()
  await plan.getByRole('button', { name: '移除可写子目录 简报' }).click()
  await plan.getByRole('button', { name: '选择项目子目录' }).click()
  await pending.locator('dd').filter({ hasText: '简报' }).waitFor()
  await pending.getByText('刚改了 4 处', { exact: true }).waitFor()
  assert.equal((await record()).confirmed, false)
  assert.deepEqual(await page.evaluate((id) => window.cclinkStudio.ownerSources.list(id), id), [])
  await page.reload()
  await confirm.waitFor()
  assert.equal(await field.inputValue(), '核对发布日期')
  assert.equal((await record()).research.plan.web.limit, 8)
  await board.getByRole('link', { name: '去右栏确认 →' }).waitFor()
  await desk.locator('header [data-bot-state=idle]').waitFor()
  await snap('01-plan')
  await page.getByRole('button', { name: 'Bot 面板', exact: true }).click()
  await board.getByRole('link', { name: '打开右栏 →' }).waitFor()
  assert.equal(
    await page
      .getByRole('button', { name: 'Bot 面板', exact: true })
      .locator('.app-topbar-bot-count')
      .innerText(),
    '1',
  )
  await snap('02-collapsed')
  await board.getByRole('link', { name: '打开右栏 →' }).click()
  await confirm.click()
  await pending.waitFor({ state: 'detached' })
  await desk.getByText(/已确认「.*」的方案，开始执行。/).waitFor()
  assert.equal(await tree.locator('.own-tree-dot').count(), 0)
  assert.equal(await page.locator('.status-bar-running-work .work-pending').count(), 0)
  const deadline = Date.now() + 30000
  while (!(await readFile(join(config, 'board-running'), 'utf8').catch(() => ''))) {
    if (Date.now() > deadline) throw Error('Bot 未开始执行')
    await page.waitForTimeout(100)
  }
  await snap('03-running')
  // The same live run continues while an outcomes-only edit is reviewed and adopted.
  await plan.getByLabel('验收项 2 要求').selectOption('required')
  await pending.getByText(/按新版继续吗/).waitFor()
  const duringReview = await record()
  assert.ok(!duringReview.paused)
  assert.equal(duringReview.research.plan.outcomes[1].required, false)
  await pending.getByRole('button', { name: '采纳' }).click()
  await pending.waitFor({ state: 'detached' })
  const adopted = await record()
  assert.ok(!adopted.paused)
  assert.equal(adopted.research.plan.outcomes[1].required, true)
  // Changing a boundary while a real run is held must pause it, without mutating the live plan.
  await plan.getByLabel('联网上限').fill('4')
  await plan.getByLabel('联网上限').press('Enter')
  await pending.getByText('看板修改', { exact: false }).waitFor()
  const paused = await record()
  assert.ok(paused.paused)
  assert.equal(paused.research.plan.web.limit, 8)
  await board.getByRole('link', { name: '去右栏确认 →' }).waitFor()
  await snap('04-revision')
  await scenario('blocked')
  await pending.getByRole('button', { name: '采纳' }).click()
  await pending.getByText('缺证据', { exact: true }).waitFor({ timeout: 45000 })
  assert.equal((await record()).research.plan.web.limit, 4)
  assert.equal((await record()).paused, null)
  await board.locator('[data-owner-block-gaps]').waitFor()
  await board.getByRole('link', { name: '去右栏处理 →' }).waitFor()
  assert.equal(await pending.getByRole('checkbox').count(), 0)
  const expand = pending.getByRole('button', { name: /展开全部/ })
  await expand.click()
  await pending.getByText('studio/releases', { exact: true }).waitFor()
  await snap('05-missing-evidence')
  await pending.getByRole('button', { name: '补充来源并继续' }).click()
  await pending.getByRole('button', { name: '确认修订并继续' }).waitFor()
  await pending.getByRole('button', { name: '不改，返回' }).click()
  await pending.getByText('缺证据', { exact: true }).waitFor()

  // Stored, verified partial delivery fixture. Desk closure must preserve the report.
  await page.evaluate(async (id) => {
    const api = window.cclinkStudio.ownerDirectories
    const a = await api.get(id),
      r = a.research
    const url = 'https://github.com/studio/example/blob/' + 'a'.repeat(40) + '/README.md'
    const quote = '此版本支持离线安装。'
    const folder = r.plan.folders[0]
    const local = await window.cclinkStudio.ownerSources.excerpt(
      id,
      folder.key.slice(7),
      '安装说明.md',
      '',
    )
    if (!local.ok) throw Error(local.error)
    r.docs = [
      { ...local, path: '安装说明.md' },
      {
        repo: 'studio/example',
        url,
        sha: 'a'.repeat(40),
        at: Date.now(),
        text: quote,
        path: 'README.md',
      },
    ]
    r.phase = 'done'
    r.report = {
      conclusion: '已核对离线安装条件。',
      items: [
        { repo: 'studio/example', url, quote, finding: '支持离线安装' },
        { repo: folder.key, url: local.url, quote, finding: '本地安装说明一致' },
      ],
      gaps: r.block.gaps,
    }
    delete r.block
    const saved = await api.save(a, a.directory.revision)
    if (saved.directory.error) throw Error(saved.directory.error)
  }, id)
  await tree.getByRole('button', { name: '刷新交办' }).click()
  await pending.getByRole('button', { name: '接受缺口并结束' }).waitFor()
  await snap('06-delivery-gaps')
  await desk.getByLabel('Bot 主聊天菜单').click()
  await desk.getByRole('button', { name: '资料核对 · 设置' }).click()
  await page
    .locator('[data-owner-settings]')
    .getByRole('button', { name: '提醒', exact: true })
    .click()
  const quiet = page.locator('[data-setting="doNotDisturb"]').getByRole('checkbox')
  await quiet.click()
  await page.getByRole('checkbox', { name: '单 Bot 免打扰', checked: true }).waitFor()
  await tree.locator('.own-tree-dot').waitFor({ state: 'detached' })
  await pending.getByRole('button', { name: '接受缺口并结束' }).waitFor()
  const other = join(session.home, '其他项目')
  await mkdir(other)
  await session.pickDirectory(other)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator('.project-strip-item[aria-current="page"]')
    .filter({ hasText: '其他项目' })
    .waitFor()
  const otherPending = page.getByRole('button', { name: /^后台工作 · 1 待决/ })
  const projectMark = page.getByTitle('项目有待决事务')
  assert.equal(await otherPending.count(), 0)
  assert.equal(await projectMark.count(), 0)
  await page.locator('.project-strip-item[data-project-path="' + project + '"]').click()
  await desk.getByLabel('Bot 主聊天菜单').click()
  await desk.getByRole('button', { name: '资料核对 · 设置' }).click()
  await page
    .locator('[data-owner-settings]')
    .getByRole('button', { name: '提醒', exact: true })
    .click()
  await quiet.click()
  await page.getByRole('checkbox', { name: '单 Bot 免打扰', checked: false }).waitFor()
  await page.locator('.project-strip-item[data-project-path="' + other + '"]').click()
  await projectMark.waitFor()
  await otherPending.click()
  const cross = page.locator('[data-attention-affair="' + id + '"]')
  await cross.waitFor()
  await snap('07-other-project')
  await cross.click()
  await pending.getByRole('button', { name: '接受缺口并结束' }).click()
  await pending.waitFor({ state: 'detached' })
  await desk.getByText(/已结束事务 ·/).waitFor()
  assert.ok((await record()).closedAt)
  assert.ok((await record()).directory.reportFile)
  console.log(
    'PASS 新建、起草、七类方案编辑及刷新、收起、执行中无暂停采纳验收清单、授权边界暂停采纳、来源修订、缺口交付及免打扰跨项目切换',
  )
} catch (error) {
  console.error(
    (
      await session.page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(-3800),
  )
  throw error
} finally {
  await session.close()
  await rm(root, { recursive: true, force: true })
}
