// Isolated real Electron. No GitHub writes. --codex sends test source to the installed CLI.
import { cp, symlink, mkdtemp, mkdir, realpath, rm, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { tmpdir, homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { sidebarEntry } from './sidebar-entry-lib.mjs'
import { makeHome } from './diary-acceptance-lib.mjs'
import assert from 'node:assert/strict'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'custom-space-')))
console.log('isolated', root)
const real = process.argv.includes('--codex')
let s, page
const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
const guest = (code) =>
  s.app.evaluate(async ({ BrowserWindow }, code) => {
    const v = BrowserWindow.getAllWindows()
      .flatMap((w) => w.contentView.children)
      .find((c) => c.webContents?.getURL().startsWith('studio-personal://'))
    return v ? v.webContents.executeJavaScript(code) : null
  }, code)
async function until(code, expected) {
  for (let i = 0; i < 65; i++) {
    const value = await guest(code).catch(() => null)
    if (value?.includes(expected)) return
    await page.waitForTimeout(150)
  }
  throw Error('未显示 ' + expected)
}
const body = 'document.body.innerText'
async function create(name) {
  await click('新建或打开项目')
  await page.locator('.wo-panel').getByRole('button', { name: '更多方式' }).click()
  await click('新建自定义空间')
  await page.locator('.custom-new input').last().fill(name)
  await click('创建并打开')
  // Wait for the host to finish creating and opening the workspace before timing the guest.
  await page.locator('.custom-home').waitFor({ timeout: 30000 })
  await until(body, name)
  await page.locator('.space-agent').waitFor()
  const slot = await page.locator('.custom-home .personal-guest-slot').boundingBox()
  assert(slot && slot.height > 300, 'custom view must fill workbench')
}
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
    { cwd, encoding: 'utf8' },
  ).trim()
