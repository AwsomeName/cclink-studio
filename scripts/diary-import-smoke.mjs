// Real Electron: My Space always uses its own fixed folder. An install whose old binding pointed
// My Space at another project's folder goes back to first use; that project's diaries are only
// copied in, and the project itself (name, type, files) stays exactly as it was. Simulated data.
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome, writeDiary, firstUse } from './diary-acceptance-lib.mjs'

const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-import-history-')))
const shots = process.argv[2] || root
const s = await makeHome(root, 'import', { browserAutomationMode: 'legacy-cdp' })
const launch = () =>
  s.launch({ HOME: s.home, CFFIXED_USER_HOME: s.home, CODEX_HOME: join(root, 'codex') })
const project = join(s.home, 'woniu-forward')
const fixedDir = join(s.home, 'CCLink Studio', '我的空间')
await writeDiary(project, '000-个人计划', '2026/11/1120_周五.md', '# 周五\n原项目里的日记\n')
await writeDiary(project, '000-个人计划', '2026/周计划/第47周.md', '# 第47周\n')
await writeFile(join(project, 'README.md'), '# 原项目\n')
try {
  let page = await launch()
  // Studio knows the project as an ordinary project of its own.
  await s.pickDirectory(project)
  const welcome = page.getByRole('dialog', { name: '设置我的空间' })
  await welcome.waitFor()
  await page.locator('.app-topbar-open-project').first().click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page.locator(`.project-strip-item[data-project-path="${project}"].active`).waitFor()
  await welcome.waitFor({ state: 'detached' })
  assert.equal(await s.fixedRoot(), null)
  const { projectId } = JSON.parse(
    await readFile(join(project, '.cclink-studio', 'project.json'), 'utf8'),
  )
  const settingsFile = join(project, '.cclink-studio', 'workspace-settings.json')
  const settingsBefore = await readFile(settingsFile, 'utf8').catch(() => null)
  await s.close()

  // Simulate an older version that had bound My Space straight to this project's folder.
  const stateFile = join(s.profile, 'workspace-state.json')
  const state = JSON.parse(await readFile(stateFile, 'utf8'))
  state.fixedSpaces = {
    version: 1,
    company: null,
    legacyDefaultPath: '',
    ...state.fixedSpaces,
    personal: { workspacePath: project, projectId, diaryRootConfirmed: true },
  }
  await writeFile(stateFile, JSON.stringify(state, null, 2))

  page = await launch()
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  await wizard.getByRole('button', { name: /导入本地日记/ }).click()
  await wizard.getByText('从上次使用的目录选择', { exact: false }).waitFor()
  await wizard.getByRole('button', { name: '取消' }).click()
  const space = await firstUse(s, {
    importFrom: project,
    shot: join(shots, 'v3-first-import.png'),
  })
  assert.equal(space, fixedDir)
  assert.equal(
    await readFile(join(fixedDir, '个人计划', '2026/11/1120_周五.md'), 'utf8'),
    '# 周五\n原项目里的日记\n',
  )
  assert.equal(
    await readFile(join(fixedDir, '个人计划', '2026/周计划/第47周.md'), 'utf8'),
    '# 第47周\n',
  )
  // The project is untouched: same settings bytes, same files, still its own tab.
  assert.equal(await readFile(settingsFile, 'utf8').catch(() => null), settingsBefore)
  assert.equal(await readFile(join(project, 'README.md'), 'utf8'), '# 原项目\n')
  const strip = page.locator('.project-strip')
  await strip.getByRole('button', { name: '我的空间', exact: true }).first().waitFor()
  assert.equal(
    await page.locator(`.project-strip-item[data-project-path="${fixedDir}"]`).count(),
    1,
  )
  await page.getByRole('article', { name: '今天的日记' }).waitFor()
  await page.screenshot({ path: join(shots, 'v3-after-import.png') })

  // Later imports go through 项目设置 › 从历史导入; same-name files are kept, not overwritten.
  const backup = join(s.home, '旧电脑备份')
  await writeDiary(backup, '个人计划', '2026/11/1120_周五.md', '# 另一个版本\n')
  await writeDiary(backup, '个人计划', '2026/10/1031_周五.md', '# 十月\n')
  await page.getByRole('button', { name: '项目设置', exact: true }).first().click()
  await page.getByRole('button', { name: '从历史导入…' }).waitFor()
  assert.equal(await page.getByRole('button', { name: /更换项目目录|设为默认项目/ }).count(), 0)
  await page.getByRole('button', { name: '从历史导入…' }).click()
  await s.pickDirectory(backup)
  const home = page.locator('.personal-diary-home')
  await home.getByRole('button', { name: '选择文件夹…' }).click()
  await home.getByText(/1 个同名文件/).waitFor()
  await page.screenshot({ path: join(shots, 'v3-import-again.png') })
  await writeDiary(backup, '个人计划', '2026/10/1031_周五.md', '# 十月改过了\n')
  const copy = home.getByRole('button', { name: '复制 1 个文件' })
  await copy.click()
  await home.getByText(/重新核对后再复制/).waitFor()
  await home.getByRole('button', { name: '选择文件夹…' }).click()
  await copy.click()
  await home.getByText('已复制 1 个文件，跳过 1 个同名文件').waitFor()
  assert.equal(
    await readFile(join(fixedDir, '个人计划', '2026/11/1120_周五.md'), 'utf8'),
    '# 周五\n原项目里的日记\n',
  )
  assert.equal(
    await readFile(join(fixedDir, '个人计划', '2026/10/1031_周五.md'), 'utf8'),
    '# 十月改过了\n',
  )
  await home.getByRole('button', { name: '选择文件夹…' }).click()
  const nothing = home.getByRole('button', { name: '没有新文件' })
  await nothing.waitFor()
  assert(await nothing.isDisabled())
  console.log('PASS import history')
} catch (e) {
  await s.fail(e)
} finally {
  await s.close()
  await rm(root, { recursive: true, force: true })
}
