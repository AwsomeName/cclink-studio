// Exercise the Studio Git import UI against a disposable local origin. No network or accounts.
import { selectHosting } from './sidebar-entry-lib.mjs'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { makeHome } from './diary-acceptance-lib.mjs'

const root = await realpath(await mkdtemp(join(tmpdir(), 'tasks-git-')))
console.log('Isolated workspace', root)
let studio, page
try {
  if (process.env.DIARY_BUILD) process.env.DIARY_BUILD = resolve(process.env.DIARY_BUILD)
  studio = await makeHome(root, 'home', {
    launchTimeout: 100000,
    browserAutomationMode: 'legacy-cdp',
  })
  const origin = join(studio.home, 'origin', 'delivery')
  const project = join(studio.home, 'delivery')
  const second = join(studio.home, 'notes')
  const file = 'studio.tasks.json'
  const git = (cwd, ...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        ...args,
      ],
      {
        cwd,
        env: { HOME: studio.home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
        encoding: 'utf8',
      },
    ).trim()
  for (const folder of [second, join(origin, 'docs')]) await mkdir(folder, { recursive: true })
  git(origin, 'init', '-q', '-b', 'main')
  git(second, 'init', '-q', '-b', 'main')
  await writeFile(join(origin, 'docs', 'manual.md'), '# Demo')
  await copyFile(resolve('docs/design/workspace-hosting-2026-12-20', file), join(origin, file))
  git(origin, 'add', '.')
  git(origin, 'commit', '-qm', 'Declare delivery tasks')
  page = await studio.launch({
    HOME: studio.home,
    CFFIXED_USER_HOME: studio.home,
    CODEX_HOME: join(root, 'codex'),
  })
  await studio.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1650, 1040),
  )
  page.setDefaultTimeout(22000)
  const first = page.getByRole('button', { name: '关闭首次使用' }).first()
  if (await first.isVisible()) await first.click()
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const panel = page.locator('.wo-panel')
  const pick = (name) => panel.getByRole('button', { name }).first().click()
  await click('新建或打开项目')
  await studio.pickDirectory(second)
  await pick('打开文件夹')
  await panel.waitFor({ state: 'hidden' })
  await click('新建或打开项目')
  await pick('从 Git 下载')
  await pick('其他 Git 地址')
  await panel.getByLabel('获取项目仓库地址').fill(origin)
  await studio.pickDirectory(studio.home)
  await pick('选择 Git 保存位置')
  await pick('下载并打开')
  await panel.waitFor({ state: 'hidden' })
  assert.equal(git(project, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'HEAD'))
  assert.equal(git(project, 'remote', 'get-url', 'origin'), origin)
  await selectHosting(page, 'local', '后台任务')
  const tasks = page.locator('.hosting-tasks')
  const article = (name) => tasks.getByRole('article', { name, exact: true })
  const delivery = article('交付资料检查')
  const assets = article('前端图片体积检查')
  const latest = (row) => row.locator('.hosting-task-result').first()
  const start = async (row) => {
    page.once('dialog', (d) => d.accept())
    await row.getByRole('button', { name: /^(启动|重新运行)$/ }).click()
  }
  await delivery.getByText('未运行').waitFor()
  await assets.getByText('未运行').waitFor()
  await start(delivery)
  await latest(delivery).getByText('已完成').waitFor()
  assert.match(await latest(delivery).innerText(), /交付文档 · 1 个文件 · 6 B/)
  assert.match(await latest(delivery).innerText(), /新增 1 · 变更 0 · 移除 0/)
  await start(assets)
  await latest(assets).getByText('部分检查未通过').waitFor()
  assert.equal(git(project, 'status', '--porcelain'), '')
  console.log(
    'PASS real Git import, passive discovery, successful and failed rules, clean Git checkout',
  )
  const visit = async (path) => {
    const item = page.locator('.project-strip-item[data-project-path="' + path + '"]').first()
    await item.click()
    await page
      .locator('.project-strip-item[data-project-path="' + path + '"][aria-current="page"]')
      .first()
      .waitFor()
    await selectHosting(page, 'local', '后台任务')
    await tasks.getByText('添加托管').waitFor()
  }
  for (let n = 0; n < 180; n++) {
    const folder = join(project, 'data', String(n))
    await mkdir(folder, { recursive: true })
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => writeFile(join(folder, String(i)), 'x')),
    )
  }
  await start(delivery)
  await latest(delivery).getByText('运行中').waitFor()
  await visit(second)
  assert.equal(await tasks.locator('article').count(), 0)
  const denied = await page.evaluate(
    (workspacePath) =>
      window.cclinkStudio.personalApp.frontend({
        action: 'listTasks',
        workspacePath,
        instance: crypto.randomUUID(),
      }),
    project,
  )
  assert(!denied.tasks)
  await visit(project)
  await latest(delivery).getByText('切换项目，已自动取消').waitFor()
  await delivery.locator('summary').filter({ hasText: '历史记录' }).click()
  await delivery.getByText('已完成').waitFor()
  console.log('PASS switch cancels active run; only source project has results and history')
  if (process.env.TASK_SHOT) await page.screenshot({ path: process.env.TASK_SHOT })
  const config = JSON.parse(await readFile(join(project, file), 'utf8'))
  config.tasks[1].checks[0].minFiles = 0
  await writeFile(join(project, file), JSON.stringify(config))
  await start(assets)
  await tasks.getByText(/项目任务已变化/).waitFor()
  await page.locator('.hosting-page header').getByText('重新检查', { exact: true }).click()
  await assets.getByText(/任务定义已更新/).waitFor()
  await start(assets)
  await latest(assets).getByText('已完成').waitFor()
  console.log('PASS stale confirmation rejected, refresh and new definition run')
} catch (error) {
  if (page && !page.isClosed())
    console.error((await page.locator('body').innerText()).slice(0, 1700))
  throw error
} finally {
  try {
    await studio?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