async function launch() {
  // Route only the fixture host to real, temporary repositories. No external Git operations.
  const bin = join(root, 'bin')
  await mkdir(bin, { recursive: true })
  await writeFile(
    join(bin, 'git'),
    '#!/bin/sh\nexec /usr/bin/git -c "url.' +
      root +
      '/fixtures/.insteadOf=https://fixture.invalid/" "$@"\n',
    { mode: 0o755 },
  )
  page = await s.launch({
    PATH: bin + ':' + process.env.PATH,
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    CODEX_HOME: real ? process.env.CODEX_HOME || join(homedir(), '.codex') : join(root, 'codex'),
    CCLINK_STUDIO_PACKAGED_SMOKE: '1',
  })
  // The custom app status text is hidden when the center pane is 800px or narrower.
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1620, 1020))
  page.setDefaultTimeout(7500)
  page.on('pageerror', (e) => console.log('renderer', e.message.slice(0, 160)))
  await page.waitForSelector('.project-strip')
  await page.locator('.fixed-space-overlay button').first().click()
}
try {
  const build = join(root, 'out')
  await cp(process.env.DIARY_BUILD, build, { recursive: true })
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir')
  process.env.DIARY_BUILD = build
  s = await makeHome(root, 'test', { browserAutomationMode: 'legacy-cdp' })
  await launch()
  await create('研究组')
  const space = join(s.home, 'CCLink Studio', '自定义空间', '研究组')
  const file = join(space, '应用/App.tsx')
  const code = await readFile(file, 'utf8')
  assert.equal(execFileSync('git', ['-C', space, 'remote'], { encoding: 'utf8' }), '')
  console.log('PASS local Git, workspace, right-side agent, sandbox')
  if (real) {
    const input = page.getByLabel('空间定制需求')
    await input.fill(
      '请新增学生页，应用内导航显示“学生”，学生页标题为“学生”，列出三名学生；首页标题保留“研究组”，下方显示“学生总数 3”和“课题总数 2”两个并排的统计卡片，深色背景搭配蓝色和绿色数字，用示例数据。只修改 App.tsx，不申请资料。',
    )
    await page.locator('.space-agent button[type=submit]').click()
    await page.locator('.space-agent code').first().waitFor({ timeout: 245000 })
    await until(body, '学生总数')
    await click('学生')
    await until(body, '学生')
    await page
      .locator('.custom-app-pages [aria-pressed=true]')
      .filter({ hasText: '学生' })
      .first()
      .waitFor()
    await until("document.querySelector('h1')?.innerText==='研究组'?'首页':'学生页'", '学生页')
    if (process.env.CUSTOM_SHOT)
      await capture(join(process.env.CUSTOM_SHOT, '..', 'custom-students.png'))
    await page
      .locator('.custom-app-pages')
      .getByRole('button', { name: '首页', exact: true })
      .first()
      .click()
    await until(body, '学生总数')
    console.log('PASS real dedicated Codex, navigation and live page')
  }
  if (process.env.CUSTOM_SHOT) await capture(process.env.CUSTOM_SHOT)
  const align = join(space, '应用/展示.ts')
  await page.evaluate(async (path) => {
    const api = window.cclinkStudio.fs
    const file = await api.readTextDocument(path)
    const saved = await api.saveTextDocument({
      filePath: path,
      content: 'export default {"align":"center"}',
      expectedHash: file.hash,
    })
    if (saved.status !== 'saved') throw Error('save failed')
  }, align)
  await until("getComputedStyle(document.querySelector('h1')).textAlign", 'center')
  console.log('PASS Studio save applied')
  await writeFile(file, code.replace('研究组', '外部修改'))
  await page.getByText('源码有变化', { exact: false }).first().waitFor()
  await until(body, '研究组')
  await click('预览修改')
  await until(body, '外部修改')
  await click('暂不启用')
  await until(body, '研究组')
  console.log('PASS external changes require approval, cancel preserves live view')
  await writeFile(join(space, '资料/组会记录.md'), '私有正文')
  await writeFile(
    join(space, '应用/资料.ts'),
    'export default [{"path":"资料/组会记录.md","write":false}]',
  )
  await writeFile(
    file,
    code
      .replace('研究组', '组会')
      .replace(
        '</main>',
        '<input id="keep-draft" onInput={()=>studio.setDirty(true)}/><button id="finish" onClick={()=>studio.setDirty(false)}>完成</button></main>',
      )
      .replace('<main>', "<main><b>{studio.files['资料/组会记录.md']?.content}</b>"),
  )
  await click('预览修改')
  await until(body, '示例资料')
  assert(!(await guest(body)).includes('私有正文'))
  await click('授权并启用')
  await until(body, '私有正文')
  assert.equal(
    await guest(
      "fetch('/files',{method:'POST',body:JSON.stringify({op:'write',path:'资料/组会记录.md',content:'bad',hash:null})}).then(r=>r.status)",
    ),
    400,
  )
  await writeFile(join(space, '资料/组会记录.md'), '资料更新')
  await until(body, '资料更新')
  console.log('PASS scoped document reads, read-only grant and refresh')
  await create('实验室')
  assert(!(await guest(body)).includes('资料更新'))
  await page.locator('.project-strip-list button').filter({ hasText: '研究组' }).first().click()
  const apps = async () => (await sidebarEntry(page, '应用')).click()
  const oldApp = (name) =>
    page
      .locator('.hosting-page article')
      .filter({ hasText: '项目自定义应用' })
      .getByRole('button', { name, exact: true })
      .click()
  await apps()
  await oldApp('打开')
  await until(body, '资料更新')
  const activation = () => page.evaluate(() => window.cclinkStudio.workspaceState.getActivation())
  const beforeCancel = await activation()
  assert.equal(beforeCancel.ref.path, space)
  await guest(
    `(() => {const input = document.querySelector('#keep-draft'); input.value='DRAFT-A'; input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  )
  await s.app.evaluate(({ dialog }) => {
    const show = dialog.showMessageBox
    globalThis.cancelForm = false
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1)
      if (options.buttons?.[0] !== '返回编辑') return show(...args)
      dialog.showMessageBox = show
      globalThis.cancelForm = true
      return { response: 0, checkboxChecked: false }
    }
  })
  await page.locator('.project-strip-list button').filter({ hasText: '实验室' }).first().click()
  for (let n = 0; n < 80 && !(await s.app.evaluate(() => globalThis.cancelForm)); n++)
    await page.waitForTimeout(100)
  assert.equal(await s.app.evaluate(() => globalThis.cancelForm), true)
  assert.equal(await guest("document.querySelector('#keep-draft').value"), 'DRAFT-A')
  await page.evaluate(async (root) => {
    const api = window.cclinkStudio
    await api.fs.createFile(root + '/cancel-check.txt')
    const git = await api.git.getSnapshot(root)
    if (!git.revision) throw Error('Git status missing after cancel')
  }, space)
  assert.equal(await readFile(join(space, 'cancel-check.txt'), 'utf8'), '')
  await assert.rejects(
    readFile(join(s.home, 'CCLink Studio', '自定义空间', '实验室', 'cancel-check.txt')),
    { code: 'ENOENT' },
  )
  assert.deepEqual(await activation(), beforeCancel)
  // Check the native browser and PTY behind the same cancelled activation,
  // while the original guest form is still dirty.
  const host = createServer((_request, res) => res.end('<title>cancelled-A</title>'))
  await new Promise((ok, fail) => host.once('error', fail).listen(0, '127.0.0.1', ok))
  const url = 'http://127.0.0.1:' + host.address().port + '/cancelled-A'
  const id = 'cancel-check'
  try {
    await page.evaluate(
      async ({ root, generation, url, id }) => {
        const { browser, terminal } = window.cclinkStudio
        await browser.createView(id, undefined, { workspaceKey: root, generation, profileId: null })
        await browser.navigate(id, url)
        const result = await terminal.startPty({
          terminalSessionId: id,
          runtime: {
            location: 'local',
            transport: 'local',
            backend: 'local-shell',
            workspaceRef: { kind: 'local', path: root },
            cwd: root,
            shell: '/bin/sh',
          },
        })
        if (!result.success) throw Error(result.error)
        const write = await terminal.writePty({
          terminalSessionId: id,
          data: 'pwd -P > .cancel-pwd\r',
        })
        if (!write.success) throw Error(write.error)
      },
      { root: space, generation: beforeCancel.generation, url, id },
    )
    for (let n = 0; n < 80; n++) {
      const loaded = await s.app.evaluate(
        ({ webContents }, url) =>
          webContents
            .getAllWebContents()
            .some((w) => w.getURL() === url && w.getTitle() === 'cancelled-A'),
        url,
      )
      const pwd = await readFile(join(space, '.cancel-pwd'), 'utf8').catch(() => null)
      if (loaded && pwd?.trim() === space) break
      if (n === 79) throw Error(JSON.stringify({ loaded, pwd }))
      await page.waitForTimeout(100)
    }
    assert.deepEqual(await activation(), beforeCancel)
    assert.equal(await guest("document.querySelector('#keep-draft').value"), 'DRAFT-A')
    await assert.rejects(
      readFile(join(s.home, 'CCLink Studio', '自定义空间', '实验室', '.cancel-pwd')),
      { code: 'ENOENT' },
    )
    console.log('PASS real browser and pwd stay in A after cancellation')
  } finally {
    await page
      .evaluate(async (id) => {
        const { browser, terminal } = window.cclinkStudio
        await Promise.allSettled([browser.destroyView(id), terminal.terminatePty(id)])
      }, id)
      .catch(() => {})
    host.closeAllConnections()
    await new Promise((ok) => host.close(ok))
  }
  await guest("document.querySelector('#finish').click()")
  console.log('PASS return to editing preserves live form, generation, file and Git target')
  await click('个性化设置')
  page.once('dialog', (d) => d.accept())
  await click('停用项目应用')
  await page.locator('.hosting-page').waitFor()
  assert((await readFile(file, 'utf8')).includes('组会'))
  await oldApp('预览')
  await until(body, '示例资料')
  await click('授权并启用')
  await until(body, '资料更新')
  console.log('PASS two workspaces, restore, default and re-enable')
  const fixture = join(root, 'fixtures', 'team.git')
  await mkdir(join(fixture, '应用'), { recursive: true })
  git(fixture, 'init', '--initial-branch=main')
  // Business pages must remain accessible without displacing the project grid.
  const pages = Array.from({ length: 24 }, (_, i) => ({
    id: 'custom:page-' + i,
    label: '页面' + i,
  }))
  await writeFile(
    join(fixture, '应用/App.tsx'),
    code
      .replace('研究组', '来自仓库')
      .replace(
        "{ id: 'custom:home', label: '首页' }",
        [{ id: 'custom:home', label: '发版测试' }, ...pages]
          .map((p) => JSON.stringify(p))
          .join(','),
      ),
  )
  git(fixture, 'add', '应用')
  git(fixture, 'commit', '-m', 'fixture')
  const download = async (name) => {
    await click('新建或打开项目')
    await page.locator('.wo-panel').getByRole('button', { name: '更多方式' }).click()
    await click('新建自定义空间')
    await click('导入 Git 地址')
    await page
      .locator('.custom-new input')
      .first()
      .fill('https://fixture.invalid/' + name + '.git')
    await click('下载并检查')
    await page.locator('.custom-new').waitFor({ state: 'hidden', timeout: 18000 })
  }
  await download('team')
  await until(body, '来自仓库')
  const imported = join(space, '..', 'team')
  await writeFile(
    join(imported, 'STUDIO_HOME.md'),
    '---\nschema: studio-home/v2\nproject: team\nupdated: 2026-12-21\n---\n# 研究组项目主页\n\n旧空间的项目说明。\n',
  )
  assert.equal(git(imported, 'rev-parse', 'HEAD'), git(fixture, 'rev-parse', 'HEAD'))
  assert.equal(git(imported, 'config', 'remote.origin.url'), 'https://fixture.invalid/team.git')
  await click('暂不启用')
  await oldApp('预览')
  await until(body, '来自仓库')
  git(imported, 'switch', '-c', 'second')
  await click('确认启用此版本')
  await page.getByText('分支或提交已变化', { exact: false }).waitFor()
  await click('重新预览')
  await click('确认启用此版本')
  await page.locator('.space-agent').waitFor()
  await until(body, '来自仓库')
  console.log('PASS real Git clone, history, import approval, branch change invalidates preview')
  const grid = page.locator('.activity-bar .project-grid')
  const entry = (name) => grid.getByRole('button', { name, exact: true })
  const appPages = page.locator('.custom-app-pages')
  await appPages.getByText('发版测试').waitFor()
  assert.equal(await entry('发版测试').count(), 0)
  assert.equal(await appPages.locator('button[aria-pressed]').count(), 25)
  await entry('写作').waitFor()
  await page.locator('.activity-bar .activity-all').click()
  for (const name of ['宣发', '文章发布'])
    assert.equal(await page.locator(`.activity-popup [aria-label="${name}"]`).count(), 0)
  for (const name of ['投稿管理', '视频创作', '结构设计']) {
    const pin = page.getByRole('button', { name: '固定到常用：' + name })
    if (await pin.count()) await pin.click()
    await entry(name).waitFor()
  }
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.activity-tools-row').count(), 0)
  await entry('文件').click()
  await page.locator('.activity-panel[data-panel="files"]').waitFor()
  await entry('结构设计').click()
  await page.locator('.work-task-sidebar[aria-label="结构设计"]').waitFor()
  const sidebar = page.locator('#workspace-sidebar')
  const initial = (await sidebar.boundingBox()).width
  for (const width of [160, 268, initial]) {
    const handle = await page
      .getByRole('separator', { name: '侧栏宽度', exact: true })
      .boundingBox()
    const x = handle.x + handle.width / 2,
      y = handle.y + handle.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + width - (await sidebar.boundingBox()).width, y, { steps: 8 })
    await page.mouse.up()
    assert.equal((await sidebar.boundingBox()).width, width)
    assert.equal(
      await grid.evaluate((g) => getComputedStyle(g).gridTemplateColumns.split(' ').length),
      width === 160 ? 3 : 4,
    )
    await page.waitForFunction(() => {
      const bar = document.querySelector('.activity-bar').getBoundingClientRect()
      const tile = document.querySelector('.custom-project-grid .activity-bar-icon.active')
      const rect = tile?.getBoundingClientRect()
      return rect && rect.top >= bar.top && rect.bottom <= bar.bottom
    })

    assert(
      await grid
        .locator('.activity-bar-icon .activity-bar-label')
        .evaluateAll((labels) => labels.every((label) => label.scrollWidth <= label.clientWidth)),
    )
    if (process.env.CUSTOM_GRID_SHOT && width === 268)
      await grid.screenshot({ path: process.env.CUSTOM_GRID_SHOT, scale: 'css' })
  }
  await entry('写作').click()
  await page.locator('.work-task-sidebar[aria-label="写作"]').waitFor()
  await page.locator('.activity-bar .activity-all').click()
  const popup = page.locator('.activity-popup')
  await popup.getByRole('button', { name: '移出常用：写作' }).click()
  await entry('写作').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.activity-bar .activity-all').getAttribute('aria-pressed'), 'true')
  await popup.getByRole('button', { name: '写作', exact: true }).click()
  assert.equal(await entry('写作').count(), 0)
  await page.locator('.activity-bar .activity-all').click()
  await popup.getByRole('button', { name: '固定到常用：写作' }).click()
  await page.keyboard.press('Escape')
  await entry('写作').click()
  await apps()
  await oldApp('打开')
  await appPages.getByText('发版测试').click()
  await until(body, '来自仓库')
  console.log('PASS Git workspace keeps custom navigation and configurable project modes')
  const home = () => page.locator('.activity-grid [aria-label="项目首页"]').click()
  const hosting = page.locator('.hosting-page')
  const heading = page.locator('.ph-host').getByText('研究组项目主页', { exact: true }).first()
  await home()
  await heading.waitFor()
  assert.equal(await page.locator('.custom-home').count(), 0)
  await page.locator('.ph-nav').getByText('研发进度').click()
  await apps()
  await hosting
    .locator('article')
    .filter({ hasText: '项目自定义应用' })
    .getByText('设为默认')
    .click()
  await hosting.getByText('取消默认').waitFor()
  await home()
  await page
    .locator('.ph-nav button[aria-pressed="true"]')
    .filter({ hasText: '研发进度' })
    .waitFor()
  await click('打开应用')
  await appPages.waitFor()
  assert.equal(await page.locator('.tab-title').filter({ hasText: '项目自定义应用' }).count(), 1)
  await click('后台')
  await hosting.getByText('后台服务', { exact: true }).waitFor()
  assert.doesNotMatch(await hosting.innerText(), /添加前端|项目自定义应用|自定义前端/)
  await apps()
  await hosting.getByText('＋ 添加前端').click()
  await hosting.getByLabel('前端名称').fill('研究看板')
  await hosting.getByText('创建并预览').click()
  await page.locator('.hosting-preview').getByText('研究看板', { exact: true }).waitFor()
  await home()
  await heading.waitFor()
  console.log(
    'PASS legacy v2 home, progress selection, independent frontend tabs, default shortcut and isolated backend',
  )

  git(join(root, 'fixtures'), 'init', '--bare', '--initial-branch=main', 'blank.git')
  await download('blank')
  await page.getByText('空仓库', { exact: false }).first().waitFor()
  await click('添加空白页面模板')
  await page.locator('.space-agent').waitFor()
  await appPages.getByText('首页', { exact: true }).click()
  await until(body, 'blank')
  console.log('PASS empty Git import, explicit template')
  await writeFile(join(space, '..', 'blank', '应用/App.tsx'), 'export default function App( {')
  await page.getByText('源码有变化', { exact: false }).first().waitFor()
  await click('预览修改')
  await page.locator('.custom-home [role=alert]').waitFor()
  await until(body, 'blank')
  console.log('PASS bad source preserves live version')
} catch (e) {
  console.log(
    (
      await page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(-1450),
  )
  console.log('guest', await guest(body).catch(() => null))
  throw e
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
    console.log('cleaned', root)
  }
}
