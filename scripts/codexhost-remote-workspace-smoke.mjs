// Real Electron acceptance for opening a CodexHost remote workspace read-only (ADR 0045 P1).
// Run `npx electron-vite build` first, and start a disposable CodexHost Web on CH_ORIGIN whose
// data dir is CH_DATA. CH_PROJECT is a directory on that Host holding in.txt, README.md, src/app.ts,
// a folder symlink `dirlink` and a file symlink `filelink` that both point outside of it.
// The token is read from CH_DATA/web/auth.json into the disposable profile and never printed.
// Screenshots go to argv[2].
import { selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { openTabCreateMenu } from './tab-create-menu.mjs'

const repository = resolve(import.meta.dirname, '..')
const origin = process.env.CH_ORIGIN ?? 'http://127.0.0.1:4410'
const project = process.env.CH_PROJECT
const dataDir = process.env.CH_DATA
assert.ok(project && dataDir, 'set CH_PROJECT and CH_DATA')
const evidence = resolve(process.argv[2] ?? join(tmpdir(), 'codexhost-remote-workspace-evidence'))
await mkdir(evidence, { recursive: true })
const token = JSON.parse(await readFile(join(dataDir, 'web/auth.json'), 'utf8')).token

const machineId = randomUUID()
const temporary = await mkdtemp(join(tmpdir(), 'studio-codexhost-workspace-'))
const profile = join(temporary, 'profile')
await mkdir(join(profile, 'codexhost'), { recursive: true })
await mkdir(join(temporary, 'documents'))
await writeFile(
  join(profile, 'settings.json'),
  JSON.stringify({ componentSetupPageSeenVersion: 99, startupWorkspaceTarget: 'unfiled' }),
)
await writeFile(
  join(profile, 'codexhost', 'connections.json'),
  JSON.stringify({
    schemaVersion: 1,
    connections: [{ id: machineId, name: 'Acceptance Mac', origin, token, addedAt: Date.now() }],
  }),
  { mode: 0o600 },
)
await writeFile(
  join(temporary, 'launch.cjs'),
  `
const {app} = require('electron');
app.setPath('documents', ${JSON.stringify(join(temporary, 'documents'))});
app.setAppPath(${JSON.stringify(repository)});
require(${JSON.stringify(join(repository, 'out/main/index.js'))});
`,
)
const pass = (check) => console.log('PASS', check)
const guard = setTimeout(() => {
  console.log('TIMEOUT: acceptance exceeded 180s')
  process.exit(2)
}, 180_000)
guard.unref()

let app
try {
  app = await _electron.launch({
    executablePath: electronPath,
    args: [join(temporary, 'launch.cjs')],
    cwd: repository,
    env: Object.fromEntries(
      Object.entries({
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        ELECTRON_RENDERER_URL: '',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      }).filter(([, value]) => value !== ''),
    ),
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await page.locator('[data-status-item="runtime-quota"]').waitFor()
  const overlay = page.locator('.fixed-space-overlay')
  if (await overlay.isVisible()) {
    await overlay.getByRole('button', { name: '关闭首次使用' }).first().click()
    await overlay.waitFor({ state: 'hidden' })
  }
  const domHasToken = () =>
    page.evaluate((secret) => document.documentElement.outerHTML.includes(secret), token)

  await page.getByRole('button', { name: '新建或打开项目' }).click()
  await page.locator('.wo-panel').getByRole('button', { name: '远程项目', exact: true }).click()
  await page.getByRole('button', { name: /CodexHost 远程/ }).click()
  await page.locator('.chs-picker-title', { hasText: 'Acceptance Mac' }).waitFor()
  await page.getByRole('button', { name: '连接详情 ▸' }).click()
  await page
    .getByText(/CodexHost \d/)
    .first()
    .waitFor()
  assert.equal(await page.getByText('符号链接').count(), 0, 'no implementation jargon')
  await page.screenshot({ path: join(evidence, '1-picker.png') })
  pass('打开工作空间 → CodexHost 远程 goes straight to the only machine, details folded')

  const search = page.getByLabel('搜索项目名或粘贴路径')
  await search.fill(join(project, 'no-such-folder'))
  await page.getByRole('button', { name: '检查并打开' }).click()
  await page.getByText('找不到这个文件夹').waitFor()
  assert.equal(await page.getByText('CodexHost · Acceptance Mac').count(), 0, 'nothing opened')
  await page.screenshot({ path: join(evidence, '1b-missing-path.png') })
  pass('a missing path is refused in place and opens nothing')

  await search.fill(project)
  await page.getByRole('button', { name: '检查并打开' }).click()
  await page.getByText('CodexHost · Acceptance Mac · proj').first().waitFor()
  await selectCapability(page, '文件')
  const tree = page.locator('.remote-file-tree')
  await tree.locator('.remote-tree-row', { hasText: 'README.md' }).waitFor()
  assert.equal(await page.locator('.activity-bar .activity-all').count(), 1)
  assert.equal(await tree.locator('.remote-tree-actions').count(), 0)
  assert.equal(
    await tree
      .locator('.remote-tree-row')
      .first()
      .evaluate((el) => el.offsetHeight),
    24,
  )
  const rail = page.locator('#workspace-sidebar')
  const initialWidth = (await rail.boundingBox()).width
  async function resizeSidebar(width) {
    const handle = await page
      .getByRole('separator', { name: '侧栏宽度', exact: true })
      .boundingBox()
    const x = handle.x + handle.width / 2
    const y = handle.y + handle.height / 2
    const delta = width - (await rail.boundingBox()).width
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + delta, y, { steps: 6 })
    await page.mouse.up()
    await page.waitForFunction(
      (target) =>
        Math.abs(
          document.querySelector('#workspace-sidebar').getBoundingClientRect().width - target,
        ) < 1,
      width,
    )
  }
  for (const width of [160, initialWidth]) {
    await resizeSidebar(width)
    const issues = await rail.evaluate((el) => {
      const errors = []
      const title = el.querySelector('.file-tree-title')
      const range = document.createRange()
      range.selectNodeContents(title)
      if (range.getClientRects().length !== 1) errors.push('文件标题换行')
      for (const item of el.querySelectorAll(
        '.file-tree-toolbar, .remote-tree-search, .activity-bar',
      )) {
        if (item.scrollWidth > item.clientWidth) errors.push(item.className + ' 横向溢出')
      }
      const close = el.querySelector('.activity-panel-close').getBoundingClientRect()
      for (const item of el.querySelectorAll('.file-tree-toolbar button')) {
        const box = item.getBoundingClientRect()
        if (box.right > close.left || Math.abs(box.top - close.top) > 1)
          errors.push(item.title + ' 与关闭按钮错位')
      }
      return errors
    })
    assert.deepEqual(issues, [], width + 'px 远程文件区')
  }
  const rows = await tree.locator('.remote-tree-row').allInnerTexts()
  for (const name of ['in.txt', 'README.md', 'src']) {
    assert.ok(
      rows.some((row) => row.includes(name)),
      `${name} listed`,
    )
  }
  assert.ok(!rows.some((row) => /dirlink|filelink/.test(row)), 'symlinks hidden')
  assert.match(await tree.innerText(), /只读/)
  await page.screenshot({ path: join(evidence, '2-tree.png') })
  pass('the workspace opens with its read-only file tree; symlinks are not listed')

  await tree.locator('.remote-tree-row', { hasText: 'README.md' }).click()
  const viewer = page.locator('.remote-file-viewer')
  await viewer.getByText('只读验收').first().waitFor()
  assert.equal(await viewer.getByRole('button', { name: '保存' }).count(), 0)
  await page.screenshot({ path: join(evidence, '3-file.png') })
  pass('a file opens in the viewer, with no save button')

  await tree.locator('.remote-tree-row', { hasText: 'src' }).click()
  await tree.locator('.remote-tree-row', { hasText: 'app.ts' }).click()
  await viewer.getByText('export const a = 1').first().waitFor()
  pass('a nested folder expands and its file opens')

  const menu = await openTabCreateMenu(page)
  await menu.getByRole('menuitem', { name: '终端', exact: true }).waitFor()
  assert.equal(await page.locator('.terminal-view, .xterm').count(), 0)
  await page.screenshot({ path: join(evidence, '4-terminal.png') })
  await page.keyboard.press('Escape')
  pass('Terminal entry is present without starting a shell during file browsing')

  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: machineId,
    workspaceId: project,
    path: project,
    label: 'proj',
  }
  const outside = await page.evaluate(
    ({ ref, root }) =>
      window.cclinkStudio.remote.readFile({ ref, path: `${root}/dirlink/secret.txt` }),
    { ref, root: project },
  )
  assert.equal(outside.success, false)
  assert.ok(!JSON.stringify(outside).includes('SECRET'))
  const fileLink = await page.evaluate(
    ({ ref, root }) => window.cclinkStudio.remote.readFile({ ref, path: `${root}/filelink` }),
    { ref, root: project },
  )
  assert.equal(fileLink.success, false)
  pass(`reads through symlinks are refused: “${outside.error}” / “${fileLink.error}”`)

  assert.equal(await domHasToken(), false, 'the token must not reach the renderer')
  pass('the CodexHost token is not in the renderer')
} catch (error) {
  const page = await app?.firstWindow().catch(() => null)
  if (page) await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await app?.close().catch(() => {})
  await rm(temporary, { recursive: true, force: true })
  console.log('cleaned', temporary)
}
