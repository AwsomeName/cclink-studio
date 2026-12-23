// DIARY_BUILD=out node scripts/global-search-smoke.mjs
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
  const button = page.locator('.gs-entry')
  const go = async (query) => {
    await input.fill(query)
    await input.press('Enter')
  }
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(mod + '+p')
  await input.waitFor()
  assert.equal(await page.locator('.gs-panel nav button').count(), 7)
  await go('@settings 搜索引擎')
  await page
    .locator('[data-setting-key="browserSearchEngine"].settings-search-hit select:focus')
    .waitFor()
  await button.click()
  await go('@local 自动保存')
  await page
    .locator('[data-setting-key="markdownAutoSave"].settings-search-hit [role=switch]:focus')
    .waitFor()
  console.log('PASS keyboard, toolbar and exact setting focus')
  await button.click()
  await go('@mcp github')
  await page.locator('.gs-primary').click()
  await page.locator('.agent-mcp-form input').first().waitFor()
  assert.equal(await page.locator('.agent-mcp-form input').first().inputValue(), 'github')
  assert.equal(
    await page.locator('.agent-mcp-form [role=switch]').getAttribute('aria-checked'),
    'false',
  )
  await page.locator('#studio-settings-page header button').first().click()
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
  await go('@skills 论文')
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
  await input.fill('@github transformer')
  for (const name of ['Google', 'arXiv', 'GitHub']) {
    await page.locator('.gs-panel nav button').filter({ hasText: name }).click()
    assert.equal(await input.inputValue(), 'transformer')
    assert.match(await page.locator('.gs-list').innerText(), /确认后/)
  }
  await input.press('Escape')
  await input.waitFor({ state: 'detached' })
  console.log('PASS source switching and dismissal')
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
  await input.fill('@local needleUnique42')
  await page.getByText('没有匹配项，请更换关键词或搜索来源', { exact: true }).waitFor()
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
        if (/^https:\/\/(www\.google\.com|github\.com|arxiv\.org)\/search/.test(url))
          globalThis.searchNavigations.push(url)
      })
    })
  })
  for (const [id, host] of [
    ['google', 'www.google.com'],
    ['github', 'github.com'],
    ['arxiv', 'arxiv.org'],
  ]) {
    await button.click()
    await input.fill('@' + id + ' transformer & attention')
    const captured = () => session.app.evaluate(() => globalThis.searchNavigations)
    const matches = (url) =>
      new URL(url).hostname === host &&
      new URL(url).searchParams.get(id === 'arxiv' ? 'query' : 'q') === 'transformer & attention'
    assert(!(await captured()).some(matches))
    await input.press('Enter')
    await input.waitFor({ state: 'detached' })
    for (let n = 0; n < 50 && !(await captured()).some(matches); n++)
      await new Promise((resolve) => setTimeout(resolve, 100))
    assert((await captured()).some(matches), 'expected navigation to ' + host)
  }
  console.log('PASS three explicit embedded browser navigations')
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
