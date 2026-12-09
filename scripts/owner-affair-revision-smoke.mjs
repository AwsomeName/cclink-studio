#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { firstUse, makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-revision-')
const s = await makeHome(root, 'revision')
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
  const env = { CODEX_HOME: root, PATH: bin + delimiter + process.env.PATH }
  const page = await s.launch(env)
  const space = await firstUse(s)
  await mkdir(join(space, '输出'))
  const setup = await page.evaluate(async () => {
    const { ownerDirectories: dirs, ownerProfiles } = window.cclinkStudio
    async function seed(name) {
      const { id: ownerId } = await ownerProfiles.create({
        name,
        duty: '',
        level: 'ask',
        roleRef: null,
        workspaceHome: { kind: 'personal' },
        avatar: { glyph: '研', color: 'blue' },
      })
      const a = await dirs.save(
        {
          id: crypto.randomUUID(),
          ownerId,
          title: name + '的交办',
          goal: '核对参数',
          sources: [],
          confirmed: false,
          updated: 1,
          attempt: null,
          run: null,
          issue: '',
          method: null,
          result: null,
          research: {
            phase: 'ready',
            docs: [],
            chat: [],
            log: [],
            report: null,
            plan: {
              scope: '本地资料',
              output: '简报',
              repos: ['test/test'],
              outcomes: [
                { text: '列结论', required: true },
                { text: '附列表', required: true },
              ],
            },
          },
        },
        0,
      )
      await dirs.confirm(a.id, a.directory.revision)
      return a
    }
    const own = await seed('修订员'),
      peer = await seed('其他人')
    return {
      revisionSmoke: true,
      owner: own.ownerId,
      id: own.id,
      peer: peer.id,
      path: own.directory.path,
    }
  })
  await writeFile(join(root, 'scenario.json'), JSON.stringify(setup))
  const otherProject = join(s.home, 'other-project')
  await mkdir(otherProject)
  await s.pickDirectory(otherProject)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator(`.project-strip-item[data-project-path="${otherProject}"][aria-current="page"]`)
    .first()
    .waitFor()
  const refused = await page.evaluate(
    ({ id, otherProject }) =>
      window.cclinkStudio.agent.sendMessage('ordinary-cross-project', {
        message: '查交办',
        workspaceRef: { kind: 'local', path: otherProject },
        resources: [
          {
            id: 'owner-affair:' + id,
            kind: 'owner-affair',
            label: '交办',
            ref: { type: 'owner-affair', affairId: id },
          },
        ],
      }),
    { id: setup.id, otherProject },
  )
  await page.getByRole('button', { name: '我的空间', exact: true }).first().click()
  await page.locator('.personal-diary-home').first().waitFor()
  assert.equal(refused.success, false)
  assert.deepEqual(refused.invalidAffairIds, [setup.id])
  assert.match(refused.error, /当前会话所属项目/)

  await page.reload()
  await page.getByRole('button', { name: 'Bot', exact: true }).click()
  const contact = page.locator('[data-owner-contact="' + setup.owner + '"]')
  await contact.click()
  const input = page.locator('[data-owner-desk] textarea.agent-input')
  await input.fill('名下进展怎样？')
  await input.press('Enter')
  await page.getByText('修订员的交办，待恢复', { exact: true }).waitFor({ timeout: 60000 })
  await contact.hover()
  await contact.getByRole('button', { name: '看修订员的看板' }).click()
  await page.locator('[data-affair-card="' + setup.id + '"] .own-card-affair-head').click()
  const discuss = page.getByRole('button', { name: '在主聊天中讨论/修订', exact: true })
  const read = () => page.evaluate((id) => window.cclinkStudio.ownerDirectories.get(id), setup.id)
  async function send(message, image = false) {
    await discuss.click()
    if (image) {
      await input.evaluate(async (field) => {
        const canvas = document.createElement('canvas')
        canvas.getContext('2d').fillText('验收图', 3, 14)
        const blob = await new Promise((resolve) => canvas.toBlob(resolve))
        const data = new DataTransfer()
        data.items.add(new File([blob], '验收图.png', { type: 'image/png' }))
        field.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        )
      })
      await page.locator('.agent-image-attachment img').waitFor()
    }
    await input.fill(message)
    await input.press('Enter')
  }
  assert.equal(await page.getByLabel('和 Bot 沟通').count(), 0)
  await page.evaluate((id) => {
    const { agent, ownerDirectories } = window.cclinkStudio
    agent.onRequestConfirmation(async (card) => {
      if (!card.guard?.startsWith('先暂停「')) return
      if (window.approvePause) {
        const live = await ownerDirectories.get(id)
        live.research.log.push('等待暂停确认时完成了一项核对')
        await ownerDirectories.save(live, live.directory.revision)
      }
      await agent.resolveToolConfirmation(card.id, window.approvePause === true, false)
    })
  }, setup.id)
  await page.evaluate((id) => {
    void window.cclinkStudio.ownerRuntime.research(id, false, false)
  }, setup.id)
  await page.waitForFunction(
    async (id) => (await window.cclinkStudio.agent.getStatus('owner-' + id + '-main')).busy,
    setup.id,
  )
  await send('修订第 2 条，增加可写目录')
  await page.getByText('请先在交办页暂停', { exact: true }).waitFor({ timeout: 60000 })
  assert.equal((await read()).directory.deskRevision, undefined)
  assert.ok(!(await read()).paused)
  assert.ok(await readFile(join(root, 'coordinator-started'), 'utf8'))
  assert.ok(
    await page.evaluate(
      async (id) => (await window.cclinkStudio.agent.getStatus('owner-' + id + '-main')).busy,
      setup.id,
    ),
  )
  await page.evaluate(() => {
    window.approvePause = true
  })
  await send('按图修订第 2 条，增加可写目录', true)
  const card = page.getByRole('region', { name: '主聊天修订提议' })
  await card.waitFor({ timeout: 60000 })
  assert.equal(await card.locator('del').first().innerText(), '附列表')
  assert.equal((await read()).research.plan.outcomes[1].text, '附列表')
  assert.deepEqual((await read()).writableSubdirs ?? [], [])
  assert.deepEqual(await card.locator('ins').allTextContents(), ['附图表', '输出', '按图说明'])
  const deskAsk = page.locator('[data-owner-desk] [data-desk-asks="1"]')
  await deskAsk.getByRole('button', { name: /找你的事/ }).click()
  await deskAsk.getByRole('button', { name: '采纳' }).click()
  await deskAsk.waitFor({ state: 'detached' })
  await card.waitFor({ state: 'detached' })
  const accepted = await read()
  assert.equal(accepted.research.plan.outcomes[1].text, '附图表')
  assert.deepEqual(accepted.writableSubdirs, ['输出'])
  assert.ok(accepted.paused)
  assert.ok(accepted.research.log.includes('等待暂停确认时完成了一项核对'))
  assert.equal(
    await page
      .locator('[data-owner-desk] .agent-resource-chip')
      .filter({ hasText: '修订员的交办' })
      .count(),
    0,
  )
  assert.equal(
    await page.evaluate(
      async (id) => (await window.cclinkStudio.agent.getStatus('owner-' + id + '-main')).busy,
      setup.id,
    ),
    false,
  )
  assert.match(await readFile(join(setup.path, '调度.md'), 'utf8'), /由主聊天提议、用户确认/)
  await send('另一个版本：移除目录并修订第 2 条')
  await card.getByRole('button', { name: '拒绝' }).click()
  await card.waitFor({ state: 'detached' })
  const rejected = await read()
  assert.deepEqual(rejected.writableSubdirs, accepted.writableSubdirs)
  assert.deepEqual(rejected.research.plan, accepted.research.plan)
  // Restart on the board, so no affair inspector has hydrated the legacy composer.
  await contact.hover()
  await contact.getByRole('button', { name: '看修订员的看板' }).click()
  await page.locator('[data-owner-board]').waitFor()
  await s.close()
  const statePath = join(s.profile, 'workspace-state.json')
  const state = JSON.parse(await readFile(statePath, 'utf8'))
  const legacy = 'owner-' + setup.id + '-main'
  const global = Object.values(state.workspaces).find(
    (snap) => !snap.workspacePath && snap.sections.agentConversations?.conversations?.[legacy],
  )
  assert.ok(global, 'missing persisted coordinating conversation')
  global.sections.agentConversations.conversations[legacy].input = '旧草稿第一行\n保留第二行'
  await writeFile(statePath, JSON.stringify(state))
  const restored = await s.launch(env)
  await restored.locator('[data-owner-board]').waitFor()
  await restored.evaluate(async (id) => {
    const { agent, ownerDirectories, ownerRuntime } = window.cclinkStudio
    agent.onExternalRun((run) => {
      if (run.conversationId === 'owner-' + id + '-main' && !run.failed)
        window.revisionExternalRun = true
    })
    await ownerDirectories.setPaused(id, null)
    window.revisionResearch = ownerRuntime.research(id, false, false)
  }, setup.id)
  await restored.waitForFunction(() => window.revisionExternalRun === true)
  await restored.evaluate(async (id) => {
    await window.cclinkStudio.ownerDirectories.setPaused(id, '你暂停了')
    await window.revisionResearch
  }, setup.id)
  await restored.locator('[data-affair-card="' + setup.id + '"] .own-card-affair-head').click()
  await restored.getByText('有未发送的交办草稿，可复制到主聊天', { exact: true }).click()
  assert.equal(
    await restored.locator('details[open] pre').filter({ hasText: '旧草稿第一行' }).innerText(),
    '旧草稿第一行\n保留第二行',
  )
  await restored.getByRole('button', { name: '清除这份草稿' }).click()
  await restored
    .getByText('有未发送的交办草稿，可复制到主聊天', { exact: true })
    .waitFor({ state: 'detached' })
  await s.close()
  const recordPath = join(setup.path, '.owner.json')
  const journal = JSON.parse(await readFile(recordPath, 'utf8'))
  journal.deskRevision = {
    id: crypto.randomUUID(),
    revision: journal.revision,
    expiresAt: Date.now() + 60000,
    changes: { remove: ['已移走的目录'] },
  }
  await writeFile(recordPath, JSON.stringify(journal))
  const reopened = await s.launch(env)
  await reopened.getByRole('button', { name: '在主聊天中讨论/修订', exact: true }).waitFor()
  const stale = reopened.getByRole('region', { name: '主聊天修订提议' })
  await stale.waitFor()
  assert.ok(await stale.getByRole('button', { name: '采纳' }).isDisabled())
  await stale.getByRole('button', { name: '拒绝' }).click()
  await stale.waitFor({ state: 'detached' })
  assert.deepEqual(
    JSON.parse(await readFile(recordPath, 'utf8')).record.writableSubdirs,
    accepted.writableSubdirs,
  )
  assert.equal(
    await reopened.getByText('有未发送的交办草稿，可复制到主聊天', { exact: true }).count(),
    0,
  )
  const cleared = JSON.parse(await readFile(statePath, 'utf8'))
  assert.equal(
    Object.values(cleared.workspaces).find(
      (snap) => !snap.workspacePath && snap.sections.agentConversations?.conversations?.[legacy],
    ).sections.agentConversations.conversations[legacy].input,
    '',
  )
  console.log(
    'PASS 跨项目引用拒绝、随发送卸载、确认中推进、等待暂停、损坏提议可拒绝、外部派工后旧草稿恢复/清除及重启（真实 Electron 与 MCP，离线模型夹具）',
  )
} catch (error) {
  console.error(
    await readFile(join(root, 'fixture-errors'), 'utf8').catch(() => ''),
    (
      await s.page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(-3800),
  )
  throw error
} finally {
  await s.close()
  await rm(root, { recursive: true, force: true })
}
