#!/usr/bin/env node
// Real Electron, trusted IPC, OwnerRuntime, permission cards, ToolHost, editor and disk.
// Only the Codex app-server/model replies and the native directory picker are fixtures.
import assert from 'node:assert/strict'
import { chmod, copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { makeHome, makeRoot, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-write-')
const s = await makeHome(root, 'bot')
try {
  const bin = join(root, 'bin')
  await mkdir(bin)
  await copyFile(
    new URL('./fixtures/owner-permission-codex.cjs', import.meta.url),
    join(bin, 'codex'),
  )
  await chmod(join(bin, 'codex'), 0o700)
  const facts = join(root, 'facts.json')
  const page = await s.launch({
    PATH: bin + ':' + process.env.PATH,
    BOT_PERMISSION_SMOKE_FACTS: facts,
  })
  const project = await firstUse(s)
  await mkdir(join(project, '授权'))
  await writeFile(facts, JSON.stringify({ project }))
  const a = await page.evaluate(async () => {
    const { ownerProfiles, ownerDirectories } = window.cclinkStudio
    const bot = await ownerProfiles.create({
      name: '写作员',
      level: 'full',
      workspaceHome: { kind: 'personal' },
      roleRef: null,
      duty: '写作',
      avatar: { glyph: '写', color: 'blue' },
    })
    return ownerDirectories.save(
      {
        id: crypto.randomUUID(),
        ownerId: bot.id,
        title: '写作权限验收',
        goal: '在约定目录写简报',
        sources: [],
        confirmed: false,
        updated: Date.now(),
        attempt: null,
        run: null,
        issue: '',
        result: null,
        method: null,
        research: {
          plan: {
            scope: '一份简报',
            output: '文件',
            repos: ['test/test'],
            outcomes: [{ text: '引用', required: true }],
          },
          phase: 'ready',
          chat: [],
          log: [],
          docs: [],
          report: null,
          owner: { agent: 'codex', why: '夹具' },
          workers: [
            { key: 'a', purpose: '写作', reason: '测试', openedAt: Date.now(), agent: 'codex' },
          ],
        },
      },
      0,
    )
  })
  await writeFile(join(dirname(a.directory.path), '保留.md'), 'keep')
  await page.reload()
  await page.getByRole('button', { name: 'Bot', exact: true }).click()
  const contact = page.locator('[data-owner-contact="' + a.ownerId + '"]')
  await contact.hover()
  await contact.getByRole('button', { name: '看写作员的看板' }).click()
  await page.locator('[data-affair-card]').first().dblclick()
  const add = page.getByRole('button', { name: '选择项目子目录' })
  if (!(await add.isVisible())) await page.getByRole('button', { name: /§ 约定/ }).click()
  await s.pickDirectory(join(project, '授权'))
  await add.click()
  await page.getByRole('checkbox', { name: '所在项目 / 授权' }).waitFor()
  await page.evaluate(() => {
    window.__ownerWriteCards = []
    window.cclinkStudio.agent.onRequestConfirmation((card) => {
      window.__ownerWriteCards.push(card)
      void window.cclinkStudio.agent.resolveToolConfirmation(card.id, false, false)
    })
  })
  await page.locator('[data-owner-confirm-doc]').click()
  const deadline = Date.now() + 60000
  for (;;) {
    const saved = await page.evaluate((id) => window.cclinkStudio.ownerDirectories.get(id), a.id)
    if (saved.directory.error || saved.issue) throw Error(saved.directory.error || saved.issue)
    if (saved.research.decisions?.some((d) => d.workerReturned)) break
    if (Date.now() > deadline)
      throw Error('执行会话未交回回执：' + JSON.stringify(saved.research.log.slice(-5)))
    await page.waitForTimeout(250)
  }
  assert.equal(
    await readFile(join(a.directory.path, '新建目录', '简报.md'), 'utf8'),
    'affair write verified',
  )
  assert.equal(
    await readFile(join(project, '授权', '子目录', '简报.md'), 'utf8'),
    'project write verified',
  )
  await assert.rejects(stat(join(project, '越界.md')), { code: 'ENOENT' })
  assert.equal(await readFile(join(dirname(a.directory.path), '保留.md'), 'utf8'), 'keep')
  const cards = await page.evaluate(() => window.__ownerWriteCards)
  assert.deepEqual(
    cards.map((c) => c.toolName),
    ['owner_command', 'owner_command', 'editor_write', 'owner_command'],
  )
  assert.ok(
    cards.every((c) => c.allowAlways === false && c.conversationId === 'owner-' + a.id + '-a'),
  )
  assert.match(
    await readFile(join(a.directory.path, '调度.md'), 'utf8'),
    /owner:.*full.*editor_write/,
  )
  console.log(
    '✓ 协调会话仅开放两个记忆工具，执行会话在两个约定目录实际落盘，越界写入和命令均逐次询问，调度留有审计',
  )
  const diagnostics = await page.evaluate(() =>
    window.cclinkStudio.diagnostics.getMainLogSnapshot(),
  )
  assert.ok(
    diagnostics.entries.some(
      (e) => e.message.includes('[OwnerAuthorization]') && e.message.includes(a.ownerId),
    ),
  )
  await contact.click()
  const desk = page.locator('[data-owner-desk]')
  const send = async (text) => {
    await desk.locator('textarea:visible').last().fill(text)
    await desk.locator('[data-agent-action="send"]:visible').last().click()
    await desk
      .getByText(new RegExp(text + '_OK'))
      .last()
      .waitFor()
  }
  await send('DESK_FULL')
  await contact.hover()
  await contact.getByRole('button', { name: '看写作员的看板' }).click()
  const board = page.locator('[data-owner-board]')
  await board.getByRole('tab', { name: '代批与放行' }).click()
  await board.getByLabel('权限级别').selectOption('delegate')
  await board.getByText(/代批尚未开放/).waitFor()
  await contact.click()
  await page.evaluate(() => window.cclinkStudio.agent.setPermissionMode('strict'))
  await send('DESK_ASK')
  assert.equal(await readFile(join(project, '主聊天.md'), 'utf8'), 'desk write verified')
  const deskCards = await page.evaluate(() =>
    window.__ownerWriteCards.filter((c) => c.conversationId.startsWith('owner-desk-')),
  )
  assert.deepEqual(
    deskCards.map((c) => c.toolName),
    ['owner_command', 'editor_write'],
  )
  console.log('✓ 主聊天的项目写入、越界硬拒、strict 命令逐次确认和看板调级均生效')
} catch (e) {
  if (s.page) console.error((await s.page.locator('body').innerText()).slice(-2500))
  throw e
} finally {
  await s.close()
  await rm(root, { force: true, recursive: true })
}
