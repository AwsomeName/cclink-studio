// Run against an isolated build. Only CCLINK_TEST_YOU_FREE=1 sends a public query to You.com.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
import { closeFirstUseDialog } from './first-use-dialog.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-search-profile-')))
console.log('Search smoke profile', root)
let session
try {
  session = await makeHome(root, 'isolated', {
    background: true,
    browserAutomationMode: 'legacy-cdp',
    launchTimeout: 30000,
  })
  const page = await session.launch({ HOME: session.home, CODEX_HOME: join(root, 'codex') })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const status = async () =>
    page.evaluate(async () => {
      const r = await window.cclinkStudio.webSearch.getStatus()
      if (!r.success) throw Error(r.error)
      return r.data
    })
  await closeFirstUseDialog(page)
  await session.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1400, 960),
  )
  const project = join(session.home, 'search-example')
  await mkdir(project)
  await session.pickDirectory(project)
  await button('新建或打开项目').click()
  await page
    .getByRole('button', { name: /打开已有项目/ })
    .first()
    .click()
  await page
    .locator('.project-strip-item[data-project-path="' + project + '"]')
    .first()
    .waitFor()
  await button('Studio 设置').click()
  await page.locator('.settings-nav-item').filter({ hasText: '联网搜索' }).click()
  const rows = page.locator('.ws-row')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 5)
  assert.equal((await status()).state, 'disabled')
  await page.getByLabel('Exa API Key').fill('fixture-not-submitted')
  assert.equal((await status()).providers.find((r) => r.id === 'exa').configured, false)
  await page.getByLabel('Exa API Key').fill('')
  if (process.env.CCLINK_TEST_YOU_FREE === '1') {
    const you = rows.filter({ hasText: 'You.com' })
    await you.getByRole('button', { name: '验证启用' }).click()
    await page
      .locator('.search-config [role=status],.search-config [role=alert]')
      .waitFor({ timeout: 65000 })
    assert.equal(await you.getByText('已启用', { exact: true }).count(), 1)
    const s = await status()
    assert.equal(s.usage.byProvider.you.fetch, 1)
    assert.equal(s.usage.byProvider.you.search, 1)
    assert.equal(s.state, 'ready')
    await you.getByRole('switch').click()
    await you.getByText('已停用', { exact: true }).waitFor()
    assert.equal((await status()).state, 'disabled')
    await you.getByRole('switch').click()
    await you.getByText('已启用', { exact: true }).waitFor()
    console.log('PASS live keyless verification, disable and re-enable')
  }
  await button('上移 You.com').click()
  await page.getByRole('button', { name: /并发搜索/ }).click()
  await page.getByLabel('并发上限').selectOption('3')
  await button('保存全局设置').click()
  await page.getByText('全局搜索设置已保存').waitFor()
  const policy = (await status()).policy
  assert.equal(policy.strategy, 'parallel')
  assert.equal(policy.concurrency, 3)
  assert.equal(policy.order[0], 'you')
  await button('问 Agent').click()
  await page.locator('.ws-agent .agent-workspace').waitFor()
  assert.equal(await page.locator('.agent-workspace').count(), 1)
  await button('收起 ×').click()
  await page.locator('.ws-agent').waitFor({ state: 'hidden' })
  if (process.env.SEARCH_SMOKE_SCREENSHOT)
    await page.screenshot({ path: process.env.SEARCH_SMOKE_SCREENSHOT })
  await session.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1000, 800),
  )
  await page.waitForFunction(() => innerWidth <= 1000)
  assert.equal(
    await page.locator('.search-config').evaluate((el) => el.scrollWidth <= el.clientWidth + 2),
    true,
  )
  await page.locator('.settings-nav-item').filter({ hasText: '模型用量' }).click()
  await page.locator('.web-search-usage').waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'PASS five rows, isolated key draft, persisted policy and priority, Agent drawer, narrow layout, usage',
  )
} catch (e) {
  if (session?.page)
    console.error(
      (
        await session.page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 1300),
    )
  throw e
} finally {
  await session?.close().catch(() => {})
  await rm(root, { recursive: true, force: true })
}
