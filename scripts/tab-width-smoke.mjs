// Run after electron-vite build: DIARY_BUILD=out node scripts/tab-width-smoke.mjs
// Real Studio with an isolated home, simulated documents and AI drafting disabled.
import { selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { firstUse, makeHome, SPACE_DIARY, writeDiary } from './diary-acceptance-lib.mjs'
import { createFromTabMenu } from './tab-create-menu.mjs'

const root = await realpath(await mkdtemp(join(tmpdir(), 'tab-width-')))
console.log('Temporary profile', root)
const source = [
  '# 工作记录',
  '',
  '| 分类 | 项目 | 项目简介 | 研发位 | 引入并登记 | 进入开发 |',
  '|---|---|---|---|---|---|',
  '| 产品研发 | studio | 桌面工作台 | 主机 | 是 | 是 |',
  '| 市场营销 | demo-marketing | 内容创作、渠道及效果分析 | 副机 | | |',
  '',
].join('\n')

async function checkDocument(page, selector) {
  const table = page.locator(selector + ' .tiptap table').first()
  await table.waitFor()
  const widths = await table.evaluate((t) => {
    const pane = t.closest('.tiptap-editor')
    const css = getComputedStyle(pane)
    return {
      available: pane.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
      text: t.closest('.tiptap').offsetWidth,
      table: t.offsetWidth,
      overflow: pane.scrollWidth - pane.clientWidth,
    }
  })
  console.log(selector, widths)
  assert(Math.abs(widths.text - widths.available) <= 1)
  assert(Math.abs(widths.table - widths.available) <= 1)
  assert(widths.overflow <= 1)
  return widths.available
}

// Exercise the loaded CSS without a data source, remote account or live web affair.
async function checkPanelStyles(page) {
  const samples = await page.evaluate(() => {
    const panel = document.createElement('div')
    panel.className = 'workbench-content'
    panel.style.cssText = 'position: fixed; visibility: hidden; height: 600px'
    document.body.append(panel)
    try {
      return [280, 500, 1100].flatMap((width) => {
        panel.style.width = width + 'px'
        return ['data-source-query-body', 'web-affair-main-grid'].map((name) => {
          const grid = document.createElement('div')
          grid.className = name
          panel.replaceChildren(grid)
          const expected = width <= 500 ? 1 : name === 'data-source-query-body' ? 3 : 2
          for (let i = 0; i < 3; i++) {
            const item = document.createElement('div')
            item.textContent = '内容'
            grid.append(item)
          }
          const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length
          return { name, width, expected, columns, overflow: grid.scrollWidth - grid.clientWidth }
        })
      })
    } finally {
      panel.remove()
    }
  })
  for (const sample of samples) {
    assert.equal(sample.columns, sample.expected, JSON.stringify(sample))
    assert(sample.overflow <= 1, JSON.stringify(sample))
  }
}

let session
try {
  session = await makeHome(root, 'test')
  const history = join(session.home, 'history')
  const now = new Date()
  const [year, month, day] = now.toLocaleDateString('en-CA').split('-')
  const file =
    year + '/' + month + '/' + month + day + '_周' + '日一二三四五六'[now.getDay()] + '.md'
  await writeDiary(history, SPACE_DIARY, file, source)
  const page = await session.launch()
  const space = await firstUse(session, { importFrom: history, disableAutomation: true })
  const resize = async (width) => {
    await session.app.evaluate(
      ({ BrowserWindow }, w) =>
        BrowserWindow.getAllWindows()
          .find((win) => win.isVisible())
          .setSize(w, 860),
      width,
    )
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    )
  }
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  await resize(1850)
  assert((await checkDocument(page, 'article[aria-label="今天的日记"]')) > 760)
  await checkPanelStyles(page)
  await selectCapability(page, '日记')
  await checkDocument(page, 'article[aria-label="当天日记"]')
  await writeDiary(space, '计划/长期', '宽度检查.md', source)
  await click('主页')
  await page.locator('.plan-card', { hasText: '宽度检查' }).click()
  await checkDocument(page, '.plan-detail-editor')
  await writeDiary(space, '科技日报', year + '/' + month + '/' + month + day + '.md', source)
  await click('科技日报')
  await checkDocument(page, '.techdaily-day')
  await resize(1210)
  assert((await checkDocument(page, '.techdaily-day')) < 760)
  await resize(1850)
  await selectCapability(page, '今天')
  await checkDocument(page, 'article[aria-label="今天的日记"]')
  assert.equal(await readFile(join(space, SPACE_DIARY, file), 'utf8'), source)

  for (let i = 0; i < 8; i++) await createFromTabMenu(page, 'Markdown')
  await click('向右拆分')
  const sash = page.locator('.editor-group-sash')
  await sash.waitFor()
  const handle = await sash.boundingBox()
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 120)
  await page.mouse.down()
  await page.mouse.move(1, handle.y + 120, { steps: 5 })
  await page.mouse.up()
  const split = async (width) => {
    await resize(width)
    const sizes = await page
      .locator('.editor-group')
      .evaluateAll((groups) => groups.map((g) => g.getBoundingClientRect().width))
    console.log('Split', width, sizes)
    assert.equal(sizes.length, 2)
    const [left, right] = sizes
    assert(Math.abs(left - Math.min(280, (left + right) / 2)) <= 1)
    assert(right >= left - 1)
    return sizes
  }
  const preferred = await split(1850)
  await split(1350)
  const narrow = await split(1150)
  assert(narrow[0] + narrow[1] < 560)
  assert.deepEqual(await split(1850), preferred)
  console.log('PASS Markdown width, panel styles, split limits and restoration')
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
}
