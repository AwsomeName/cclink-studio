// DIARY_BUILD=<electron-vite output> node scripts/settings-resume-smoke.mjs
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { firstUse, makeHome } from './diary-acceptance-lib.mjs'

const root = await mkdtemp(join(tmpdir(), 'studio-settings-resume-'))
console.log('Isolated test profile', root)
let session
try {
  session = await makeHome(root, 'test', { background: true, browserAutomationMode: 'legacy-cdp' })
  const bin = join(root, 'bin')
  await mkdir(bin)
  for (const name of ['codex', 'claude', 'agy', 'opencode'])
    await writeFile(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const env = { HOME: session.home, PATH: bin + ':' + process.env.PATH }
  let page = await session.launch(env)
  await firstUse(session)
  const toggle = () => page.locator('.app-topbar-settings').click()
  const back = () => page.locator('#studio-settings-page header button').first().click()
  const select = (label) => page.locator('.settings-nav-item').filter({ hasText: label }).click()
  const check = async (section) => {
    await page.locator(`.settings-content[data-section="${section}"]`).waitFor()
    assert(
      await page.locator('.settings-nav-item.active').evaluate((el) => {
        const item = el.getBoundingClientRect()
        const sidebar = el.closest('.settings-sidebar').getBoundingClientRect()
        return item.top >= sidebar.top - 1 && item.bottom <= sidebar.bottom + 1
      }),
      'selected section must be visible',
    )
  }
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await toggle()
  await check('provider-keys')
  await select('编辑器')
  await back()
  await toggle()
  await check('editor')
  await select('关于')
  await toggle()
  await page.keyboard.press(mod + '+,')
  await check('about')
  console.log('PASS default, back, toolbar, keyboard, visible navigation')

  await select('服务商与密钥')
  await page.locator('.mc-nav button').filter({ hasText: 'OpenAI' }).click()
  await back()
  await toggle()
  await check('provider-keys')
  await page.locator('.mc-nav button[aria-pressed=true]').filter({ hasText: 'OpenAI' }).waitFor()
  await select('服务商与密钥')
  await page.locator('.mc-nav button[aria-pressed=true]').filter({ hasText: 'OpenAI' }).waitFor()
  await page.locator('.mc-header button').click()
  await page.locator('.mc-detail input[type="password"]').waitFor()
  page.once('dialog', (dialog) => dialog.dismiss())
  await select('编辑器')
  await check('provider-keys')
  await back()
  await toggle()
  await page.locator('.mc-nav button[aria-pressed=true]').filter({ hasText: 'OpenAI' }).waitFor()
  assert.equal(await page.locator('.mc-detail input[type="password"]').count(), 0)
  console.log('PASS cancelled navigation keeps provider, does not reopen editor')
  await select('Agent 与模型')
  await page.locator('.mc-nav button').filter({ hasText: '本机 OpenCode' }).click()
  await page
    .locator('.mc-inline button')
    .filter({ hasText: /^OpenAI$/ })
    .click()
  await toggle()
  await toggle()
  await check('agent-models')
  await select('Agent 与模型')
  await page
    .locator('.mc-nav button[aria-pressed=true]')
    .filter({ hasText: '本机 OpenCode' })
    .waitFor()
  await page.locator('.mc-inline button[aria-pressed=true]').filter({ hasText: 'OpenAI' }).waitFor()
  console.log('PASS provider and agent subpages')

  await page.getByPlaceholder('搜索设置').fill('Pexels')
  await page.locator('.settings-search-result').filter({ hasText: 'Pexels 素材搜索' }).click()
  await check('connections')
  await back()
  await session.close()
  page = await session.launch(env)
  await toggle()
  await check('connections')
  await page.locator('.connections-services button.active').filter({ hasText: 'Pexels' }).waitFor()
  await select('素材与云服务')
  await page.locator('.connections-services button.active').filter({ hasText: 'Pexels' }).waitFor()
  assert.equal(await page.getByPlaceholder('搜索设置').inputValue(), '')
  console.log('PASS search, restart, media-cloud service')

  await back()
  await page.keyboard.press(mod + '+Shift+p')
  await page.locator('.command-palette-text').fill('打开快捷键设置')
  await page.locator('.command-palette-label').filter({ hasText: '打开快捷键设置' }).first().click()
  await check('shortcuts')
  await back()
  await toggle()
  await check('shortcuts')
  console.log('PASS directed navigation and subsequent reopen')

  // Simulate failure of just this preference in the disposable renderer.
  await page.evaluate(() => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'cclink-studio-settings-location-v1') throw new Error('Storage unavailable')
      return write.call(this, key, value)
    }
  })
  await select('编辑器')
  await back()
  await toggle()
  await check('editor')
  console.log('PASS in-window fallback when the settings location cannot be saved')

  await select('外观')
  const name = page.locator('#workbench-name')
  const button = (label) => page.getByRole('button', { name: label, exact: true })
  await name.fill('工作台草稿')
  await select('编辑器')
  await button('继续编辑').click()
  await check('appearance')
  assert.equal(await name.inputValue(), '工作台草稿')
  await back()
  await button('保存并离开').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await name.inputValue(), '工作台草稿')
  await page.getByPlaceholder('搜索设置').fill('编辑器字号')
  await page.locator('.settings-search-result').first().click()
  await button('保存并离开').click()
  await check('editor')
  await page.locator('[data-setting-key="editorFontSize"].settings-search-hit').waitFor()
  await select('外观')
  assert.equal(await name.inputValue(), '工作台草稿')
  await name.fill('不保存的修改')
  await toggle()
  await page.getByRole('alertdialog').getByRole('button', { name: '放弃更改' }).click()
  await page.locator('#studio-settings-page').waitFor({ state: 'detached' })
  await toggle()
  await check('appearance')
  assert.equal(await name.inputValue(), '工作台草稿')
  console.log('PASS appearance draft across sidebar, back, search and toolbar')

  const search = page.getByRole('button', { name: '全局搜索', exact: true })
  await name.fill('搜索前草稿')
  await search.click()
  await button('继续编辑').click()
  await page.getByRole('alertdialog').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.gs-panel').count(), 0, 'cancel must not open search')
  assert.equal(await name.inputValue(), '搜索前草稿')
  await search.click()
  await page.getByRole('alertdialog').getByRole('button', { name: '放弃更改' }).click()
  await page.locator('#studio-settings-page').waitFor({ state: 'detached' })
  await page.locator('.gs-panel').waitFor()
  assert.equal(await page.locator('.gs-panel').count(), 1, 'search must open exactly once')
  console.log('PASS global search waits for appearance draft confirmation')
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
}
