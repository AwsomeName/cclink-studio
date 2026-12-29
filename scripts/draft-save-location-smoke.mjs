// Real app: a draft's first save opens in the folder last picked in the file tree; Save As keeps the original.
import { selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'

await mkdir('.cache', { recursive: true })
const root = await mkdtemp(resolve('.cache/draft-save-'))
const s = await makeHome(root, 'studio')
const project = join(s.home, '草稿验收')
await mkdir(join(project, '对儿子的话'), { recursive: true })
await mkdir(join(project, 'letter.assets'))
await writeFile(
  join(project, 'letter.assets', 'dot.png'),
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
)
await writeFile(join(project, 'letter.md'), '# 原信\n\n![dot](letter.assets/dot.png)\n')
await writeFile(join(project, 'data.json'), '{"a":1}')
try {
  const page = await s.launch()
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('新建或打开项目').waitFor()
  const wizard = button('关闭首次使用')
  if (await wizard.isVisible()) await wizard.click()
  await s.pickDirectory(project)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page.locator('[data-project-path="' + project + '"][aria-current="page"]').waitFor()
  // Accept whatever location the app proposes, as pressing Save in the system dialog would.
  await s.app.evaluate(({ dialog }) => {
    globalThis.saveDefaults = []
    dialog.showSaveDialog = async (_window, options) => {
      globalThis.saveDefaults.push(options.defaultPath)
      return { canceled: false, filePath: options.defaultPath }
    }
  })
  const draft = async (text) => {
    await page.locator('.tab-create-plus-button').first().click()
    await page.getByRole('menuitem', { name: 'Markdown', exact: true }).click()
    const editor = page.locator('.ProseMirror:visible').last()
    await editor.click()
    await page.keyboard.type(text)
  }
  const proposed = () => s.app.evaluate(() => globalThis.saveDefaults.at(-1))
  const tree = page.locator('.file-tree')
  if (!(await tree.isVisible())) await selectCapability(page, '文件')
  await tree.waitFor()

  await draft('root draft')
  await page.keyboard.press('Meta+s')
  await page.getByText('Markdown 已保存').first().waitFor()
  assert.equal(await proposed(), join(project, '未命名.md'))

  await page.locator('.file-tree-item').filter({ hasText: '对儿子的话' }).click()
  await draft('folder draft')
  await page.keyboard.press('Meta+s')
  const target = join(project, '对儿子的话', '未命名.md')
  await page.waitForFunction(() =>
    document.querySelector('.editor-page-bar')?.textContent.includes('对儿子的话/未命名.md'),
  )
  assert.equal(await proposed(), target)
  assert.match(await readFile(target, 'utf8'), /folder draft/)
  await page.locator('.file-tree-item').filter({ hasText: '未命名.md' }).first().waitFor()

  // Save As for saved files
  const pick = (filePath) =>
    s.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async (_window, options) => {
        globalThis.saveDefaults.push(options.defaultPath)
        return { canceled: !filePath, filePath: filePath ?? '' }
      }
    }, filePath)
  const open = (name) => page.locator('.file-tree-item').filter({ hasText: name }).first().click()
  const activeTab = page.locator('.tab.active')
  const barHas = (text) =>
    page.waitForFunction(
      (text) => document.querySelector('.page-bar-text')?.textContent.includes(text),
      text,
    )
  const editorMenu = async () => {
    await button('更多格式与操作').click()
    await page.getByRole('menuitem', { name: '另存为…', exact: true }).click()
  }
  const original = await readFile(join(project, 'letter.md'), 'utf8')
  await open('letter.md')
  await barHas('letter.md')
  await page.locator('.ProseMirror:visible h1').waitFor()

  await pick(null)
  await editorMenu()
  await page.waitForTimeout(300)
  assert.equal(await proposed(), join(project, 'letter.md'))
  await barHas('letter.md')

  const copy = join(project, '对儿子的话', '新信.md')
  await pick(copy)
  await editorMenu()
  await barHas('对儿子的话/新信.md')
  assert.match(await activeTab.textContent(), /新信\.md/)
  assert.match(
    await readFile(copy, 'utf8'),
    /新信\.assets\/dot\.png|%E6%96%B0%E4%BF%A1\.assets\/dot\.png/,
  )
  await readFile(join(project, '对儿子的话', '新信.assets', 'dot.png'))
  await page.locator('.ProseMirror:visible h1').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' 改新文件')
  await page.keyboard.press('Meta+s')
  for (let i = 0; i < 50 && !(await readFile(copy, 'utf8')).includes('改新文件'); i++)
    await page.waitForTimeout(100)
  assert.match(await readFile(copy, 'utf8'), /改新文件/)
  assert.equal(await readFile(join(project, 'letter.md'), 'utf8'), original)

  // Right-clicking the text offers the same command.
  const fromText = join(project, 'from-text.md')
  await pick(fromText)
  await page.locator('.ProseMirror:visible h1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: /另存为/ }).click()
  await barHas('from-text.md')
  assert.match(await readFile(fromText, 'utf8'), /改新文件/)

  // Outside the project: a copy is written and the tab stays on the project file.
  const outside = join(s.home, 'outside.md')
  await pick(outside)
  await editorMenu()
  await page.getByText(/它在当前项目外，这里继续编辑原文件/).waitFor()
  assert.match(await readFile(outside, 'utf8'), /改新文件/)
  await barHas('from-text.md')

  // Closing a draft offers the same folder.
  await open('letter.md')
  await draft('closing draft')
  const closing = join(project, 'closing.md')
  await s.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 0 })
  })
  await pick(closing)
  await page.keyboard.press('Meta+w')
  for (let i = 0; i < 50 && !(await readFile(closing, 'utf8').catch(() => '')); i++)
    await page.waitForTimeout(100)
  assert.equal(await proposed(), join(project, '未命名.md'))
  assert.match(await readFile(closing, 'utf8'), /closing draft/)

  // The command palette reaches the same command.
  await open('letter.md')
  await barHas('letter.md')
  await pick(null)
  const before = await s.app.evaluate(() => globalThis.saveDefaults.length)
  await page.keyboard.press('Meta+Shift+p')
  await page.getByPlaceholder('输入命令...').fill('另存为')
  await page.getByText('另存为…', { exact: true }).first().waitFor()
  await page.locator('.command-palette-item.selected', { hasText: '另存为…' }).click()
  await page.waitForTimeout(500)
  assert.equal(await s.app.evaluate(() => globalThis.saveDefaults.length), before + 1)

  await open('data.json')
  await barHas('data.json')
  await pick(join(project, 'data-2.json'))
  await activeTab.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /另存为/ }).click()
  await barHas('data-2.json')
  assert.equal(await readFile(join(project, 'data-2.json'), 'utf8'), '{"a":1}')
  assert.equal(await readFile(join(project, 'data.json'), 'utf8'), '{"a":1}')
  console.log(
    'PASS: 另存为（取消 / Markdown 带图片 / 继续编辑新文件 / 正文右键 / 项目外副本 / 关闭草稿 / 命令面板 / 其他文本文件）',
  )
  console.log('PASS: 默认目录为项目根目录 / 选中文件夹，文件已写入')
} catch (error) {
  await s.fail(error)
} finally {
  await s.close()
  if (!process.exitCode) await rm(root, { recursive: true, force: true })
}
