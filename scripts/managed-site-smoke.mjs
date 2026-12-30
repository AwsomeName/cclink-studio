// Real GitHub import and release download. Use a fresh Studio profile and an independent database.
import { selectHosting } from './sidebar-entry-lib.mjs'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import {
  readFile,
  mkdir,
  mkdtemp,
  rm,
  realpath,
  readdir,
  writeFile,
  rename,
  stat,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { makeHome } from './diary-acceptance-lib.mjs'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
const realAI = process.argv.includes('--real-codex')
const packaged = process.env.MANAGED_PACKAGED_EXE
const url = process.env.MANAGED_URL
assert(/^https:\/\/github\.com\/[a-z0-9_-]+\/[a-z0-9_.-]+\.git$/i.test(url))
const root = await realpath(await mkdtemp(join(tmpdir(), 'managed-gui-')))
const project = join(root, 'home', url.split('/').at(-1).slice(0, -4))
const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8' }).trim()
const password = randomUUID()
let s, page, web, guest
const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
const select = (title) =>
  page
    .locator('.tab-title')
    .getByText(title, { exact: true })
    .or(page.locator('.tab-title').filter({ hasText: title }))
    .first()
    .click()
async function until(fn, timeout = 30000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await page.waitForTimeout(200)
  }
  throw Error('Timed out waiting for ' + String(fn).slice(0, 75))
}
const findView = (prefix) =>
  s.app
    .context()
    .pages()
    .find((p) => p.url().startsWith(prefix))
