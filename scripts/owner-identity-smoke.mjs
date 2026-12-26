#!/usr/bin/env node
import { openBotList } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join, delimiter } from 'node:path'
import { firstUse, makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-identity-')
const s = await makeHome(root, 'identity', { browserAutomationMode: 'legacy-cdp' })
try {
  const bin = join(root, 'bin')
  await mkdir(bin)
  await writeFile(
    join(bin, 'codex'),
    '#!' +
      process.execPath +
      '\n' +
      (await readFile(new URL('./fixtures/owner-identity-codex.cjs', import.meta.url), 'utf8')),
    { mode: 0o700 },
  )
  const profileAlias = join(root, 'profile-link')
  await symlink(s.profile, profileAlias, 'dir')
  const page = await s.launch({
    CODEX_HOME: root,
    PATH: bin + delimiter + process.env.PATH,
    CCLINK_STUDIO_TEST_USER_DATA_PATH: profileAlias,
  })
  const space = await firstUse(s)
  const rule = '以后交付先列三条结论'
  const fixture = await page.evaluate(async () => {
    const { ownerProfiles, ownerDirectories } = window.cclinkStudio
    const make = (name) =>
      ownerProfiles.create({
        name,
        workspaceHome: { kind: 'personal' },
        duty: '只用一手资料',
        roleRef: { roleId: 'fact-checker', version: 1 },
        avatar: { glyph: '研', color: 'blue' },
        level: 'ask',
      })
    const a = await make('研究员'),
      b = await make('设计员')
    const affair = (ownerId, title) =>
      ownerDirectories.save(
        {
          id: crypto.randomUUID(),
          ownerId,
          title,
          goal: title,
          sources: [],
          confirmed: false,
          updated: Date.now(),
          attempt: null,
          run: null,
          issue: '',
          method: null,
          result: null,
          research: { phase: 'draft', plan: null, docs: [], report: null, chat: [], log: [] },
        },
        0,
      )
    return {
      owner: a.id,
      folder: a.folder,
      otherOwner: b.id,
      own: (await affair(a.id, '资料甲')).directory.path,
      other: (await affair(b.id, '资料乙')).directory.path,
    }
  })
  for (const [dir, content] of [
    [fixture.own, '自己的汇报'],
    [fixture.other, '其他汇报'],
  ])
    await writeFile(join(dir, 'sample.md'), content)
  await symlink(join(fixture.other, 'sample.md'), join(fixture.own, 'link.md'))
  await writeFile(
    join(root, 'scenario.json'),
    JSON.stringify({ ...fixture, rule, profile: s.profile }),
  )
  await page.reload()
  // This profile is set to Ask. Approve its individual calls so both the broker and
  // the non-overridable file boundaries are exercised, even on a positive decision.
  await page.evaluate(() => {
    window.__identityApprovals = []
    window.cclinkStudio.agent.onRequestConfirmation((card) => {
      window.__identityApprovals.push({ name: card.toolName, always: card.allowAlways })
      if (card.toolName !== 'editor_read')
        void window.cclinkStudio.agent.resolveToolConfirmation(card.id, true, false)
    })
  })
  await openBotList(page)
  await page.locator('[data-owner-contact="' + fixture.owner + '"]').click()
  const input = page.locator('[data-agent-panel-runtime="local"] textarea:visible').last()
  await input.fill(rule)
  await input.press('Enter')
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '允许', exact: true }).click()
  await page.locator('[data-desk-asks] .own-desk-habits').waitFor({ timeout: 60000 })
  await page.getByText('想记住的习惯，你确认了才算数', { exact: true }).waitFor({ timeout: 60000 })
  const memories = () =>
    page.evaluate((id) => window.cclinkStudio.ownerMemory.list(id), fixture.owner)
  assert.equal((await memories())[0].status, 'pending')
  await page.getByRole('button', { name: '记住：' + rule, exact: true }).click()
  await page.waitForFunction(
    async (id) => (await window.cclinkStudio.ownerMemory.list(id))[0]?.status === 'active',
    fixture.owner,
  )
  assert.equal(await readFile(join(fixture.own, 'sample.md'), 'utf8'), '自己的汇报')
  const description = '改后的说明' + '文'.repeat(4000)
  await writeFile(join(space, 'Owner', fixture.folder, '描述.md'), description)
  const expectSucceeded = async (conversationId, runId) => {
    const terminal = await page.waitForFunction(
      async ({ conversationId, runId }) => {
        const run = await window.cclinkStudio.agent.getRunStatus(conversationId, runId)
        return ['succeeded', 'failed', 'cancelled'].includes(run?.status) && run.status
      },
      { conversationId, runId },
    )
    assert.equal(await terminal.jsonValue(), 'succeeded')
  }
  const checkRun = async (conversationId, message) => {
    const runId = 'run-' + crypto.randomUUID()
    const sent = await page.evaluate(
      ({ conversationId, message, runId, space }) =>
        window.cclinkStudio.agent.sendMessage(conversationId, {
          message,
          runId,
          runtimeBinding: { kind: 'codex' },
          workspaceRef: { kind: 'local', path: space },
        }),
      { conversationId, message, runId, space },
    )
    assert.ok(sent.success, sent.error)
    await expectSucceeded(conversationId, runId)
  }
  await checkRun('identity-smoke-ordinary', '普通工具检查')
  await checkRun('owner-desk-' + fixture.owner, '复核当前说明')
  const result = await page.evaluate(async (id) => {
    const api = window.cclinkStudio
    const a = await api.ownerDirectories.save(
      {
        id: crypto.randomUUID(),
        ownerId: id,
        title: '新交办',
        goal: '核对资料',
        sources: [],
        confirmed: false,
        updated: Date.now(),
        attempt: null,
        run: null,
        issue: '',
        method: null,
        result: null,
        research: { phase: 'draft', plan: null, docs: [], report: null, chat: [], log: [] },
      },
      0,
    )
    await api.ownerRuntime.converse(a.id, '如何交付？', null)
    return (await api.ownerDirectories.get(a.id)).research
  }, fixture.owner)
  assert.equal(result.chat.at(-1)?.answer, '三条结论优先', JSON.stringify(result.chat))
  assert.ok(result.log.some((line) => line.includes('M-1 v1')))
  const deskId = 'owner-desk-' + fixture.owner
  const nativeSession = () =>
    page.evaluate(async (id) => (await window.cclinkStudio.agent.getStatus(id)).sessionId, deskId)
  const previous = await nativeSession()
  assert.ok(previous)
  const desk = page.locator('[data-owner-desk="' + fixture.owner + '"]')
  const settings = page.locator('[data-owner-settings="' + fixture.owner + '"]')
  await desk.getByLabel('Bot 主聊天菜单').click()
  await desk.getByRole('button', { name: '研究员 · 设置' }).click()
  await page
    .locator('[data-owner-settings]')
    .getByRole('button', { name: '运行方式', exact: true })
    .click()
  await page.evaluate((id) => {
    window.cclinkStudio.agent.onRunStatus((run) => {
      if (run.conversationId === id && run.runId.startsWith('compact-'))
        window.__deskCompact = run.runId
    })
  }, deskId)
  await settings.getByRole('button', { name: '压缩当前上下文' }).click()
  const run = await page.waitForFunction(() => window.__deskCompact)
  await expectSucceeded(deskId, await run.jsonValue())
  assert.equal(await nativeSession(), previous)
  console.log('PASS 设置页触发同一原生会话的手动压缩')
  const contact = page.locator('[data-owner-contact="' + fixture.owner + '"]')
  await settings.getByRole('button', { name: '记忆', exact: true }).click()
  await settings.locator('[data-memory="M-1"]').getByRole('button', { name: '撤销' }).click()
  await settings.locator('[data-memory="M-1"]').waitFor({ state: 'detached' })
  assert.equal(await nativeSession(), null)
  await contact.click()
  await input.fill('撤销后再发')
  await input.press('Enter')
  await page.getByText('撤销后已收到新消息', { exact: true }).first().waitFor({ timeout: 60000 })
  const fresh = await nativeSession()
  assert.ok(fresh && fresh !== previous)
  console.log('PASS 主聊天通过输入框发送、实例设置撤销生效规则、再次发送并收到新原生会话回复')
  await desk.getByLabel('Bot 主聊天菜单').click()
  await desk.getByRole('button', { name: /新开原生会话/ }).click()
  await desk
    .getByText('已开启新原生会话分段，之前的聊天记录保留在这里。', { exact: true })
    .waitFor()
  assert.equal(await nativeSession(), null)
  await desk.getByText('撤销后已收到新消息', { exact: true }).first().waitFor()
  await input.fill('撤销后再发')
  await input.press('Enter')
  await page.waitForFunction(
    async ({ id, previous }) => {
      const status = await window.cclinkStudio.agent.getStatus(id)
      return status.sessionId && status.sessionId !== previous && !status.busy
    },
    { id: deskId, previous: fresh },
  )
  console.log('PASS 菜单新分段清除原生会话并保留同一主聊天的记录')
  const approvals = await page.evaluate(() => window.__identityApprovals)
  assert.ok(approvals.some((c) => c.name === 'editor_read' && c.always === false))
  assert.ok(
    !approvals.some((c) => ['owner_memory_propose', 'owner_memory_search'].includes(c.name)),
  )
  const log = await page.evaluate(() => window.cclinkStudio.diagnostics.getMainLogSnapshot())
  const marker = '[OwnerIdentity] '
  const identities = log.entries
    .filter((e) => e.message.startsWith(marker))
    .map((e) => {
      assert.ok(!e.message.includes('改后的说明') && !e.message.includes(rule))
      return JSON.parse(e.message.slice(marker.length))
    })
  const digest = createHash('sha256').update(description).digest('hex')
  const turns = identities.filter(
    (e) =>
      e.ownerId === fixture.owner &&
      e.descriptionSha256 === digest &&
      e.truncated &&
      e.descriptionChars === description.length,
  )
  assert.ok(turns.some((e) => e.conversationId === 'owner-desk-' + fixture.owner))
  assert.ok(
    turns.some(
      (e) =>
        /-(main|chat)$/.test(e.conversationId) &&
        e.memoryUsed.some((m) => m.id === 'M-1' && m.version === 1),
    ),
  )
  console.log('PASS 主聊天 MCP 提议、确认卡、名下交办只读和新交办身份与记忆回执（本地协议夹具）')
} catch (e) {
  console.error(
    await readFile(join(root, 'fixture-errors'), 'utf8').catch(() => ''),
    await s.page
      ?.locator('body')
      .innerText()
      .catch(() => ''),
  )
  throw e
} finally {
  await s.close()
  await rm(root, { recursive: true, force: true })
}
