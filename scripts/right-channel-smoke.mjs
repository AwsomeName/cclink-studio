#!/usr/bin/env node
// Topbar and conversation navigation in an isolated Electron profile.
import assert from 'node:assert/strict'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-right-channel-smoke-')
const s = await makeHome(root, 'channel', { browserAutomationMode: 'legacy-cdp' })
const observed = []
const step = (name, detail = {}) => {
  observed.push({ name, ...detail })
  console.log('✓ ' + name)
}

try {
  const page = await s.launch()
  await firstUse(s, { disableAutomation: true })
  const workspace = page.locator('.agent-workspace').first()
  assert(
    !(await page.locator('[data-agent-channel-button]').count()),
    '顶栏仍有会话 | Bot 频道切换',
  )
  const topList = page.getByRole('button', { name: '项目 Bot', exact: true })
  const toolbar = page.locator('.app-topbar-right')
  for (const selector of [
    '[aria-label="项目 Bot"] + .app-topbar-agent-actions',
    '.app-topbar-conversation-list + .app-topbar-conversation-current + .app-topbar-new',
    '.app-topbar-settings ~ .cclink-account-trigger',
    '.wx-entry',
  ]) {
    assert(await toolbar.locator(selector).isVisible(), '顶栏分组或按钮顺序错误 ' + selector)
  }
  const originalSize = await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].getContentSize(),
  )
  for (const width of [740, 900, 1100, originalSize[0]]) {
    await s.app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      [width, originalSize[1]],
    )
    await page.waitForFunction((w) => innerWidth === w, width)
    assert(
      await toolbar.evaluate((bar) => {
        const buttons = Array.from(bar.querySelectorAll('button')).filter(
          (b) => b.getClientRects().length,
        )
        let last = bar.getBoundingClientRect().left
        return buttons.every((button) => {
          const { left, right, width, height } = button.getBoundingClientRect()
          const fits = left >= last && right <= innerWidth && width >= 24 && height >= 24
          last = right
          return fits
        })
      }),
      '顶栏按钮遮挡或超出窗口 ' + width,
    )
  }
  await toolbar.locator('.cclink-account-trigger').focus()
  await page.keyboard.press('Tab')
  assert(await topList.isDisabled(), '我的空间应禁用项目 Bot')
  assert(
    await toolbar
      .locator('.app-topbar-conversation-list')
      .evaluate((el) => el === document.activeElement),
    '键盘应跳过禁用的项目 Bot',
  )
  step('微信、设置、账号在 Bot 和对话之前，键盘顺序一致，紧凑窗口下保持独立点击区域')
  await page.locator('.app-topbar-conversation-list').click()
  const sessions = workspace.getByRole('navigation', { name: '项目会话列表' })
  await sessions.getByText('项目会话列表', { exact: true }).waitFor()
  assert(
    !(await sessions.locator('[data-conversation-id^="owner-"]').count()),
    '项目会话列表含 Bot 主聊天',
  )
  await page.locator('.app-topbar-new').click()
  await workspace.locator('.conversation-edit-title').waitFor()
  step('项目会话列表排除 Bot 主聊天，顶栏新建仍打开普通会话')

  const chatButton = toolbar.locator('.app-topbar-conversation-current')
  const listButton = toolbar.locator('.app-topbar-conversation-list')
  for (const entry of [toolbar.locator('.app-topbar-settings'), toolbar.locator('.wx-entry')]) {
    for (const target of [chatButton, listButton]) {
      if ((await target.getAttribute('aria-pressed')) !== 'true') await target.click()
      const content =
        target === chatButton ? workspace.locator('.conversation-edit-title') : sessions
      await content.waitFor()
      await entry.click()
      if (await entry.evaluate((el) => el.classList.contains('app-topbar-settings'))) {
        // ADR 0094 gives Settings its own Agent. Return to the project before
        // checking the original conversation/list selection.
        await page.locator('.settings-nav-item').first().waitFor()
        await page.getByRole('button', { name: '返回工作台', exact: true }).click()
        await page.locator('.settings-nav-item').first().waitFor({ state: 'hidden' })
        await page.locator('#workspace-sidebar').waitFor()
        // The project restores chat mode. Reopen its transient list on demand.
        if ((await target.getAttribute('aria-pressed')) !== 'true') await target.click()
      } else {
        await content.waitFor({ state: 'hidden' })
        assert((await target.getAttribute('aria-pressed')) === 'false', '后台面板仍显示选中')
        await target.click()
      }
      await content.waitFor()
      assert((await target.getAttribute('aria-pressed')) === 'true', '返回时误收起原面板')
    }
    await chatButton.click()
  }
  step('从设置和微信直接返回对话或列表，保持目标面板展开')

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
