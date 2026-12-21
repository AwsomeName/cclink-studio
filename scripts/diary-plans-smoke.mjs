import assert from 'node:assert/strict'
import { readFile, rename, unlink, symlink, utimes, rm, mkdtemp, realpath } from 'node:fs/promises'
import { makeHome, writeDiary, firstUse } from './diary-acceptance-lib.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const headerFile = (page, pattern) =>
  page.waitForFunction(
    (source) =>
      new RegExp(source).test(
        document.querySelector('.diary-plan-editor')?.getAttribute('data-file') ?? '',
      ),
    pattern.source,
  )
const root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-plans-')))
const session = await makeHome(root, 'plans', { browserAutomationMode: 'legacy-cdp' })
const history = join(session.home, '计划验收')
await writeDiary(history, '个人计划', '2026/11/1120_周五.md', '# 周五\n')
await writeDiary(history, '个人计划', '2026/周计划/旧计划.md', '# 原文\n')
let project, legacy
try {
  const realAgent = ['PLAN_AI_ACCEPTANCE', 'PLAN_YEAR_ACCEPTANCE', 'PLAN_TASK_ACCEPTANCE'].some(
    (key) => process.env[key] === '1',
  )
  const page = await session.launch(
    realAgent
      ? {}
      : {
          HOME: session.home,
          CFFIXED_USER_HOME: session.home,
          CODEX_HOME: join(root, 'codex'),
        },
  )
  project = await firstUse(session, { importFrom: history, disableAutomation: true })
  legacy = join(project, '个人计划', '2026/周计划/旧计划.md')
  await page
    .locator('.workspace-sidebar-shell')
    .getByRole('button', { name: '计划', exact: true })
    .first()
    .click()
  const plans = page.locator('.diary-plan-layout')
  const sidebar = page.locator('.workspace-sidebar-shell')
  const nav = sidebar.getByRole('region', { name: '计划导航' })
  await nav.getByText('暂无其他计划').waitFor()
  assert.equal(await plans.locator('.diary-plan-modes').count(), 0)
  assert.equal(await sidebar.locator('.activity-calendar[open]').count(), 0)
  const dock = sidebar.locator('#project-sessions')
  const heading = dock.locator('.dock-heading')
  const collapsed = (await heading.getAttribute('aria-expanded')) === 'false'
  if (collapsed) await heading.click()
  const resize = sidebar.getByRole('separator', { name: '调整会话分区高度' })
  await resize.waitFor()
  // Start on the visible top border, not the center of the invisible resize target.
  for (const delta of [-32, 32]) {
    const { x, y, width, height } = await dock.boundingBox()
    const left = x + Math.round(width * 0.7)
    await page.mouse.move(left, y)
    await page.mouse.down()
    await page.mouse.move(left, y + delta, { steps: 4 })
    await page.mouse.up()
    const after = await dock.boundingBox()
    assert.equal(after.height, height - delta, '拖动项目会话上边线调整高度')
    assert.equal(after.y, y + delta, '分隔线跟随鼠标')
  }
  if (collapsed) await heading.click()
  console.log('PASS resizing project sessions on the plan sidebar border')
  await plans.getByRole('button', { name: '空白计划' }).click()
  const editor = plans.locator('.tiptap[contenteditable=true]')
  await editor.click()
  await editor.press('End')
  await editor.press('Enter')
  await page.keyboard.insertText('本周验收记录')
  await editor.press('Meta+s')
  const header = plans.locator('.diary-plan-editor[data-file*="W"]')
  await header.waitFor({ state: 'attached' })
  const name = await header.getAttribute('data-file')
  await page.waitForFunction(
    async ({ path }) =>
      (await window.cclinkStudio.fs.readTextDocument(path)).content.includes('本周验收记录'),
    { path: join(project, '计划', '周', name.slice(0, 4), name) },
  )
  const options = plans.locator('.plan-options summary')
  await options.click()
  await plans.getByText('本周日记', { exact: true }).waitFor()
  await plans.getByText('周度计划生成', { exact: true }).waitFor()
  if (process.env.PLAN_AI_ACCEPTANCE === '1') {
    // Adjusting a plan goes through the single conversation panel on the right.
    await plans.getByRole('button', { name: '让 AI 调整' }).click()
    const composer = page.getByPlaceholder(/继续提问|输入消息/).first()
    await composer.click()
    await page.keyboard.press('Meta+ArrowDown')
    await page.keyboard.type('在备注中加入这一行文字：周四验收流转。请实际修改文件。')
    await page.keyboard.press('Enter')
    await editor
      .getByText(/周四验收流转/)
      .first()
      .waitFor({ timeout: 180000 })
    assert.match(
      await readFile(join(project, '计划', '周', name.slice(0, 4), name), 'utf8'),
      /周四验收流转/,
    )
    await page.screenshot({ path: join(session.home, '周计划-AI修改.png') })
  }
  await options.click()
  const planTitle = '产品联调工作计划'
  const other = await writeDiary(project, '计划', '12 月初稿.md', '# 首版草案\n')
  await utimes(other, 1600000000, 1600000000)
  await writeDiary(project, '计划', '长期/独立长期计划.md', '# 长期计划\n')
  await writeDiary(project, '计划', '忽略.txt', '忽略')
  await writeDiary(project, '计划', '工作.work.md', '# 工作\n')
  await writeDiary(project, '计划', '长期任务.longterm.md', '# 长期任务\n')
  await symlink(other, join(project, '计划', '链接.md'))
  const filename = '2026-12-20 至 27 日｜产品联调工作计划.md'
  const target = await writeDiary(
    project,
    '计划',
    filename,
    '# ' +
      planTitle +
      '\n\n## 近期工作优先级\n\n| 优先级 | 事项 | 本周目标 |\n| --- | --- | --- |\n| P0 | 眼镜样机 | 调整镜腿，记录试戴反馈。 |\n| P0 | 桌面端 | 核验编辑和保存流程。 |\n| P1 | 蓝牙戒指 | 检查滚动和点击。 |\n\n## 试用记录\n\n' +
      '周一核对测试设备和固件版本，周三集中试用。\n\n周四复查连接问题，周五整理下一版样机的修改清单。\n\n## 连接与切换\n\n' +
      '检查设备连接，记录使用反馈。\n\n'.repeat(30),
  )
  const others = nav.locator('.plan-other-files > button')
  await others.filter({ hasText: planTitle }).click()
  await editor.getByText(planTitle, { exact: true }).waitFor()
  assert.equal(await others.count(), 2)
  assert.match(await others.first().innerText(), /产品联调/)
  assert.equal(await nav.locator('.diary-plan-period[aria-pressed=true]').count(), 0)
  assert.equal(await plans.getByText(/周度计划生成|本周日记/).count(), 0)
  assert.equal(await plans.locator('.diary-plan-editor').getAttribute('data-file'), filename)
  const position = await nav.boundingBox()
  assert.ok(position.width > 140 && position.x < (await editor.boundingBox()).x)
  const takeShot = async (name) => {
    if (process.env.PLAN_EVIDENCE)
      await page.screenshot({ path: join(process.env.PLAN_EVIDENCE, name + '.png'), scale: 'css' })
  }
  const assertTop = async () => {
    const top = (await plans.boundingBox()).y
    const box = await plans.locator('.markdown-editor-wrapper').boundingBox()
    assert.ok(box.y >= top - 1 && box.y < top + 3, 'Editor starts at top of plans page')
    assert.ok((await editor.getByText(planTitle, { exact: true }).boundingBox()).y > top)
    assert.ok(
      await nav.evaluate((el) =>
        [
          el,
          ...el.querySelectorAll('.diary-plan-periods,.plan-period-head,.plan-other-files'),
        ].every((n) => n.scrollWidth <= n.clientWidth + 1),
      ),
    )
  }
  await assertTop()
  await takeShot('desktop')
  const widthHandle = page.locator('[data-layout-area="sidebar"]')
  const edge = await widthHandle.boundingBox()
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
  await page.mouse.down()
  await page.mouse.move(130, edge.y + edge.height / 2, { steps: 8 })
  await page.mouse.up()
  const waitWidth = (width) =>
    page.waitForFunction(
      (w) => document.querySelector('#workspace-sidebar').clientWidth === w,
      width,
    )
  await waitWidth(160)
  await assertTop()
  await takeShot('narrow')
  await widthHandle.dblclick()
  await waitWidth(250)
  await page.mouse.move(380, 100)
  await assertTop()
  console.log('PASS editor top, 160px navigation and reset to 250px')
  await editor.hover()
  await page.mouse.wheel(0, 600)
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.diary-plan-editor, .diary-plan-editor *')).some(
      (e) => e.scrollTop > 0,
    ),
  )
  assert.equal((await nav.boundingBox()).y, position.y)
  await editor.getByText(planTitle, { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('已核对')
  await page.keyboard.press('Meta+s')
  await page.waitForFunction(
    async (path) =>
      (await window.cclinkStudio.fs.readTextDocument(path)).content.includes('已核对'),
    target,
  )
  const sash = nav.getByRole('separator')
  await sash.press('ArrowUp')
  assert.equal(await sash.getAttribute('aria-valuenow'), '51')
  await nav.locator('.plan-other-head').click()
  assert.equal(await others.count(), 0)
  await nav.locator('.plan-other-head').click()
  await sidebar.locator('.activity-calendar summary').click()
  await sidebar.locator('.diary-calendar-day.today').click()
  await nav.waitFor({ state: 'detached' })
  await sidebar.getByRole('button', { name: '计划', exact: true }).click()
  await headerFile(page, /产品联调/)
  await editor
    .getByText(/已核对/)
    .first()
    .waitFor()
  await others.filter({ hasText: '12 月初稿' }).click()
  await editor.getByText('首版草案').waitFor()
  await writeDiary(project, '计划', '12 月初稿.md', '# 外部更新后的初稿\n')
  await editor.getByText('外部更新后的初稿').waitFor()
  await page.waitForFunction(() =>
    document.querySelector('.plan-other-files > button')?.textContent.includes('12 月初稿'),
  )
  assert.match(await others.first().innerText(), /12 月初稿/)
  assert.equal(
    await nav
      .locator(
        'button[aria-pressed=true].diary-plan-period, .plan-other-files button[aria-pressed=true]',
      )
      .count(),
    1,
  )
  const moved = join(project, '计划', '修订稿.md')
  await rename(other, moved)
  await plans.getByText(/已移走或删除/).waitFor()
  await others.filter({ hasText: '修订稿' }).click()
  await headerFile(page, /修订稿/)
  await unlink(moved)
  await plans.getByText(/已移走或删除/).waitFor()
  await nav.getByRole('button', { name: '本周', exact: true }).click()
  await headerFile(page, /W/)
  await editor
    .getByText(/本周验收记录/)
    .first()
    .waitFor()
  await nav.getByRole('button', { name: /更早的周/ }).click()
  await plans.getByRole('button', { name: '补写计划' }).waitFor()
  assert.equal(await others.count(), 1)
  // The first ISO week can start in December of the preceding calendar year.
  const january = nav.locator('.diary-plan-period[title$="-W01.md"]').filter({
    has: page.locator('.range', { hasText: /^12\// }),
  })
  for (let i = 0; i < 24 && !(await january.count()); i++) {
    await nav.getByRole('button', { name: /更早的周/ }).click()
  }
  assert.equal(await january.count(), 1)
  const isoYear = (await january.getAttribute('title')).match(/(\d{4})-W01\.md$/)[1]
  await january.click()
  await plans
    .locator('.diary-plan-empty h3')
    .filter({ hasText: isoYear + ' 第01周' })
    .waitFor()
  await nav.getByRole('button', { name: '本周', exact: true }).click()
  await headerFile(page, /W/)
  console.log('PASS independent documents, save, ordering, calendar, move/delete and sidebar')
  await nav.getByRole('button', { name: '月度', exact: true }).click()
  await plans.getByRole('button', { name: '空白计划' }).click()
  await headerFile(page, /^\d{4}-\d{2}\.md$/)
  await nav.getByRole('button', { name: '年度', exact: true }).click()
  await plans.getByRole('button', { name: '空白计划' }).waitFor()
  await nav.locator('.diary-plan-period').last().click()
  await plans.getByRole('button', { name: '补写计划' }).waitFor()
  assert.equal(await plans.getByRole('button', { name: 'AI 生成计划' }).count(), 0)
  await nav.locator('.diary-plan-period').first().click()
  if (process.env.PLAN_YEAR_ACCEPTANCE === '1') {
    await plans.getByRole('button', { name: 'AI 生成计划' }).click()
    await editor
      .getByText(/起草来源：AI 生成/)
      .first()
      .waitFor({ timeout: 180000 })
  } else {
    await plans.getByRole('button', { name: '空白计划' }).click()
    await headerFile(page, /^\d{4}\.md$/)
  }
  // 长期计划仍在「主页」，不进入周期选择器。
  assert.deepEqual(
    (await nav.locator('.diary-plan-modes button').allInnerTexts()).map((t) => t.trim()),
    ['周度', '月度', '年度'],
  )
  assert.equal(await nav.getByRole('button', { name: '长期', exact: true }).count(), 0)
  assert.equal(await readFile(legacy, 'utf8'), '# 原文\n')
  if (process.env.PLAN_TASK_ACCEPTANCE === '1') {
    const tasks = (await page.evaluate((p) => window.cclinkStudio.scheduledTasks.list(p), project))
      .tasks
    const monthly = tasks.find((t) => t.definition.schedule.kind === 'monthly')
    assert.equal(monthly.activation.enabled, false)
    await nav.getByRole('button', { name: '月度', exact: true }).click()
    await options.click()
    page.once('dialog', (dialog) =>
      dialog.message().includes('在此设备启用“月度计划”') ? dialog.accept() : dialog.dismiss(),
    )
    await plans.getByRole('button', { name: '启用', exact: true }).click()
    await plans.locator('.diary-plan-info .on').getByText('已启用').waitFor()
    const run = async () => {
      const result = await page.evaluate(
        (input) => window.cclinkStudio.scheduledTasks.runNow(input),
        { workspacePath: project, taskId: monthly.definition.id },
      )
      assert.equal(result.success, true, result.error?.message)
      for (let i = 0; i < 180; i++) {
        const rows = await page.evaluate(
          ([p, id]) => window.cclinkStudio.scheduledTasks.listRuns(p, id),
          [project, monthly.definition.id],
        )
        const row = rows.runs.find((r) => r.id === result.run.id)
        if (row && !['queued', 'running'].includes(row.status)) return row
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
      throw Error('月度计划生成超时')
    }
    const generated = await run()
    assert.equal(generated.status, 'completed', generated.error?.message)
    const saved = await readFile(join(project, generated.artifact.relativePath), 'utf8')
    assert.match(saved, /起草来源：AI 生成/)
    const skipped = await run()
    assert.equal(skipped.status, 'skipped', skipped.error?.message)
    assert.equal(await readFile(join(project, generated.artifact.relativePath), 'utf8'), saved)
    console.log('PASS monthly output and collision', generated.artifact.relativePath)
  }
  const scratch = await writeDiary(project, '计划', '待恢复.markdown', '# 删除前的草稿\n')
  await others.filter({ hasText: '待恢复' }).click()
  await editor.getByText('删除前的草稿').click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('保留文字')
  await unlink(scratch)
  await page.waitForFunction(
    () => !document.querySelector('.plan-other-files')?.textContent.includes('待恢复'),
  )
  await plans.locator('.markdown-conflict-banner').getByRole('button', { name: '另存为' }).waitFor()
  await editor
    .getByText(/保留文字/)
    .first()
    .waitFor()
  console.log('PASS task filtering, ISO week year and unsaved edits after external deletion')
  console.log('PASS plans')
} catch (e) {
  console.error((await session.page?.pageErrors())?.map((e) => e.message))
  if (process.env.PLAN_EVIDENCE)
    await session.page?.screenshot({ path: join(process.env.PLAN_EVIDENCE, 'failure.png') })
  await session.fail(e)
} finally {
  await session.close()
  await rm(root, { recursive: true, force: true })
}
