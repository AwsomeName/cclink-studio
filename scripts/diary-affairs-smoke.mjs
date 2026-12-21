// Real Electron: My Space 事务 page (docs/design/my-space-affairs-2026-11-27/mockup-v3.html).
// Isolated home/profile and simulated diaries; nothing touches the real My Space.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/diary-affairs-smoke.mjs
import { pinSidebarEntries } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeRoot, makeHome, writeDiary, firstUse, SPACE_DIARY } from './diary-acceptance-lib.mjs'

const shots = resolve('docs/design/my-space-affairs-2026-11-27/acceptance')
await mkdir(shots, { recursive: true })
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
// Days in the diary timezone (Asia/Shanghai), counted back from today.
const day = (back) => {
  const now = new Date(Date.now() + 8 * 3600000 - back * 86400000)
  const iso = now.toISOString().slice(0, 10)
  return { iso, md: iso.slice(5).replace('-', ''), wd: weekdays[now.getUTCDay()] }
}
const [d0, d1, d2, d9] = [day(0), day(1), day(2), day(9)]
const rel = (d) => `${d.iso.slice(0, 4)}/${d.iso.slice(5, 7)}/${d.md}_${d.wd}.md`
const robot = '| 机器人 | 舵机已到。 | 确认舵机替换。 |'
const diary = (title, rows, punch = '', other = '| 机器人 | — | 确认舵机替换。 |') => `# ${title}

今日体重：

## 昨日总结

- **眼镜硬件**：喇叭到了一批，另一批预计明天到。

## 今日待做

### 眼镜项目

- [ ] 看第二批喇叭是否到货。
- [x] 核对生产文件。

## 今日打卡

${punch || '【09:00】开始干活。'}

## 项目进度与计划

### 眼镜项目

| 事项 | 进展记录 | 计划 |
| --- | --- | --- |
${rows}

### 其他项目

| 事项 | 进展记录 | 计划 |
| --- | --- | --- |
${other}
`
const pcb = '| 硬件-PCB | 厂家 A 已报价，嘉立创待询价。 | 按同版文件询 50 片。 |'
const ring = '| 硬件—戒指 | 待启动。 | — |'

const root = await makeRoot('.cclink-affairs-')
const s = await makeHome(root, 'affairs')
const project = join(s.home, '模拟日记项目')
const D = '000-个人计划'
await writeDiary(project, D, rel(d9), diary(d9.iso, [pcb, ring].join('\n')))
await writeDiary(
  project,
  D,
  rel(d2),
  diary(d2.iso, ['| 硬件—喇叭 | 现有两种喇叭。 | 先选型 |', pcb, ring].join('\n')),
)
const legs = '| 硬件—镜腿 | 开始打样。 | — |'
// d1 as the 01:00 draft wrote it: it updated 喇叭 and 机器人; then you added 一批已到 and 镜腿.
const d1Draft = diary(
  d1.iso,
  ['| 硬件-喇叭 | 现有两种喇叭。已采购。 | 到货后统一对比 |', pcb, ring].join('\n'),
  '',
  robot,
)
await writeDiary(
  project,
  D,
  rel(d1),
  diary(
    d1.iso,
    ['| 硬件-喇叭 | 现有两种喇叭。已采购，一批已到。 | 到货后统一对比 |', pcb, ring, legs].join(
      '\n',
    ),
    '',
    robot,
  ),
)
await writeDiary(
  project,
  D,
  rel(d0),
  diary(
    d0.iso,
    ['| 硬件—喇叭 | 现有两种喇叭。已采购，一批已到。 | 到货后统一对比 |', pcb, ring, legs].join(
      '\n',
    ),
    '【12:11】喇叭到了，16 点之后测试。',
    robot,
  ),
)

