// DIARY_BUILD=out node scripts/online-directory-smoke.mjs [--live]
// --live sends only the two public example queries. Other scenarios always use fixtures.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await mkdtemp(join(tmpdir(), 'studio-online-search-'))
const live = process.argv.includes('--live')
const capture = process.env.STUDIO_SEARCH_SHOTS
let session
try {
  session = await makeHome(root, 'test', { background: true, browserAutomationMode: 'legacy-cdp' })
  const page = await session.launch({ HOME: session.home })
  await firstUse(session)
  page.setDefaultTimeout(25000)
  await session.app.evaluate((_, live) => {
    const original = globalThis.fetch
    globalThis.requests = []
    globalThis.fetch = async (input, ...args) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (
        !['registry.modelcontextprotocol.io', 'api.mcp.github.com', 'skills.sh'].includes(
          url.hostname,
        )
      )
        return original(input, ...args)
      globalThis.requests.push(url.href)
      const term = url.searchParams.get('search') ?? url.searchParams.get('q')
      if (live && ['supabase', 'frontend-design'].includes(term)) return original(input, ...args)
      if (term === '论文') throw Error('offline')
      if (term === 'slow')
        await new Promise((resolve) => {
          globalThis.resolveSlow = resolve
        })
      if (url.hostname === 'skills.sh')
        return Response.json({
          skills: ['anthropics/skills', 'vercel-labs/agent-eval'].map((source) => ({
            source,
            skillId: term,
            installs: 824,
          })),
        })
      const github = url.hostname === 'api.mcp.github.com'
      if (term === 'partial' && github) return new Response(null, { status: 429 })
      const server = {
        name: 'com.supabase/mcp',
        title: 'Supabase',
        description: 'Example server',
        remotes: [{ type: 'streamable-http', url: 'https://example.org/mcp' }],
        packages: [
          {
            registryType: 'npm',
            identifier: '@supabase/mcp-server-supabase',
            version: '0.23.0',
            transport: { type: 'stdio' },
          },
        ],
        repository: { url: 'https://github.com/supabase/mcp' },
      }
      if (url.searchParams.has('cursor'))
        return Response.json({
          servers: [{ server }, { server: { name: 'org.example/third', title: 'Third' } }],
        })
      return Response.json({
        metadata: term === 'partial' ? { nextCursor: 'A&B' } : {},
        servers: github
          ? [{ server }]
          : [{ server }, { server: { name: 'org.example/second', title: 'Second' } }],
      })
    }
  }, live)
  const requests = () => session.app.evaluate(() => globalThis.requests)
  const input = page.locator('.gs-input input')
  const rows = page.locator('.gs-list [role=option]')
  const provider = page.locator('.mm-provider')
  const submit = () => input.press('Enter')
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const shot = async (name) => {
    if (capture) await page.screenshot({ path: join(capture, name + '.png') })
  }
  await page.locator('.gs-entry').click()
  await input.fill('@skills frontend-design')
  await page.getByText('按回车发送关键词至 skills.sh').waitFor()
  assert.deepEqual(await requests(), [])
  await input.press(mod + '+Enter')
  await rows.filter({ hasText: 'anthropics/skills' }).first().waitFor()
  assert((await rows.count()) >= 2)
  console.log('Skills', await rows.count())
  await shot('studio-skills')
  await input.press('ArrowDown')
  const selected = page.locator('.gs-list [aria-selected=true]')
  const previous = await selected.innerText()
  await input.press('Enter')
  await page.getByText('查看 skills.sh 原页', { exact: false }).waitFor()
  assert.equal(await page.getByText('安装到本机', { exact: true }).count(), 0)
  await shot('studio-skill-detail')
  await page.keyboard.press('Escape')
  assert.equal(await selected.innerText(), previous)
  const oss = page.locator('.mm-tools input')
  const view = (label) => page.locator('.mm-tabs button').filter({ hasText: label })
  const reopen = async () => {
    const before = await requests()
    await input.press('Escape')
    await input.waitFor({ state: 'detached' })
    await page.locator('.gs-entry').click()
    await oss.waitFor()
    assert.deepEqual(await requests(), before)
  }
  await oss.check()
  await page.getByText('已隐藏许可未核实的结果').waitFor()
  assert.equal(await provider.count(), 0)
  await view('已安装').click()
  await reopen()
  assert.equal(await view('已安装').getAttribute('aria-pressed'), 'true')
  assert(await oss.isChecked())
  await page.locator('.gs-source-button').click()
  await page.locator('#gs-sources').getByRole('checkbox', { name: '本地文件' }).check()
  await page.keyboard.press('Escape')
  assert.equal(await oss.count(), 0)
  await rows.filter({ hasText: 'anthropics/skills' }).first().waitFor()
  await page.getByRole('button', { name: 'Skills选项' }).click()
  await page.getByRole('button', { name: '只看 Skills 并筛选' }).click()
  assert.equal(await view('已安装').getAttribute('aria-pressed'), 'true')
  assert(await oss.isChecked())
  await view('全部').click()
  await oss.uncheck()
  console.log('PASS Skills filters restore after reopen and do not hide aggregate results')
  await input.fill('@mcp supabase')
  await page.getByText('按回车发送关键词至 GitHub MCP、MCP Registry').waitFor()
  assert.equal((await requests()).length, 1)
  await submit()
  await provider.getByText('GitHub MCP', { exact: true }).first().waitFor()
  await provider.getByText('MCP Registry', { exact: true }).first().waitFor()
  assert.equal((await requests()).length, 3)
  assert.equal(await rows.filter({ hasText: 'supabase/mcp ·' }).count(), 1)
  assert.match(await rows.filter({ hasText: 'supabase/mcp ·' }).innerText(), /GitHub MCP/)
  console.log('MCP', await rows.count())
  await shot('studio-mcp')
  await rows.filter({ hasText: 'supabase/mcp ·' }).click()
  await page.locator('.gs-detail').getByText('supabase/mcp ↗', { exact: true }).waitFor()
  await page.getByText('com.supabase/mcp', { exact: true }).waitFor()
  await page.locator('.gs-detail').getByText('HTTP', { exact: true }).first().waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await input.inputValue(), 'supabase')
  await page.locator('.mm-tabs button').filter({ hasText: '精选' }).click()
  assert.equal(await rows.count(), 1)
  assert.equal(await provider.count(), 0)
  assert.match(await rows.first().innerText(), /stdio/)
  const category = (label) =>
    page.locator('.mm-tools').getByRole('button', { name: label, exact: true })
  await category('数据').click()
  await oss.check()
  await reopen()
  assert.equal(await view('精选').getAttribute('aria-pressed'), 'true')
  assert.equal(await category('数据').getAttribute('aria-pressed'), 'true')
  assert(await oss.isChecked())
  await category('全部分类').click()
  await oss.uncheck()
  assert.equal((await requests()).length, 3)
  console.log('PASS MCP category, view and license survive reopen without a network query')
  console.log(
    'PASS explicit search, sources, deduplication, review and back',
    live ? 'live' : 'fixture',
  )
  await input.fill('@mcp partial')
  await submit()
  await page.getByText(/GitHub MCP 请求受限/).waitFor()
  assert.equal(await rows.count(), 2)
  await page.getByText('更多 MCP Registry 结果').click()
  await rows.filter({ hasText: 'Third' }).waitFor()
  assert.equal(await rows.count(), 3)
  assert.equal(new URL((await requests()).at(-1)).searchParams.get('cursor'), 'A&B')
  const beforeRetry = (await requests()).length
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await page.getByText(/GitHub MCP 请求受限/).waitFor()
  assert.deepEqual(
    (await requests()).slice(beforeRetry).map((url) => new URL(url).hostname),
    ['api.mcp.github.com'],
  )
  assert.equal(await rows.count(), 3)
  console.log('PASS retry only the unavailable provider and preserve all other pages')
  await input.fill('@skills slow')
  await submit()
  for (let i = 0; i < 50 && !(await session.app.evaluate(() => !!globalThis.resolveSlow)); i++)
    await new Promise((resolve) => setTimeout(resolve, 50))
  await input.fill('论文')
  await submit()
  await page.getByText(/skills.sh 连接失败/).waitFor()
  await session.app.evaluate(() => globalThis.resolveSlow())
  await page.waitForTimeout(200)
  assert.equal(await rows.count(), 1)
  assert.match(await rows.first().innerText(), /论文精读/)
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await page.getByText(/skills.sh 连接失败/).waitFor()
  assert.equal(
    (await requests()).filter((u) => new URL(u).searchParams.get('q') === '论文').length,
    2,
  )
  console.log('PASS partial outage, stale responses, offline local results and retry')
} catch (error) {
  if (session?.page && !session.page.isClosed())
    console.error((await session.page.locator('body').innerText()).slice(-1100))
  throw error
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
}
