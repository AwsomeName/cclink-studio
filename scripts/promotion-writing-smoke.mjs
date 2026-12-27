// Run with node scripts/promotion-writing-smoke.mjs after pnpm build.
import assert from 'node:assert/strict'
import { cp, mkdtemp, mkdir, realpath, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-writing-smoke-')))
console.log('Isolated home', root)
let s
try {
  s = await makeHome(root, 'studio', {
    browserAutomationMode: 'legacy-cdp',
    background: true,
    launchTimeout: 60000,
  })
  const project = join(s.home, 'demo')
  await mkdir(join(project, '宣发'), { recursive: true })
  const feature = join(project, '宣发素材库', '工作台')
  await mkdir(feature, { recursive: true })
  await writeFile(join(feature, '演示.mp4'), 'local-media')
  await writeFile(
    join(project, '宣发', '选题与排期.json'),
    JSON.stringify({
      scheduledTopics: [
        { id: 'a', title: '首发主题', featureFolder: '工作台' },
        { id: 'b', title: '另一主题', featureFolder: '其他' },
      ],
    }),
  )
  const launch = async () => {
    const page = await s.launch()
    page.setDefaultTimeout(30000)
    await s.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1420, 880),
    )
    page.on('pageerror', (e) => console.error(e.message))
    return page
  }
  let page = await launch()
  const wizard = page.getByRole('button', { name: '关闭首次使用' })
  if (await wizard.isVisible()) await wizard.click()
  const projectItem = (path) => '.project-strip-item[data-project-path="' + path + '"]'
  const active = (path) =>
    page
      .locator(projectItem(path) + '[aria-current=page]')
      .first()
      .waitFor()
  const openProject = async (path) => {
    await s.pickDirectory(path)
    await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    await active(path)
    const entry = page.locator('.activity-bar').getByRole('button', { name: '宣发', exact: true })
    if ((await entry.getAttribute('aria-pressed')) !== 'true') await entry.click()
    await page.locator('.pw-current').waitFor()
  }
  await openProject(project)
  const add = async (platform) => {
    await page.getByRole('button', { name: '+ 新增平台' }).click()
    await page.locator('.pw-picker button').filter({ hasText: platform }).click()
    await page.locator('.pw-page header').filter({ hasText: platform }).waitFor()
    await page.getByLabel('主标题', { exact: true }).waitFor()
  }
  const tab = async (title) => {
    await page.locator('.tab[data-workbench-tab-id]').filter({ hasText: title }).click()
    await page.locator('.pw-page header').filter({ hasText: title }).waitFor()
  }
  const checkInput = (value) =>
    page.waitForFunction(
      (expected) => document.querySelector('.agent-input')?.value === expected,
      value,
    )
  await add('知乎')
  await page.getByLabel('小标题 1').fill('第一节')
  await page.getByLabel('要点 1').fill('核心观点')
  await page.locator('.pw-box button').click()
  await page.locator('.pw-node').filter({ hasText: '演示.mp4' }).waitFor()
  await page.locator('.pw-sync button').click()
  const editor = page.locator('.pw-body')
  assert.match(await editor.inputValue(), /第一节[\s\S]+核心观点[\s\S]+演示.mp4/)
  await page.locator('.pw-page').getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.pw-page header').filter({ hasText: '已保存' }).waitFor()
  const index = JSON.parse(await readFile(join(project, '宣发', '写稿.json'), 'utf8'))
  const folder = join(project, '宣发稿件', '知乎', index.drafts[0].folder)
  assert.equal(await readFile(join(folder, '正文.md'), 'utf8'), await editor.inputValue())
  assert.equal(await readFile(join(folder, '演示.mp4'), 'utf8'), 'local-media')
  await page.locator('.agent-input').fill('知乎半句话')
  await editor.fill('这是未保存的正文')
  await add('掘金')
  await checkInput('')
  await page.locator('.agent-input').fill('掘金半句话')
  await page.locator('.pw-current').click()
  await page.locator('.pw-picker button').filter({ hasText: '另一主题' }).click()
  await add('即刻')
  await checkInput('')
  await tab('知乎')
  await checkInput('知乎半句话')
  assert.equal(await editor.inputValue(), '这是未保存的正文')
  await page.locator('.pw-box').filter({ hasText: '工作台' }).waitFor()
  console.log('Folders, S01 insertion, theme sync and isolated conversations passed')
  // Same relative folder in a second project must open with its own mode and composer.
  const other = join(s.home, 'other')
  await mkdir(other)
  for (const name of ['宣发', '宣发稿件', '宣发素材库'])
    await cp(join(project, name), join(other, name), { recursive: true })
  await openProject(other)
  await page.locator('button.pw-draft').filter({ hasText: '知乎' }).click()
  await page.getByLabel('主标题', { exact: true }).waitFor()
  await checkInput('')
  await page.locator('.agent-input').fill('另一项目半句话')
  await page.getByRole('button', { name: '正文模式', exact: true }).click()
  assert.equal(await editor.inputValue(), await readFile(join(folder, '正文.md'), 'utf8'))
  await editor.fill('另一项目未保存正文')
  await page.locator(projectItem(project)).first().click()
  await active(project)
  await checkInput('知乎半句话')
  assert.equal(await editor.inputValue(), '这是未保存的正文')
  console.log('Project switching with identical relative manuscript paths passed')
  await s.close()
  page = await launch()
  await checkInput('知乎半句话')
  assert.equal(await page.locator('.pw-body').inputValue(), '这是未保存的正文')
  await tab('掘金')
  await checkInput('掘金半句话')
  await page.getByLabel('主标题', { exact: true }).waitFor()
  await tab('知乎')
  await checkInput('知乎半句话')
  await page.locator('.pw-page button').filter({ hasText: '定稿并送入' }).click()
  const card = page.locator('.pw-ready[data-platform="zhihu"]')
  await card.waitFor()
  assert.equal(await card.getAttribute('data-folder'), '宣发稿件/知乎/' + index.drafts[0].folder)
  assert.equal(await readFile(join(folder, '正文.md'), 'utf8'), '这是未保存的正文')
  console.log('Restart, mode/Markdown/Agent draft recovery and platform handoff passed')
} catch (e) {
  console.error(
    (
      await s?.page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 1800),
  )
  throw e
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true })
}
