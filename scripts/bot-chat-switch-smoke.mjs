// Run with DIARY_BUILD pointing to the isolated electron-vite build.
import assert from 'node:assert/strict'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { firstUse, makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-bot-chat-')
const session = await makeHome(root, 'switch', {
  browserAutomationMode: 'legacy-cdp',
  background: true,
})
try {
  const page = await session.launch()
  const personal = await firstUse(session)
  const bar = page.locator('.app-topbar-right')
  const bot = bar.getByRole('button', { name: 'Bot 面板', exact: true })
  const chat = bar.locator('.app-topbar-conversation-current')
  const list = bar.locator('.app-topbar-conversation-list')
  const panel = page.locator('.agent-workspace:visible')
  const input = panel.locator('textarea.agent-input:visible')
  const draft = '回到这条普通会话'
  async function check(expected, expectedDraft = draft) {
    if (expected === bot) await panel.locator('[data-owner-desk]').waitFor()
    if (expected === chat) {
      await panel.locator('.conversation-edit-title').waitFor()
      assert.equal(await input.inputValue(), expectedDraft)
    }
    if (expected === list) await panel.locator('.agent-navigation-list').waitFor()
    if (!expected) await panel.waitFor({ state: 'hidden' })
    for (const button of [bot, chat, list]) {
      assert.equal(await button.getAttribute('aria-pressed'), String(button === expected))
    }
  }

  await bar.locator('.app-topbar-new').click()
  await input.fill(draft)
  await list.click()
  const rows = panel.locator('.session-sidebar-row')
  const original = await panel
    .locator('.session-sidebar-row.active')
    .getAttribute('data-conversation-id')
  assert.ok(original)
  await bar.locator('.app-topbar-new').click()
  await input.fill('新会话不应盖掉之前的选择')
  await list.click()
  const count = await rows.count()
  assert.ok(count >= 2)
  await panel.locator(`[data-conversation-id="${original}"]`).click()
  await check(chat)
  await bar.locator('.app-topbar-bot-new').click()
  await check(bot)
  const desk = panel.locator('[data-owner-desk]')
  const botId = await desk.getAttribute('data-owner-desk')
  await input.fill('Bot 自己的草稿')
  await chat.click()
  await check(chat)
  console.log('✓ 多会话中从 Bot 回到原先选中的较早会话，保留原草稿')

  await bot.click()
  await check(bot)
  assert.equal(await input.inputValue(), 'Bot 自己的草稿')
  await bot.click()
  await check(null)
  await chat.click()
  await check(chat)
  console.log('✓ 再点 Bot 收起，两个按钮都熄灭，点对话恢复原会话')

  for (const entry of [list, bar.locator('.app-topbar-settings'), bar.locator('.wx-entry')]) {
    await bot.click()
    await check(bot)
    await entry.click()
    await check(entry === list ? list : null)
    await chat.click()
    await check(chat)
  }
  await chat.click()
  await check(null)
  await bot.click()
  await check(bot)
  console.log('✓ 会话列表、设置和微信返回普通对话，收起对话后也能打开 Bot')
  await list.click()
  await check(list)
  assert.equal(await rows.count(), count)
  assert.equal(await panel.locator('[data-conversation-id^="owner-"]').count(), 0)
  await chat.click()
  await check(chat)
  for (const entry of [bar.locator('.app-topbar-settings'), bar.locator('.wx-entry')]) {
    for (const target of [chat, bot, list]) {
      if ((await target.getAttribute('aria-pressed')) !== 'true') await target.click()
      await check(target)
      await entry.click()
      await check(null)
      await target.click()
      await check(target)
    }
  }
  await chat.click()
  await check(chat)
  console.log('✓ 未额外新建会话，项目列表排除 Bot，设置和微信返回原面板保持展开')

  const project = join(session.home, '另一个项目')
  await mkdir(project)
  await session.pickDirectory(project)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  const tab = (path) => page.locator(`.project-strip-item[data-project-path="${path}"]`)
  await tab(project).and(page.locator('[aria-current="page"]')).waitFor()
  await bar.locator('.app-topbar-new').click()
  const other = '另一个项目的草稿'
  await input.fill(other)
  await bar.locator('.app-topbar-bot-new').click()
  await check(bot)
  assert.notEqual(await desk.getAttribute('data-owner-desk'), botId)
  await chat.click()
  await check(chat, other)
  await tab(personal).click()
  await tab(personal).and(page.locator('[aria-current="page"]')).waitFor()
  await bot.click()
  await check(bot)
  assert.equal(await desk.getAttribute('data-owner-desk'), botId)
  await chat.click()
  await check(chat)
  console.log('✓ 我的空间和另一个本地项目分别恢复自己的 Bot 和普通对话')

  // 同一事件循环内连点，确保第二次点击早于 Bot 的异步项目查询返回。
  await bar.evaluate((el) => {
    el.querySelector('[aria-label="Bot 面板"]').click()
    el.querySelector('.app-topbar-conversation-current').click()
  })
  await page.evaluate((id) => window.cclinkStudio.ownerProfiles.deskPath(id), botId)
  assert.equal(await chat.getAttribute('aria-pressed'), 'true', '快速切回对话时误收起了面板')
  await check(chat)
  console.log('✓ 快速连点 Bot 和对话时，以最后一次点击为准')
} finally {
  await session.close()
  await rm(root, { recursive: true, force: true })
}
