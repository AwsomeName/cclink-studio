// DIARY_BUILD=out node scripts/global-search-smoke.mjs [--live] [--you]
// --live queries the GitHub and arXiv catalogs. --you verifies public keyless search in the disposable profile.
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await mkdtemp(join(tmpdir(), 'studio-search-'))
let session
try {
  session = await makeHome(root, 'test', { background: true, browserAutomationMode: 'legacy-cdp' })
  const bin = join(root, 'bin')
  await mkdir(bin)
  for (const name of ['codex', 'claude', 'agy', 'opencode'])
    await writeFile(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const env = { HOME: session.home, PATH: bin + ':' + process.env.PATH }
  const page = await session.launch(env)
  const path = await firstUse(session)
  await writeFile(join(path, 'search-example.ts'), 'export const demo = "needleUnique42"\n')
  const input = page.locator('.gs-input input')
  const shot = async (name) => {
    if (!process.env.STUDIO_SEARCH_SHOTS) return
    await page.mouse.move(5, 5)
    await page.locator('.gs-panel').screenshot({
      path: join(process.env.STUDIO_SEARCH_SHOTS, name + '.png'),
      animations: 'disabled',
      scale: 'css',
    })
  }
  const button = page.locator('.gs-entry')
  const leaveSettings = async () => {
    await page.locator('#studio-settings-page header button').first().click()
    await page
      .locator('.project-strip-item[data-project-path="' + path + '"][aria-current="page"]')
      .first()
      .waitFor()
  }
  const go = async (query) => {
    await input.fill(query)
    if (query.startsWith('@settings ')) {
      await page
        .locator('.gs-list [aria-selected=true]')
        .filter({ hasText: query.slice(10) })
        .waitFor()
    }
    await input.press('Enter')
  }
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(mod + '+p')
  await input.waitFor()
  const menu = page.locator('.gs-source-button')
  const choices = page.locator('#gs-sources')
  const source = (name) => choices.getByRole('checkbox', { name, exact: true })
  const group = (name) => page.locator('.gs-list [data-source="' + name + '"]')
  await menu.click()
  assert.equal(await choices.locator('input').count(), 8)
  assert.equal(await choices.locator('input:checked').count(), 1)
  await page.keyboard.press('Escape')
  await choices.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.gs-sites button').count(), 4)
  await go('@settings 搜索引擎')
  await page
    .locator('[data-setting-key="browserSearchEngine"].settings-search-hit select:focus')
    .waitFor()
  await leaveSettings()
  await button.click()
  await go('@settings 自动保存')
  await page
    .locator('[data-setting-key="markdownAutoSave"].settings-search-hit [role=switch]:focus')
    .waitFor()
  await leaveSettings()
  console.log('PASS keyboard, toolbar and exact setting focus')
  await button.click()
  await input.fill('@mcp github')
  await page
    .locator('.gs-list [role=option]')
    .filter({ hasText: /GitHub/i })
    .first()
    .click()
  await page.locator('.gs-primary').click()
  await page.locator('.agent-mcp-form input').first().waitFor()
  assert.equal(await page.locator('.agent-mcp-form input').first().inputValue(), 'github')
  // The draft has no enable switch since MCP activation became project-specific.
  await page
    .locator('.agent-mcp-form')
    .getByText(/保存后默认关闭/)
    .waitFor()
  assert.equal(await page.locator('.agent-mcp-form [role=switch]').count(), 0)
  await leaveSettings()
  console.log('PASS MCP opens disabled draft')
  await button.click()
  await input.fill('@local needleUnique42')
  const result = page.locator('.gs-list button').filter({ hasText: 'search-example.ts' })
  await result.click()
  const find = page.getByLabel('查找源码文本')
  await find.waitFor()
  assert.equal(await find.inputValue(), 'needleUnique42')
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('textarea')).some(
      (t) => t.value.slice(t.selectionStart, t.selectionEnd) === 'needleUnique42',
    ),
  )
  console.log('PASS local content and editor find')
  await button.click()
  await input.fill('@skills 论文')
  await page.locator('.gs-list [role=option]').filter({ hasText: '论文精读' }).first().click()
  await page.getByRole('button', { name: '安装到本机' }).click()
  const mount = page.getByRole('button', { name: '挂载到当前会话' })
  await mount.waitFor()
  assert.equal(await page.locator('.agent-skill-chip').count(), 0)
  await mount.click()
  await page.getByRole('button', { name: '从当前会话移除' }).waitFor()
  await page.getByRole('button', { name: '查看当前会话' }).click()
  const chip = page.locator('.agent-skill-chip').filter({ hasText: '论文精读' }).first()
  await chip.waitFor()
  await chip.locator('button').click()
  await chip.waitFor({ state: 'detached' })
  console.log('PASS explicit install, mount and remove')
  await button.click()
  const category = (label) =>
    page.locator('.mm-tools').getByRole('button', { name: label, exact: true })
  await input.fill('@mcp github')
  await category('开发').click()
  // Public catalog queries use controlled fixtures unless the live flag is explicit.
  await session.app.evaluate((_, live) => {
    const original = globalThis.fetch
    globalThis.globalSearchCalls = []
    globalThis.fetch = async (input, ...args) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (!['api.github.com', 'export.arxiv.org'].includes(url.hostname))
        return original(input, ...args)
      globalThis.globalSearchCalls.push(url.href)
      if (live) return original(input, ...args)
      if (url.hostname === 'api.github.com')
        return Response.json({
          items: [
            {
              full_name: 'esp/ESP32',
              html_url: 'https://github.com/esp/ESP32',
              description: 'ESP32 example',
            },
          ],
        })
      return new Response(
        '<feed><entry><title>ESP32 Study</title><id>http://arxiv.org/abs/2505.24081v1</id><published>2025-05-28</published></entry></feed>',
      )
    }
  }, process.argv.includes('--live'))
  const requests = () => session.app.evaluate(() => globalThis.globalSearchCalls)
  await writeFile(
    join(path, 'sym-lib-table'),
    '(sym_lib_table (lib (name "Missing")(type "KiCad")(uri "${KIPRJMOD}/missing.kicad_sym")) (lib (name "Example")(type "KiCad")(uri "${KIPRJMOD}/example.kicad_sym")))',
  )
  await writeFile(
    join(path, 'example.kicad_sym'),
    '(kicad_symbol_lib (version 20231120) (generator "test") (symbol "ESP32Test" (property "Reference" "U" (at 0 4 0)) (property "Value" "ESP32Test" (at 0 -4 0)) (symbol "ESP32Test_0_1" (rectangle (start -2 2)(end 2 -2)(stroke(width 0)(type default))(fill(type none))))))',
  )
  await writeFile(join(path, 'ESP32-notes.md'), '# 硬件调试记录')
  await input.fill('@kicad Example:ESP32Test')
  await group('kicad').getByText('Example:ESP32Test').first().click()
  await page.locator('.sch-library-preview > *').first().waitFor()
  await page.keyboard.press('Escape')
  console.log('PASS exact symbol ID preview alongside an unavailable library')
  // Exercise both pointer and keyboard retry, then reach the real search handler.
  await session.app.evaluate(({ ipcMain }) => {
    const channel = 'fs:searchWorkspace'
    const search = ipcMain._invokeHandlers.get(channel)
    let failures = 0
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, (event, request) => {
      if (request.query === 'ESP32' && request.scope === 'current') {
        if (++failures === 2) {
          ipcMain.removeHandler(channel)
          ipcMain.handle(channel, search)
        }
        throw Error('目录暂时不可用 ' + failures)
      }
      return search(event, request)
    })
  })
  await input.fill('@local ESP32')
  await menu.click()
  for (const name of ['KiCad 符号库', '联网搜索', 'GitHub']) await source(name).check()
  assert.equal(await choices.locator('input:checked').count(), 4)
  await shot('sources')
  await page.keyboard.press('Escape')
  await choices.waitFor({ state: 'detached' })
  assert.deepEqual(await requests(), [])
  assert.equal(await page.locator('.gs-submit').count(), 1)
  await input.press('Enter')
  await group('github').locator('[role=option]').first().waitFor({ timeout: 22000 })
  await group('web').getByText('去设置').waitFor()
  await group('kicad').getByText('Example:ESP32Test').first().waitFor()
  const retry = group('local').getByRole('button', { name: '重试', exact: true })
  await retry.click({ timeout: 5000 })
  assert(await input.evaluate((node) => node === document.activeElement))
  await group('local').getByText('目录暂时不可用 2', { exact: true }).waitFor({ timeout: 5000 })
  await group('local').getByRole('button', { name: '本地文件选项' }).focus()
  await page.keyboard.press('Tab')
  assert(await retry.evaluate((node) => node === document.activeElement))
  await page.keyboard.press('Enter')
  assert(await input.evaluate((node) => node === document.activeElement))
  await group('local').getByText('ESP32-notes.md', { exact: true }).first().waitFor()
  assert.equal(await retry.count(), 0)
  assert.equal(await input.inputValue(), 'ESP32')
  assert.equal((await requests()).length, 1)
  assert(await group('github').locator('[role=option]').first().isVisible())
  console.log('PASS local retry keeps the query, keyboard focus and existing remote results')
  await shot('results')
  const expand = group('github').locator('.gs-expand')
  if (await expand.count()) {
    const before = await group('github').locator('[role=option]').count()
    await expand.click()
    assert.equal(before, 2)
    assert((await group('github').locator('[role=option]').count()) > before)
  }
  await menu.click()
  await group('github')
    .locator('[role=option]')
    .first()
    .click({ position: { x: 490, y: 20 } })
  await choices.waitFor({ state: 'detached' })
  assert(await input.isVisible(), 'click outside the menu must not navigate')
  await group('github').locator('[role=option]').first().click()
  await input.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '返回搜索', exact: true }).first().click()
  await input.waitFor()
  assert.equal(await input.inputValue(), 'ESP32')
  assert.equal((await requests()).length, 1)
  await group('kicad').getByText('Example:ESP32Test').first().click()
  await page.locator('.sch-library-preview svg, .sch-library-preview > *').first().waitFor()
  await shot('symbol')
  await page.keyboard.press('Escape')
  await menu.click()
  await source('arXiv').check()
  await page.keyboard.press('Escape')
  await group('arxiv').locator('[role=option]').first().waitFor({ timeout: 22000 })
  assert.equal((await requests()).length, 2)
  await menu.click()
  await source('arXiv').uncheck()
  await page.keyboard.press('Escape')
  await group('arxiv').waitFor({ state: 'detached' })
  assert.equal(await group('github').count(), 1)
  await go('@snapmagic')
  await page.getByRole('button', { name: '取消 SnapMagic' }).waitFor()
  assert.equal((await requests()).length, 2)
  await page.locator('.gs-esc').click()
  assert(await input.evaluate((node) => node === document.activeElement))
  await input.fill('ESP32')
  console.log('PASS site alias stays local and cancel restores input focus')
  if (process.argv.includes('--you')) {
    const verified = await page.evaluate(async () => {
      const result = await window.cclinkStudio.webSearch.provider({
        action: 'verify',
        id: 'you',
        keyless: true,
      })
      return result.success ? 'ready' : result.error
    })
    assert.equal(verified, 'ready')
    await group('web').getByRole('button', { name: '联网搜索选项' }).click()
    await group('web').getByRole('button', { name: 'You.com', exact: true }).click()
    await group('web')
      .locator('[role=option],.gs-status[data-error=true]')
      .first()
      .waitFor({ timeout: 35000 })
    const webStatus = await group('web').innerText()
    assert((await group('web').locator('[role=option]').count()) > 0, webStatus.slice(0, 140))
    await menu.click()
    await source('GitHub').uncheck()
    await page.keyboard.press('Escape')
    await page.locator('.gs-list').evaluate((list) => (list.scrollTop = 0))
    await shot('web')
    console.log('PASS keyless web query, single group recovery and provider selection')
  }
  await input.fill('ESP32-S3 最小系统')
  assert.equal(await group('github').locator('[role=option]').count(), 0)
  assert.equal((await requests()).length, 2)
  await input.press('Escape')
  await input.waitFor({ state: 'detached' })
  console.log('PASS additive search, single source isolation, KiCad preview and no live typing')
  const project = join(session.home, 'other-project')
  await mkdir(project)
  await session.pickDirectory(project)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator('.project-strip-item[data-project-path="' + project + '"][aria-current="page"]')
    .first()
    .waitFor()
  await button.click()
  assert.equal(await input.inputValue(), '')
  await input.fill('@mcp github')
  assert.equal(await category('全部分类').getAttribute('aria-pressed'), 'true')
  await category('浏览器').click()
  await page.locator('.mm-tools input').check()
  await input.fill('@local needleUnique42')
  await page.getByText('没有匹配的本地结果', { exact: true }).waitFor()
  await group('local').getByRole('button', { name: '本地文件选项' }).click()
  await page.getByRole('button', { name: '全部本地项目' }).click()
  await result.click()
  await find.waitFor()
  assert.equal(await find.inputValue(), 'needleUnique42')
  console.log('PASS cross-project search and reveal')
  // Observe the actual browser navigation, without depending on public network availability.
  await session.app.evaluate(({ app }) => {
    globalThis.searchNavigations = []
    app.on('web-contents-created', (_event, contents) => {
      contents.on('did-start-navigation', (_evt, url) => {
        if (/^https:\/\/(www\.google\.com|oshwhub\.com|www\.snapeda\.com|openic\.tech)\//.test(url))
          globalThis.searchNavigations.push(url)
      })
    })
  })
  await button.click()
  assert.equal(await input.inputValue(), 'ESP32-S3 最小系统')
  assert.equal(
    await page.locator('.gs-list [data-source]').count(),
    process.argv.includes('--you') ? 3 : 4,
  )
  for (const [id, host, param] of [
    ['google', 'www.google.com', 'q'],
    ['oshw', 'oshwhub.com', 'wd'],
    ['snapeda', 'www.snapeda.com', 'q'],
    ['chiphub', 'openic.tech', 'file'],
  ]) {
    const term = 'ESP32 & 带隙 + #'
    const site = page.locator('.gs-sites button[title^="@' + id + ' "]')
    const captured = () => session.app.evaluate(() => globalThis.searchNavigations)
    const matches = (url) =>
      new URL(url).hostname === host && new URL(url).searchParams.get(param) === term
    if (id === 'google') {
      await input.fill('')
      await site.click()
      await input.fill(term)
      assert(!(await captured()).some(matches))
      await input.press('Enter')
    } else if (id === 'oshw') {
      await input.fill(term)
      await site.click()
    } else await go('@' + id + ' ' + term)
    await input.waitFor({ state: 'detached' })
    for (let n = 0; n < 75 && !(await captured()).some(matches); n++)
      await new Promise((resolve) => setTimeout(resolve, 100))
    assert((await captured()).some(matches), 'expected navigation to ' + host)
    await page.getByRole('button', { name: '返回搜索', exact: true }).first().click()
    await input.waitFor()
    assert.equal(await input.inputValue(), term)
  }
  assert.equal((await requests()).length, 2)
  console.log('PASS four explicit embedded browser navigations and return to search')
  await input.fill('@mcp github')
  assert.equal(await page.locator('.mm-tools input').isChecked(), false)
  assert.equal(await category('开发').getAttribute('aria-pressed'), 'true')
  console.log('PASS MCP filters are isolated between projects')
  await session.close()
  const again = await session.launch(env)
  await again.locator('.gs-entry').click()
  await again.locator('.gs-input input').fill('@skill paper-reader')
  await again.locator('.gs-list').getByText('已安装').waitFor()
  console.log('PASS installed skill survives relaunch')
} catch (error) {
  if (session?.page && !session.page.isClosed())
    console.error((await session.page.locator('body').innerText()).slice(-850))
  throw error
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
}
