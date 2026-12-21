// Real Electron: My Space 饮食 page (docs/features/personal-diet.md).
// Isolated home/profile and simulated diaries; nothing touches the real My Space.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/diary-diet-smoke.mjs
import { pinSidebarEntries } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeRoot, makeHome, writeDiary, firstUse } from './diary-acceptance-lib.mjs'

const shots = resolve('docs/design/my-space-diet-2026-12-13/acceptance')
await mkdir(shots, { recursive: true })
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
// Days in the diary timezone (Asia/Shanghai), counted back from today.
const day = (back) => {
  const now = new Date(Date.now() + 8 * 3600000 - back * 86400000)
  const iso = now.toISOString().slice(0, 10)
  return { iso, md: iso.slice(5).replace('-', ''), wd: weekdays[now.getUTCDay()] }
}
const [d0, d1, d2, d3, d4] = [day(0), day(1), day(2), day(3), day(4)]
const rel = (d) => `${d.iso.slice(0, 4)}/${d.iso.slice(5, 7)}/${d.md}_${d.wd}.md`
const diary = (d, body) =>
  `# ${d.iso}\n\n${body}\n\n## 昨日总结\n\n昨日饮食：正文里的不算 榴莲 龙虾\n`

const root = await makeRoot('.cclink-diet-')
const s = await makeHome(root, 'diet')
const project = join(s.home, '模拟日记项目')
const D = '000-个人计划'

// Each diary's 昨日饮食 describes the day before it.
await writeDiary(
  project,
  D,
  rel(d2),
  diary(d2, '昨日饮食：早鸡蛋牛奶，午食堂鸡胸肉西兰花，晚西红柿炒鸡蛋；红心柚半个'),
)
await writeDiary(
  project,
  D,
  rel(d1),
  diary(d1, '昨日饮食：早水煮蛋豆浆，午没点外卖，自己炒大白菜豆腐；吃了个苹果和番茄酱薯条'),
)
await writeDiary(
  project,
  D,
  rel(d0),
  diary(d0, '昨日饮食：早鸡蛋牛奶，午外卖牛肉面，晚没吃水果，吃了娃娃菜'),
)

