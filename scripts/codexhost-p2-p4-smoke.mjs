// Real Electron acceptance for CodexHost remote workspace P2-P4 on one computer (ADR 0045).
// Same environment as codexhost-remote-workspace-smoke.mjs, plus CH_HOME_PROJECT: a folder in $HOME
// holding inner/ and top.txt. CH_PROJECT also holds needle-beta-name.txt, long.txt (needle-gamma on
// line 300), red.png (64x48), blob.bin, big.txt (3 MiB) and sample.docx.
// Run `npx electron-vite build` first, and start a disposable CodexHost Web on CH_ORIGIN whose
// data dir is CH_DATA. CH_PROJECT is a directory on that Host holding in.txt, README.md, src/app.ts,
// a folder symlink `dirlink` and a file symlink `filelink` that both point outside of it.
// The token is read from CH_DATA/web/auth.json into the disposable profile and never printed.
// Screenshots go to argv[2].
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const repository = resolve(import.meta.dirname, '..')
const origin = process.env.CH_ORIGIN ?? 'http://127.0.0.1:4410'
const project = process.env.CH_PROJECT
const dataDir = process.env.CH_DATA
const homeProject = process.env.CH_HOME_PROJECT
assert.ok(project && dataDir && homeProject, 'set CH_PROJECT, CH_DATA and CH_HOME_PROJECT')
const evidence = resolve(process.argv[2] ?? join(tmpdir(), 'codexhost-p2-p4-evidence'))
await mkdir(evidence, { recursive: true })
const token = JSON.parse(await readFile(join(dataDir, 'web/auth.json'), 'utf8')).token

