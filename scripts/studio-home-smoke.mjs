// Real Electron. Pass --ai to use the configured model on a synthetic README only.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-home-check-')))
const session = await makeHome(root, 'isolated', { browserAutomationMode: 'legacy-cdp' })
const project = join(session.home, 'CCLink Studio')
const file = join(project, 'STUDIO_HOME.md')
try {
  await mkdir(project)
  const settings = join(session.profile, 'settings.json')
  await writeFile(
    settings,
    JSON.stringify({
      ...JSON.parse(await readFile(settings, 'utf8')),
      lastWorkspacePath: project,
      recentWorkspacePaths: [project],
    }),
  )
  await writeFile(join(project, 'README.md'), '# CCLink Studio\n\n用于本地验收的样例。')
  const page = await session.launch()
  await session.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1620, 1020),
  )
  const home = page.locator('.studio-home')
  const ai = page.getByRole('button', { name: 'AI 生成首页' })
  await ai.waitFor()
  const sample = await readFile('scripts/fixtures/studio-home-v1.md', 'utf8')
  await writeFile(file, sample)
  await home.getByText('工作接续', { exact: true }).waitFor()
  assert.equal(await home.locator('.sh-tasks>span').count(), 15)
  await page.mouse.move(10, 10)
  if (process.env.HOME_SHOT) await home.screenshot({ path: process.env.HOME_SHOT, scale: 'css' })
  await home.getByRole('button', { name: /Bot 交办/ }).click()
  await home.getByText(/漏选坐标表/).waitFor()
  await writeFile(file, sample.replace('工作接续', '重新读入'))
  await home.getByText('重新读入', { exact: true }).waitFor()
  await writeFile(
    file + '.tmp',
    sample.replace('工作接续', '替换文件').replace('2027-01-15', '2027-04-01'),
  )
  await rename(file + '.tmp', file)
  await home.getByText('替换文件', { exact: true }).waitFor()
  assert.equal(await home.locator('.sh-stages strong').last().textContent(), '替换文件')
  await home.getByRole('button', { name: '项目说明', exact: true }).click()
  await page.getByRole('tab', { name: 'README.md', exact: true }).first().waitFor()
  await page.locator('[data-home-tab]').first().click()
  await home.getByRole('button', { name: '编辑原文' }).click()
  await page.getByRole('tab', { name: 'STUDIO_HOME.md' }).first().waitFor()
  await page.getByRole('button', { name: '切到源码', exact: true }).click()
  const editor = page.locator('.cm-content:visible').first()
  await editor.waitFor({ timeout: 8000 })
  await editor.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('# 编辑器保存\n\n回到项目。')
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForFunction(
    async (path) =>
      (
        await window.cclinkStudio.workspaceState
          .homeFile(path, { action: 'read' })
          .catch(() => null)
      )?.text?.includes('编辑器保存'),
    project,
  )
  await page.locator('[data-home-tab]').first().click()
  await home.getByText('编辑器保存', { exact: true }).waitFor()
  await writeFile(file, sample.replace('工作接续', '替换文件'))
  await home.getByText('替换文件', { exact: true }).waitFor()
  await rm(file)
  await ai.waitFor()
  console.log('read / external create, edit, replace, reorder, open source and delete passed')
  const other = join(session.home, '潮汐观测站')
  await mkdir(other)
  const importedFile = join(other, 'STUDIO_HOME.md')
  await writeFile(
    join(other, 'README.md'),
    '# 潮汐观测站\n通过传感器采集水位。下一阶段准备在三座码头校准读数，逐项比较人工记录，输出误差报告。',
  )
  await session.pickDirectory(other)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page
    .getByRole('button', { name: /打开文件夹/ })
    .first()
    .click()
  await page
    .locator('.project-strip-item[data-project-path="' + other + '"][aria-current="page"]')
    .first()
    .waitFor()
  await ai.waitFor()
  const realAI = process.argv.includes('--ai')
  if (realAI) await ai.click()
  else await page.getByRole('button', { name: '用模板创建' }).click()
  const draft = page.getByRole('textbox', { name: '首页草稿' })
  await draft.waitFor({ timeout: realAI ? 100000 : 5000 })
  await assert.rejects(readFile(importedFile), { code: 'ENOENT' })
  assert.match(await draft.inputValue(), /^---\nschema: studio-home\/v2/)
  if (!realAI)
    await draft.fill('# 本地新项目\n\n手动保存。\n\n## 开发计划\n\n### 待排期 · 校准\n\n- 核对记录')
  const expected = await draft.inputValue()
  const tools = page.getByRole('group', { name: '项目首页工具栏' })
  await tools.getByRole('button', { name: '刷新项目' }).click()
  await tools.getByRole('button', { name: 'Git 同步' }).click()
  const sync = page.getByRole('dialog', { name: 'Git 同步' })
  await sync.getByText(/有未保存的内容/).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await draft.inputValue(), expected)
  await page.getByRole('button', { name: '确认创建首页' }).click()
  await home.waitFor()
  assert.equal(await readFile(importedFile, 'utf8'), expected)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  if (realAI) assert.match(expected, /潮汐|水位|码头/)
  assert.ok(expected.startsWith(realAI ? '---\nschema: studio-home/v2' : '# '))
  console.log(realAI ? 'model' : 'manual', 'draft / explicit creation passed')
  await writeFile(join(other, 'STUDIO_HOME.md'), '# 第二个项目\n\n另一个首页')
  await home.getByText('另一个首页').waitFor()
  await writeFile(file, '# 非活动项目已更新')
  await page
    .locator('.project-strip-item[data-project-path="' + project + '"]')
    .first()
    .click()
  await home.getByText('非活动项目已更新').waitFor()
  assert.equal(await home.getByText('另一个首页').count(), 0)
  console.log('editor save, import and project switching passed')
} catch (error) {
  console.log(
    (
      await session.page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 1400),
  )
  throw error
} finally {
  await session.close()
  await rm(root, { recursive: true, force: true })
}