let passed = false
try {
  // Launch without local AI CLIs on PATH so recommendation failure degradation is deterministic.
  const page = await s.launch({
    HOME: s.home,
    CODEX_HOME: join(root, 'codex'),
    PATH: '/usr/bin:/bin',
  })
  const space = await firstUse(s, { importFrom: project })
  await pinSidebarEntries(s.page, '健康', '饮食')
  const bar = page.getByRole('group', { name: '项目功能' })

  // Sidebar order: 饮食 sits right after 健康 in My Space.
  const navLabels = (await bar.locator('button').allInnerTexts()).map((t) => t.trim())
  const healthIndex = navLabels.indexOf('健康')
  const dietIndex = navLabels.indexOf('饮食')
  assert(healthIndex >= 0 && dietIndex === healthIndex + 1, `unexpected sidebar: ${navLabels}`)

  await bar.getByRole('button', { name: '饮食', exact: true }).click()
  const diet = page.locator('.diary-ledger[aria-label="饮食"]')

  // Without AI, 今天可以买 shows the failure reason and 再试一次, without blocking records/charts.
  const buy = diet.getByRole('region', { name: '今天可以买' })
  const expectedSubtitle = `AI 按 Asia/Shanghai 和 ${Number(d0.iso.slice(5, 7))} 月 ${Number(d0.iso.slice(8))} 日 的时令推荐，没有查价格`
  await buy.getByText(expectedSubtitle).waitFor()
  await buy.getByRole('alert').waitFor()
  await buy.getByRole('button', { name: '再试一次' }).waitFor()

  // Extraction from diary text also says why it failed, and header lines still count.
  await diet.getByText(/没能从日记正文提取饮食/).waitFor()
  await diet.getByRole('button', { name: '再试提取' }).waitFor()

  // 近 30 天吃了什么: 4 × 30 cells with role="img" and exact aria-label states.
  const matrix = diet.getByRole('figure', { name: '近 30 天吃了什么' })
  await matrix.getByRole('img', { name: `${d3.iso} 水果 吃了` }).waitFor()
  await matrix.getByRole('img', { name: `${d3.iso} 蔬菜 吃了` }).waitFor()
  await matrix.getByRole('img', { name: `${d3.iso} 肉蛋奶豆 吃了` }).waitFor()
  await matrix.getByRole('img', { name: `${d3.iso} 外卖外食 吃了` }).waitFor()

  await matrix.getByRole('img', { name: `${d2.iso} 水果 吃了` }).waitFor()
  await matrix.getByRole('img', { name: `${d2.iso} 外卖外食 没提到` }).waitFor()

  await matrix.getByRole('img', { name: `${d1.iso} 水果 没提到` }).waitFor()
  await matrix.getByRole('img', { name: `${d1.iso} 蔬菜 吃了` }).waitFor()
  await matrix.getByRole('img', { name: `${d1.iso} 外卖外食 吃了` }).waitFor()

  await matrix.getByRole('img', { name: `${d0.iso} 水果 没写` }).waitFor()
  await matrix.getByRole('img', { name: `${d4.iso} 水果 没写` }).waitFor()
  assert.match(
    await matrix.locator('figcaption').innerText(),
    /记了 3 天：水果 2 天 · 蔬菜 3 天 · 肉蛋奶豆 3 天 · 外卖外食 2 天/,
  )
  assert.equal(await diet.getByText('正文里的不算').count(), 0)

  // Hovering a cell shows ChartTip with date, row state and original diary sentence.
  await matrix.getByRole('img', { name: `${d3.iso} 水果 吃了` }).hover()
  await diet.getByRole('status').filter({ hasText: '红心柚半个' }).waitFor()
  await page.screenshot({ path: join(shots, 'diet-matrix-tip.png') })

  // 记一条: writes into 饮食.md and updates both today's cells and same-day merged cells.
  const input = diet.getByRole('textbox', { name: '饮食' })
  assert.equal(await input.getAttribute('placeholder'), '早鸡蛋牛奶，午外卖，晚炒娃娃菜；柚子半个')
  await input.fill('早鸡蛋酸奶，午炒青菜豆腐干，下午砂糖橘')
  await diet.getByRole('button', { name: '记一条' }).click()
  await diet.getByRole('button', { name: '手记' }).first().waitFor()
  let file = await readFile(join(space, '饮食.md'), 'utf8')
  assert(file.includes(`| ${d0.iso} | 早鸡蛋酸奶，午炒青菜豆腐干，下午砂糖橘 |`), file)
  await matrix.getByRole('img', { name: `${d0.iso} 水果 吃了` }).waitFor()
  await matrix.getByRole('img', { name: `${d0.iso} 外卖外食 没提到` }).waitFor()

  // Same-day diary + own record merge: d1's diary had no fruit; adding an own record merges both.
  await diet.getByLabel('日期', { exact: true }).fill(d1.iso)
  await input.fill('睡前补吃了半个蜜柚')
  await diet.getByRole('button', { name: '记一条' }).click()
  await matrix.getByRole('img', { name: `${d1.iso} 水果 吃了` }).waitFor()
  await matrix.getByRole('img', { name: `${d1.iso} 水果 吃了` }).hover()
  await diet
    .getByRole('status')
    .filter({ hasText: '睡前补吃了半个蜜柚' })
    .filter({ hasText: '外卖牛肉面' })
    .waitFor()

  // 常吃的: distinct-day counts (d3 wrote 鸡蛋 twice, still 1 day -> 4 days total; 柚子 normalized -> 2 days).
  const frequent = diet.getByRole('figure', { name: '常吃的' })
  await frequent.getByRole('button', { name: /^鸡蛋\s*4$/ }).click()
  await frequent.getByText('「早鸡蛋酸奶，午炒青菜豆腐干，下午砂糖橘」').waitFor()
  await frequent.getByRole('button', { name: /^柚子\s*2$/ }).click()
  await frequent.getByText('「睡前补吃了半个蜜柚」').waitFor()
  await frequent.getByText(/红心柚半个/).waitFor()

  // 食物采购: add on the page, lowest price per 斤, edit, outside changes, delete.
  const buys = diet.getByRole('figure', { name: '食物采购' })
  const buyFile = join(space, '食物采购.md')
  await buys.getByText('还没有采购记录。').waitFor()
  const form = buys.getByRole('form', { name: '记一笔采购' })
  const buyRows = buys.getByRole('table', { name: '食物采购记录' }).locator('tbody tr')
  const buyOne = async (date, food, price, channel) => {
    await form.getByLabel('采购日期').fill(date)
    await form.getByLabel('食物').fill(food)
    await form.getByLabel('价格').fill(price)
    await form.getByLabel('渠道').fill(channel)
    await form.getByRole('button', { name: '记一笔' }).click()
    await buyRows.filter({ hasText: price }).first().waitFor()
  }
  await buyOne(d4.iso, '脐橙', '9元/公斤', '菜市场')
  await buyOne(d1.iso, '脐橙', '5.9元/斤', '盒马')
  assert.match(await buyRows.nth(0).innerText(), /5\.9元\/斤[\s\S]*盒马[\s\S]*4\.5 元\/斤 · 菜市场/)
  await buyRows.nth(0).getByRole('button', { name: '修改' }).click()
  const edit = buys.getByRole('form', { name: '修改采购记录' })
  await edit.getByLabel('价格').fill('3.9元/斤')
  await edit.getByRole('button', { name: '保存' }).click()
  await buyRows.filter({ hasText: /3\.9 元\/斤 · 盒马/ }).waitFor()
  // The Agent's file tools and the editor write the same file; the page follows by itself.
  const written = await readFile(buyFile, 'utf8')
  assert(written.includes(`| ${d1.iso} | 脐橙 | 3.9元/斤 | 盒马 |  |`), written)
  await writeFile(buyFile, `${written}| ${d0.iso} | 大白菜 | 1.2元/斤 | 菜市场 | 外部写入 |\n`)
  await buyRows.filter({ hasText: '外部写入' }).waitFor()
  await buys.scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, 'food-purchases.png') })
  await buyRows.filter({ hasText: '外部写入' }).getByRole('button', { name: '删除' }).click()
  await buys.getByRole('button', { name: '确认删除' }).click()
  await buyRows.filter({ hasText: '外部写入' }).waitFor({ state: 'detached' })
  assert(!(await readFile(buyFile, 'utf8')).includes('大白菜'))

  await page.screenshot({ path: join(shots, 'diet.png'), fullPage: true })
  passed = true
  console.log('PASS diet')
} catch (e) {
  await s.fail(e)
} finally {
  await s.close()
  if (passed) await rm(root, { recursive: true, force: true })
}
