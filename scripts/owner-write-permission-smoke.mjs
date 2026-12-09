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
  await writeFile(facts, JSON.stringify({ project, affair: a.directory.path }))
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
      if (window.__ownerWriteCards.length === 1) return // Answer the first worker request from the desk.
      if (
        card.conversationId.startsWith('owner-desk-') &&
        card.toolName === 'owner_command' &&
        (window.__testingUnverified ||
          (window.__testingVerified && card.guard?.includes('本次会话运行脚本需要逐次确认')))
      )
        return
      void window.cclinkStudio.agent.resolveToolConfirmation(card.id, false, false)
    })
  })
  await contact.click()
  const now = page.getByRole('region', { name: '现在' })
  await now.getByText('等你确认约定', { exact: true }).waitFor()
  await now.getByRole('button', { name: '确认约定并开始' }).click()
  await now.getByText('等你批权限', { exact: true }).waitFor()
  await page.locator('[data-owner-chips]').filter({ hasText: '等你批权限' }).waitFor()
  const deskHeader = page.locator('[data-owner-desk] header')
  await deskHeader
    .locator('[data-bot-state=waiting]')
    .filter({ hasText: /^等你批权限 · 1$/ })
    .waitFor()
  await page.locator('[data-project-nav-button]').click()
  await page.getByRole('button', { name: '交办', exact: true }).click()
  await page
    .locator(`[data-handoff-group="wait"] [data-owner-row="${a.id}"]`)
    .getByText(/等你批权限/)
    .waitFor()
  await page.locator('[data-employee-status]').getByText('卡住等处理：1').click()
  await page.locator(`[data-attention-affair="${a.id}"]`).getByText('等你批权限').waitFor()
  await page.keyboard.press('Escape')
  const asks = page.locator('[data-owner-desk] [data-desk-asks="1"]')
  await asks.getByRole('button', { name: /找你的事/ }).click()
  await asks.getByText('当前查看', { exact: true }).waitFor()
  await asks.getByRole('button', { name: '跳过 / 拒绝' }).click()
  await page.locator('[data-project-nav-button]').click()
  await page.getByRole('button', { name: 'Bot', exact: true }).click()
  console.log(
    '✓ 真实待批权限在现在卡、底栏、主聊天、交办行和跨项目浮层一致，从阻塞条拒绝后执行继续',
  )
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
    process.platform === 'darwin'
      ? ['editor_write', 'owner_command']
      : ['owner_command', 'owner_command', 'editor_write', 'owner_command'],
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
    await page.evaluate((scenario) => {
      window.__testingUnverified = scenario === 'DESK_UNVERIFIED'
      window.__testingVerified = scenario === 'DESK_FULL'
    }, text)
    await desk.locator('textarea:visible').last().fill(text)
    await desk.locator('[data-agent-action="send"]:visible').last().click()
    if (text === 'DESK_FULL' && process.platform === 'darwin') {
      const card = desk
        .locator('.tool-confirmation-card')
        .filter({ hasText: '本次会话运行脚本需要逐次确认' })
      await card.waitFor()
      await assert.rejects(stat(join(project, 'desk.txt')), { code: 'ENOENT' })
      await card.getByRole('button', { name: '允许', exact: true }).click()
    }
    if (text === 'DESK_UNVERIFIED') {
      const card = desk.locator('.tool-confirmation-card').filter({ hasText: 'owner_command' })
      await card.getByRole('button', { name: '允许', exact: true }).click()
      await card.getByRole('button', { name: '拒绝', exact: true }).click()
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
    await writeFile(join(project, 'approved.sh'), 'node desk.js && printf approved > approved.txt')
    await writeFile(join(project, 'denied.sh'), 'printf denied > denied.txt')
    // Fault only the isolation probe for the next full-access turn. The commands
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
    await send('DESK_UNVERIFIED')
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
      await send('DESK_' + stage)
      if (stage === 'START') await writeFile(join(project, 'AGENTS.md'), 'DESK_PROJECT_RULE')
    }
  }
  await contact.hover()
  await contact.getByRole('button', { name: '看写作员的看板' }).click()
  const board = page.locator('[data-owner-board]')
  await board.getByRole('button', { name: '去设置 ›' }).click()
  const settings = page.locator('[data-owner-settings]')
  const audit = settings.getByRole('region', { name: '诊断与审计' })
  await audit.getByRole('combobox').selectOption(a.id)
  await audit
    .getByText(/owner:.*full.*editor_write/)
    .first()
    .waitFor()
  await settings.getByRole('radio', { name: 'Bot 代批' }).click()
  await page.waitForFunction(async () =>
    (await window.cclinkStudio.ownerProfiles.list()).items.some(
      (p) => p.name === '写作员' && p.level === 'delegate',
    ),
  )
  await settings.getByText(/代批尚未开放/).waitFor()
  await contact.click()
  await page.evaluate(() => window.cclinkStudio.agent.setPermissionMode('strict'))
  await send('DESK_ASK')
  if (process.platform === 'darwin') {
    assert.equal(await readFile(join(project, '文件工具状态.md'), 'utf8'), 'available')
    await assert.rejects(stat(join(project, 'denied.txt')), { code: 'ENOENT' })
    console.log(
      '✓ 保护策略启动失败和中途失效均撤下命令，重复调用返回中文错误且不弹确认，文件工具可继续使用',
    )
  }
  assert.equal(await readFile(join(project, '主聊天.md'), 'utf8'), 'desk write verified')
  const deskCards = await page.evaluate(() =>
    window.__ownerWriteCards.filter((c) => c.conversationId.startsWith('owner-desk-')),
  )
  assert.deepEqual(
    deskCards.map((c) => c.toolName),
    process.platform === 'darwin'
      ? ['owner_command', 'owner_command', 'owner_command', 'owner_command', 'editor_write']
      : ['owner_command', 'editor_write'],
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
