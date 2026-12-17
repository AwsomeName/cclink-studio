import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { sendSpaceEdit } from './space-business-check.mjs'
import { SPACE_DIARY } from './diary-acceptance-lib.mjs'

export async function checkDiaryLayout({ page, space, click, guest, real }) {
  const apply = async () => {
    await page.locator('.space-permission input').check()
    await page.locator('.space-confirm button.primary').click()
    await page.locator('.space-permission').waitFor({ state: 'hidden' })
    await click('今天')
    await page.locator('.personal-diary-home').waitFor()
  }
  const today = page.locator('.diary-today-editor .tiptap').first()
  if (real) {
    const blank = page
      .getByRole('button', { name: '空白模板（未经 AI 起草）', exact: true })
      .first()
    await today.or(blank).first().waitFor({ timeout: 25000 })
    if (await blank.isVisible()) await blank.click()
    await today.waitFor()
    await click('个性化')
    await click('启用本地 Git')
    await page.getByRole('switch', { name: '使用我的 Git 代码' }).click()
  } else await click('预览修改')
  await apply()
  await today.waitFor()
  const measure = (el) =>
    el.evaluate((node) => {
      const style = getComputedStyle(node)
      return {
        width: style.maxWidth,
        top: getComputedStyle(node.closest('.tiptap-editor')).paddingTop,
      }
    })
  const stock = await measure(today)
  await click('日记')
  const article = page.locator('article[aria-label="当天日记"]')
  const editor = article.locator('.tiptap[contenteditable=true]')
  const toolbar = article.locator('.editor-toolbar')
  const capture = async () => {
    await editor.waitFor()
    await toolbar.locator('.toolbar-save-control').filter({ hasText: '已保存' }).waitFor()
    await page.mouse.move(2, 2)
    await page.evaluate(() => document.fonts.ready.then(() => true))
    return toolbar.screenshot({ animations: 'disabled', caret: 'hide' })
  }
  const original = await capture()
  assert.deepEqual(await measure(editor), stock)
  const folder = join(space, SPACE_DIARY)
  const paths = (await readdir(folder, { recursive: true })).filter((n) => n.endsWith('.md'))
  assert.equal(paths.length, real ? 2 : 1)
  const path = join(folder, paths.sort().at(-1))
  const before = await readFile(path, 'utf8')
  const file = join(space, '应用', '日记-布局.css')
  await click('个性化')
  if (real) {
    await sendSpaceEdit(
      page,
      click,
      '只调整日记页正文的布局，把正文最大宽度设为 516px，水平居中，正文区域顶部内边距设为 37px。保留原工具栏、日期切换和保存方式，不改变今天页。不要读取资料或操作 Git。',
    )
    console.log('Codex layout', await readFile(file, 'utf8'))
  } else {
    await writeFile(
      file,
      '.tiptap { max-width: 516px; margin-inline: auto; } .tiptap-editor { padding-top: 37px; }',
      { flag: 'wx' },
    )
  }
  await click('预览修改')
  await page
    .locator('.space-permission')
    .filter({ hasText: '局部布局 · 日记。保留原编辑器和保存流程' })
    .waitFor()
  const sample = async (name, width) => {
    await page.getByLabel('预览页面').selectOption(name)
    for (let i = 0; i < 60; i++) {
      const result = await guest(
        "document.querySelector('.tiptap') && getComputedStyle(document.querySelector('.tiptap')).maxWidth",
      )
      if (result === width) return
      await page.waitForTimeout(100)
    }
    throw Error(
      name +
        ' preview layout: ' +
        (await guest(
          "document.body.innerText.slice(0,100) + document.querySelector('#root style')?.innerText",
        )),
    )
  }
  await sample('日记', '516px')
  await sample('今天', stock.width)
  assert.equal(await readFile(path, 'utf8'), before)
  await apply()
  await today.waitFor()
  assert.deepEqual(await measure(today), stock)
  await click('日记')
  const after = await capture()
  assert.deepEqual(await measure(editor), { width: '516px', top: '37px' })
  assert(original.equals(after), '同一页未修改的工具栏像素有变化')
  assert.equal(await guest('true'), null)
  await editor.click()
  await editor.press('Meta+ArrowDown')
  await editor.press('Enter')
  await page.keyboard.insertText('布局后原文保存')
  await editor.press('Meta+s')
  await toolbar.locator('.toolbar-save-control').filter({ hasText: '已保存' }).waitFor()
  assert.match(await readFile(path, 'utf8'), /布局后原文保存/)
  if (real) {
    await toolbar.getByLabel('上一篇').click()
    await editor.getByText('昨天的原文').waitFor()
    assert.deepEqual(await measure(editor), { width: '516px', top: '37px' })
    await toolbar.getByLabel('下一篇').click()
    await editor.getByText('布局后原文保存').first().waitFor()
  }
  await click('今天')
  await today.getByText('布局后原文保存').first().waitFor()
  assert.deepEqual(await measure(today), stock)
  console.log(
    'PASS diary layout, unchanged toolbar screenshot, native save to original file, Today retained',
  )
  if (!real) {
    await click('个性化')
    await unlink(file)
    // Edit the original stylesheet directly. Move the date controls out
    // onto a separate row while retaining the original editor and actions.
    const shared = join(space, '应用/space-views/diary.css')
    const css = await readFile(shared, 'utf8')
    await writeFile(
      shared,
      '/* @space-pages 日记 */\n' +
        css.replace('max-width: 760px;', 'max-width: 540px;') +
        '\n.editor-toolbar.compact { height: auto; flex-wrap: wrap; }\n.diary-day-nav { flex-basis: 100%; margin-right: 0; justify-content: center; }',
    )
    await click('预览修改')
    await page
      .locator('.space-permission')
      .filter({ hasText: '局部布局 · 日记。保留原编辑器和保存流程' })
      .waitFor()
    await sample('日记', '540px')
    await sample('今天', stock.width)
    await apply()
    await today.waitFor()
    assert.deepEqual(await measure(today), stock)
    await click('日记')
    await editor.getByText('布局后原文保存').first().waitFor()
    assert.equal((await measure(editor)).width, '540px')
    const date = await toolbar.locator('.diary-day-nav').boundingBox()
    const group = await toolbar.locator('.toolbar-group').first().boundingBox()
    assert(date.y + date.height <= group.y, '日期导航未移动到独立一行')
    assert.equal(await guest('true'), null)
    await editor.click()
    await editor.press('Meta+ArrowDown')
    await editor.press('Enter')
    await page.keyboard.insertText('日期换行后继续编辑')
    await toolbar.locator('.toolbar-save-action').click()
    await toolbar.locator('.toolbar-save-control').filter({ hasText: '已保存' }).waitFor()
    assert.match(await readFile(path, 'utf8'), /日期换行后继续编辑/)
    console.log(
      'PASS shared stylesheet edit, diary navigation on separate row, original save button',
    )
    await click('个性化')
    await writeFile(shared, css)
  }
}
