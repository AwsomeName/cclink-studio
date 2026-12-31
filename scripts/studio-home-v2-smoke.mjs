// Real Electron, disposable project and an isolated Hub. Pass an existing Hub
// directory to read a checked-out report instead of generating the Hub fixture.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readFile, writeFile, rm, copyFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { openHomeProject } from './studio-home-acceptance.mjs'
import { makeHome } from './diary-acceptance-lib.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'home-v2-')))
let s
try {
  console.log('Isolated Studio profile:', root)
  s = await makeHome(root, 'session', { browserAutomationMode: 'legacy-cdp', background: true })
  const project = join(s.home, 'Studio'),
    file = join(project, 'STUDIO_HOME.md')
  const raw = await readFile(process.env.HOME_V2_SAMPLE ?? 'STUDIO_HOME.md', 'utf8')
  const paths = [
    ...new Set(
      [...raw.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]).filter((t) => !t.includes(':')),
    ),
  ]
  await mkdir(project)
  for (const path of paths) {
    assert(!path.startsWith('/') && !path.split('/').includes('..'))
    await mkdir(dirname(join(project, path)), { recursive: true })
    await copyFile(path, join(project, path))
  }
  await writeFile(file, raw)
  const rulesPath = join(project, 'STUDIO_HOME.rules.md')
  const rules = await readFile('STUDIO_HOME.rules.md', 'utf8')
  await writeFile(rulesPath, rules)
  const hub = process.argv[2] ?? join(root, 'hub')
  const dest = join(hub, 'projects/cclink-studio')
  if (!process.argv[2]) {
    await mkdir(dest, { recursive: true })
    await writeFile(
      join(hub, 'projects/registry.json'),
      JSON.stringify({
        projects: [
          {
            id: 'cclink-studio',
            repo: 'AwsomeName/cclink-studio',
            scope: 'Studio',
            state: 'active',
          },
          { id: 'legacy', repo: null, scope: '旧版项目', state: 'unlinked' },
        ],
      }),
    )
    await writeFile(join(dest, 'STUDIO_HOME.md'), raw)
    await writeFile(join(dest, 'STUDIO_HOME.rules.md'), rules)
    await writeFile(
      join(dest, 'STUDIO_HOME.receipt.json'),
      JSON.stringify({
        project: 'cclink-studio',
        repo: 'AwsomeName/cclink-studio',
        revision: null,
        reportedAt: new Date().toISOString(),
        sha256: createHash('sha256').update(raw).digest('hex'),
        evidence: paths,
      }),
    )
  }
  assert.equal(await readFile(join(dest, 'STUDIO_HOME.md'), 'utf8'), raw)
  const p = await s.launch({ HOME: s.home, GH_CONFIG_DIR: join(s.home, 'no-gh') })
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1630, 1010))
  await openHomeProject(s, project)
  const ui = p.locator('.ph2:visible').first()
  const click = async (name) => ui.getByRole('button', { name, exact: true }).first().click()
  const nav = ui.locator('.ph-nav button')
  const collect = async () => {
    await nav.first().waitFor()
    assert.equal(await nav.count(), 8)
    const content = []
    for (const btn of await nav.all()) {
      await btn.click()
      const text = await ui.evaluate((node) =>
        [...node.querySelectorAll(':scope > .ph-layout,:scope > .ph-stack,:scope > .ph-grid')]
          .map((e) => {
            const copy = e.cloneNode(true)
            // Compare document data, independent of source-specific controls and notices.
            copy
              .querySelectorAll(
                '.ph-plan > .ph-head:first-child,.plan-banner,.task-quick-add,.plan-toast',
              )
              .forEach((n) => n.remove())
            return copy.textContent
          })
          .join(''),
      )
      assert(text.length > 20)
      content.push(text.replace('调整日期', '').replace(/\s/g, ''))
    }
    await nav.first().click()
    return content
  }
  const local = await collect()
  const capture = async (path) => {
    if (!path) return
    await p.mouse.move(10, 10)
    await p.locator('.studio-home.ph-host:visible').first().screenshot({ path, scale: 'css' })
  }
  await capture(process.env.HOME_SHOT)
  const timeline = ui.locator('.ph-time')
  const stages = timeline.locator('li > button')
  const checkPlan = async (editable) => {
    const tasks = timeline.locator('.task-text')
    const original = await tasks.allTextContents()
    assert(original.length > 0)
    assert(
      await tasks.evaluateAll((all) =>
        all.every((el) => el.clientHeight <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1),
      ),
    )
    await stages.first().press('End')
    assert.equal(await stages.last().getAttribute('aria-pressed'), 'true')
    assert(await timeline.evaluate((el) => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1))
    await stages.last().press('Home')
    await stages.first().press('ArrowRight')
    const name = await stages.nth(1).locator('strong').innerText()
    await ui.locator('.ph-expand').click()
    await click('全部规划')
    await ui.locator('.ph-time[data-expanded=true]').waitFor()
    assert.equal(await ui.locator('.ph-box b').first().innerText(), name)
    assert.equal(await ui.locator('.ph-jobs').count(), 0)
    assert.deepEqual(await tasks.allTextContents(), original)
    assert(
      await tasks.evaluateAll((all) => all.every((el) => el.scrollHeight <= el.clientHeight + 1)),
    )
    const tracks = await timeline.locator('.ph-axis').evaluateAll((all) =>
      all.map((el) => {
        const { top, left, right } = el.getBoundingClientRect()
        return { top, left, right }
      }),
    )
    assert.equal(new Set(tracks.map((t) => t.top)).size, 1)
    assert(tracks.every((t, i) => i === 0 || Math.abs(tracks[i - 1].right - t.left) < 1))
    await ui.locator('.ph-expand').click()
    await timeline.locator('[aria-current=step]').click()
    const active = timeline.locator('li.is-selected')
    assert.deepEqual(
      await ui.locator('.ph-jobs span').allTextContents(),
      await active.locator('.task-text').allTextContents(),
    )
    assert.equal(await ui.getByRole('button', { name: '调整日期' }).count(), editable ? 1 : 0)
    if (editable) await capture(process.env.HOME_PLAN_SHOT)
    await nav.first().click()
    return original
  }
  const jobs = await checkPlan(true)
  const countsBefore = await ui.locator('[data-count] b').allTextContents()
  const task = timeline.locator('li.is-selected .task-item').first()
  const title = await task.innerText()
  // Send the second native click with the system's double-click count, after
  // the 210 ms single-click write has already had time to run.
  await task.click()
  await p.waitForTimeout(330)
  await p.mouse.down({ clickCount: 2 })
  await p.mouse.up({ clickCount: 2 })
  await ui.locator('.ph-notepad').waitFor()
  assert.equal(await task.getAttribute('aria-checked'), 'false')
  assert.equal(await readFile(file, 'utf8'), raw)
  await click('取消')
  await ui.locator('.ph-notepad').waitFor({ state: 'detached' })
  console.log('Plan: 330ms double click entered editing with unchanged bytes')
  await task.click()
  await click('撤销')
  await ui.getByText('已撤销刚才的勾选').waitFor()
  assert.equal(await readFile(file, 'utf8'), raw)
  await task.click()
  await ui.getByRole('button', { name: '撤销' }).waitFor()
  assert.equal(await task.getAttribute('aria-checked'), 'true')
  assert.equal(await readFile(file, 'utf8'), raw.replace('- ' + title, '- [x] ' + title))
  assert.deepEqual(await ui.locator('[data-count] b').allTextContents(), countsBefore)
  await task.press('Space')
  await ui.getByText(/已恢复待办.*并保存/).waitFor()
  assert.equal(await task.getAttribute('aria-checked'), 'false')
  await task.press('Enter')
  await ui.getByText(/已完成「.*并保存/).waitFor()
  assert.equal(await task.getAttribute('aria-checked'), 'true')
  await task.dblclick()
  const input = ui.getByLabel('新增事项', { exact: true })
  await input.fill('隔离计划 $&')
  await click('纯文本 (Markdown)')
  assert((await ui.locator('.notepad-textarea').inputValue()).includes('- [x] ' + title))
  await click('清单视图')
  await input.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await ui.getByText('已保存并回读 STUDIO_HOME.md').waitFor()
  const edited = await readFile(file, 'utf8')
  assert(edited.includes('- [ ] 隔离计划 $&'))
  assert(edited.includes('- [x] ' + title))
  await ui.locator('.plan-edit').click()
  await input.fill('不可覆盖')
  await ui.locator('.plan-refresh').click()
  await click('继续编辑')
  assert.equal(await input.inputValue(), '不可覆盖')
  await writeFile(file, raw)
  await ui.getByRole('button', { name: '复制当前草稿' }).waitFor()
  assert.equal(await input.inputValue(), '不可覆盖')
  assert(await ui.getByRole('button', { name: '保存到 STUDIO_HOME.md' }).isDisabled())
  await click('刷新最新内容')
  await input.waitFor({ state: 'detached' })
  assert.equal(await readFile(file, 'utf8'), raw)
  assert.deepEqual(await ui.locator('[data-count] b').allTextContents(), countsBefore)
  console.log(
    'Plan: toggle, exact undo, double click, notepad, shortcut, dirty refresh and conflict passed',
  )
  const side = ui.locator('aside .ph-card h2').first()
  assert.equal(await side.innerText(), '项目资料')
  await writeFile(
    rulesPath,
    rules.replace('精选待办 | 概览模块 | 主栏', '精选待办 | 概览模块 | 侧栏'),
  )
  await ui.locator('aside h2').filter({ hasText: '精选待办' }).waitFor()
  await rm(rulesPath)
  await ui.locator('aside h2').filter({ hasText: '精选待办' }).waitFor({ state: 'detached' })
  assert.deepEqual(await collect(), local)
  const custom =
    '\n## 市场推广\n\n### 渠道\n\n| 平台 | 篇数 |\n| --- | --- |\n| [周刊](README.md) | 3 |\n\n- [x] 草稿\n- [ ] [复核](README.md)\n'
  const cards = '| 市场推广 | 渠道 | 表格 | 卡片 |\n'
  await writeFile(file, raw + custom)
  await nav.filter({ hasText: '市场推广' }).click()
  await ui.locator('table').waitFor()
  await ui.getByText('1 / 2 已勾选').waitFor()
  await writeFile(rulesPath, rules + cards)
  await ui.locator('.ph-cards').getByRole('button', { name: '周刊' }).waitFor()
  await ui.getByRole('button', { name: '复核', exact: true }).waitFor()
  assert.deepEqual(
    await ui
      .locator('.ph-markdown button[data-target]')
      .evaluateAll((buttons) => buttons.map((button) => button.dataset.target)),
    ['README.md', 'README.md'],
  )
  await capture(process.env.HOME_CUSTOM_SHOT)
  await writeFile(rulesPath, rules + cards.replace('卡片', '地图'))
  await ui.getByText(/展示规则第.*行无效/).waitFor()
  await ui.locator('table').waitFor()
  await writeFile(rulesPath, rules)
  await writeFile(file, raw)
  await ui.locator('[data-count=risk]').waitFor()
  console.log(
    'Layout: reorder, fallback, custom v2 tab, table, cards, task counts and invalid rules passed',
  )
  await ui.locator('[data-count=risk]').click()
  await ui.locator('input[type=search]').fill('S11')
  await ui.locator('.ph-pick').click()
  await ui.locator('dialog').getByText('未通过', { exact: true }).waitFor()
  await ui.locator('dialog summary').click()
  await ui.locator('dialog pre').filter({ hasText: '| S11 |' }).waitFor()
  await p.keyboard.press('Escape')
  await nav.first().click()
  const order = await timeline.locator('strong').allTextContents()
  // Move the second stage ahead of the first, even when both are unscheduled.
  const headings = raw.split(/\r?\n/).filter((s) => s.startsWith('### '))
  const heading = (name) => headings.find((s) => s.split(' · ')[1] === name)
  const firstDate = heading(order[0]).slice(4).split(' · ')[0]
  const earlier = new Date(firstDate === '待排期' ? '2027-01-01' : firstDate)
  earlier.setUTCDate(earlier.getUTCDate() - 1)
  const date = earlier.toISOString().slice(0, 10)
  const original = heading(order[1])
  await stages.nth(1).click()
  await click('调整日期')
  await ui.locator('input[type=date]').fill(date)
  await click('保存改期')
  await stages.first().filter({ hasText: order[1] }).waitFor()
  assert.equal(await stages.first().getAttribute('aria-pressed'), 'true')
  assert.equal(
    await readFile(file, 'utf8'),
    raw.replace(original, original.replace(/^### \S+/, '### ' + date)),
  )
  await writeFile(file, raw)
  await stages.nth(1).filter({ hasText: order[1] }).waitFor()
  console.log('Local: 8 tabs, risk search, S11 evidence, date save and external reload passed')
  await p.locator('.project-strip-spaces button').nth(2).click()
  const board = p.locator('.project-hub')
  await s.pickDirectory(hub)
  await board.getByText('选择汇总目录').click()
  await board.getByLabel('搜索项目', { exact: true }).fill('cclink-studio')
  const card = board
    .locator('.hub-card')
    .filter({ has: p.locator('.hub-card-title').filter({ hasText: 'CCLink Studio' }) })
    .first()
  await card.waitFor()
  const counts = await card.locator('[data-count] b').allTextContents()
  await card.getByRole('button', { name: '查看详情', exact: true }).click()
  const reported = await collect()
  assert.deepEqual(reported, local)
  assert.deepEqual(await checkPlan(false), jobs)
  await ui.getByText('Hub 快照只读', { exact: true }).waitFor()
  assert.equal(await ui.locator('.plan-edit').count(), 0)
  assert(await timeline.locator('.task-item').first().isDisabled())
  await ui.locator('.plan-refresh').click()
  await p.getByText('已刷新本机目录', { exact: true }).first().waitFor()
  assert.deepEqual(await ui.locator('[data-count] b').allTextContents(), counts)
  assert.equal(await ui.getByText('编辑原文').count(), 0)
  await click('查看原文')
  await board.locator('.hub-preview').filter({ hasText: 'STUDIO_HOME.md' }).waitFor()
  console.log(
    'Hub: original bytes, overview counts, all eight sections and read-only source passed',
    counts,
  )
} catch (e) {
  if (!process.argv[2])
    console.error(
      (
        await s?.page
          ?.locator('body')
          .innerText()
          .catch(() => '')
      )?.slice(0, 1300),
    )
  throw e
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
