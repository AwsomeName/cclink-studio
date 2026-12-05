#!/usr/bin/env node
// Real Electron acceptance for the right panel's「会话 | Bot」switch
// (docs/design/right-channel-switch-2026-12-05): isolated home and profile, real main process.
//   pnpm exec electron-vite build --outDir .cache/right-channel-build && \
//     DIARY_BUILD=.cache/right-channel-build node scripts/right-channel-smoke.mjs
// No Owner runtime is needed: nothing is sent to a Bot.
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-right-channel-smoke-')
const s = await makeHome(root, 'channel')
const observed = []
const step = (name, detail = {}) => {
  observed.push({ name, ...detail })
  console.log('✓ ' + name)
}
const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const shot = (name) => s.page.screenshot({ path: join(root, name + '.png') })

try {
  const page = await s.launch()
  await firstUse(s)
  const workspace = page.locator('.agent-workspace').first()
  const channelOf = () => workspace.getAttribute('data-agent-channel')
  const pageOf = () => workspace.getAttribute('data-agent-navigation')
  const topbar = page.locator('.app-topbar-agent-actions')
  const sessionButton = topbar.locator('[data-agent-channel-button="session"]')
  const botButton = topbar.locator('[data-agent-channel-button="bot"]')

  // Make sure the right panel shows a chat: 当前会话 opens it when it is folded.
  if (!(await workspace.isVisible().catch(() => false)) || (await pageOf()) !== 'chat')
    await topbar.locator('.app-topbar-conversation-current').click()
  await workspace.waitFor()
  assert((await sessionButton.getAttribute('aria-pressed')) === 'true', '默认不是「会话」')
  await shot('1-session')
  step('1 顶栏右侧有「会话 | Bot」，默认在会话')

  // 2. No Bot yet: Bot shows the Bot list with a way to create one, on the list page.
  await botButton.click()
  await workspace.locator('[data-agent-channel-list="bot"]').waitFor()
  assert((await pageOf()) === 'list', '没有 Bot 时没有显示 Bot 列表')
  assert(await workspace.getByText('还没有 Bot').isVisible(), 'Bot 列表没有空态')
  await shot('2-no-bot-list')
  step('2 还没有 Bot：点「Bot」显示 Bot 列表和新建入口')

  // 3. 会话 on the list page shows this project's conversation list.
  await sessionButton.click()
  await workspace.getByRole('navigation', { name: '会话列表' }).waitFor()
  assert((await channelOf()) === 'session', '没回到会话')
  await topbar.locator('.app-topbar-conversation-current').click()
  await page.waitForFunction(
    () =>
      document.querySelector('.agent-workspace')?.getAttribute('data-agent-navigation') === 'chat',
  )
  step('3 列表页点「会话」显示本项目会话列表；「当前会话」回到对话')

  // 4. A draft in the project conversation, then a Bot.
  const draft = '这句草稿切到 Bot 再回来还在'
  const input = workspace.locator('textarea.agent-input').first()
  await input.fill(draft)
  // 新建 Bot lives in the Bot list: Bot shows the list (no Bot chat yet), then 新建一个.
  await botButton.click()
  await workspace.locator('[data-agent-channel-list="bot"]').waitFor()
  await workspace.getByRole('button', { name: '新建一个' }).click()
  const desk = workspace.locator('[data-owner-desk]')
  await desk.waitFor({ timeout: 20000 })
  const ownerId = await desk.getAttribute('data-owner-desk')
  await workspace.locator(`[data-owner-desk="${ownerId}"]`).waitFor()
  assert((await channelOf()) === 'bot', '没有切到 Bot 频道')
  assert((await botButton.getAttribute('aria-pressed')) === 'true', '「Bot」没有亮')
  await shot('4-bot-chat')
  step('4 在右栏 Bot 列表里新建 Bot，进入它的主聊天，「Bot」亮')

  // 5. 会话 returns to the project conversation with the draft intact.
  await sessionButton.click()
  await page.waitForFunction(
    () =>
      document.querySelector('.agent-workspace')?.getAttribute('data-agent-channel') === 'session',
  )
  assert(!(await workspace.locator('[data-owner-desk]').count()), '会话频道里还挂着 Bot 主聊天')
  assert((await input.inputValue()) === draft, '回到会话后草稿丢了')
  await shot('5-back-to-session')
  step('5 点「会话」回到刚才的对话，草稿还在')

  // 6. Bot again goes straight back to the same Bot chat.
  await botButton.click()
  await workspace.locator(`[data-owner-desk="${ownerId}"]`).waitFor()
  step('6 再点「Bot」直接回到上次的 Bot 主聊天')

  // 7. In the Bot channel, the top bar's 会话列表 shows 我的 Bot.
  await topbar.locator('.app-topbar-conversation-list').click()
  await workspace.locator('[data-agent-channel-list="bot"]').waitFor()
  assert(
    await workspace.locator(`[data-owner-contact="${ownerId}"]`).isVisible(),
    'Bot 列表里没有刚建的 Bot',
  )
  await shot('7-bot-list')
  step('7 在 Bot 频道点顶栏「会话列表」，右栏显示「我的 Bot」')

  // 8. In the Bot channel the top bar's 新建 is 新建 Bot: a second Bot, its main chat opens.
  const newButton = topbar.locator('.app-topbar-new')
  assert(
    (await newButton.getAttribute('aria-label')) === '新建 Bot',
    'Bot 频道里「新建」不是新建 Bot',
  )
  await newButton.click()
  await page.waitForFunction((first) => {
    const desk = document.querySelector('.agent-workspace [data-owner-desk]')
    return !!desk && desk.getAttribute('data-owner-desk') !== first
  }, ownerId)
  assert((await channelOf()) === 'bot', '新建 Bot 后不在 Bot 频道')
  assert((await pageOf()) === 'chat', '新建 Bot 后没有打开它的主聊天')
  await shot('8-new-bot')
  step('8 在 Bot 频道点「新建」，新建一个 Bot 并进入它的主聊天')

  // 9. In 会话 the same button starts a project conversation.
  await sessionButton.click()
  await page.waitForFunction(
    () =>
      document.querySelector('.agent-workspace')?.getAttribute('data-agent-channel') === 'session',
  )
  assert(
    (await newButton.getAttribute('aria-label')) === '新建会话',
    '会话频道里「新建」不是新建会话',
  )
  await newButton.click()
  await page.waitForFunction(() => {
    const el = document.querySelector('.agent-workspace')
    return (
      el?.getAttribute('data-agent-channel') === 'session' &&
      el?.getAttribute('data-agent-navigation') === 'chat' &&
      el.querySelector('textarea.agent-input')?.value === ''
    )
  })
  step('9 在会话频道点「新建」，新建本项目对话')

  // 10. Folded right panel: the switch still opens it on the chosen side.
  await topbar.locator('.app-topbar-conversation-current').click()
  await workspace.waitFor({ state: 'detached' })
  await botButton.click()
  await page.locator('.agent-workspace [data-owner-desk]').waitFor()
  await shot('10-reopen-on-bot')
  step('10 右栏收起时点顶栏「Bot」，右栏展开并显示 Bot 主聊天')

  await writeFile(join(root, 'result.json'), JSON.stringify({ ok: true, observed }, null, 2))
  console.log(JSON.stringify({ ok: true, root }))
  await s.close()
  if (!process.env.KEEP_SMOKE) await rm(root, { recursive: true, force: true })
} catch (error) {
  await writeFile(
    join(root, 'result.json'),
    JSON.stringify({ ok: false, error: String(error), observed }, null, 2),
  )
  await s.fail(error).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: String(error), root }))
  process.exitCode = 1
}
