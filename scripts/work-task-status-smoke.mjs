// node scripts/work-task-status-smoke.mjs — isolated real Electron + Git, no Agent or platform calls.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
import { openPanelCommand, sidebarEntry } from './sidebar-entry-lib.mjs'

await mkdir('.cache', { recursive: true })
const root = await mkdtemp(resolve('.cache/work-task-status-'))
console.log('Temporary smoke directory', root)
let session
try {
  process.env.DIARY_BUILD = join(root, 'build')
  execFileSync(
    'pnpm',
    [
      'exec',
      'electron-vite',
      'build',
      '--outDir',
      relative(process.cwd(), process.env.DIARY_BUILD),
    ],
    { stdio: 'pipe', maxBuffer: 16 * 1024 * 1024 },
  )
  session = await makeHome(root, 'studio', { browserAutomationMode: 'legacy-cdp' })
  const { home, profile } = session
  const env = {
    HOME: home,
    CFFIXED_USER_HOME: home,
    CODEX_HOME: join(root, 'codex'),
    GIT_CONFIG_NOSYSTEM: '1',
  }
  const project = join(home, 'project')
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: project,
      encoding: 'utf8',
      env: { ...process.env, ...env },
    }).trim()
  const saveJson = (path, data) => writeFile(path, JSON.stringify(data))
  await mkdir(join(project, '.cclink-studio'), { recursive: true })
  await saveJson(join(project, '.cclink-studio', 'workspace-settings.json'), {
    version: 1,
    name: 'project',
    type: 'general',
  })
  const settingsPath = join(profile, 'settings.json')
  await saveJson(settingsPath, {
    ...JSON.parse(await readFile(settingsPath, 'utf8')),
    componentSetupPageSeenVersion: 99,
    lastWorkspacePath: project,
    recentWorkspacePaths: [project],
  })
  await saveJson(join(profile, 'workspace-state.json'), {
    version: 2,
    workspaces: {},
    localWorkspaces: {
      smoke: {
        workspaceKey: project,
        workspacePath: project,
        ownerKey: null,
        updatedAt: Date.now(),
        storage: 'fallback',
        projectId: null,
      },
    },
  })
  async function seed(dir, title, publishing = false) {
    await mkdir(dir, { recursive: true })
    const path = join(dir, title + '.work.md')
    const id = randomUUID()
    const content = [
      '---',
      'cclink: work/1',
      'id: ' + id,
      'title: ' + title,
      publishing ? 'status: running' : 'status: waiting',
      publishing ? 'mode: publishing' : 'mode: writing',
      'resources: []',
      'requirements: []',
      'on_finish: confirm-then-commit',
      'created: 2026-12-03 09:00',
      '---',
      '',
      '## 要做什么',
      '',
      title,
      '',
      '## 记录',
      '',
      '<!-- 以下由 Studio 追加，请勿手改 -->',
      '',
    ].join('\n')
    await writeFile(path, content)
    return { path, title, id, content }
  }
  const tasks = join(project, '任务', '短工作')
  const publishing = await seed(tasks, '仅检查发布状态', true)
  const failure = await seed(tasks, '提交失败样本')
  const success = await seed(join(project, 'z-deep', ...Array(10).fill('sub')), '深层工作')
  // Simulate closing Studio between recording acceptance and obtaining a Git receipt.
  const unknown = await seed(tasks, '缺少提交回执')
  await writeFile(unknown.path, unknown.content.replace('status: waiting', 'status: done'))
  git('init', '-b', 'main')
  git('config', 'user.name', 'Smoke')
  git('config', 'user.email', 'smoke@example.invalid')
  git('add', '--', publishing.path, failure.path, success.path)
  git('commit', '-m', 'initial')
  git('switch', '--detach')
  const bulk = join(project, '000-bulk')
  await mkdir(bulk)
  for (let i = 0; i < 5001; i++) writeFileSync(join(bulk, String(i)), '')
  const page = await session.launch(env)
  const read = async (task) => {
    const result = await session.page.evaluate(
      (path) => window.cclinkStudio.workTask.read({ path }),
      task.path,
    )
    assert.ok(result.success, result.error)
    return result.data
  }
  for (let i = 0; i < 2; i++) {
    const list = await page.evaluate(() => window.cclinkStudio.workTask.list())
    assert.ok(list.success, list.error)
    assert.equal(list.data.find((item) => item.path === publishing.path)?.status, 'running')
    assert.ok(list.data.some((item) => item.path === success.path))
    assert.equal((await read(publishing)).document.properties.status, 'running')
  }
  assert.equal(await readFile(publishing.path, 'utf8'), publishing.content)
  console.log('PASS publishing refresh, default and deep tasks after 5001 files')
  async function checkWorkNotifications(title) {
    const result = await session.page.evaluate(
      async ({ folder, title }) => {
        const { workTask, ownerRuntime } = window.cclinkStudio
        const owner = await ownerRuntime.snapshot()
        const changes = []
        const unsubscribe = workTask.onChanged((root) => changes.push(root))
        try {
          const duty = await workTask.createLongterm({
            title,
            folder,
            duty: '检查任务文件',
            resources: ['任务'],
            schedule: { kind: 'daily', time: '09:00', timezone: 'Asia/Shanghai' },
            rules: [],
            trialRun: false,
          })
          // A second IPC round trip lets all notifications of the write reach this renderer.
          await workTask.listLongterm()
          return { duty, owner, changes }
        } finally {
          unsubscribe()
        }
      },
      { folder: relative(project, dirname(success.path)), title },
    )
    assert.ok(result.duty.success, result.duty.error)
    assert.equal(result.duty.data.problem, null)
    assert.deepEqual(result.owner.busy, [])
    assert.deepEqual(result.changes, [project])
    console.log('PASS one change notification for', title)
    return result.duty
  }
  const duty = await checkWorkNotifications('深层周期检查')
  await openPanelCommand(page, '打开周期值守')
  await page
    .locator('.work-task-sidebar[aria-label="周期值守"]')
    .getByText('深层周期检查')
    .waitFor()
  console.log('PASS deep recurring task in sidebar')
  await (await sidebarEntry(page, '文章发布')).click()
  await page.locator('.work-task-tree-task').filter({ hasText: publishing.title }).click()
  await page
    .locator('.publishing-top')
    .getByText(/发布状态待核对/)
    .waitFor()
  await (await sidebarEntry(page, '写作')).click()
  const sidebar = page.locator('.work-task-sidebar[aria-label="写作"]')
  await sidebar.getByRole('radio', { name: '全部' }).click()
  await sidebar.locator('.work-task-tree-task').filter({ hasText: unknown.title }).click()
  await page
    .locator('.work-task-view:visible .work-task-steps li:not(.done)')
    .filter({ hasText: 'Git 提交待核对' })
    .waitFor()
  console.log('PASS missing publishing link and missing Git receipt')
  async function confirm(task, selector, label) {
    await sidebar.locator('.work-task-tree-task').filter({ hasText: task.title }).click()
    const view = page.locator('.work-task-view:visible')
    await view.getByRole('button', { name: '确认并提交', exact: true }).click()
    const step = view.locator('.work-task-steps li.' + selector).filter({ hasText: label })
    await step.waitFor()
    console.log('PASS', await step.innerText())
  }
  await confirm(failure, 'failed', 'detached HEAD')
  assert.equal(git('log', '-1', '--format=%s'), 'initial')
  git('switch', 'main')
  await confirm(success, 'done', '提交到 Git')
  const hash = git('rev-parse', 'HEAD')
  assert.ok(git('log', '-1', '--format=%B').includes('Studio-Work: ' + success.id))
  assert.equal(
    git('-c', 'core.quotepath=false', 'diff-tree', '--no-commit-id', '-r', '--name-only', 'HEAD'),
    relative(project, success.path),
  )
  await session.close()
  await session.launch(env)
  const duties = await session.page.evaluate(() => window.cclinkStudio.workTask.listLongterm())
  assert.ok(duties.success, duties.error)
  assert.ok(duties.data.some((item) => item.path === duty.data.snapshot.path && !item.error))
  assert.equal((await read(failure)).git.state, 'failed')
  assert.equal((await read(success)).git.commit, hash)
  assert.equal(await readFile(publishing.path, 'utf8'), publishing.content)
  await checkWorkNotifications('首次重启后检查')
  await session.close()
  await session.launch(env)
  await checkWorkNotifications('第二次重启后检查')
  console.log('PASS persisted results after restart')
} catch (error) {
  if (session?.page && !session.page.isClosed())
    console.error((await session.page.locator('body').innerText()).slice(0, 1500))
  throw error
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
  assert.ok(!existsSync(root))
  console.log('Cleaned', root)
}
