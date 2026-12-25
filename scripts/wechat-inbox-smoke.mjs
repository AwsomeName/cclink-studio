// Real local workbench. No connection to a personal account, no wx executable or sample messages.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

await mkdir('.cache', { recursive: true })
const root = await mkdtemp(resolve('.cache/inbox-check-'))
console.log('Temporary directory', root)
let session
try {
  process.env.DIARY_BUILD = join(root, 'build')
  execFileSync(
    resolve('node_modules/.bin/electron-vite'),
    ['build', '--outDir', process.env.DIARY_BUILD],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  )
  session = await makeHome(root, 'studio', { browserAutomationMode: 'legacy-cdp' })
  const page = await session.launch({
    HOME: session.home,
    CODEX_HOME: join(root, 'codex'),
    TMPDIR: root,
  })
  await firstUse(session, { disableAutomation: true })
  await session.app.evaluate(({ dialog }) => {
    dialog.wechatChooserRequests = 0
    dialog.showOpenDialog = async () => {
      dialog.wechatChooserRequests++
      return { canceled: true, filePaths: [] }
    }
  })
  const entry = page
    .locator('.app-topbar-right')
    .getByRole('button', { name: '个人微信', exact: true })
  const inbox = page.locator('#studio-wechat-page')
  const checkPage = async () => {
    await inbox.getByRole('button', { name: '前往设置', exact: true }).waitFor()
    assert.equal(await entry.getAttribute('aria-expanded'), 'true')
    assert.equal(await page.locator('.main-area:visible').count(), 0)
    assert.equal(await inbox.count(), 1)
    assert.equal(await page.locator('[data-workbench-tab-id]:visible').count(), 0)
  }
  const snapshot = () =>
    page
      .locator('[data-workbench-tab-id]')
      .evaluateAll((items) =>
        items.map((el) => [el.dataset.workbenchTabId, el.classList.contains('active')]),
      )
  await entry.waitFor()
  assert.equal(
    await page.locator('#workspace-sidebar [aria-controls="studio-wechat-page"]').count(),
    0,
  )
  assert.ok(await entry.evaluate((e) => e.nextElementSibling?.matches('.app-topbar-settings')))
  assert.match(await entry.getAttribute('title'), /未连接/)
  const nav = page.locator('[data-project-nav-button]')
  if ((await nav.getAttribute('aria-pressed')) !== 'true') await nav.click()
  await nav.click()
  const collapsed = page.locator('#workspace-sidebar.collapsed')
  await collapsed.waitFor({ state: 'attached' })
  await entry.click()
  await checkPage()
  await entry.click()
  await inbox.waitFor({ state: 'hidden' })
  assert.equal(await entry.getAttribute('aria-expanded'), 'false')
  assert.equal(await collapsed.count(), 1)
  await nav.click()
  await page.locator('.tab-create-plus-button:visible').first().click()
  const markdown = page.getByRole('menuitem', { name: 'Markdown', exact: true })
  await markdown.waitFor()
  assert.equal(await page.getByRole('menuitem', { name: '个人微信', exact: true }).count(), 0)
  await markdown.click()
  const editor = page.locator('.markdown-editor-wrapper .ProseMirror:visible').last()
  await editor.click()
  await page.keyboard.type('preserve this draft')
  const initial = await snapshot()
  assert.ok(initial.length)
  await entry.click()
  await checkPage()
  await inbox.getByRole('button', { name: '返回工作台', exact: true }).click()
  await editor.waitFor()
  assert.match(await editor.innerText(), /preserve this draft/)
  assert.deepEqual(await snapshot(), initial)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+p' : 'Control+Shift+p')
  await page.locator('.command-palette-text').fill('个人微信')
  await page.locator('.command-palette-label').filter({ hasText: '个人微信' }).first().click()
  await checkPage()
  await page.keyboard.press('Escape')
  await inbox.waitFor({ state: 'hidden' })
  await editor.waitFor()
  assert.match(await editor.innerText(), /preserve this draft/)
  assert.deepEqual(await snapshot(), initial)
  await entry.click()
  await checkPage()
  await inbox.getByRole('button', { name: '前往设置', exact: true }).click()
  const settings = page.locator('.settings-content[data-section="personal-wechat"]')
  const checkSettings = async () => {
    await settings.getByRole('button', { name: '重新检查' }).waitFor()
    assert.equal(await settings.locator('input[type=file]').count(), 0)
    assert.equal(
      await settings.getByRole('button', { name: /选择程序|选择文件|选择 wx/ }).count(),
      0,
    )
    assert.equal(await settings.getByRole('status').innerText(), '未连接')
    assert.equal(await page.locator('.settings-nav-item.active').innerText(), '个人微信')
    assert.equal(await inbox.isVisible(), false)
  }
  await checkSettings()
  await settings.getByRole('button', { name: '重新检查' }).click()
  await checkSettings()
  await page.keyboard.press('Escape')
  await editor.waitFor()
  await page.locator('.app-topbar-settings').click()
  await page.locator('.settings-nav').getByRole('button', { name: '个人微信', exact: true }).click()
  await checkSettings()
  await page.getByPlaceholder('搜索设置', { exact: true }).fill('wechat')
  await page.locator('.settings-search-result').filter({ hasText: '个人微信' }).click()
  await checkSettings()
  await page
    .locator('.studio-settings-center-header')
    .getByRole('button', { name: '返回工作台' })
    .click()
  await editor.waitFor()
  assert.match(await editor.innerText(), /preserve this draft/)
  assert.deepEqual(await snapshot(), initial)
  const expired = await page.evaluate(
    (handle) => window.cclinkStudio.wechat.inbox({ action: 'sessions', handle }),
    randomUUID(),
  )
  assert.equal(expired.kind, 'error')
  assert.equal(expired.disconnected, true)
  const denied = await page.evaluate(() =>
    window.cclinkStudio.wechat.inbox({ action: 'connect', browse: true, path: '/bin/false' }),
  )
  assert.equal(denied.kind, 'error')
  assert.equal(await session.app.evaluate(({ dialog }) => dialog.wechatChooserRequests), 0)
  assert.equal(await page.locator('.wx-inbox article').count(), 0)
  console.log(
    'PASS: settings, no file picker, recheck, top bar only, collapsed sidebar, toggle, no Tab or plus entry, button and Esc return to the same draft, command palette, unauthorized request denied, arbitrary path denied, no sample messages',
  )
} finally {
  try {
    await session?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
    assert.equal(await stat(root).catch(() => null), null)
  }
}
