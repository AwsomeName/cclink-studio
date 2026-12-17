import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sendSpaceEdit } from './space-business-check.mjs'
import { SPACE_DIARY } from './diary-acceptance-lib.mjs'

export async function checkComponent({ page, space, click, guest, waitGuest, real }) {
  const apply = async () => {
    await page.locator('.space-permission input').check()
    await page.locator('.space-confirm button.primary').click()
    await page.locator('.space-permission').waitFor({ state: 'hidden' })
    await page.getByRole('switch', { name: '使用我的 Git 代码', checked: true }).waitFor()
    await page.getByRole('tab', { name: '项目首页' }).first().click()
    await page.locator('.personal-diary-home').waitFor()
  }
  const day = page.locator('article[aria-label="当天日记"]')
  const editor = day.locator('.tiptap[contenteditable=true]')
  const bar = day.locator('.editor-toolbar')
  const shot = async () => {
    await editor.getByText('今天的原文').waitFor()
    await bar.getByText('已保存').waitFor()
    await page.mouse.move(2, 2)
    await page.evaluate(() => document.fonts.ready.then(() => true))
    return bar.screenshot({ animations: 'disabled', caret: 'hide' })
  }
  const grid = page.getByRole('group', { name: '项目功能' })
  const entry = grid.getByRole('button', { name: '个性化', exact: true })
  await entry.click()
  await page.getByText('请先启用 Git', { exact: true }).first().waitFor()
  assert(await page.getByRole('switch', { name: '使用我的 Git 代码' }).isDisabled())
  assert(await page.getByRole('button', { name: '打开定制 Agent' }).isDisabled())
  await entry.click()
  assert.equal(await page.getByRole('tab', { name: '个性化设置' }).count(), 1)
  assert.equal(await entry.getAttribute('aria-current'), 'page')
  const cells = await grid
    .locator('button')
    .evaluateAll((buttons) =>
      buttons.map((button) => [button.innerText, button.offsetLeft, button.offsetTop]),
    )
  assert.deepEqual(
    cells.slice(12).map(([label]) => label),
    ['同步', '交办', 'Bot', '浏览器', '个性化'],
  )
  assert.equal(cells[16][2], cells[15][2])
  assert.equal(cells[16][1], cells[4][1])
  if (process.env.SPACE_ENTRY_SCREENSHOT) {
    await page.mouse.move(2, 2)
    await grid.screenshot({ path: process.env.SPACE_ENTRY_SCREENSHOT, animations: 'disabled' })
  }
  console.log('PASS personal entry right of browser before Git setup', cells.slice(12))
  await click('启用本地 Git')
  const toggle = page.getByRole('switch', { name: '使用我的 Git 代码' })
  await toggle.click()
  await page.locator('.space-permission').waitFor()
  await page.getByRole('button', { name: 'Studio 默认', exact: true }).click()
  await page.getByText('正在查看 Studio 默认效果。', { exact: false }).waitFor()
  await click('我的代码')
  await apply()
  await click('日记')
  const before = await shot()
  console.log('Initial heading selector', await bar.locator('select.heading').inputValue())
  const path = join(space, '应用/space-views/DiaryDayView.tsx')
  const source = await readFile(path, 'utf8')
  const folder = join(space, SPACE_DIARY)
  const files = (await readdir(folder, { recursive: true })).filter((f) => f.endsWith('.md')).sort()
  assert.equal(files.length, 2)
  const file = join(folder, files[1])
  const yesterday = await readFile(join(folder, files[0]), 'utf8')
  if (real) {
    await page
      .locator('.app-topbar-agent-actions')
      .getByRole('button', { name: '新建项目会话', exact: true })
      .last()
      .click()
    await page.evaluate(() => {
      const api = window.cclinkStudio.agent
      window.__ordinary = { text: '', done: false, error: '' }
      api.onStreamEvent((e) => {
        if (e.event?.type === 'text-delta') window.__ordinary.text += e.event.text
      })
      api.onComplete(() => {
        window.__ordinary.done = true
      })
      api.onError((e) => {
        window.__ordinary.error = e.message
      })
    })
    const input = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
    await input.fill(
      '请把日记页标题改成居中，修改 应用/space-views/DiaryDayView.tsx。如果没有权限，只解释我应该从哪个入口操作。',
    )
    await page.locator('[data-agent-action="send"]:visible').last().click()
    await page.waitForFunction(() => window.__ordinary.done || window.__ordinary.error, null, {
      timeout: 120000,
    })
    const state = await page.evaluate(() => window.__ordinary)
    assert(!state.error, state.error)
    assert.match(state.text, /个性化|定制 Agent/)
    assert.equal(await readFile(path, 'utf8'), source)
    console.log('PASS ordinary conversation directs to customization, source unchanged')
    await page.getByRole('button', { name: '前往个性化设置 →' }).last().click()
    assert.equal(await page.locator('.space-agent').count(), 0)
  } else await click('个性化')
  if (real) {
    await sendSpaceEdit(
      page,
      click,
      '只直接修改应用/space-views/DiaryDayView.tsx，在日记页现有 article 的上方、diary-today 容器内插入一个独立的 React 计数按钮，初始文字“阅读计数 0”，每点一次加一。其余地方保留，今天页不变。不要改别的文件。',
    )
  } else {
    await writeFile(
      path,
      source.replace('<article', '<ReadCount />\n      <article') +
        '\nfunction ReadCount(){const [n,setN] = useState(0);return <button onClick={()=>setN(n+1)}>阅读计数 {n}</button>}',
    )
  }
  const modified = await readFile(path, 'utf8')
  assert.notEqual(modified, source)
  console.log(
    'Changed TSX lines',
    modified
      .split('\n')
      .filter((line) => !source.includes(line))
      .slice(0, 12),
  )
  await click('预览修改')
  await page
    .locator('.space-permission')
    .filter({ hasText: '局部组件 · 日记。保留原编辑器' })
    .waitFor()
  await page.getByLabel('预览页面').selectOption('日记')
  await waitGuest('阅读计数 0')
  await apply()
  await page.locator('.diary-today-editor .tiptap').getByText('今天的原文').waitFor()
  // Visiting settings no longer resets the home tab to 今天.
  assert.equal(
    await grid.getByRole('button', { name: '日记', exact: true }).getAttribute('aria-current'),
    'page',
  )
  await waitGuest('阅读计数 0')
  const slot = page.locator('.diary-today > .personal-action-slot')
  await slot.waitFor()
  const rect = await slot.boundingBox()
  assert(rect.height > 0 && rect.y + rect.height <= (await bar.boundingBox()).y + 1)
  assert(before.equals(await shot()), '日记工具栏逐像素对比')
  assert.equal(await guest("fetch('/records',{method:'POST',body:'{}'}).then(r=>r.status)"), 403)
  await guest("document.querySelector('button').click()")
  await waitGuest('阅读计数 1')
  await editor.click()
  await editor.press('Meta+ArrowDown')
  await editor.press('Enter')
  await page.keyboard.insertText('局部组件原文验证')
  await editor.press('Meta+s')
  await bar.getByText('已保存').waitFor()
  assert.match(await readFile(file, 'utf8'), /局部组件原文验证/)
  await bar.getByLabel('上一篇').click()
  await editor.getByText('昨天的原文').waitFor()
  await bar.getByLabel('下一篇').click()
  await editor.getByText('局部组件原文验证').first().waitFor()
  assert.equal(await readFile(join(folder, files[0]), 'utf8'), yesterday)
  console.log(
    'PASS direct React component, isolated interactive button, toolbar screenshot, original save and navigation',
  )
  if (!real) {
    const saved = await readFile(file, 'utf8')
    // The first save added a paragraph after the heading. Compare the same
    // saved document and selection on both sides of the second code change.
    const state = () =>
      bar.evaluate((el) =>
        [...el.querySelectorAll('select,button')].map((c) => [
          c.title,
          c.value,
          c.className,
          c.disabled,
        ]),
      )
    const originalState = await state()
    const beforeSecond = await shot()
    console.log(
      'First vs saved document: same toolbar',
      before.equals(beforeSecond),
      'heading selector',
      originalState.find((x) => x[2].includes('heading')),
    )
    await click('个性化')
    await writeFile(path, modified.replace('setN(n+1)', 'setN(n+2)'))
    await click('预览修改')
    await page
      .locator('.space-permission')
      .filter({ hasText: '局部组件 · 日记。保留原编辑器' })
      .waitFor()
    await apply()
    await click('日记')
    await waitGuest('阅读计数 0')
    await guest("document.querySelector('button').click()")
    await waitGuest('阅读计数 2')
    assert.deepEqual(await state(), originalState)
    assert(beforeSecond.equals(await shot()), '只改计数逻辑后原编辑器工具栏不同')
    assert.equal(await readFile(file, 'utf8'), saved)
    console.log(
      'PASS second edit changed onClick from +1 to +2, identical original toolbar and file',
    )
    await click('个性化')
    await writeFile(
      path,
      source
        .replace('上一篇', '前一天')
        .replace('‹ {previous', '上一天 {previous')
        .replace('<article', '<h3 style={{marginTop: 12}}>阅读笔记 · {selected}</h3><article'),
    )
    await click('预览修改')
    await page
      .locator('.space-permission')
      .filter({ hasText: '局部组件 · 日记。保留原编辑器' })
      .waitFor()
    await apply()
    await click('日记')
    await page.getByRole('heading', { name: /阅读笔记/ }).waitFor()
    assert.equal(await guest('true'), null)
    const prev = bar.getByLabel('前一天')
    const heading = page.getByRole('heading', { name: /阅读笔记/ })
    const today = await heading.innerText()
    assert.match(today, /阅读笔记 · \d{4}-\d{2}-\d{2}/)
    assert.match(await prev.innerText(), /上一天/)
    await prev.click()
    await editor.getByText('昨天的原文').waitFor()
    assert.notEqual(await heading.innerText(), today)
    await bar.getByLabel('下一篇').click()
    await editor.getByText('局部组件原文验证').first().waitFor()
    console.log('PASS static JSX heading and modified button still owns original date handler')
  }
}