/** Records d1 as written by a daily-draft run, the way the scheduled task service keeps it. */
async function seedDraftRun(spaceRoot) {
  const dir = join(s.profile, 'scheduled-tasks')
  await mkdir(join(dir, 'drafts'), { recursive: true })
  const ledgerPath = join(dir, 'runs.json')
  const ledger = await readFile(ledgerPath, 'utf8')
    .then(JSON.parse)
    .catch(() => ({ schemaVersion: 2, runs: [] }))
  const id = 'affairs-smoke-draft'
  const at = Date.now() - 86400000
  ledger.runs.push({
    schemaVersion: 2,
    id,
    occurrenceKey: `manual:smoke:daily:${id}`,
    taskId: 'affairs-smoke-daily',
    taskRevision: 1,
    taskExecutionDigest: 'legacy-revision:1',
    workspaceId: 'smoke',
    workspaceRef: { kind: 'local', path: spaceRoot },
    conversationId: '',
    trigger: 'manual',
    scheduledFor: null,
    status: 'completed',
    currentStep: '任务已完成，运行结果已保存',
    createdAt: at,
    startedAt: at,
    finishedAt: at,
    artifact: {
      relativePath: `${SPACE_DIARY}/${rel(d1)}`,
      bytes: Buffer.byteLength(d1Draft),
      sha256: createHash('sha256').update(d1Draft).digest('hex'),
    },
  })
  await writeFile(ledgerPath, JSON.stringify(ledger))
  await writeFile(join(dir, 'drafts', `${id}.md`), d1Draft)
}

