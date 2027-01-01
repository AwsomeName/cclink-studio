// Real Electron, ADR 0029: tech daily starts by itself.
// 0. Fresh My Space, nothing configured: on by default, follows Studio and schedules 06:10 or catch-up.
// 1. 项目设置 · 科技日报 · 什么时候生成 → saved into 设置.yaml; the page shows the next time.
// 2. Studio open at that time → today's page shows “定时 · 正在生成” (then stopped by the user).
// 3. Restart with today stopped → no automatic run.
// 4. Restart with nothing today and the time passed → “补生成 · 正在生成” about 30 s later,
//    followed to its real outcome.
// 5. Restart with today's report present → no automatic run.
// 6. catch_up off → restart starts nothing; the page names the next day's time.
// Search goes to a local SearXNG stand-in; whatever the local AI does is reported as is.
//
//   pnpm exec electron-vite build --outDir .cache/techdaily-build
//   DIARY_BUILD=.cache/techdaily-build node scripts/techdaily-auto-smoke.mjs
import { pinSidebarEntries, selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

const tz = 'Asia/Shanghai'

const hm = (epoch) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(epoch))
const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date())
const [y, m, d] = today.split('-')
const nowHm = hm(Date.now())
if (nowHm < '00:05' || nowHm > '23:30') throw new Error(`现在 ${nowHm}，请在 00:05–23:30 之间运行`)

