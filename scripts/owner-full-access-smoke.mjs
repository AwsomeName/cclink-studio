#!/usr/bin/env node
// ADR 0055 acceptance in real Electron: a full-access Bot in the default Studio mode runs
// ordinary shell commands (pipes, network, outside paths, longer than 50 s) without a card.
// Only the Codex app-server/model replies are a fixture; commands run for real.
import assert from 'node:assert/strict'
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { makeHome, makeRoot, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-full-')
const s = await makeHome(root, 'bot')
const server = createServer((_req, res) => res.end('pong'))
await new Promise((done) => server.listen(0, '127.0.0.1', done))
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
  await writeFile(join(project, 'AGENTS.md'), 'DESK_PROJECT_RULE')
  await writeFile(join(dirname(project), '保留.md'), 'keep')
  await writeFile(facts, JSON.stringify({ project, port: server.address().port }))
  const bot = await page.evaluate(async () => {
    await window.cclinkStudio.agent.setPermissionMode('auto-except-destructive')
    return window.cclinkStudio.ownerProfiles.create({
      name: '运维员',
      level: 'full',
      workspaceHome: { kind: 'personal' },
      roleRef: null,
      duty: '运维',
      avatar: { glyph: '运', color: 'blue' },
    })
  })
  await page.reload()
  await page.evaluate(() => {
    window.__fullAccessCards = []
    window.cclinkStudio.agent.onRequestConfirmation((card) => {
      window.__fullAccessCards.push(card)
      void window.cclinkStudio.agent.resolveToolConfirmation(card.id, false, false)
    })
  })
  await page.getByRole('button', { name: 'Bot', exact: true }).click()
  await page.locator('[data-owner-contact="' + bot.id + '"]').click()
  const desk = page.locator('[data-owner-desk]')
  const started = Date.now()
  await desk.locator('textarea:visible').last().fill('FULL_ACCESS_DESK')
  await desk.locator('[data-agent-action="send"]:visible').last().click()
  await desk
    .getByText(/FULL_ACCESS_DESK_OK/)
    .last()
    .waitFor({ timeout: 180_000 })
  assert.equal(await readFile(join(project, '外部', 'full.txt'), 'utf8'), 'full')
  assert.equal((await readFile(join(project, '外部', 'count.txt'), 'utf8')).trim(), '4')
  assert.equal(await readFile(join(project, 'net.txt'), 'utf8'), 'pong')
  assert.equal(await readFile(join(project, '上级.txt'), 'utf8'), 'keep')
  assert.equal(await readFile(join(project, 'slept.txt'), 'utf8'), 'slept')
  assert.ok(Date.now() - started > 52_000)
  assert.deepEqual(await page.evaluate(() => window.__fullAccessCards), [])
  console.log(
    '✓ 默认权限模式下，完全访问的 Bot 主聊天无确认地运行了管道、联网、项目外读取和超过 50 秒的命令',
  )
} catch (e) {
  if (s.page) console.error((await s.page.locator('body').innerText()).slice(-2500))
  throw e
} finally {
  server.close()
  await s.close()
  await rm(root, { force: true, recursive: true })
}
