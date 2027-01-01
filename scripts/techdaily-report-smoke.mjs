// Real Electron: My Space sidebar → 科技日报 → calendar → a day with a report opens its Markdown
// in the diary editor; today → 生成今天的日报 → the one-line run bar under the report follows
// real service events; step 9 reads the real public model leaderboards.
// Search goes to a local SearXNG stand-in. Whatever the local AI does in this isolated profile
// is reported as is: success writes today's report, failure must show on the failed step.
//
//   pnpm exec electron-vite build --outDir .cache/techdaily-build
//   DIARY_BUILD=.cache/techdaily-build node scripts/techdaily-report-smoke.mjs
import { pinSidebarEntries, selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await mkdtemp(join(tmpdir(), 'cclink-techdaily-report-'))
console.log('TechDaily report smoke profile', root)
const shots = join(root, 'shots')
await mkdir(shots, { recursive: true })
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
const [y, m, d] = today.split('-')
const past = (() => {
  const t = new Date(today + 'T00:00:00Z')
  // Always a real past day; early in the month it is in the previous month (步骤里会翻到上个月).
  t.setUTCDate(t.getUTCDate() - 2)
  return t.toISOString().slice(0, 10)
})()

let counter = 0
const server = createServer((req, res) => {
  const q = new URL(req.url, 'http://x').searchParams.get('q') ?? ''
  const n = ++counter
  res.writeHead(200, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      results: [1, 2].map((k) => ({
        title: `${q} 最新进展 ${n}-${k}`,
        url: `https://news.example.cn/${y}/${m}-${d}/${n}-${k}.html`,
        content: `${q} 相关报道`,
        engines: ['bing'],
      })),
    }),
  )
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const s = await makeHome(root, 'report', {
  background: true,
  browserAutomationMode: 'legacy-cdp',
})
const step = (name) => console.log('PASS ' + name)
try {
  const page = await s.launch({ HOME: s.home, CODEX_HOME: join(root, 'codex') })
  const space = await firstUse(s)
  await pinSidebarEntries(s.page, '科技日报')
  // Configure through the real settings IPC (the settings page itself is covered by
  // techdaily-settings-smoke): SearXNG stand-in, 6 searches.
  await page.evaluate(
    async ({ base, space }) => {
      const td = window.cclinkStudio.techDaily
      const saved = await td.saveSearxng({
        baseUrl: base,
        engines: ['bing'],
        auth: { mode: 'none' },
      })
      if (!saved.success) throw new Error(saved.error)
      const current = await td.getSettings({ workspacePath: space })
      if (current.data.settings.search_provider !== 'web_search')
        throw new Error('expected Studio default')
      const result = await td.saveSettings({
        workspacePath: space,
        revision: current.data.revision,
        options: {
          enabled: true,
          search_provider: 'searxng',
          freshness_days: 3,
          keep_undated: true,
          results_per_query: 15,
          daily_call_limit: 6,
          // Keep the scheduler out of this manual-generation check.
          generate_at: '23:59',
          catch_up: false,
        },
      })
      if (!result.success) throw new Error(result.error)
    },
    { base, space },
  )
  // A past day already has a report (as if synced from another computer).
  const [py, pm, pd] = past.split('-')
  await mkdir(join(space, '科技日报', py, pm), { recursive: true })
  await writeFile(
    join(space, '科技日报', py, pm, `${pm}${pd}.md`),
    `# 科技日报 | ${Number(pm)}月${Number(pd)}日\n\n## 示例头条\n\n示例解读。\n\n[原文](https://example.com/a)\n`,
  )

  await selectCapability(page, '科技日报')
  const calendar = page.getByLabel('科技日报日历')
  await calendar.waitFor()
  const view = page.getByLabel('当天科技日报')
  await view.getByText('今天的科技日报还没生成').waitFor()
  if (past.slice(0, 7) === today.slice(0, 7)) {
    await calendar.getByText('本月 1 份日报').waitFor()
    await calendar.locator(`[aria-label="${past} 有日报"]`).waitFor()
  }
  await page.screenshot({ path: join(shots, 'R1-sidebar-today-empty.png') })
  step('sidebar 科技日报 → calendar switches to reports; today shows 生成今天的日报')

  // Open the past day: its Markdown opens in the diary editor.
  if (past.slice(0, 7) !== today.slice(0, 7))
    await calendar.getByRole('button', { name: past < today ? '上个月' : '下个月' }).click()
  await page.locator(`[aria-label="${past} 有日报"]`).click()
  await view.locator('.ProseMirror').getByText('示例头条').waitFor()
  await page.screenshot({ path: join(shots, 'R2-past-report.png') })
  step('a day with a report opens its Markdown in the editor')

  // Back to today and generate.
  if (past.slice(0, 7) !== today.slice(0, 7))
    await page
      .getByLabel('科技日报日历')
      .getByRole('button', { name: past < today ? '下个月' : '上个月' })
      .click()
  await page.locator(`[aria-label="${today}"], [aria-label="${today} 有日报"]`).first().click()
  await view.getByRole('button', { name: '生成今天的日报' }).click()
  const line = view.getByLabel('执行详情')
  await line.getByText('正在生成').waitFor()
  // The bar is one line: chips for the 10 steps plus the running step's detail.
  await line.getByText(/第 \d+\/6 次/).waitFor({ timeout: 30000 })
  const box = await line.boundingBox()
  assert(box && box.height <= 40, 'run bar is one line: ' + JSON.stringify(box))
  assert.equal(await line.getByRole('button', { name: /^第 \d+ 步/ }).count(), 10)
  await page.screenshot({ path: join(shots, 'R3-generating.png') })
  step('generation shows real step progress in one line (search counts from the service)')

  // Wait for the outcome; with or without a working local AI the page must say what happened.
  const outcome = await Promise.race([
    view
      .locator('.ProseMirror')
      .getByText('今日趋势')
      .waitFor({ timeout: 360000 })
      .then(() => 'report'),
    line
      .getByText('生成失败')
      .waitFor({ timeout: 360000 })
      .then(() => 'failed'),
  ])
  await page.screenshot({ path: join(shots, 'R4-outcome.png') })
  if (outcome === 'report') {
    await page.getByLabel('科技日报日历').locator(`[aria-label="${today} 有日报"]`).waitFor()
    step('local AI wrote today’s report; it opens in the editor and the calendar marks today')
    // The report is the page: the editor takes the height, the run stays one line under it.
    const editor = await view.locator('.diary-today-editor').boundingBox()
    const bar = await line.boundingBox()
    assert(editor.height > bar.height * 8, JSON.stringify({ editor, bar }))
    // Step 9: real leaderboard pages.
    await line.getByRole('button', { name: '第 9 步 更新模型能力榜' }).click()
    const boardDetail = await line.locator('.techdaily-runline-detail').innerText()
    console.log('step 9: ' + boardDetail)
    assert(/个榜单今日更新/.test(boardDetail), boardDetail)
    if (!/^.*（Studio，失败）/.test(boardDetail)) {
      const doc = view.locator('.ProseMirror')
      await doc.getByRole('heading', { name: '模型能力榜' }).scrollIntoViewIfNeeded()
      await doc.getByRole('heading', { name: '代码' }).waitFor()
      assert((await doc.locator('table').count()) >= 1)
      const board = JSON.parse(await readFile(join(space, '科技日报', '榜单.json'), 'utf8'))
      console.log('榜单.json tasks: ' + Object.keys(board.tasks).join(', '))
      await page.screenshot({ path: join(shots, 'R5-leaderboard.png') })
      // 具身智能 (ERQA) sits right after 多模态.
      assert(board.tasks['具身智能']?.rows?.length >= 3, JSON.stringify(board.tasks['具身智能']))
      await doc
        .getByRole('heading', { name: '具身智能', exact: true })
        .first()
        .scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(shots, 'R6-leaderboard-embodied.png') })
      step(
        '模型能力榜 tables from the public pages are in the report and 榜单.json, 具身智能 included',
      )
    }
  } else {
    const failed = await line.locator('.techdaily-chip.failed').first().getAttribute('title')
    assert(/AI|JSON|Agent|超时|未就绪|登录/.test(failed), failed)
    const searchDone = await line
      .getByRole('button', { name: '第 3 步 按领域搜索并过滤' })
      .getAttribute('class')
    assert(searchDone.includes('done'), searchDone)
    console.log('AI step failed in the isolated profile: ' + failed.replace(/\s+/g, ' '))
    step('no usable local AI here: the failure is shown on its step, earlier steps stay done')
  }
  await s.close()
  console.log('RESULT PASS (' + outcome + ')')
} catch (error) {
  await s.fail(error)
} finally {
  server.close()
  await s.close()
  await rm(root, { recursive: true })
}