const machineId = randomUUID()
const temporary = await mkdtemp(join(tmpdir(), 'studio-codexhost-p2p4-'))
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
  console.log('TIMEOUT: acceptance exceeded 300s')
  process.exit(2)
}, 300_000)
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

  const shot = (name) => page.screenshot({ path: join(evidence, name) })
  const openPicker = async () => {
    await page.getByRole('button', { name: '新建或打开项目' }).click()
    await page.getByRole('button', { name: /CodexHost 远程/ }).click()
    await page.getByText(/Acceptance Mac · CodexHost \d/).waitFor()
  }

  // P2-1 folder browser: only folders, step into a folder under $HOME and open it.
  await openPicker()
  await page.getByLabel('远端目录路径').fill(join(homeProject, 'missing-folder'))
  await page.getByRole('button', { name: '打开', exact: true }).click()
  await page
    .getByText(/不存在|无法访问|不可访问/)
    .first()
    .waitFor()
  pass('a typed folder that does not exist is refused before opening')
  await page.getByRole('button', { name: '浏览目录…' }).click()
  const browser = page.getByRole('dialog', { name: '浏览远端目录' })
  await browser.getByRole('button', { name: basename(homeProject), exact: true }).click()
  await browser.getByRole('button', { name: 'inner', exact: true }).waitFor()
  const names = await browser.locator('.workspace-open-recent button').allInnerTexts()
  assert.deepEqual(names, ['inner'], 'only folders are listed')
  await shot('p2-1-browse.png')
  await browser.getByRole('button', { name: '打开此目录' }).click()
  await page
    .getByText(`CodexHost · Acceptance Mac · ${basename(homeProject)}`)
    .first()
    .waitFor()
  await page.getByRole('button', { name: /^文件/ }).first().click()
  await page.locator('.remote-file-tree .remote-tree-row', { hasText: 'inner' }).first().waitFor()
  await shot('p2-1-opened.png')
  pass('浏览目录… lists only folders, steps into a $HOME folder and opens it with its file tree')

  // Open the main fixture project.
  await openPicker()
  await page.getByLabel('远端目录路径').fill(project)
  await page.getByRole('button', { name: '打开', exact: true }).click()
  await page.getByText('CodexHost · Acceptance Mac · project').first().waitFor()
  await page.getByRole('button', { name: /^文件/ }).first().click()
  const tree = page.locator('.remote-file-tree')
  await tree.locator('.remote-tree-row', { hasText: 'README.md' }).waitFor()
  const viewer = page.locator('.remote-file-viewer')

  // P2-2 search by name and by content, jump to the line.
  const search = page.getByLabel('搜索文件名或内容')
  await search.fill('needle-beta')
  await search.press('Enter')
  await page.getByRole('button', { name: /^needle-beta-name\.txt$/ }).click()
  await viewer.getByText('keyword file').first().waitFor()
  pass('a file-name hit opens that file read-only')
  await search.fill('needle-gamma')
  await search.press('Enter')
  await page.getByRole('button', { name: /long\.txt · 第 300 行/ }).click()
  const mark = viewer.locator('mark', { hasText: 'needle-gamma' })
  await mark.waitFor()
  await page.waitForTimeout(400)
  assert.ok(
    await mark.evaluate((node) => {
      const box = node.getBoundingClientRect()
      return box.top >= 0 && box.bottom <= window.innerHeight
    }),
    'the hit line is scrolled into view',
  )
  await shot('p2-2-search-line.png')
  pass('a content hit opens long.txt scrolled to line 300 with the line highlighted')

  // P2-3 image, binary, large file.
  await tree.locator('.remote-tree-row', { hasText: 'red.png' }).click()
  const image = viewer.locator('img')
  await image.waitFor()
  await page.waitForFunction(
    () => document.querySelector('.remote-file-viewer img')?.naturalWidth === 64,
  )
  await shot('p2-3-image.png')
  pass('red.png renders as an image (64 px wide)')
  await tree.locator('.remote-tree-row', { hasText: 'blob.bin' }).click()
  await viewer
    .getByText(/二进制/)
    .first()
    .waitFor()
  await tree.locator('.remote-tree-row', { hasText: 'big.txt' }).click()
  await viewer
    .getByText(/超过 2 MiB/)
    .first()
    .waitFor()
  await shot('p2-3-large.png')
  pass('blob.bin and the 3 MiB big.txt show placeholders instead of content')

  // P2-3 download: cancel saves nothing, a chosen path gets identical bytes.
  const target = join(temporary, 'downloaded-red.png')
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' })
  })
  await tree.locator('.remote-tree-row', { hasText: 'red.png' }).click()
  await viewer.locator('img').waitFor()
  await viewer.getByRole('button', { name: '下载到本机' }).click()
  await viewer.getByRole('button', { name: '下载到本机' }).waitFor()
  await page.waitForTimeout(500)
  assert.equal(existsSync(target), false)
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
  }, target)
  await viewer.getByRole('button', { name: '下载到本机' }).click()
  for (let i = 0; i < 50 && !existsSync(target); i++) await page.waitForTimeout(200)
  assert.ok(
    (await readFile(target)).equals(await readFile(join(project, 'red.png'))),
    'bytes match',
  )
  pass('下载到本机: cancel writes nothing; a chosen path gets byte-identical red.png')

  // P2 refresh: a file added on the Host appears after 刷新文件树.
  await writeFile(join(project, 'added-later.txt'), 'later\n')
  await viewer.getByRole('button', { name: '刷新文件树' }).click()
  await tree.locator('.remote-tree-row', { hasText: 'added-later.txt' }).waitFor()
  pass('刷新文件树 shows a file added on the Host')

  // P4-1 Office: this Host has no office engine, so it degrades with a reason and download.
  await tree.locator('.remote-tree-row', { hasText: 'sample.docx' }).click()
  await page.waitForFunction(() => {
    const viewer = document.querySelector('.remote-file-viewer')
    return viewer && !viewer.textContent.includes('正在读取远程文件')
  })
  await page.waitForTimeout(1000)
  const officeText = await viewer.innerText()
  await shot('p4-1-office.png')
  assert.ok(
    (await viewer.locator('canvas').count()) || /Office|转换|引擎|预览/.test(officeText),
    officeText,
  )
  assert.ok(await viewer.getByRole('button', { name: '下载到本机' }).count())
  pass(
    'sample.docx: ' +
      ((await viewer.locator('canvas').count())
        ? 'PDF preview rendered'
        : 'degrades to “' +
          officeText.split('\n').filter(Boolean).slice(-2).join(' / ') +
          '” with 下载到本机'),
  )

  // P3: Claude Code is offered only when ready; this Host has no claude CLI.
  const runtime = page.getByLabel('选择 AI')
  if (await runtime.count()) {
    const option = runtime.locator('option[value="claude-code"]')
    assert.equal(await option.isDisabled(), true)
    pass('Claude Code is greyed out: “' + (await option.innerText()) + '”')
  } else {
    console.log('SKIP no runtime select visible before a session starts')
  }

  // P4-3 diagnostics carry CodexHost state but no token or contents.
  const snapshot = await page.evaluate(() => window.cclinkStudio.diagnostics.getMainLogSnapshot())
  const text = JSON.stringify(snapshot)
  assert.ok(snapshot.codexHost?.length, 'CodexHost lines present')
  for (const secret of [token, 'needle-gamma', 'keyword file', 'hello input', '只读验收']) {
    assert.equal(text.includes(secret), false, 'diagnostics leak')
  }
  pass(
    'diagnostics include ' +
      snapshot.codexHost.length +
      ' CodexHost lines and no token or file text',
  )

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
