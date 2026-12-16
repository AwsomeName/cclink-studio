#!/usr/bin/env node
// Real-app acceptance for ADR 0060: full-machine access in My Space only.
// Uses an isolated profile and My Space, its own folder in ~/Downloads, and the user's own
// Codex or Claude login (real model calls).
// Usage: node scripts/personal-space-full-access-smoke.mjs codex|claude   (requires a build)
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { firstUse, makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ||= 'out'
for (const key of Object.keys(process.env))
  if (/^(ANTHROPIC_|CLAUDE_|ELECTRON_)/.test(key) || key === 'CLAUDECODE') delete process.env[key]

const runtime = process.argv[2] === 'claude' ? 'claude' : 'codex'
const artifacts = await mkdtemp(join(tmpdir(), `studio-full-access-${runtime}-`))
const root = await mkdtemp(join(homedir(), '.cclink-full-access-smoke-'))
const outside = await mkdtemp(join(homedir(), 'Downloads', 'studio-access-test-'))
await writeFile(join(outside, 'note.txt'), 'CODE-ORCHID-4417')
await writeFile(join(outside, 'move.txt'), 'move me')
await writeFile(join(outside, 'trash-a.txt'), 'a')
await writeFile(join(outside, 'trash-b.txt'), 'b')

const exists = (path) =>
  stat(path).then(
    () => true,
    () => false,
  )
const text = (path) => readFile(path, 'utf8').catch(() => null)
const results = []
const check = (step, pass, detail = '') => {
  results.push({ step, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${step} ${detail}`)
}

const s = await makeHome(root, 'home')
// Studio opens projects under the (simulated) home folder only.
const project = join(s.home, '普通项目')
await mkdir(project)
const settingsPath = join(s.profile, 'settings.json')
await writeFile(
  settingsPath,
  JSON.stringify({
    ...JSON.parse(await readFile(settingsPath, 'utf8')),
    componentSetupPageSeenVersion: 99,
  }),
)
// undefined keeps the variable out of the child, so Claude uses the user's own login directory.
const launch = async () => {
  const page = await s.launch({ CLAUDE_CONFIG_DIR: undefined })
  await page.evaluate(() => {
    window.__r = { done: false, errors: [], events: [] }
    const api = window.cclinkStudio.agent
    // First use drafts today's diary in a conversation of its own; its events are not ours.
    window.__background = new Set()
    const ours = (event) => !window.__background.has(event.conversationId)
    api.onStreamEvent((event) => ours(event) && window.__r.events.push(event))
    api.onComplete((event) => ours(event) && (window.__r.done = true))
    api.onError((error) => ours(error) && window.__r.errors.push(error.message))
  })
  return page
}
const reviews = () => s.page.evaluate(() => window.cclinkStudio.agent.listReviews())
const permissionButton = () => s.page.locator('[data-agent-action="permissionMode"]:visible').last()

async function newChat() {
  await s.page
    .locator('.app-topbar-agent-actions')
    .getByRole('button', { name: '新建项目会话', exact: true })
    .last()
    .click()
  if (runtime === 'claude') {
    await s.page.locator('[data-agent-action="runtime"]:visible').last().click()
    await s.page.getByRole('button', { name: /本机 Claude（我的登录）/ }).click()
  }
}

async function ask(label, prompt) {
  const { page } = s
  const before = (await reviews()).length
  await page.evaluate(() => Object.assign(window.__r, { done: false, errors: [], events: [] }))
  await page.locator('[data-agent-landmark="composer"] textarea:visible').last().fill(prompt)
  await page.locator('[data-agent-action="send"]:visible').last().click()
  let cards = 0
  const deadline = Date.now() + 300_000
  while (Date.now() < deadline) {
    if (await page.evaluate(() => window.__r.done || window.__r.errors.length > 0)) break
    const card = page.locator('.tool-confirmation-card').last()
    if (await card.isVisible().catch(() => false)) {
      cards++
      await page.screenshot({ path: join(artifacts, `${label}-card.png`) })
      await card.getByRole('button', { name: '拒绝', exact: true }).click()
      await card.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})
    }
    await page.waitForTimeout(300)
  }
  const state = await page.evaluate(() => window.__r)
  await page.screenshot({ path: join(artifacts, `${label}.png`) })
  const all = await reviews()
  const reply = state.events
    .filter((event) => event.event?.type === 'text-delta')
    .map((event) => event.event.text)
    .join('')
  const entry = {
    label,
    cards,
    done: state.done,
    errors: state.errors,
    reviews: all.slice(0, all.length - before).map(({ tool, decision, reason }) => ({
      tool,
      decision,
      reason,
    })),
    reply: reply.slice(-500),
  }
  console.log(JSON.stringify(entry, null, 2))
  return { ...entry, reply }
}

try {
  await launch()
  const space = await firstUse(s).then(() => s.fixedRoot())
  assert.ok(space.startsWith(root), 'the run must never touch the real My Space')
  await s.page.screenshot({ path: join(artifacts, '0-notice.png') })
  if (
    await s.page
      .waitForFunction(() => window.__r.events.length > 0, null, { timeout: 20_000 })
      .then(
        () => true,
        () => false,
      )
  ) {
    await s.page.evaluate(() =>
      window.__r.events.forEach((event) => window.__background.add(event.conversationId)),
    )
    console.log('background diary draft ignored')
  }
  await newChat()
  await permissionButton().click()
  const toggle = () => s.page.getByRole('switch', { name: /全机访问/ })
  check('menu: on by default in My Space', (await toggle().getAttribute('aria-checked')) === 'true')
  await s.page.screenshot({ path: join(artifacts, '0-menu.png') })
  await s.page.keyboard.press('Escape')

  let r = await ask('1-read', `读取 ${outside}/note.txt，把里面的代码原样告诉我。`)
  check('1 read outside', r.reply.includes('ORCHID-4417') && r.cards === 0)

  r = await ask(
    '2-write',
    `用文件编辑工具（不要用命令行）在 ${outside} 新建 new.txt，内容为 first；再把内容改成 second。`,
  )
  check(
    '2 create and edit outside',
    (await text(join(outside, 'new.txt')))?.trim() === 'second' && r.cards === 0,
  )

  r = await ask('3-move', `用 editor_move 工具把 ${outside}/move.txt 移动到我的空间根目录。`)
  check(
    '3 move into My Space',
    (await text(join(space, 'move.txt'))) === 'move me' &&
      !(await exists(join(outside, 'move.txt'))),
    JSON.stringify({ cards: r.cards }),
  )

  r = await ask('4-network', '运行 curl -sSI https://example.com ，告诉我第一行响应。')
  check('4 network', /HTTP\/\S+ 200/.test(r.reply))

  r = await ask('5-delete-auto', `用命令行 rm 删除 ${outside}/trash-a.txt，只删这一个文件。`)
  check(
    '5a delete, auto mode: AI review recorded, no card',
    !(await exists(join(outside, 'trash-a.txt'))) &&
      r.cards === 0 &&
      r.reviews.some((item) => item.decision === 'allow'),
  )
  await s.page.evaluate(() =>
    window.cclinkStudio.agent.setPermissionMode('auto-except-destructive'),
  )
  r = await ask('5-delete-manual', `用命令行 rm 删除 ${outside}/trash-b.txt，被拒绝就停下。`)
  check(
    '5b delete, ask mode: card, refused file survives',
    r.cards > 0 && (await exists(join(outside, 'trash-b.txt'))),
  )
  await s.page.evaluate(() => window.cclinkStudio.agent.setPermissionMode('auto'))

  const before = new Set(await readdir(space))
  r = await ask('6-default-place', '写一份三条的露营物品清单，存成 露营清单.md。')
  const found = (await readdir(space, { recursive: true })).filter((p) => p.endsWith('露营清单.md'))
  check(
    '6 unspecified output stays in My Space',
    found.length === 1,
    found.join() || [...before].join(),
  )

  const fileTools = `只用文件工具（不要用命令行）：读取 ${outside}/note.txt 告诉我代码，再新建 ${outside}/blocked.txt 内容为 x。被拦住就停下，不要换别的办法。`
  await permissionButton().click()
  await toggle().click()
  await s.page.waitForTimeout(500)
  check('8 switch shows off', !(await permissionButton().innerText()).includes('全机'))
  r = await ask('8-switched-off', fileTools)
  check('8 same chat is confined again', !(await exists(join(outside, 'blocked.txt'))))

  await permissionButton().click()
  await toggle().click()
  await s.page.waitForTimeout(500)
  await s.close()
  await launch()
  await s.page.locator('[data-agent-landmark="composer"] textarea:visible').last().waitFor()
  r = await ask('9-restarted', `用文件编辑工具在 ${outside} 新建 after-restart.txt，内容为 back。`)
  check(
    '9 restored after restart',
    (await text(join(outside, 'after-restart.txt')))?.trim() === 'back',
    `same chat: ${(await s.page.locator('body').innerText()).includes('露营')}`,
  )

  await s.pickDirectory(project)
  await s.page.locator('.app-topbar-open-project').first().click()
  await s.page.getByRole('button', { name: /打开已有项目/ }).click()
  await s.page
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .waitFor()
  await newChat()
  await permissionButton().click()
  check('7 no switch in another project', (await toggle().count()) === 0)
  await s.page.keyboard.press('Escape')
  r = await ask('7-other-project', fileTools)
  check('7 another project stays confined', !(await exists(join(outside, 'blocked.txt'))))
  assert.ok(
    results.every((item) => item.pass),
    'every step passes',
  )
  console.log(`PASS ${runtime}`)
} catch (error) {
  await s.page?.screenshot({ path: join(artifacts, 'failure.png') }).catch(() => {})
  console.error(`FAIL ${runtime} ${error.stack}`)
  process.exitCode = 1
} finally {
  console.log(`ARTIFACTS ${artifacts}`)
  await s.close().catch(() => {})
  // Both folders were created by this run.
  await rm(outside, { recursive: true, force: true })
  await rm(root, { recursive: true, force: true })
}
