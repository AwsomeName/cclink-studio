// Run against an isolated build. Only CCLINK_TEST_YOU_FREE=1 sends a public query to You.com.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
import { closeFirstUseDialog } from './first-use-dialog.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-search-profile-')))
console.log('Search smoke profile', root)
let session
const offline = process.env.CCLINK_TEST_YOU_FREE !== '1'
const now = new Date()
const month = (offset) => {
  const d = new Date(now.getFullYear(), now.getMonth() + offset, 1)
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
}
async function seedUsage(profile) {
  const dir = join(profile, 'web-search')
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'state.json'),
    JSON.stringify({
      version: 1,
      settings: {
        enabled: false,
        keySource: 'agent',
        monthlyLimit: 5000,
        resultCount: 10,
        backends: { codex: true, claudeCode: false, owner: true },
      },
      usage: [
        {
          month: month(0),
          search: 3013,
          fetch: 642,
          failed: 0,
          bySource: { techdaily: { search: 3013, fetch: 642 } },
          bySourceAndProvider: {
            techdaily: { you: { search: 1, fetch: 1 }, deepseek: { search: 3012, fetch: 641 } },
          },
          byProvider: {
            you: { search: 1, fetch: 1, failed: 0 },
            deepseek: { search: 3012, fetch: 641, failed: 0 },
          },
        },
        {
          month: month(-1),
          search: 3471,
          fetch: 709,
          failed: 0,
          bySource: { techdaily: { search: 3471, fetch: 709 } },
          byProvider: {
            you: { search: 9, fetch: 5, failed: 0 },
            deepseek: { search: 3410, fetch: 682, failed: 0 },
            tavily: { search: 52, fetch: 22, failed: 0 },
          },
        },
      ],
    }),
  )
}
async function checkUsageAndPopovers(page, rows) {
  const footer = page.locator('.ws-rows tfoot')
  assert.match(await footer.innerText(), /剩 1,345 次/)
  const layout = await rows.evaluateAll((items) =>
    items.map((row) => [
      row.offsetHeight,
      ...[...row.querySelectorAll('.ws-num')].map((cell) => cell.offsetLeft),
    ]),
  )
  assert.equal(new Set(layout.map((row) => JSON.stringify(row))).size, 1)
  assert.equal(layout[0][0], 48)
  await footer.getByText('3,655').waitFor()
  assert.equal(await page.getByLabel('Exa API Key').inputValue(), 'fixture-not-submitted')
  await page.getByRole('button', { name: '计次口径' }).click()
  await page.locator('.ws-pop:popover-open').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'DeepSeek 更多操作' }).click()
  await page.locator('.ws-pop:popover-open').getByText('添加密钥').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.ws-pop:popover-open').waitFor({ state: 'hidden' })
}
try {
  session = await makeHome(root, 'isolated', {
    background: true,
    browserAutomationMode: 'legacy-cdp',
    launchTimeout: 30000,
  })
  if (offline) {
    await seedUsage(session.profile)
    // The service captures fetch at startup. Keep test credentials and queries inside this process.
    const launcher = join(session.home, 'launch.cjs')
    const boot = await readFile(launcher, 'utf8')
    await writeFile(
      launcher,
      `
      globalThis.searchCalls = []
      globalThis.fetch = async (input, init) => {
        const { hostname } = new URL(input)
        if (!['api.exa.ai','api.tavily.com'].includes(hostname)) throw Error('offline fixture')
        const { query } = JSON.parse(init.body)
        if (query === 'routeTest') {
          searchCalls.push(hostname)
          if (hostname === 'api.exa.ai') return new Response('', {status:429})
        }
        return Response.json({ results: [{url:'https://example.org/',title:'fixture result',text:'ok',raw_content:'ok'}] })
      }
    ` + boot,
    )
  }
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
  if (offline) await checkUsageAndPopovers(page, rows)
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
  assert.equal((await status()).policy.order[0], 'you')
  await button('下移 You.com').click()
  await button('一键应用免费优先排序').click()
  assert.equal(await rows.first().locator('.ws-tier').innerText(), '免费优先')
  await page.getByRole('button', { name: /并发搜索/ }).click()
  await page.getByLabel('并发上限').selectOption('3')
  await button('保存全局设置').click()
  await page.getByText('全局搜索设置已保存').waitFor()
  const policy = (await status()).policy
  assert.equal(policy.strategy, 'parallel')
  assert.equal(policy.concurrency, 3)
  assert.equal(policy.order[0], 'you')
  if (offline) {
    assert.equal(await rows.first().locator('.ws-total').innerText(), '2')
    const limit = page.getByLabel('本月总上限（0 不限）')
    const summary = page.locator('.ws-summary')
    for (const [value, expected] of [
      ['3000', '剩 0 次'],
      ['0', '本机不限次数'],
      ['5000', '剩 1,345 次'],
    ]) {
      const before = await summary.innerText()
      await limit.fill(value)
      assert.equal(await summary.innerText(), before)
      await button('保存全局设置').click()
      await summary.getByText(expected, { exact: true }).waitFor()
    }
  }
  if (offline && process.env.SEARCH_USAGE_SCREENSHOT)
    await page
      .locator('.ws-services')
      .screenshot({ path: process.env.SEARCH_USAGE_SCREENSHOT, scale: 'css' })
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
  if (offline) {
    const usage = page.locator('.web-search-usage')
    await usage.getByText(/本月 3,655 \/ 5,000 次上限/).waitFor()
    const cross = usage.getByRole('table', { name: '联网搜索来源用量' })
    await cross.locator('tbody .ws-paid').filter({ hasText: '3012 / 641' }).waitFor()
    await usage.getByRole('button', { name: '仅按来源汇总' }).click()
    assert.equal(await cross.locator('tbody td').count(), 3)
    await usage.getByRole('button', { name: '交叉明细' }).click()
    await page.getByLabel('联网搜索月份').fill(month(-1))
    await cross.getByText('3471 / 709', { exact: true }).waitFor()
    await usage.locator('tbody tr').filter({ hasText: 'Tavily' }).waitFor()
    assert.deepEqual(
      (
        await usage
          .locator('tbody tr')
          .filter({ hasText: 'Tavily' })
          .locator('td')
          .allTextContents()
      ).slice(1, 3),
      ['52', '22'],
    )
  }
  if (offline) {
    await page.evaluate(async () => {
      for (const id of ['exa', 'tavily']) {
        const result = await window.cclinkStudio.webSearch.provider({
          id,
          action: 'verify',
          key: 'offline-' + id,
        })
        if (!result.success) throw Error(result.error)
      }
    })
    await page.locator('#studio-settings-page header button').first().click()
    await page
      .locator('.project-strip-item[data-project-path="' + project + '"][aria-current="page"]')
      .first()
      .waitFor()
    await page.locator('.gs-entry').click()
    const input = page.locator('.gs-input input')
    await input.fill('@web routeTest')
    const options = page.getByRole('button', { name: '联网搜索选项' })
    await options.click()
    await page.getByText('自动选择 · Exa → Tavily', { exact: true }).waitFor()
    await options.click()
    await input.press('Enter')
    await page.locator('.gs-list').getByText('fixture result').first().waitFor()
    await options.click()
    await page.getByText('自动选择 · Tavily', { exact: true }).waitFor()
    await page.getByRole('button', { name: /Exa.*429.*冷却中/ }).click()
    await page
      .locator('.gs-status')
      .filter({ hasText: /Exa.*429.*剩余/ })
      .waitFor()
    assert.deepEqual(await session.app.evaluate(() => globalThis.searchCalls), [
      'api.exa.ai',
      'api.tavily.com',
    ])
    console.log('PASS global automatic route, first failure fallback and named cooldown')
  }
  assert.deepEqual(errors, [])
  console.log(
    'PASS five rows, isolated key draft, persisted policy and priority, narrow layout, usage',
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