// Electron's workbench and the isolated page have independent native surfaces.
async function capture(path) {
  await page.waitForTimeout(500)
  const png = await s.app.evaluate(async ({ BrowserWindow, nativeImage }) => {
    const w = BrowserWindow.getAllWindows().find((w) =>
      w.contentView.children.some((v) => v.webContents?.getURL().startsWith('studio-personal://')),
    )
    const view = w.contentView.children.find((v) =>
      v.webContents?.getURL().startsWith('studio-personal://'),
    )
    const [host, guest] = await Promise.all([
      w.webContents.capturePage(),
      view.webContents.capturePage(),
    ])
    const { width, height } = w.getContentBounds(),
      box = view.getBounds()
    const pixels = (image, width, height) =>
      nativeImage.createFromBuffer(image.toPNG()).resize({ width, height }).toBitmap()
    const frame = pixels(host, width, height),
      slot = pixels(guest, box.width, box.height)
    if (frame.length !== 4 * width * height || slot.length !== 4 * box.width * box.height)
      throw Error('unexpected capture scale')
    for (let y = 0; y < box.height; y++)
      slot.copy(
        frame,
        4 * ((box.y + y) * width + box.x),
        4 * y * box.width,
        4 * (y + 1) * box.width,
      )
    return nativeImage.createFromBitmap(frame, { width, height }).toPNG().toString('base64')
  })
  await writeFile(path, Buffer.from(png, 'base64'))
}
const shot = async (view, name) => {
  if (!process.env.MANAGED_SHOTS) return
  await view.screenshot({ path: join(process.env.MANAGED_SHOTS, name + '.png') })
}
try {
  if (process.env.DIARY_BUILD) process.env.DIARY_BUILD = resolve(process.env.DIARY_BUILD)
  s = await makeHome(root, 'home', { launchTimeout: 100000 })
  const env = {
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    CODEX_HOME: realAI ? process.env.CODEX_HOME || join(homedir(), '.codex') : join(root, 'codex'),
    PATH: realAI ? process.env.PATH : '/usr/bin:/bin:/usr/sbin:/sbin',
  }
  if (process.env.DIARY_BUILD && !packaged) page = await s.launch(env)
  else {
    // Same entry as electron . Only the profile and home are isolated.
    s.app = await _electron.launch({
      executablePath: packaged || electronPath,
      args: packaged ? [] : [process.cwd()],
      env: {
        ...env,
        ...(packaged && { CCLINK_STUDIO_PACKAGED_SMOKE: '1' }),
        LANG: 'en_US.UTF-8',
        TMPDIR: tmpdir(),
        CCLINK_STUDIO_TEST_USER_DATA_PATH: s.profile,
      },
      timeout: 100000,
    })
    assert.equal(await s.app.evaluate(({ app }) => app.isPackaged), Boolean(packaged))
    page = s.page = await s.app.firstWindow()
    await page.waitForSelector('.main-window')
    assert.equal(await s.app.evaluate(({ app }) => app.getPath('userData')), s.profile)
    assert.equal(await realpath(await s.app.evaluate(({ app }) => app.getPath('home'))), s.home)
  }
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1650, 1000))
  page.setDefaultTimeout(26000)
  const first = page.getByRole('button', { name: '关闭首次使用' }).first()
  if (await first.isVisible()) await first.click()
  await click('新建或打开项目')
  const panel = page.locator('.wo-panel')
  const pick = (name) => panel.getByRole('button', { name }).first().click()
  await pick('从 Git 下载')
  await pick('其他 Git 地址')
  await panel.getByLabel('获取项目仓库地址').fill(url)
  await s.pickDirectory(s.home)
  await pick('选择 Git 保存位置')
  await panel.getByText('本次认证（可选）', { exact: true }).click()
  await panel
    .locator('input[type=password]')
    .fill(
      execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], {
        encoding: 'utf8',
      }).trim(),
    )
    .catch(() => {
      throw Error('Private checkout authentication unavailable')
    })
  await pick('下载并打开')
  await until(async () => {
    const issue = await panel
      .locator('[role=alert]')
      .first()
      .textContent({ timeout: 130 })
      .catch(() => null)
    if (issue) throw Error(issue)
    return !(await panel.isVisible())
  }, 140000)
  assert.equal(git('remote', 'get-url', 'origin'), url)
  assert.equal(git('branch', '--show-current'), 'main')
  assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'origin/main'))
  assert(!(await readdir(s.profile)).some((n) => n.startsWith('managed-')))
  console.log('PASS real Git import', git('rev-parse', 'HEAD'))
  if (process.env.MANAGED_TEST_BRANCH) {
    const branch = process.env.MANAGED_TEST_BRANCH
    assert(/^codex\/[a-z-]+$/.test(branch))
    git('switch', '--track', 'origin/' + branch)
    console.log('Candidate branch', git('rev-parse', 'HEAD'))
  }
  const qualityEnabled = (await readdir(project)).includes('studio.apps.v3.json')
  const front = page.locator('.hosting-sidebar')
  const managed = front.locator('[data-frontend-id="managed"]')
  const start = async (label, setup = label.startsWith('安装')) => {
    const previous = new Set(s.app.context().pages())
    await selectHosting(page, 'frontend')
    await managed.waitFor()
    if (label.startsWith('安装')) {
      await shot(page, 'studio-install')
      page.once('dialog', (d) => d.accept())
    }
    await managed.click()
    web = await until(async () => {
      const issue = await page
        .locator('.hosting-sidebar [role=alert]')
        .first()
        .textContent({ timeout: 120 })
        .catch(() => null)
      if (issue) throw Error(issue)
      return s.app
        .context()
        .pages()
        .find((p) => !previous.has(p) && p.url().startsWith('https://studio-local-'))
    }, 600000)
    web.setDefaultTimeout(24000)
    await web.locator('#operator').fill('本机验证')
    await web.locator('#password').fill(password)
    if (setup) await web.locator('#confirmPassword').fill(password)
    await web.locator('button[type=submit]').click()
    await web.getByText('新批次', { exact: true }).waitFor()
  }
  await start('安装、启动并打开')
  console.log('PASS private asset, signed runtime, first administrator and original frontend')
  const hosting = page.locator('.hosting-page')
  const qualityTask = hosting.getByRole('article', { name: '生成测试质量报告' })
  const latestQuality = qualityTask.locator('.hosting-task-result').first()
  const startQuality = async () => {
    page.once('dialog', (d) => d.accept())
    await qualityTask.getByRole('button', { name: /^(启动|重新运行)$/ }).click()
    await latestQuality.getByText(/原版管理端.*刷新申请/).waitFor()
  }
  const modal = web.locator('.ant-modal:visible').last()
  await web.getByText('新批次', { exact: true }).click()
  await modal.locator('#name').fill('Studio 本机联调批次')
  if (qualityEnabled) {
    await selectHosting(page, 'local', '后台任务')
    await qualityTask.getByText('未运行').waitFor()
    await selectHosting(page, 'local', '管理后台 API')
    page.once('dialog', (d) => d.accept())
    await click('停止管理端')
    await hosting
      .getByText(/管理端有未保存/)
      .first()
      .waitFor()
    await selectHosting(page, 'frontend')
    await managed.click()
    assert.equal(await modal.locator('#name').inputValue(), 'Studio 本机联调批次')
    console.log('PASS pending form blocks stop and preserves input')
  }
  await modal.locator('.ant-modal-footer .ant-btn-primary').click()
  await modal.waitFor({ state: 'hidden' })
  const passed = () =>
    web
      .locator('tr button')
      .filter({ hasText: /^通过$/ })
      .first()
  await passed().waitFor()
  await shot(web, 'admin-original')
  await selectHosting(page, 'local', '管理后台 API')
  await hosting.getByText('运行中', { exact: true }).first().waitFor()
  assert.equal(await hosting.getByText('新建自定义应用').count(), 0)
  await selectHosting(page, 'frontend')
  await front.getByRole('button', { name: '＋ 添加', exact: true }).click()
  await front.getByText('新建自定义应用', { exact: true }).click()
  await front.getByLabel('前端名称').fill('运营看板')
  await front.getByLabel('设为默认应用').check()
  await front.getByText('创建并预览').click()
  guest = await until(() => findView('studio-personal://'))
  await guest.getByText(/示例数据/).waitFor()
  await click('申请读取统计')
  const allow = async () => {
    page.once('dialog', (d) => d.accept())
    await click('允许读取统计')
  }
  await allow()
  await page.getByText(/管理端未批准/).waitFor()
  console.log('PASS Studio permission alone cannot read')
  const admin = async () => {
    await selectHosting(page, 'frontend')
    await managed.click()
  }
  await admin()
  await web.getByText('前端授权', { exact: true }).first().click()
  await web.getByText('批准申请', { exact: true }).first().click()
  await web.getByText('已批准', { exact: true }).waitFor()
  await shot(web, 'admin-permission')
  await select('运营看板')
  await guest.getByText(/示例数据/).waitFor()
  await allow()
  await guest.getByText(/实时数据/).waitFor()
  const count = async (key) => Number(await guest.locator('[data-count=' + key + ']').innerText())
  const initial = await count('pending')
  assert(initial > 0)
  assert.equal(await count('passed'), 0)
  console.log('PASS two approvals', initial)
  let otherGuest
  if (qualityEnabled) {
    const dir = join(project, '应用', '前端')
    const [firstId] = await readdir(dir)
    const original = await readFile(join(dir, firstId, 'App.tsx'), 'utf8')
    await selectHosting(page, 'frontend')
    await front.getByRole('button', { name: '＋ 添加', exact: true }).click()
    await front.getByText('新建自定义应用', { exact: true }).click()
    await front.getByLabel('前端名称').fill('质量看板')
    await front.getByText('创建并预览').click()
    const secondView = () =>
      s.app
        .context()
        .pages()
        .find((p) => p !== guest && p.url().startsWith('studio-personal://'))
    otherGuest = await until(secondView)
    await otherGuest.getByText(/示例数据/).waitFor()
    if (realAI) {
      await click('专用 Agent')
      const panel = page.locator('.space-agent')
      await panel
        .getByLabel('空间定制需求')
        .fill(
          '将 App.tsx 的 h1 标题文字改为“质量趋势”，并按项目约定只在 展示.ts 中将 align 改为 center 让它居中。不要改数据、请求、统计、样式文件和其他元素。',
        )
      await panel.getByRole('button', { name: '发送', exact: true }).click()
      const reply = panel.locator('[role=log] > div:not(.user)').last()
      await reply.waitFor({ timeout: 260000 })
      assert(await reply.locator('code').count(), (await reply.innerText()).slice(0, 180))
      await panel.getByText('预览修改 →').click()
      await until(() => otherGuest.isClosed())
      otherGuest = await until(secondView)
      await otherGuest.getByRole('heading', { name: '质量趋势' }).waitFor()
      assert.equal(
        await otherGuest.locator('h1').evaluate((el) => getComputedStyle(el).textAlign),
        'center',
      )
      assert.equal(await readFile(join(dir, firstId, 'App.tsx'), 'utf8'), original)
      console.log('PASS dedicated Codex changed only second dashboard, preserved primary source')
    }
    await click('申请读取统计')
    await admin()
    await web.getByText('前端授权', { exact: true }).first().click()
    await web.getByText('刷新申请').click()
    await web.getByText('批准申请', { exact: true }).click()
    await until(async () => (await web.getByText('已批准', { exact: true }).count()) === 2)
    await select('质量看板')
    await allow()
    await otherGuest.getByText(/实时数据/).waitFor()
    assert.equal(Number(await otherGuest.locator('[data-count=pending]').innerText()), initial)
    console.log('PASS independent approvals of two real dashboards')
  }
  await admin()
  await web.getByText('发版测试', { exact: true }).first().click()
  const update = web.waitForResponse(
    (r) => r.url().includes('/results') && r.request().method() !== 'GET' && r.ok(),
  )
  await passed().click()
  await update
  await select('运营看板')
  await until(async () => (await count('passed')) === 1)
  assert.equal(await count('pending'), initial - 1)
  await shot(guest, 'dashboard-live')
  if (process.env.MANAGED_SHOTS)
    await capture(join(process.env.MANAGED_SHOTS, 'studio-dashboard-live.png'))
  console.log('PASS live backend update', initial - 1, 1)
  await admin()
  await web.getByText('前端授权', { exact: true }).first().click()
  if (qualityEnabled) {
    await web
      .locator('.ant-card')
      .filter({ hasText: '运营看板' })
      .getByText('撤销授权', { exact: true })
      .click()
    await until(() => guest.isClosed(), 10000)
    await select('质量看板')
    await until(
      async () => Number(await otherGuest.locator('[data-count=passed]').innerText()) === 1,
    )
    await otherGuest.getByText(/实时数据/).waitFor()
    console.log('PASS live update survives revocation of sibling view')
    await selectHosting(page, 'local', '后台任务')
    await startQuality()
    await admin()
    await web.getByText('刷新申请').click()
    await web.getByText('批准本次报告').click()
    await selectHosting(page, 'local', '后台任务')
    await latestQuality.getByText('已完成').waitFor()
    assert.match(await latestQuality.innerText(), new RegExp('通过 1 / ' + initial))
    assert.match(
      await latestQuality.innerText(),
      new RegExp('通过率 ' + Math.round(100 / initial) + '%'),
    )
    await shot(page, 'quality-report')
    console.log(
      'PASS one-time administrator approval, actual quality report',
      await latestQuality.innerText(),
    )
  } else {
    await web.getByText('撤销授权', { exact: true }).click()
    await web.getByText('暂无读取申请').waitFor()
    // A hidden guest cannot poll /summary. The host must invalidate it before it is shown.
    await until(() => guest.isClosed(), 10000)
    console.log('PASS administrator revocation closes the hidden dashboard independently')
    await select('运营看板')
    await until(() => findView('studio-personal://') !== guest)
    guest = await until(() => findView('studio-personal://'))
    await guest.getByText(/示例数据/).waitFor()
    console.log('PASS revocation destroys guest and clears data')
  }
  const stop = async () => {
    await selectHosting(page, 'local', '管理后台 API')
    page.once('dialog', (d) => d.accept())
    await click('停止管理端')
    await hosting.getByText('已安装', { exact: true }).waitFor()
    await until(() => web.isClosed())
  }
  await stop()
  await hosting.locator('.hosting-managed').getByText('启动服务', { exact: true }).click()
  await hosting.locator('.hosting-managed').getByText('运行中', { exact: true }).waitFor()
  assert.equal(
    s.app
      .context()
      .pages()
      .filter((p) => p.url().startsWith('https://studio-local-')).length,
    0,
  )
  await start('打开原版管理端')
  await web
    .getByText(/Studio 本机联调批次/)
    .first()
    .waitFor()
  const homes = (await readdir(s.profile)).filter((n) =>
    /^managed-(?:quality-)?[a-f0-9]{64}$/.test(n),
  )
  assert.equal(homes.length, 1)
  const running = async () =>
    (await readdir(join(s.profile, homes[0], 'data'))).includes('.running')
  assert(await running())
  console.log('PASS stop, cached restart and persisted batch')
  const lock = join(s.profile, homes[0], 'data', '.running')
  const before = await stat(lock)
  const keep = hosting.getByRole('checkbox', { name: '切换项目后保留' })
  const visit = async (path) => {
    const item = page.locator('.project-strip-item[data-project-path="' + path + '"]').first()
    await item.click()
    await until(async () => (await item.getAttribute('aria-current')) === 'page')
    await selectHosting(page, 'local', '管理后台 API')
    await keep.waitFor()
  }
  const catalog = (root) =>
    page.evaluate(
      (workspacePath) =>
        window.cclinkStudio.personalApp.frontend({
          action: 'list',
          workspacePath,
          instance: crypto.randomUUID(),
        }),
      root,
    )
  const attempt = (input) =>
    page.evaluate(
      (data) =>
        window.cclinkStudio.personalApp.frontend({ ...data, instance: crypto.randomUUID() }),
      input,
    )
  await selectHosting(page, 'local', '管理后台 API')
  await keep.waitFor()
  assert(!(await keep.isChecked()))
  await keep.click()
  await until(() => keep.isChecked())
  assert((await catalog(project)).managed.keepAlive)
  const original = (await catalog(project)).managed
  await shot(page, 'keep-alive')
  await selectHosting(page, 'frontend')
  await front.getByRole('button', { name: '运营看板', exact: true }).click()
  await page.getByRole('button', { name: '申请读取统计' }).waitFor()
  await click('申请读取统计')
  await page.getByText('等待双重确认', { exact: true }).waitFor()
  const other = join(s.home, 'second-checkout')
  execFileSync('git', ['clone', '-q', '--no-local', project, other])
  execFileSync('git', ['-C', other, 'remote', 'set-url', 'origin', url])
  await click('新建或打开项目')
  await s.pickDirectory(other)
  await pick('打开文件夹')
  await panel.waitFor({ state: 'hidden' })
  await selectHosting(page, 'local', '管理后台 API')
  await keep.waitFor()
  await hosting.getByText('已安装', { exact: true }).waitFor()
  assert(!(await keep.isChecked()))
  assert.doesNotMatch(await hosting.innerText(), /运营看板/)
  const second = (await catalog(other)).managed
  assert.equal(second.revision, original.revision)
  assert.notEqual(second.dataPath, original.dataPath)
  assert.equal(second.running, false)
  assert(!(await catalog(project)).managed)
  const cross = {
    workspacePath: project,
    revision: original.revision,
    generation: second.generation,
  }
  for (const request of [
    { action: 'stopSite' },
    { action: 'setSiteKeepAlive', keepAlive: false },
    { action: 'startSite' },
  ])
    assert((await attempt({ ...cross, ...request })).error)
  await until(() => guest.isClosed())
  assert(web.isClosed() || (await web.getByText(/后台连接已失效/).isVisible()))
  await start('启动并打开', true)
  assert.equal(await web.getByText(/Studio 本机联调批次/).count(), 0)
  assert((await readdir(second.dataPath)).includes('.running'))
  await visit(project)
  await until(async () => !(await readdir(second.dataPath)).includes('.running'))
  assert(await keep.isChecked())
  assert((await attempt({ ...cross, generation: original.generation, action: 'stopSite' })).error)
  const after = await stat(lock)
  assert.equal(after.ino, before.ino)
  assert.equal(after.birthtimeMs, before.birthtimeMs)
  await start('打开原版管理端')
  await web
    .getByText(/Studio 本机联调批次/)
    .first()
    .waitFor()
  await web.getByText('前端授权', { exact: true }).first().click()
  await web.getByText('暂无读取申请').waitFor()
  console.log(
    'PASS two same-revision projects: isolated lists, separate databases, denied cross-project control, unchanged lock, fresh login and revoked application',
  )
  await selectHosting(page, 'local', '后台任务')
  const tasks = hosting.locator('.hosting-tasks')
  const report = tasks.getByRole('article', { name: '报表生成任务' })
  const index = tasks.getByRole('article', { name: '索引更新任务' })
  const run = async (row) => {
    page.once('dialog', (d) => d.accept())
    await row.getByRole('button', { name: /^(启动|重新运行)$/ }).click()
  }
  const latest = (row) => row.locator('.hosting-task-result').first()
  await click('添加托管')
  await click('添加报表生成任务')
  await report.getByText('未运行').waitFor()
  await run(report)
  await latest(report).getByText('已完成').waitFor()
  assert.match(await latest(report).innerText(), /[1-9]\d* 个文件/)
  await click('添加托管')
  await click('添加索引更新任务')
  await index.getByText('未运行').waitFor()
  await run(index)
  await latest(index).getByText('已完成').waitFor()
  const fixture = join(project, 'task-scan-fixture')
  await mkdir(fixture)
  await writeFile(join(fixture, 'added.txt'), 'test')
  await run(index)
  await latest(index)
    .getByText(/新增 1 · 变更 0 · 移除 0/)
    .waitFor()
  console.log('PASS completed project report and incremental file index')
  // Give the real scanner enough work to switch projects before it completes.
  // Use only the disposable project and no artificial timers in Studio.
  for (let n = 0; n < 180; n++) {
    const dir = join(fixture, String(n))
    await mkdir(dir)
    await Promise.all(Array.from({ length: 100 }, (_, j) => writeFile(join(dir, String(j)), 'x')))
  }
  if (qualityEnabled) await startQuality()
  await run(report)
  await latest(report).getByText('运行中').waitFor()
  await visit(other)
  await selectHosting(page, 'local', '后台任务')
  await tasks.getByText('添加托管').waitFor()
  if (qualityEnabled) await qualityTask.getByText('未运行').waitFor()
  assert.equal(await tasks.locator('article').count(), qualityEnabled ? 1 : 0)
  assert(!(await attempt({ action: 'listTasks', workspacePath: project })).tasks)
  await visit(project)
  await selectHosting(page, 'local', '后台任务')
  await latest(report).getByText('已取消').waitFor()
  await latest(report)
    .getByText(/切换项目，已自动取消/)
    .waitFor()
  if (qualityEnabled) {
    await latestQuality.getByText('切换项目，已自动取消').waitFor()
    await qualityTask.locator('summary').filter({ hasText: '历史记录' }).click()
    await qualityTask.getByText('已完成').waitFor()
    await shot(page, 'quality-cancelled')
    console.log('PASS cancelled pending business task on switch with prior report retained')
  }
  await report.locator('summary').click()
  await report.locator('details').getByText('已完成').waitFor()
  assert(await running())
  assert.equal((await stat(lock)).birthtimeMs, before.birthtimeMs)
  console.log('PASS switch cancels the one-shot task only, isolated history survives return')
  await run(index)
  await index.getByRole('button', { name: '取消任务' }).click()
  await latest(index).getByText('手动取消').waitFor()
  await shot(page, 'one-shot-tasks')
  await rm(fixture, { recursive: true })
  await run(index)
  await latest(index)
    .getByText(/新增 0 · 变更 0 · 移除 1/)
    .waitFor()
  console.log('PASS manual cancellation preserves prior index; rerun uses last successful baseline')
  await selectHosting(page, 'local', '管理后台 API')
  await keep.click()
  await until(async () => !(await keep.isChecked()))
  assert(!(await catalog(project)).managed.keepAlive)
  await visit(other)
  await until(async () => !(await running()))
  await visit(project)
  await hosting.getByText('已安装', { exact: true }).waitFor()
  assert(!(await keep.isChecked()))
  console.log('PASS turning retention off restores stop-on-switch')
  await keep.click()
  await until(() => keep.isChecked())
  assert((await catalog(project)).managed.keepAlive)
  await start('启动并打开')
  await visit(other)
  const projectItem = page
    .locator('.project-strip-item[data-project-path="' + project + '"]')
    .first()
  await projectItem.click({ button: 'right' })
  await page.locator('[data-context-action="project.close"]', { hasText: '关闭项目' }).click()
  const confirmClose = page.getByRole('dialog', { name: '关闭项目' })
  await until(async () => !(await projectItem.count()) || (await confirmClose.isVisible()))
  if (await confirmClose.isVisible())
    await confirmClose
      .getByRole('button', { name: /仅关闭|只关闭|关闭项目/ })
      .first()
      .click()
  await projectItem.waitFor({ state: 'detached' })
  await until(async () => !(await running()))
  console.log('PASS explicitly closing a background project stops its resident process')
  await click('新建或打开项目')
  await s.pickDirectory(project)
  await pick('打开文件夹')
  await panel.waitFor({ state: 'hidden' })
  await selectHosting(page, 'local', '管理后台 API')
  await keep.waitFor()
  assert(await keep.isChecked())
  assert(!(await running()))
  await start('启动并打开')
  // Only touch the disposable checkout, never a user's project or its remote.
  await rename(
    join(project, qualityEnabled ? 'studio.apps.v3.lock.json' : 'studio.apps.lock.json'),
    join(project, 'lock.disabled'),
  )
  await until(async () => !(await running()), 12000)
  await web.getByText(/后台连接已失效/).waitFor()
  console.log('PASS loss of signed declaration stops the idle server and clears the admin frame')
  await rename(
    join(project, 'lock.disabled'),
    join(project, qualityEnabled ? 'studio.apps.v3.lock.json' : 'studio.apps.lock.json'),
  )
  await start('启动并打开')
  await visit(other)
  assert(await running())
  await s.close()
  assert(!(await running()))
  console.log('PASS Studio exit releases the retained project database')
} catch (e) {
  if (
    page &&
    !(await page
      .locator('.wo-panel')
      .isVisible()
      .catch(() => true))
  )
    console.log(
      'Studio',
      await page
        .locator('body')
        .innerText({ timeout: 1000 })
        .then((x) => x.slice(0, 820))
        .catch(() => 'closed'),
    )
  for (const w of [web, guest])
    if (w)
      console.log(
        'site',
        await w
          .locator('body')
          .innerText({ timeout: 1000 })
          .then((x) => x.slice(0, 155))
          .catch(() => 'closed'),
      )
  throw e
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
