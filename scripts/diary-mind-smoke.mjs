// Real Electron: My Space 心理 page (docs/design/my-space-mind-2026-11-30/mockup.html).
// Isolated home/profile and simulated diaries; nothing touches the real My Space.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/diary-mind-smoke.mjs
import { pinSidebarEntries } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeRoot, makeHome, writeDiary, firstUse } from './diary-acceptance-lib.mjs'

const shots = resolve('docs/design/my-space-mind-2026-11-30/acceptance')
await mkdir(shots, { recursive: true })
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
// Days in the diary timezone (Asia/Shanghai), counted back from today.
const day = (back) => {
  const now = new Date(Date.now() + 8 * 3600000 - back * 86400000)
  const iso = now.toISOString().slice(0, 10)
  return { iso, md: iso.slice(5).replace('-', ''), wd: weekdays[now.getUTCDay()] }
}
const [d0, d1, d2, d3] = [day(0), day(1), day(2), day(3)]
const rel = (d) => `${d.iso.slice(0, 4)}/${d.iso.slice(5, 7)}/${d.md}_${d.wd}.md`
const diary = (d, body) => `# ${d.iso}\n\n${body}\n\n## 昨日总结\n\n昨日心情：正文里的不算 1 绝望\n`

const root = await makeRoot('.cclink-mind-')
const s = await makeHome(root, 'mind')
const project = join(s.home, '模拟日记项目')
const D = '000-个人计划'
// Each diary's 昨日 lines describe the day before it; 昨日睡眠 is that day's night.
await writeDiary(
  project,
  D,
  rel(d3),
  diary(d3, '昨日心情：6 还行\n昨日精力：3\n昨日睡眠：11点睡，7点醒'),
)
await writeDiary(
  project,
  D,
  rel(d2),
  diary(
    d2,
    '昨日心情：2 崩溃，打板报价又被退回\n昨日精力：1，下午撑不住\n昨日睡眠：1点睡，5点半醒',
  ),
)
await writeDiary(
  project,
  D,
  rel(d1),
  diary(d1, '昨日心情：累，抱着孩子走了两个小时\n昨日精力：2\n昨日睡眠：12点睡，7点醒'),
)
await writeDiary(project, D, rel(d0), diary(d0, '昨日心情：4 累，因为额度用完\n昨日精力：3'))

try {
  const page = await s.launch()
  const space = await firstUse(s, { importFrom: project })
  await pinSidebarEntries(s.page, '心理')
  const bar = page.getByRole('group', { name: '项目功能' })

  await bar.getByRole('button', { name: '心理', exact: true }).click()
  const mind = page.locator('.diary-ledger[aria-label="心理"]')
  const energy = mind.getByRole('figure', { name: /精力和前一晚睡眠/ })
  await energy.locator('circle.dot').nth(3).waitFor()
  assert.equal(await energy.locator('circle.dot').count(), 4)
  await mind.getByText('心理.md 只在本机 · 不同步 · 定时任务不读').waitFor()
  // d2's diary says 精力 1 about d3; d3's diary says the night before d3 was 11 点睡、7 点醒.
  const dots = await energy.locator('circle.dot').all()
  const low = await dots[1].boundingBox()
  await page.mouse.move(low.x + low.width / 2, low.y + low.height / 2)
  await mind
    .getByRole('status')
    .filter({ hasText: '精力 1' })
    .filter({ hasText: '前一晚睡了 8 小时' })
    .waitFor()
  await page.screenshot({ path: join(shots, 'mind-energy.png') })

  // 记一条 writes one diary-style 心情 value and the 精力 into 心理.md's mood table.
  await mind.getByRole('textbox', { name: '心情 0–10' }).fill('7')
  await mind.getByRole('textbox', { name: '情绪词' }).fill('踏实')
  await mind.getByRole('textbox', { name: '精力 1–5' }).fill('4')
  await mind.getByRole('textbox', { name: '因为什么（可空）' }).fill('睡够了')
  await mind.getByRole('button', { name: '记一条' }).click()
  await mind.getByRole('button', { name: '手记' }).first().waitFor()
  let file = await readFile(join(space, '心理.md'), 'utf8')
  assert(file.includes(`| ${d0.iso} | 7 踏实，因为睡够了 | 4 |`), file)
  assert(file.indexOf(d0.iso) < file.indexOf('## 想法记录'), file)

  // Mood calendar: today's own record wins over the diary's; the prose line is not read.
  const heat = mind.getByRole('figure', { name: /心情，近/ })
  await heat.getByRole('img', { name: `${d0.iso} 7/10 踏实` }).waitFor()
  await heat.getByRole('img', { name: `${d1.iso} 4/10 累` }).waitFor()
  await heat.getByRole('img', { name: `${d2.iso} 累（没打分）` }).waitFor()
  assert.equal(await mind.getByText('正文里的不算').count(), 0)

  // Emotion words: raw words counted; picking one lists its days and reasons.
  const words = mind.getByRole('figure', { name: '常写的情绪词' })
  await words.getByRole('button', { name: /^累\s*2$/ }).click()
  await words.getByText('「抱着孩子走了两个小时」').waitFor()
  await words.getByText('「额度用完」').waitFor()
  await words.getByRole('button', { name: /^崩溃/ }).click()
  await words.getByText('「打板报价又被退回」').waitFor()
  await page.screenshot({ path: join(shots, 'mind.png'), fullPage: true })

  // Thought record: written under 想法记录, listed, and 陪我梳理 only prefills the Agent.
  const thoughts = mind.getByRole('region', { name: '想法记录' })
  await thoughts.getByRole('button', { name: '新建一条' }).click()
  const form = thoughts.getByRole('form', { name: '新建想法记录' })
  await form.getByLabel('当时发生了什么').fill('打板报价被退回，要重算')
  await form.getByLabel('冒出来的想法').fill('我什么都推不动，这周白干了')
  await form.getByLabel('情绪', { exact: true }).fill('崩溃 8')
  await form.getByLabel('支持或不支持它的事实').fill('喇叭测完了，首个用例跑通了')
  await form.getByRole('button', { name: '记下来' }).click()
  await thoughts.getByRole('cell', { name: '我什么都推不动，这周白干了' }).waitFor()
  file = await readFile(join(space, '心理.md'), 'utf8')
  assert(
    file.includes(
      `| ${d0.iso} | 打板报价被退回，要重算 | 我什么都推不动，这周白干了 | 崩溃 8 | 喇叭测完了，首个用例跑通了 |  |`,
    ),
    file,
  )
  assert(file.indexOf('## 想法记录') < file.indexOf('打板报价被退回'), file)
  await thoughts.getByRole('button', { name: '陪我梳理' }).click()
  await page.waitForFunction(() =>
    [...document.querySelectorAll('textarea')].some((t) =>
      t.value.includes('冒出来的想法：我什么都推不动'),
    ),
  )
  const prefilled = await page.evaluate(
    () =>
      [...document.querySelectorAll('textarea')].find((t) => t.value.includes('帮我梳理'))?.value ??
      '',
  )
  assert(prefilled.includes('不要下诊断'), prefilled)
  assert(!prefilled.includes('7 踏实'), prefilled)
  await thoughts.scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, 'mind-thought.png') })
  console.log('PASS mind')
} catch (e) {
  await s.fail(e)
} finally {
  await s.close()
}
