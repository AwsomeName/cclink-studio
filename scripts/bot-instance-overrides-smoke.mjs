// Isolated Electron. The Codex fixture requests real Studio tools through the per-run MCP URL.
import { openBotList } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { chmod, copyFile, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { firstUse, makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-bot-overrides-')
const session = await makeHome(root, 'settings', { browserAutomationMode: 'legacy-cdp' })
try {
  const bin = join(root, 'bin')
  await mkdir(bin)
  await copyFile(
    new URL('./fixtures/owner-permission-codex.cjs', import.meta.url),
    join(bin, 'codex'),
  )
  await chmod(join(bin, 'codex'), 0o700)
  const facts = join(root, 'facts.json')
  const page = await session.launch({
    PATH: bin + ':' + process.env.PATH,
    BOT_PERMISSION_SMOKE_FACTS: facts,
  })
  const project = await firstUse(session)
  await mkdir(join(project, '可写'))
  await writeFile(join(project, '外部原稿.md'), 'SOURCE_MARKER')
  const { bot, draft } = await page.evaluate(async () => {
    const api = window.cclinkStudio
    const bot = await api.ownerProfiles.create({
      name: '覆写验收',
      level: 'full',
      workspaceHome: { kind: 'personal' },
      roleRef: null,
      duty: '',
      avatar: { glyph: '验', color: 'blue' },
    })
    const draft = await api.ownerDirectories.save(
      {
        id: crypto.randomUUID(),
        ownerId: bot.id,
        title: '等待确认',
        goal: '核对资料',
        sources: [],
        confirmed: false,
        updated: Date.now(),
        attempt: null,
        run: null,
        issue: '',
        result: null,
        method: null,
        research: {
          phase: 'ready',
          plan: { repos: ['test/test'], scope: '草稿', output: '报告' },
          chat: [],
          log: [],
          docs: [],
          report: null,
        },
      },
      0,
    )
    return { bot, draft }
  })
  await writeFile(facts, JSON.stringify({ project, affair: draft.directory.path }))
  await page.reload()
  await openBotList(page)
  const contact = page.locator('[data-owner-contact="' + bot.id + '"]')
  await contact.click()
  const desk = page.locator('[data-owner-desk="' + bot.id + '"]')
  const asks = desk.locator('[data-desk-asks="1"]')
  await asks.waitFor()
  const total = page.locator('.status-bar-running-work .work-pending')
  await total.waitFor({ state: 'detached' })
  await desk.getByLabel('Bot 主聊天菜单').click()
  await desk.getByRole('button', { name: '覆写验收 · 设置' }).click()
  await page
    .locator('[data-owner-settings]')
    .getByRole('button', { name: '提醒', exact: true })
    .click()
  const settings = page.locator('[data-owner-settings="' + bot.id + '"]')
  const row = (key) => settings.locator('[data-setting="' + key + '"]')
  const changed = (key) => row(key).getByText('已覆写', { exact: true }).waitFor()
  const restore = async (key) => {
    await row(key).getByRole('button', { name: '恢复继承' }).click()
    await row(key)
      .getByText(/继承全局/)
      .waitFor()
  }
  await row('doNotDisturb').getByRole('checkbox').click()
  await changed('doNotDisturb')
  const panel = page.getByRole('button', { name: 'Bot 面板', exact: true })
  const count = panel.locator('.app-topbar-bot-count')
  await panel.click()
  await asks.waitFor({ state: 'hidden' })
  assert.equal(await count.count(), 0)
  await panel.click()
  await asks.waitFor()
  await contact.locator('.own-tree-dot').waitFor({ state: 'detached' })
  await total.waitFor({ state: 'detached' })
  await desk.getByRole('button', { name: '主页', exact: true }).click()
  const board = page.locator('[data-owner-board="' + bot.id + '"]')
  await board.getByText('已覆写 1 项').waitFor()
  await board.locator('[data-affair-card="' + draft.id + '"].gray').waitFor()
  await board.getByRole('button', { name: '设置', exact: true }).click()
  await settings.getByRole('button', { name: '提醒', exact: true }).click()
  await restore('doNotDisturb')
  await asks.waitFor()
  await contact.locator('.own-tree-dot').waitFor()

  const globals = settings.getByRole('button', { name: 'Bot 全局默认 ↗' })
  const reminders = page.getByRole('checkbox', { name: 'Bot 面板收起时在顶栏显示待决数量' })
  const back = page.getByRole('button', { name: '返回工作台', exact: true })
  await panel.click()
  await count.getByText('1', { exact: true }).waitFor()
  await globals.click()
  await reminders.click()
  await page
    .getByRole('checkbox', { name: 'Bot 面板收起时在顶栏显示待决数量', checked: false })
    .waitFor()
  await back.click()
  await count.waitFor({ state: 'detached' })
  await globals.click()
  await reminders.click()
  await page
    .getByRole('checkbox', { name: 'Bot 面板收起时在顶栏显示待决数量', checked: true })
    .waitFor()
  await back.click()
  await count.getByText('1', { exact: true }).waitFor()
  await panel.click()
  await asks.waitFor()
  await settings.getByRole('button', { name: '运行方式', exact: true }).click()
  await row('desk').getByRole('combobox').selectOption('local/claude-code')
  await changed('desk')
  assert.equal(
    await page.evaluate((id) => window.cclinkStudio.ownerProfiles.deskRuntime(id), bot.id),
    'local/claude-code',
  )
  await restore('desk')
  await row('researchFirst').getByRole('combobox').selectOption('local/claude-code')
  await changed('researchFirst')
  await row('researchFixed').getByRole('checkbox').click()
  await changed('researchFixed')
  const choices = await page.evaluate(async (id) => {
    const choose = window.cclinkStudio.ownerResearch.selectAgent
    return [await choose('research', null, id), await choose('research', 'local/codex', id)]
  }, bot.id)
  assert.match(choices[0].reason ?? choices[0].error, /检索取证(固定使用|已固定使用) Claude Code/)
  assert.match(choices[1].reason ?? choices[1].error, /这件交办指定.*Codex/)

  assert.ok(
    await row('desk')
      .getByRole('combobox')
      .locator('option[value="local/antigravity"]')
      .isDisabled(),
  )
  await settings.getByRole('button', { name: '交办默认', exact: true }).click()
  await row('github').getByRole('checkbox').click()
  await changed('github')
  for (const [key, value] of [
    ['webLimit', '7'],
    ['writableSubdirs', '可写'],
  ]) {
    await row(key).locator('input, textarea').fill(value)
    await settings.getByRole('button', { name: '记忆', exact: true }).click()
    await page
      .locator('[data-bot-home]')
      .getByRole('button', { name: /新交办 · 联网/ })
      .click()
    assert.equal(await row(key).locator('input, textarea').inputValue(), value)
    await row(key).getByRole('button', { name: '保存', exact: true }).click()
    await changed(key)
  }
  const other = await page.evaluate(
    async ({ botId, draftId }) => {
      const api = window.cclinkStudio
      const p = (await api.ownerProfiles.list()).items.find((p) => p.id === botId)
      const before = await api.ownerDirectories.get(draftId)
      const draft = { ...before }
      delete draft.directory
      const next = await api.ownerDirectories.save(
        {
          ...draft,
          id: crypto.randomUUID(),
          title: '单 Bot 草稿',
          goal: 'R2_WORKER',
          research: {
            ...draft.research,
            owner: { agent: 'codex', why: '已建会话夹具' },
            workers: [
              { key: 'a', purpose: '写作', reason: '验收', openedAt: Date.now(), agent: 'codex' },
            ],
            plan: { ...draft.research.plan, outcomes: [{ text: '引用', required: true }] },
          },
        },
        0,
      )
      return { next, before, p, global: await api.ownerPreferences.get() }
    },
    { botId: bot.id, draftId: draft.id },
  )
  assert.equal(other.next.confirmed, false)
  assert.deepEqual(other.next.writableSubdirs, ['可写'])
  // ADR 0053: a new affair is created in the Bot's project, under 交办/.
  assert.equal(other.next.directory.path, join(await realpath(project), '交办', '单 Bot 草稿'))
  assert.deepEqual(other.before.writableSubdirs ?? [], [])
  assert.equal(other.global.webLimit, 20)
  assert.equal(other.global.sources.github, true)
  assert.equal(other.p.affairOverride.webLimit, 7)
  await restore('webLimit')
  await settings.getByRole('button', { name: '权限', exact: true }).click()
  await row('confirmAfterExternalRead').getByRole('checkbox').click()
  await changed('confirmAfterExternalRead')
  await desk.locator('textarea:visible').last().fill('DESK_R2_EXTERNAL')
  await desk.locator('[data-agent-action="send"]:visible').last().click()
  const card = desk.locator('.tool-confirmation-card').filter({ hasText: '本次运行已接触外来内容' })
  await card.waitFor()
  assert.equal(await readFile(join(project, '读取前.md'), 'utf8'), 'before')
  await card.getByRole('button', { name: '允许', exact: true }).click()
  await card.getByRole('button', { name: '拒绝', exact: true }).click()
  if (process.platform === 'darwin')
    await card.getByRole('button', { name: '拒绝', exact: true }).click()
  await desk
    .getByText(/DESK_R2_EXTERNAL_OK/)
    .last()
    .waitFor()
  assert.equal(await readFile(join(project, '已同意.md'), 'utf8'), 'approved')
  await assert.rejects(stat(join(project, '已拒绝.md')), { code: 'ENOENT' })
  if (process.platform === 'darwin') {
    await writeFile(join(other.next.directory.path, 'worker-input.md'), 'WORKER_MARKER')
    const cards = await page.evaluate(async (id) => {
      const seen = []
      const off = window.cclinkStudio.agent.onRequestConfirmation((card) => {
        if (card.conversationId !== 'owner-' + id + '-a') return
        seen.push({ tool: card.toolName, guard: card.guard, always: card.allowAlways })
        void window.cclinkStudio.agent.resolveToolConfirmation(card.id, seen.length === 1, false)
      })
      try {
        await window.cclinkStudio.ownerRuntime.confirmResearch(id)
      } finally {
        off()
      }
      return seen
    }, other.next.id)
    assert.deepEqual(
      cards.map((c) => c.tool),
      ['editor_write', 'editor_write'],
    )
    assert.ok(cards.every((c) => c.always === false && c.guard.includes('外来内容')))
    assert.equal(
      await readFile(join(other.next.directory.path, 'worker-first.md'), 'utf8'),
      'approved',
    )
    await assert.rejects(stat(join(other.next.directory.path, 'worker-next.md')), {
      code: 'ENOENT',
    })
    console.log('✓ 已确认交办执行会话读入文件后，两项写入独立授权')
  }
  console.log('✓ 单项覆写与恢复、草稿和保存位置、静默与跨项目计数，以及主聊天读取后逐次批准和拒绝')
} catch (error) {
  if (session.page) console.error((await session.page.locator('body').innerText()).slice(-3000))
  throw error
} finally {
  await session.close()
  await rm(root, { recursive: true, force: true })
}
