#!/usr/bin/env node
// Real Electron, trusted IPC, OwnerRuntime, permission cards, ToolHost, editor and disk.
// Only the Codex app-server/model replies and the native directory picker are fixtures.
import assert from 'node:assert/strict'
import { chmod, copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { makeHome, makeRoot, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-write-')
const s = await makeHome(root, 'bot', { browserAutomationMode: 'legacy-cdp' })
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
    CODEX_HOME: join(root, 'codex-config'),
    PATH: bin + ':' + process.env.PATH,
    BOT_PERMISSION_SMOKE_FACTS: facts,
  })
  const project = await firstUse(s)
  await mkdir(join(project, '授权'))
  await writeFile(join(project, 'AGENTS.md'), 'DESK_PROJECT_RULE')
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
  await writeFile(
    facts,
    JSON.stringify({ project, affair: a.directory.path, outside: join(root, '越界.md') }),
  )
  await writeFile(join(dirname(a.directory.path), '保留.md'), 'keep')
  await page.reload()
  await page.getByRole('button', { name: 'Bot', exact: true }).click()
  const contact = page.locator('[data-owner-contact="' + a.ownerId + '"]')
  await contact.hover()
  await contact.getByRole('button', { name: '写作员的主页' }).click()
  await page.locator('[data-affair-card]').first().dblclick()
  const add = page.getByRole('button', { name: '选择项目子目录' })
  await s.pickDirectory(join(project, '授权'))
  await add.click()
  await page.getByRole('button', { name: '移除可写子目录 授权' }).waitFor()
  await page.evaluate(() => {
    window.__ownerWriteCards = []
    window.cclinkStudio.agent.onRequestConfirmation((card) => {
      window.__ownerWriteCards.push(card)
      if (window.__manualDeskCards && card.conversationId.startsWith('owner-desk-')) return
      void window.cclinkStudio.agent.resolveToolConfirmation(card.id, false, false)
    })
  })
  // Selecting the affair already opens its Bot in the right pane and the handoff list on the left.
  const asks = page.locator('[data-owner-desk] [data-desk-ask="' + a.id + '"]')
  const confirm = page.getByRole('button', { name: '确认方案并开始', exact: true })
  await confirm.waitFor()
  assert.equal(await confirm.count(), 1)
  await asks.getByText('必需 · 引用', { exact: true }).waitFor()
  await asks.getByRole('button', { name: '确认方案并开始' }).click()
  // ADR 0061 routes full-access out-of-project editor writes to independent review.
  // With no reviewer in this offline profile, the write must be denied and audited.
  const showNav = page.locator('[data-project-nav-button]:not([aria-pressed=true])')
  if (await showNav.isVisible()) await showNav.click()
  await page.getByRole('button', { name: 'Bot', exact: true }).click()
  console.log('✓ 右栏唯一确认方案，执行会话启动')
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
  await assert.rejects(stat(join(root, '越界.md')), { code: 'ENOENT' })
  assert.equal(await readFile(join(dirname(a.directory.path), '保留.md'), 'utf8'), 'keep')
  const cards = await page.evaluate(() => window.__ownerWriteCards)
  assert.deepEqual(cards, [])
  const reviews = await page.evaluate(() => window.cclinkStudio.agent.listReviews())
  assert.deepEqual(
    reviews
      .filter((r) => r.conversationId === 'owner-' + a.id + '-a')
      .map((r) => [r.tool, r.decision]),
    [['editor_write', 'deny']],
  )
  assert.equal(await page.locator('.status-bar-running-work .work-pending').count(), 0)
  assert.match(
    await readFile(join(a.directory.path, '调度.md'), 'utf8'),
    /owner:.*full.*editor_write/,
  )
  console.log('✓ 已在事务和项目子目录写入，越界写入经独立审核拒绝，磁盘与授权记录一致')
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
  const send = async (text, answers = []) => {
    await page.evaluate((manual) => {
      window.__manualDeskCards = manual
    }, answers.length > 0)
    await desk.locator('textarea:visible').last().fill(text)
    await desk.locator('[data-agent-action="send"]:visible').last().click()
    for (const { tool, allow } of answers) {
      const card = desk.locator('.tool-confirmation-card').filter({ hasText: tool })
      await card.getByRole('button', { name: allow ? '允许' : '拒绝', exact: true }).click()
    }
    await desk
      .getByText(new RegExp(text + '_OK'))
      .last()
      .waitFor()
  }
  await send('DESK_FULL')
  if (process.platform === 'darwin') {
    for (const [path, content] of [
      [join(project, 'desk.txt'), 'desk'],
      [join(a.directory.path, 'shell.txt'), 'shell'],
      [join(a.directory.path, 'python.txt'), 'python'],
      [join(project, '授权', 'node.txt'), 'node'],
    ])
      assert.equal(await readFile(path, 'utf8'), content)
  }
  await contact.hover()
  await contact.getByRole('button', { name: '写作员的主页' }).click()
  const board = page.locator('[data-owner-board]')
  await board.getByRole('button', { name: '管理', exact: true }).click()
  const settings = page.locator('[data-owner-settings]')
  const audit = settings.getByRole('region', { name: '诊断与审计' })
  await audit.getByRole('combobox').selectOption(a.id)
  await audit
    .getByText(/owner:.*full.*editor_write/)
    .first()
    .waitFor()
  await page.locator('[data-bot-home]').getByRole('button', { name: '设置', exact: true }).click()
  await settings.getByRole('button', { name: '权限', exact: true }).click()
  await settings.getByRole('radio', { name: 'Bot 代批' }).click()
  await page.waitForFunction(async () =>
    (await window.cclinkStudio.ownerProfiles.list()).items.some(
      (p) => p.name === '写作员' && p.level === 'delegate',
    ),
  )
  await settings
    .getByRole('status')
    .getByText(/写入由独立 AI 审核/)
    .waitFor()
  await contact.click()
  await page.evaluate(() => window.cclinkStudio.agent.setPermissionMode('strict'))
  if (process.platform === 'darwin') {
    await writeFile(join(project, 'approved.sh'), 'node desk.js && printf approved > approved.txt')
    await writeFile(join(project, 'denied.sh'), 'printf denied > denied.txt')
    // Fault only the isolation probe for the next restricted turn. The commands
    // themselves still spawn through real sandbox-exec, after ToolHost authorization.
    await s.app.evaluate(() => {
      const cp = process.mainModule.require('node:child_process')
      const spawn = cp.spawn
      cp.spawn = function (cmd, args, ...options) {
        if (cmd === '/usr/bin/sandbox-exec' && args.includes('studio-sandbox-check')) {
          cp.spawn = spawn
          // The launcher and credential policy load; only the attestation fails.
          return spawn.call(
            this,
            cmd,
            [...args.slice(0, args.indexOf('studio-guarded-command') + 1), '/usr/bin/false'],
            ...options,
          )
        }
        return spawn.call(this, cmd, args, ...options)
      }
    })
    await send('DESK_UNVERIFIED', [
      { tool: 'owner_command', allow: true },
      { tool: 'owner_command', allow: false },
    ])
    assert.equal(await readFile(join(project, 'approved.txt'), 'utf8'), 'approved')
    await assert.rejects(stat(join(project, 'denied.txt')), { code: 'ENOENT' })
    assert.equal(await readFile(join(project, 'desk.txt'), 'utf8'), 'desk')
    // Break only the Bot command profile; leave app-server credentials protected.
    // Test one failure during execution and one at preflight on the next turn.
    for (const stage of ['LATE', 'START']) {
      await s.app.evaluate((_electron, stage) => {
        const cp = process.mainModule.require('node:child_process')
        const spawn = cp.spawn
        cp.spawn = function (cmd, args, ...options) {
          if (
            cmd === '/usr/bin/sandbox-exec' &&
            args.includes('studio-guarded-command') &&
            (stage === 'START' ? args.at(-1) === '/usr/bin/true' : args.at(-1)?.includes('ls .'))
          ) {
            cp.spawn = spawn
            const bad = [...args]
            bad[1] = '(invalid-policy)'
            return spawn.call(this, cmd, bad, ...options)
          }
          return spawn.call(this, cmd, args, ...options)
        }
      }, stage)
      if (stage === 'START') await rm(join(project, 'AGENTS.md'))
      await send('DESK_' + stage, [
        { tool: stage === 'START' ? 'editor_write' : 'owner_command', allow: true },
      ])
      if (stage === 'START') await writeFile(join(project, 'AGENTS.md'), 'DESK_PROJECT_RULE')
    }
    assert.equal(await readFile(join(project, '文件工具状态.md'), 'utf8'), 'available')
    console.log('✓ 受限 Bot 的命令核验失败、启动失败和运行中失效均按原保护降级')
  }
  const beforeAsk = await page.evaluate(() => window.__ownerWriteCards.length)
  await send('DESK_ASK')
  assert.equal(await readFile(join(project, '主聊天.md'), 'utf8'), 'desk write verified')
  const deskCards = await page.evaluate((start) => window.__ownerWriteCards.slice(start), beforeAsk)
  assert.deepEqual(
    deskCards.map((c) => c.toolName),
    ['owner_command', 'editor_write'],
  )
  assert.ok(deskCards.every((c) => c.allowAlways === false))
  console.log('✓ 主聊天的项目写入、越界硬拒、strict 命令逐次确认和实例设置调级均生效')
} catch (e) {
  if (s.page) console.error((await s.page.locator('body').innerText()).slice(-2500))
  throw e
} finally {
  await s.close()
  await rm(root, { force: true, recursive: true })
}