let counter = 0
const server = createServer(async (req, res) => {
  // Keep the three local requests observable across the day view's 10-second polling interval.
  await new Promise((resolve) => setTimeout(resolve, 4000))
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

const root = await mkdtemp(join(tmpdir(), 'cclink-techdaily-auto-'))
console.log('TechDaily auto smoke profile', root)
const shots = resolve(root, 'shots')
await mkdir(shots, { recursive: true })
const s = await makeHome(root, 'auto', { background: true, browserAutomationMode: 'legacy-cdp' })
const launch = () => s.launch({ HOME: s.home, CODEX_HOME: join(root, 'codex') })
const step = (name) => console.log(`PASS [${hm(Date.now())}] ${name}`)
const runPath = () => join(s.profile, 'techdaily', 'runs', today, 'run.json')
const readRunFile = async () => JSON.parse(await readFile(runPath(), 'utf8').catch(() => 'null'))
const reportPath = (space) => join(space, '科技日报', y, m, `${m}${d}.md`)
const openToday = async (page) => {
  await selectCapability(page, '科技日报')
  const view = page.getByLabel('当天科技日报')
  await view.waitFor()
  return view
}
/** No automatic run within the catch-up window (30 s + margin). */
const expectNoNewRun = async (previousRunId) => {
  await new Promise((r) => setTimeout(r, 45_000))
  const run = await readRunFile()
  assert.equal(run?.runId ?? null, previousRunId, 'unexpected run: ' + JSON.stringify(run))
}

try {
  let page = await launch()
  const space = await firstUse(s)
  await pinSidebarEntries(s.page, '科技日报')

  // 0. No YAML: the effective default matches the unconfigured Studio service.
  let view = await openToday(page)
  await view.getByText('跟随 Studio 联网搜索不可用：联网搜索未启用', { exact: false }).waitFor()
  assert(await view.getByRole('button', { name: '生成今天的日报' }).isDisabled())
  const initial = await page.evaluate(async (workspacePath) => {
    const api = window.cclinkStudio.techDaily
    return [await api.getSettings({ workspacePath }), await api.getStatus({ workspacePath })]
  }, space)
  assert.equal(initial[0].data.status, 'missing')
  assert.equal(initial[0].data.settings.search_provider, 'web_search')
  assert.equal(initial[1].data.provider, 'web_search')
  if (hm(Date.now()) < '06:10') {
    await view.getByText(/今天 .* 自动生成。/).waitFor({ timeout: 20_000 })
    assert.equal(await readRunFile(), null)
    step('before 06:10: Studio search is disabled and the default run is scheduled')
  } else {
    await view.getByText(/今天的生成时间已过，.* 自动补生成。/).waitFor({ timeout: 20_000 })
    await view
      .getByLabel('执行详情')
      .getByText('补生成 · ', { exact: false })
      .waitFor({ timeout: 60_000 })
    const first = await readRunFile()
    assert.equal(first.trigger, 'catch-up')
    assert.equal(first.status, 'failed')
    assert.equal(first.error, '联网搜索未启用')
    step('default catch-up reports the disabled Studio search service')
  }
  await page.screenshot({ path: join(shots, 'A0-auto-default-on.png') })
  await page.evaluate(async (base) => {
    const saved = await window.cclinkStudio.techDaily.saveSearxng({
      baseUrl: base,
      engines: ['bing'],
      auth: { mode: 'none' },
    })
    if (!saved.success) throw new Error(saved.error)
  }, base)

  // 1. Settings page: generation time two minutes from now, catch-up on.
  const epoch = Date.now() + 2 * 60_000
  const at = hm(epoch)
  const localTime = new Date(epoch).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  await page.getByRole('button', { name: '项目设置', exact: true }).first().click()
  const section = page.getByLabel('科技日报设置')
  await section.locator(':scope > summary').click()
  await section.getByRole('group', { name: '什么时候生成' }).waitFor()
  assert.equal(await section.getByLabel('每天生成时间').inputValue(), '06:10')
  assert(await section.getByLabel('那时 Studio 没开，打开时补生成当天的').isChecked())
  await section.getByLabel('开启科技日报').check()
  assert(await section.getByLabel('跟随 Studio 联网搜索').isChecked())
  await section.getByLabel('使用 SearXNG 远程服务').check()
  await section.getByLabel('单轮上游请求预算').fill('3')
  await section.getByLabel('每天生成时间').fill(at)
  await section.getByRole('button', { name: '保存科技日报设置' }).click()
  await section.getByText('已保存到 科技日报/设置.yaml', { exact: false }).waitFor()
  const yaml = await readFile(join(space, '科技日报', '设置.yaml'), 'utf8')
  assert(new RegExp(`^generate_at: ['"]?${at}['"]?$`, 'm').test(yaml), yaml.slice(0, 1500))
  assert(/^catch_up: true$/m.test(yaml))
  assert(/^search_provider: searxng$/m.test(yaml))
  await section
    .locator(':scope > summary')
    .getByText(`下一次：今天 ${localTime}`, { exact: false })
    .waitFor()
  await section.getByRole('group', { name: '什么时候生成' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, 'A1-auto-settings.png') })
  step(`settings: 每天 ${at} + 补生成 saved to 设置.yaml; page shows 下一次：今天 ${localTime}`)

  // 2. Studio stays open: the run starts at that time by itself.
  view = await openToday(page)
  await view.getByText(`今天 ${localTime} 自动生成。`).waitFor()
  const line = view.getByLabel('执行详情')
  await line.getByText('定时 · 正在生成').waitFor({ timeout: 200_000 })
  assert.equal((await readRunFile())?.trigger, 'scheduled')
  await page.screenshot({ path: join(shots, 'A2-auto-scheduled.png') })
  step(`at ${at} today's page shows 定时 · 正在生成 without any click`)
  await view.getByRole('button', { name: '停止' }).click({ timeout: 5_000 })
  for (let i = 0; i < 60 && (await readRunFile())?.status === 'running'; i++)
    await new Promise((r) => setTimeout(r, 1_000))
  const stopped = await readRunFile()
  assert.equal(stopped.status, 'stopped')
  step(`scheduled run ended: ${stopped.status}`)

  // 3. Restart: today stopped or done → nothing starts.
  await s.close()
  page = await launch()
  await expectNoNewRun(stopped.runId)
  step(`restart after a ${stopped.status} run: no automatic run`)

  // 4. Restart with nothing today and the time passed → catch-up.
  await s.close()
  await rm(runPath())
  await rm(reportPath(space), { force: true })
  const beforeCatchUp = counter
  page = await launch()
  view = await openToday(page)
  await view.getByText(/今天的生成时间已过，.* 自动补生成。/).waitFor({ timeout: 20_000 })
  await page.screenshot({ path: join(shots, 'A3-auto-catch-up-pending.png') })
  await view.getByLabel('执行详情').getByText('补生成 · 正在生成').waitFor({ timeout: 60_000 })
  assert.equal((await readRunFile())?.trigger, 'catch-up')
  await page.screenshot({ path: join(shots, 'A4-auto-catch-up-running.png') })
  step('restart with no report today: the page says it will catch up, then 补生成 · 正在生成')
  const outcome = await Promise.race([
    page
      .getByLabel('科技日报日历')
      .locator(`[aria-label="${today} 有日报"]`)
      .waitFor({ timeout: 420_000 })
      .then(() => 'report'),
    view
      .getByLabel('执行详情')
      .getByText('补生成 · 生成失败')
      .waitFor({ timeout: 420_000 })
      .then(() => 'failed'),
  ])
  await page.screenshot({ path: join(shots, 'A5-auto-catch-up-outcome.png') })
  const finished = await readRunFile()
  assert.equal(counter - beforeCatchUp, 3, 'restored SearXNG request budget')
  console.log(`catch-up outcome: ${outcome} (${finished.status}) ${finished.error ?? ''}`)
  step(`catch-up run reached a real outcome: ${outcome}`)

  // 5. Restart with today's report present → nothing starts.
  await s.close()
  if (outcome === 'failed') {
    await mkdir(join(reportPath(space), '..'), { recursive: true })
    await writeFile(reportPath(space), '# 科技日报（另一台电脑同步来的）\n')
  }
  page = await launch()
  await expectNoNewRun(finished.runId)
  step('restart with today’s report present: no automatic run')

  // 6. catch_up off: nothing starts; the page names the next day's time.
  await s.close()
  await rm(runPath())
  await rm(reportPath(space))
  const file = join(space, '科技日报', '设置.yaml')
  await writeFile(
    file,
    (await readFile(file, 'utf8')).replace(/^catch_up: true$/m, 'catch_up: false'),
  )
  page = await launch()
  view = await openToday(page)
  await view.getByText(`下一次自动生成：`, { exact: false }).waitFor({ timeout: 20_000 })
  await expectNoNewRun(null)
  await view.getByText('今天的科技日报还没生成').waitFor()
  await page.screenshot({ path: join(shots, 'A6-auto-catch-up-off.png') })
  step('catch_up off: restart starts nothing and shows the next automatic time')

  await s.close()
  console.log('RESULT PASS (' + outcome + ')')
} catch (error) {
  await s.fail(error)
} finally {
  server.close()
  await s.close()
  await rm(root, { recursive: true, force: true })
}
