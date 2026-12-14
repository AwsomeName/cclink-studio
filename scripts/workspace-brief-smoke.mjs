// Real Electron with an isolated workspace and profile. Build Studio first.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-brief-smoke-')))
const session = await makeHome(root, 'studio')
try {
  const project = join(session.home, 'electronics')
  const meta = join(project, '.cclink-studio')
  await mkdir(meta, { recursive: true })
  const git = (args) => promisify(execFile)('git', args, { cwd: project })
  await git(['init', '-q'])
  await writeFile(
    join(meta, 'workspace-settings.json'),
    JSON.stringify({ version: 1, name: '电子项目', type: 'electronics' }),
  )
  await writeFile(join(project, 'notes.md'), '# 项目文件')
  const settings = join(session.profile, 'settings.json')
  await writeFile(
    settings,
    JSON.stringify({
      ...JSON.parse(await readFile(settings, 'utf8')),
      lastWorkspacePath: project,
      recentWorkspacePaths: [project],
    }),
  )
  const page = await session.launch()
  const home = page.locator('.workspace-brief')
  await home.getByRole('button', { name: '写说明' }).click()
  await home.getByRole('textbox', { name: '项目说明' }).fill('用于验证本次原地编辑。')
  await home.getByLabel('名称1', { exact: true }).fill('原稿')
  await home.getByLabel('内容1', { exact: true }).fill('notes.md')
  await home.getByLabel('名称2', { exact: true }).fill('启动')
  await home.getByLabel('内容2', { exact: true }).fill('$ pnpm dev')
  await home.getByLabel('内容2', { exact: true }).press('ControlOrMeta+s')
  await page.locator('[data-workspace-brief-editor]').waitFor({ state: 'detached' })
  await home.getByText('用于验证本次原地编辑。', { exact: true }).waitFor()
  const file = join(meta, 'workspace-brief.json')
  const brief = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(brief.facts.length, 2)
  assert.equal(
    (await git(['status', '--porcelain', '--', '.cclink-studio/workspace-brief.json'])).stdout,
    '',
  )
  await home.getByRole('button', { name: 'notes.md' }).click()
  await page.getByRole('tab', { name: 'notes.md' }).waitFor()
  const landing = page.locator('[data-home-tab]').first()
  await landing.click()
  await home.getByRole('button', { name: '进度' }).click()
  await page.getByRole('tab', { name: '进度', exact: true }).waitFor()
  await landing.click()
  await page.getByRole('button', { name: '项目设置', exact: true }).click()
  await page.getByRole('tab', { name: '项目设置', exact: true }).waitFor()
  await landing.click()
  await home.getByRole('button', { name: '生产检查' }).waitFor()
  await writeFile(file, 'broken')
  await home.getByRole('button', { name: '打开源文件修复' }).waitFor()
  assert.equal(await readFile(file, 'utf8'), 'broken')
  console.log(
    'PASS workspace brief editing, private Git, file navigation, settings, progress and external damage',
  )
} finally {
  try {
    await session.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
