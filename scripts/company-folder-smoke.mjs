// Real Studio, isolated profile, native picker responses and GitHub API supplied locally.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile, rename, rm, chmod } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { createFromTabMenu } from './tab-create-menu.mjs'
import { connectGitHub } from './project-sync-fixture.mjs'
const repo = resolve(import.meta.dirname, '..')
const shots = join(repo, '.cache/agent-artifacts/my-company-folder')
const root = await realpath(await mkdtemp(join(homedir(), '.cclink-folder-check-')))
const home = join(root, 'home'),
  profile = join(root, 'profile'),
  documents = join(root, 'documents')
const remote = join(root, 'repository')
const url = 'https://github.com/tester/woniu-company.git'
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=Studio', '-c', 'user.email=test@example.org', ...args], {
    cwd,
    env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null' },
  })
let app, page
const errors = []
try {
  await Promise.all(
    [home, profile, documents, shots, remote].map((p) => mkdir(p, { recursive: true })),
  )
  git(remote, 'init', '-q', '--initial-branch=main')
  await writeFile(join(remote, 'README.md'), '示例')
  const commit = () => {
    git(remote, 'add', '-A')
    git(remote, 'commit', '-qm', 'fixture')
  }
  commit()
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      browserAutomationMode: 'legacy-cdp',
      claudeRuntimeSource: 'system',
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: '',
    }),
  )
  const launcher = join(root, 'launch.cjs')
  await writeFile(
    launcher,
    `const {app}=require('electron');app.setPath('home',${JSON.stringify(home)});app.setPath('documents',${JSON.stringify(documents)});app.setAppPath(${JSON.stringify(repo)});require(${JSON.stringify(join(repo, 'out/main/index.js'))});`,
  )
  app = await _electron.launch({
    executablePath: electronPath,
    args: [launcher],
    cwd: repo,
    timeout: 25000,
    env: {
      ...process.env,
      HOME: home,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
    },
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  await page.evaluate(() =>
    new MutationObserver(() => {
      const toast = document.querySelector('.toast-error,.toast-warning')
      if (toast && toast.textContent !== window.lastToast) {
        window.lastToast = toast.textContent
        console.error(window.lastToast)
      }
    }).observe(document.body, { childList: true, subtree: true }),
  )
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 300))
  })
  await page.waitForSelector('.main-window')
  const width = (w) =>
    app.evaluate(
      ({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].setContentSize(value, 920),
      w,
    )
  const shot = async (name) => {
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(shots, name + '.png'), scale: 'css' })
    console.log('PASS', name)
  }
  const pick = (p) =>
    app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: !path, filePaths: path ? [path] : [] })
    }, p)
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const fixed = (name) =>
    page.locator('.project-strip-spaces').getByRole('button', { name, exact: true }).click()
  const current = () =>
    page.evaluate(
      async () =>
        (await window.cclinkStudio.workspaceState.getFixedSpaces()).company?.workspacePath,
    )
  const settings = async () => {
    await page
      .locator('.company-actions:visible')
      .getByRole('button', { name: '项目设置', exact: true })
      .first()
      .click()
    await button('更换文件夹…').waitFor()
  }
  const ready = async (path) => {
    await page.locator(`.project-strip-space.active[data-project-path="${path}"]`).waitFor()
    await page.locator('.company-heading:visible').waitFor()
    assert.equal(await current(), path)
  }
  const change = async (path) => {
    await pick(path)
    await click('更换文件夹…')
  }
  await width(900)
  await page.waitForTimeout(2200)
  if (await button('关闭首次使用').isVisible()) await click('关闭首次使用')
  await fixed('我的公司')
  await button('新建公司').waitFor()
  await shot('04-first-900')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await click('新建公司')
  await page.getByLabel('新公司名称').fill('示例公司')
  await click('创建并打开')
  const original = join(home, 'CCLink Studio', '我的公司')
  await ready(original)
  await width(1440)
  await settings()
  const manual = join(home, '手动仓库')
  await mkdir(join(manual, '运营/原稿'), { recursive: true })
  await writeFile(join(manual, '运营/原稿/示例.md'), '# 示例')
  git(manual, 'init', '-q', '--initial-branch=main')
  git(manual, 'add', '-A')
  await change(manual)
  await page.getByText(/已有原稿/).waitFor()
  await shot('01-files')
  await page.keyboard.press('Escape')
  assert.equal(await current(), original)
  const denied = join(home, '没有权限')
  await mkdir(denied)
  await chmod(denied, 0)
  try {
    await change(denied)
    await page.locator('[role=alert]').filter({ hasText: '权限' }).first().waitFor()
    await shot('01-denied')
    await page.keyboard.press('Escape')
  } finally {
    await chmod(denied, 0o700)
  }
  await change(manual)
  await click('在这里新建公司')
  await ready(manual)
  await page.locator('.toast').filter({ hasText: '已设置公司经营数据不进 Git' }).waitFor()
  await button('检查远程与同步').waitFor()
  await shot('02-alert')
  await click('检查远程与同步')
  const toggle = page.getByRole('switch', { name: '公司经营数据不进 Git' })
  await toggle.waitFor()
  assert(await toggle.isChecked())
  await click('展开子目录规则')
  await toggle.scrollIntoViewIfNeeded()
  await shot('02-git')
  await toggle.click()
  await page.waitForFunction(
    () => !document.querySelector('.company-git-options [role=switch]').checked,
  )
  await toggle.click()
  await page.waitForFunction(
    () => document.querySelector('.company-git-options [role=switch]').checked,
  )
  await change(original)
  await ready(original)
  assert.equal(await page.locator(`.project-strip-item[data-project-path="${manual}"]`).count(), 0)
  await shot('01-existing')
  await click('撤销')
  await ready(manual)
  await page.locator('.toast').filter({ hasText: '已切回' }).waitFor()
  assert.equal(
    await page.locator('.toast').filter({ hasText: '已设置公司经营数据不进 Git' }).count(),
    0,
  )
  await createFromTabMenu(page, 'Markdown')
  await page.locator('.tiptap:visible').first().click()
  await page.keyboard.type('keep my draft')
  const saved = await page.evaluate(
    (workspacePath) =>
      window.cclinkStudio.scheduledTasks.save({
        workspacePath,
        title: '月报整理',
        instruction: '仅验收，不运行。',
        schedule: { kind: 'daily', time: '23:58', timezone: 'Asia/Shanghai' },
        resources: [{ kind: 'workspace' }],
        outputPolicy: { directory: 'reports', fileNameTemplate: 'r.md', mode: 'create-only' },
        enable: true,
      }),
    manual,
  )
  assert(saved.success, JSON.stringify(saved.error))
  await fixed('我的公司')
  await settings()
  const empty = join(home, '空目录')
  await mkdir(empty)
  await change(empty)
  await button('在这里新建公司').waitFor()
  await shot('01-empty')
  await click('在这里新建公司')
  await page.getByLabel('停止后台任务', { exact: true }).check()
  await shot('03-work')
  await page.keyboard.press('Escape')
  const enabled = () =>
    page.evaluate(
      async (p) =>
        (await window.cclinkStudio.scheduledTasks.inspect(p)).tasks.find(
          (t) => t.definition.title === '月报整理',
        ).activation.enabled,
      manual,
    )
  assert(await enabled())
  assert.equal(await current(), manual)
  await change(original)
  await page.getByLabel('停止后台任务', { exact: true }).check()
  await page.locator('.company-folder-dialog footer .primary').click()
  await ready(original)
  await button('撤销').waitFor()
  assert.equal(await enabled(), false)
  await click('撤销')
  await ready(manual)
  await page.locator('.toast').filter({ hasText: '不会自动恢复' }).waitFor()
  await shot('03-undo')
  await settings()
  await connectGitHub({ app, page }, remote, url)
  const download = async (name, fromCompany = true) => {
    if (fromCompany) await click('从 GitHub 下载…')
    else
      await page
        .locator('.wo-panel')
        .getByRole('button', { name: /从 Git 下载/ })
        .click()
    await page
      .getByRole('button', { name: /woniu-company/ })
      .first()
      .click()
    await pick(home)
    await click('选择保存位置')
    await page.getByLabel('项目文件夹名').fill(name)
    await click('下载并打开')
  }
  await download('下载副本')
  await button('仍在这里新建公司').waitFor()
  await shot('06-no-data')
  assert.equal(await current(), manual)
  await page.keyboard.press('Escape')
  const meta = join(remote, '.cclink-studio'),
    shared = join(meta, 'shared/company')
  const records = join(shared, 'records/company/business_projects')
  await mkdir(records, { recursive: true })
  await writeFile(
    join(meta, 'workspace-settings.json'),
    JSON.stringify({ version: 1, name: '同步示例', type: 'company' }),
  )
  await writeFile(join(shared, 'manifest.json'), JSON.stringify({ format: 1, companyId: 'demo' }))
  await writeFile(
    join(records, 'demo.json'),
    JSON.stringify({
      table: 'business_projects',
      row: {
        id: 'demo',
        version: 1,
        name: '同步业务',
        goal: '校验',
        deliverable: '样品',
        due_date: null,
        ledger_project_id: null,
        archived: 0,
        created_at: '2026-12-01',
        updated_at: '2026-12-01',
      },
    }),
  )
  await writeFile(join(shared, 'manifest.json'), JSON.stringify({ format: 999, companyId: 'demo' }))
  commit()
  await download('不兼容副本')
  const failedCopy = join(home, '不兼容副本')
  const alert = page
    .locator('.project-download [role=alert]')
    .filter({ hasText: '公司资料导入失败' })
  await alert.waitFor()
  assert((await alert.innerText()).includes(failedCopy))
  assert.equal(await button('仍在这里新建公司').count(), 0)
  assert.equal(await current(), manual)
  assert.equal(
    await page.evaluate(
      async (path) =>
        (await window.cclinkStudio.workspaceState.get(path)).sections['project-sync'].remoteUrl,
      failedCopy,
    ),
    url,
  )
  await shot('06-import-failure')
  await page.keyboard.press('Escape')
  await writeFile(join(shared, 'manifest.json'), JSON.stringify({ format: 1, companyId: 'demo' }))
  commit()
  await download('同步示例')
  await page.locator('.company-folder-dialog').filter({ hasText: '未保存内容' }).waitFor()
  await page.locator('.company-folder-dialog footer .primary').click()
  const sync = join(home, '同步示例')
  await ready(sync)
  const db = new DatabaseSync(join(sync, '.cclink-studio/company-workspace/company.sqlite'), {
    readOnly: true,
  })
  try {
    assert.equal(
      db.prepare('SELECT name FROM business_projects WHERE id=?').get('demo').name,
      '同步业务',
    )
  } finally {
    db.close()
  }
  await shot('01-sync')
  await settings()
  assert.equal(await toggle.count(), 0)
  await shot('01-settings')
  await fixed('我的空间')
  if (process.env.COMPANY_MOVE_WHILE_ACTIVE !== '1') {
    await click('进入我的空间')
    await page.locator('.project-strip-space.active[aria-label="我的空间"]').waitFor()
  } else {
    await button('进入我的空间').waitFor()
  }
  await page.waitForTimeout(1200)
  await rename(sync, sync + '-moved')
  await fixed('我的公司')
  await button('重新选择文件夹').waitFor()
  await width(900)
  await shot('05-missing-900')
  await pick(sync + '-moved')
  await click('重新选择文件夹')
  await page
    .locator(
      '.company-folder-dialog, .project-strip-space.active[aria-label="我的公司"][data-project-path="' +
        sync +
        '-moved"]',
    )
    .first()
    .waitFor()
  if (await button('继续切换').isVisible()) await click('继续切换')
  await ready(sync + '-moved')
  await click('新建或打开项目')
  await click('更多方式')
  assert.equal(await page.getByText('接回公司资料').count(), 0)
  await shot('07-more')
  await page.keyboard.press('Escape')
  await width(1440)
  await writeFile(join(shared, 'manifest.json'), JSON.stringify({ format: 999, companyId: 'demo' }))
  commit()
  await download('普通下载', false)
  const ordinary = join(home, '普通下载')
  await page.locator(`.project-strip-item.active[data-project-path="${ordinary}"]`).waitFor()
  await page
    .locator('#workspace-sidebar')
    .getByRole('button', { name: '项目设置', exact: true })
    .click()
  const companyError = page.locator('#project-sync').getByRole('heading', { name: '公司数据异常' })
  await companyError.waitFor()
  assert.equal(await current(), sync + '-moved')
  await companyError.scrollIntoViewIfNeeded()
  await shot('06-ordinary-sync-error')
  assert.deepEqual(errors, [])
} catch (e) {
  if (page && !page.isClosed()) {
    console.log((await page.locator('body').innerText()).slice(-1100), errors)
    await page.screenshot({ path: join(shots, 'failure.png'), scale: 'css' })
  }
  throw e
} finally {
  if (app) {
    const guard = setTimeout(() => app.process().kill('SIGKILL'), 10000)
    try {
      await app.close().catch(() => {})
    } finally {
      clearTimeout(guard)
    }
  }
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  console.log('cleaned', root)
}
