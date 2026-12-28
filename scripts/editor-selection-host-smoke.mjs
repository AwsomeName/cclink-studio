// Real Electron: 「添加到会话」from the Markdown editor embedded in 项目管理 → 项目.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/editor-selection-host-smoke.mjs
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'

const root = await mkdtemp(join(tmpdir(), 'studio-selection-host-'))
const shots = process.env.SHOTS
if (shots) await mkdir(shots, { recursive: true })
const session = await makeHome(root, 'sample', {
  browserAutomationMode: 'legacy-cdp',
  background: true,
})
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
let ok = false
try {
  const source = join(root, 'hub')
  await mkdir(join(source, 'projects'), { recursive: true })
  await writeFile(
    join(source, 'projects', 'registry.json'),
    JSON.stringify({
      projects: [
        { id: 'device', repo: 'demo/device', scope: '样机试装', state: 'active' },
        { id: 'store', repo: null, scope: '商店资料', state: 'unlinked' },
      ],
    }),
  )
  const page = await session.launch({
    HOME: session.home,
    GH_CONFIG_DIR: join(session.home, 'empty-gh'),
  })
  const shot = async (name) =>
    shots && (await page.screenshot({ path: join(shots, name + '.png'), scale: 'css' }))
  const dismiss = page.getByRole('button', { name: '关闭首次使用' })
  if (await dismiss.isVisible()) await dismiss.click()
  await page.locator('.project-strip-spaces button').nth(2).click()
  await page.locator('.project-hub').getByText('选择汇总目录').waitFor()
  await session.pickDirectory(source)
  await page.locator('.project-hub').getByText('选择汇总目录').click()
  await page.locator('.hub-card').first().waitFor()
  await page.locator('[data-capability="hub:projects"]').click()

  const doc = page.locator('.pj-doc:not(.pj-rules-doc)')
  const editor = doc.locator('.tiptap[contenteditable=true]')
  await editor.locator('table').first().waitFor()
  const side = page.locator('.agent-side-shell')
  const composer = side.locator('textarea.agent-input')
  const chips = side.locator('[data-slot-chip][data-kind="file-range"]')
  const bar = doc.locator('.markdown-selection-toolbar')
  page.setDefaultTimeout(6000)
  // Fail at once on the false alarm instead of waiting for a success toast that never comes.
  const toast = (text) => ({
    waitFor: async () => {
      const hit = page.getByText(text).or(page.getByText('编辑器 Tab 已切换')).last()
      await hit.waitFor()
      assert.match(await hit.innerText(), new RegExp(text))
    },
  })
  const noFalseSwitch = async () =>
    assert.equal(await page.getByText('编辑器 Tab 已切换').count(), 0, '误报 Tab 已切换')
  const selectCells = async () => {
    const cells = editor.locator('table').first().locator('tbody td')
    const from = await cells.first().boundingBox()
    const to = await cells.last().boundingBox()
    await page.mouse.move(from.x + 8, from.y + 8)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 })
    await page.mouse.up()
    await bar.waitFor()
  }
  const step = async (name, run) => {
    await run()
    await noFalseSwitch()
    console.log('PASS', name)
  }

  await composer.waitFor()
  await step('浮条：多行表格挂到右侧当前会话', async () => {
    await selectCells()
    await bar.getByRole('button', { name: /添加到会话/ }).click()
    await toast('已添加到会话').waitFor()
    await chips.first().waitFor()
    assert.equal(await chips.count(), 1)
    await shot('1-toolbar')
  })
  await step('右键：重复选区只提示、不重复挂载', async () => {
    await selectCells()
    await editor.locator('table tbody td').first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: /添加到会话/ }).click()
    await toast('这段内容已在会话中').waitFor()
    assert.equal(await chips.count(), 1)
    await shot('2-context-menu')
  })
  await step('⌘L：标题段落', async () => {
    const before = await chips.count()
    await editor.locator('h1,h2,h3').first().click({ clickCount: 3 })
    await page.keyboard.press(mod + '+l')
    await chips.nth(before).waitFor({ state: 'attached' })
  })
  await step('右侧收起时 ⌘L 自动展开并挂上', async () => {
    const before = await chips.count()
    await page
      .locator('button', { has: page.locator('.app-topbar-panel-label', { hasText: /^对话$/ }) })
      .click()
    await page.locator('.agent-side-shell.collapsed').waitFor({ state: 'attached' })
    await editor.locator('h1,h2,h3').nth(1).click({ clickCount: 3 })
    await page.keyboard.press(mod + '+l')
    await composer.waitFor()
    await chips.nth(before).waitFor({ state: 'attached' })
    await shot('3-collapsed')
  })
  await step('⌘S 保存正文，隐藏的规则文档不变', async () => {
    const path = await doc.getAttribute('data-document')
    const rules = await page.locator('.pj-rules-doc').getAttribute('data-document')
    const rulesBefore = await readFile(rules, 'utf8')
    await editor.locator('h1,h2,h3').first().click()
    await page.keyboard.press('End')
    await page.keyboard.insertText('验收')
    await page.keyboard.press(mod + '+s')
    for (let i = 0; i < 50 && !(await readFile(path, 'utf8')).includes('验收'); i++)
      await page.waitForTimeout(100)
    assert.ok((await readFile(path, 'utf8')).includes('验收'))
    assert.equal(await readFile(rules, 'utf8'), rulesBefore)
  })
  await step('研发只读问答：拒绝并提示，不写入任何会话', async () => {
    const before = await chips.count()
    await side.getByRole('button', { name: '研发只读问答' }).click()
    await side.getByRole('button', { name: '编辑规则' }).waitFor()
    await selectCells()
    await bar.getByRole('button', { name: /添加到会话/ }).click()
    await toast('研发只读问答不能添加选区').waitFor()
    await shot('4-reading')
    await side.getByRole('button', { name: '编辑规则' }).click()
    await composer.waitFor()
    assert.equal(await chips.count(), before)
  })
  ok = true
  console.log('editor selection host smoke passed')
} catch (error) {
  await session.fail(error)
} finally {
  await session.close()
  if (ok) await rm(root, { recursive: true, force: true })
  else console.log('Kept', root)
}
