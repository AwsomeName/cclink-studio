import assert from 'node:assert/strict'
import { readdir, mkdtemp, mkdir, realpath, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-memory-')))
console.log(root)
const session = await makeHome(root, 'test')
const shots = resolve('docs/design/workspace-memory/acceptance')
const project = join(session.home, '潮汐观测站')
const readme = join(project, 'README.md')
const intro =
  '潮汐观测站用低功耗传感器记录海湾水位，为沿岸调查提供潮位曲线。核心技术为超声测距和太阳能供电。\n重要资料见 README.md 和 docs/ 目录，启动命令为 pnpm dev。\n约定：所有测量使用厘米，原始数据只读。\n'
const env = { PATH: process.env.PATH }
async function launch(extra = env) {
  const page = await session.launch(extra)
  await session.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1550, 1000),
  )
  const home = page.locator('.memory-home')
  await home.waitFor()
  return home
}
try {
  await mkdir(shots, { recursive: true })
  await mkdir(join(project, 'docs'), { recursive: true })
  await writeFile(
    readme,
    intro +
      '进展：传感器原型已组装，室外校准受降雨阻塞。下一步：安排晴天校准、核对水位刻度、记录功耗。',
  )
  const settings = join(session.profile, 'settings.json')
  await writeFile(
    settings,
    JSON.stringify({
      ...JSON.parse(await readFile(settings, 'utf8')),
      lastWorkspacePath: project,
      recentWorkspacePaths: [project],
    }),
  )
  let home = await launch()
  await home.getByText('启用 AI 自动维护').click()
  await home.getByText(/立即更新/).waitFor({ timeout: 110000 })
  console.log('first', await home.innerText())
  await home.screenshot({ scale: 'css', path: join(shots, 'first.png') })
  assert.ok(await home.locator('.memory-grid').count(), 'no verified model output')
  await home.getByText('查看依据').click()
  await home.locator('dialog').screenshot({ scale: 'css', path: join(shots, 'sources.png') })
  await home.locator('dialog').getByText('关闭', { exact: true }).click()
  await home.getByText('编辑首页').click()
  await home.locator('textarea').fill('人工保留 · 海湾观测设备')
  await home.getByText('保存', { exact: true }).click()
  await home.locator('.memory-intro').filter({ hasText: '人工保留 · 海湾观测设备' }).waitFor()
  await writeFile(
    readme,
    intro +
      '进展：晴天校准已完成，发现浮标漂移，导致观测暂停。下一步：紧固浮标、重新测量、记录功耗。',
  )
  const note = home.locator('aside').getByRole('button', { name: 'README.md', exact: true })
  if (await note.count()) {
    await note.first().click()
    await session.page.getByRole('tab', { name: 'README.md' }).waitFor()
    console.log('watching while editing README')
  }
  const folder = join(session.profile, 'workspace-memory')
  const file = join(
    folder,
    (await readdir(folder)).find((n) => n.endsWith('.json')),
  )
  for (let i = 0; i < 22; i++) {
    await session.page.waitForTimeout(10000)
    const state = JSON.parse(await readFile(file, 'utf8'))
    if (state.items.some((item) => item.text.includes('浮标'))) break
  }
  await session.page.locator('[data-home-tab]').first().click()
  await home.locator('.memory-grid').getByText(/浮标/).first().waitFor()
  await home.locator('.memory-intro').filter({ hasText: '人工保留 · 海湾观测设备' }).waitFor()
  console.log('auto', await home.innerText())
  await home.screenshot({ scale: 'css', path: join(shots, 'automatic.png') })
  await session.close()
  home = await launch({ ...env, CODEX_HOME: join(root, 'unconfigured') })
  await home.locator('.memory-intro').filter({ hasText: '人工保留 · 海湾观测设备' }).waitFor()
  await home.locator('.memory-grid').getByText(/浮标/).first().waitFor()
  await home.getByText(/立即更新/).click()
  await home
    .getByRole('status')
    .filter({ hasText: /未覆盖上次内容/ })
    .waitFor({ timeout: 110000 })
  await home.locator('.memory-intro').filter({ hasText: '人工保留 · 海湾观测设备' }).waitFor()
  await home.screenshot({ scale: 'css', path: join(shots, 'failure.png') })
  await home.getByRole('button', { name: /自动维护 · 关闭/ }).click()
  await home.getByRole('button', { name: '启用 AI 自动维护' }).waitFor()
  await home.getByRole('button', { name: '编辑首页' }).click()
  await home.locator('textarea').fill('离线编辑仍可保存')
  await home.locator('dialog').getByRole('button', { name: '保存' }).click()
  await home.locator('.memory-intro').filter({ hasText: '离线编辑仍可保存' }).waitFor()
  console.log('PASS memory')
} catch (error) {
  if (session.page && !session.page.isClosed())
    console.log((await session.page.locator('body').innerText()).slice(0, 1500))
  throw error
} finally {
  try {
    await session.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