try {
  await s.launch()
  const space = await firstUse(s, { importFrom: project })
  await pinSidebarEntries(s.page, '事务')
  await s.close()
  await seedDraftRun(space)
  const page = await s.launch()
  if (!(await page.locator('.personal-diary-home').first().isVisible()))
    await page.getByRole('button', { name: '我的空间', exact: true }).first().click()
  const todayFile = join(space, SPACE_DIARY, rel(d0))
  const original = await readFile(todayFile, 'utf8')
  const bar = page.getByRole('group', { name: '项目功能' })

  // One group at a time; each item takes two lines: name + age, then what last changed.
  await bar.getByRole('button', { name: '事务', exact: true }).click()
  const view = page.locator('.diary-affairs')
  const tabs = view.getByRole('tablist', { name: '分组' })
  await tabs.getByRole('tab', { name: /眼镜项目/ }).waitFor()
  await tabs.getByRole('tab', { name: /其他项目/ }).waitFor()
  const glasses = view.getByRole('region', { name: '眼镜项目的事项' })
  const speaker = glasses.getByRole('button', { name: /硬件—喇叭/ })
  await speaker.waitFor()
  assert.match(await speaker.innerText(), /1 天前/)
  assert.equal(await speaker.locator('.line').innerText(), '+ 已采购，一批已到。')
  assert.match(await glasses.getByRole('button', { name: /硬件-PCB/ }).innerText(), /9 天没动/)
  // Stalled items come last; not-started ones are folded at the bottom.
  assert.match(await glasses.locator('.diary-affairs-row').last().innerText(), /硬件-PCB/)
  assert.equal(await glasses.locator('.diary-affairs-row', { hasText: '硬件—戒指' }).count(), 0)
  await glasses.getByRole('button', { name: /未开始 1/ }).waitFor()
  await glasses.getByText('今日待做 2 条，已勾 1').waitFor()
  // The first item is open on the right without a click.
  const detail = view.locator('.diary-affairs-detail')
  await detail.getByRole('heading', { name: '硬件—喇叭' }).waitFor()
  await page.screenshot({ path: join(shots, 'overview.png') })
  await glasses.getByRole('button', { name: /超过 7 天没动 1/ }).click()
  assert.equal(await glasses.locator('.diary-affairs-row').count(), 1)
  await glasses.getByRole('button', { name: /进行中 3/ }).click()
  await glasses.getByRole('button', { name: /未开始 1/ }).click()
  await glasses.locator('.diary-affairs-row', { hasText: '硬件—戒指' }).waitFor()

  // Detail: how the row changed day by day, plus today's 打卡 that mentions it.
  await speaker.click()
  const list = detail.getByRole('list', { name: '进展记录' })
  await list.getByText('首次出现').waitFor()
  await list.getByText('表格这一行和前一篇一样').waitFor()
  await list.getByText('【12:11】喇叭到了，16 点之后测试。').waitFor()
  assert.equal(await list.locator('ins').first().innerText(), '已采购，一批已到。')
  // d1's draft is known: the draft wrote 已采购, you added 一批已到 afterwards.
  const yesterday = list.locator('li', { hasText: `日记 ${d1.md}` })
  await yesterday.getByText('起草后你又改了').waitFor()
  assert.match(
    await yesterday.locator('.drafted').innerText(),
    /起草时写的\s*现有两种喇叭。已采购。/,
  )
  await page.screenshot({ path: join(shots, 'detail.png') })

  // Rows the draft changed alone, and rows you added, are told apart too.
  await tabs.getByRole('tab', { name: /其他项目/ }).click()
  await view
    .getByRole('region', { name: '其他项目的事项' })
    .getByRole('button', { name: /机器人/ })
    .click()
  await list
    .locator('li', { hasText: `日记 ${d1.md}` })
    .getByText('起草更新')
    .waitFor()
  await tabs.getByRole('tab', { name: /眼镜项目/ }).click()
  await glasses.getByRole('button', { name: /硬件—镜腿/ }).click()
  await list
    .locator('li', { hasText: `日记 ${d1.md}` })
    .getByText('你加的')
    .waitFor()
  await page.screenshot({ path: join(shots, 'source-you.png') })
  await speaker.click()
  await detail.getByRole('heading', { name: '硬件—喇叭' }).waitFor()

  // Click the cell to edit it in place: only that row of today's diary changes; undo restores it.
  const card = detail.getByRole('group', { name: '今天这一行' })
  await card.getByRole('button', { name: /^进展：/ }).click()
  await card
    .getByRole('textbox', { name: '进展' })
    .fill('现有两种喇叭。已采购，两批都已到货，晚上逐板试听。')
  await card.getByText(`将改动 ${d0.md}_${d0.wd}.md 第`).waitFor()
  await page.screenshot({ path: join(shots, 'write.png') })
  await card.getByRole('button', { name: '写入今天日记' }).click()
  await detail.getByText(`已写入 ${d0.md}_${d0.wd}.md 第`).waitFor()
  const written = await readFile(todayFile, 'utf8')
  const row = '| 硬件—喇叭 | 现有两种喇叭。已采购，两批都已到货，晚上逐板试听。 | 到货后统一对比 |'
  assert(written.includes(row), written)
  assert.equal(
    written.replace(row, '| 硬件—喇叭 | 现有两种喇叭。已采购，一批已到。 | 到货后统一对比 |'),
    original,
  )
  // The list and the timeline now show today's change.
  await list.locator('ins', { hasText: '两批都已到货，晚上逐板试听。' }).waitFor()
  await glasses.getByText('+ 两批都已到货，晚上逐板试听。').waitFor()
  await detail.getByRole('button', { name: '撤销这次写入' }).click()
  await list.getByText('表格这一行和前一篇一样').waitFor()
  assert.equal(await readFile(todayFile, 'utf8'), original)

  // Esc gives up without writing; ⌘↩ writes.
  await card.getByRole('button', { name: /^计划：/ }).click()
  await card.getByRole('textbox', { name: '计划' }).fill('不该写进去')
  await card.getByRole('textbox', { name: '计划' }).press('Escape')
  assert.equal(await card.getByRole('textbox').count(), 0)
  assert.equal(await readFile(todayFile, 'utf8'), original)
  await card.getByRole('button', { name: /^计划：/ }).click()
  await card.getByRole('textbox', { name: '计划' }).fill('逐板试听，再换型号复核。')
  await card.getByRole('textbox', { name: '计划' }).press('Meta+Enter')
  await detail.getByText(`已写入 ${d0.md}_${d0.wd}.md 第`).waitFor()
  assert((await readFile(todayFile, 'utf8')).includes('| 逐板试听，再换型号复核。 |'))
  await bar.getByRole('button', { name: '今天', exact: true }).click()
  await page.getByText('逐板试听，再换型号复核。').first().waitFor()
  await page.screenshot({ path: join(shots, 'today-diary.png') })
  console.log('PASS affairs')
} catch (e) {
  await s.fail(e)
} finally {
  await s.close()
}
