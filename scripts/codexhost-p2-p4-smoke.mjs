// Real Electron acceptance for CodexHost remote workspace P2-P4 on one computer (ADR 0045).
// Same environment as codexhost-remote-workspace-smoke.mjs, plus CH_HOME_PROJECT: a folder in $HOME
// holding inner/ and top.txt. CH_PROJECT also holds needle-beta-name.txt, long.txt (needle-gamma on
// line 300), red.png (64x48), blob.bin, big.txt (3 MiB) and sample.docx.
// Run `npx electron-vite build` first, and start a disposable CodexHost Web on CH_ORIGIN whose
// data dir is CH_DATA. CH_PROJECT is a directory on that Host holding in.txt, README.md, src/app.ts,
// a folder symlink `dirlink` and a file symlink `filelink` that both point outside of it.
// The token is read from CH_DATA/web/auth.json into the disposable profile and never printed.
// Screenshots go to argv[2].
import { selectCapability } from './sidebar-entry-lib.mjs'
import { serializeAltiumSchDocToBinary } from 'altiumts'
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
  console.log('TIMEOUT: acceptance exceeded 600s')
  process.exitCode = 2
  void app?.close().catch(() => {})
}, 600_000)
guard.unref()

let app
const fixtures = await mkdtemp(join(project, 'studio-preview-'))
try {
  await writeFile(
    join(fixtures, 'drawing.SchDoc'),
    serializeAltiumSchDocToBinary(
      '|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5.0\n|RECORD=31|SHEETSTYLE=0\n|RECORD=27|LOCATIONCOUNT=2|X1=100|Y1=100|X2=200|Y2=100',
    ),
  )
  await writeFile(
    join(fixtures, 'direct.pdf'),
    Buffer.from(
      'JVBERi0xLjMKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSIC9GMiAzIDAgUgo+PgplbmRvYmoKMiAwIG9iago8PAovQmFzZUZvbnQgL0hlbHZldGljYSAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvTmFtZSAvRjEgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250Cj4+CmVuZG9iagozIDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhLUJvbGQgL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgL05hbWUgL0YyIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udAo+PgplbmRvYmoKNCAwIG9iago8PAovQ29udGVudHMgOCAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCA3IDAgUiAvUmVzb3VyY2VzIDw8Ci9Gb250IDEgMCBSIC9Qcm9jU2V0IFsgL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSSBdCj4+IC9Sb3RhdGUgMCAvVHJhbnMgPDwKCj4+IAogIC9UeXBlIC9QYWdlCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9QYWdlTW9kZSAvVXNlTm9uZSAvUGFnZXMgNyAwIFIgL1R5cGUgL0NhdGFsb2cKPj4KZW5kb2JqCjYgMCBvYmoKPDwKL0F1dGhvciAoYW5vbnltb3VzKSAvQ3JlYXRpb25EYXRlIChEOjIwMjYwODMwMjAyODE2KzA4JzAwJykgL0NyZWF0b3IgKGFub255bW91cykgL0tleXdvcmRzICgpIC9Nb2REYXRlIChEOjIwMjYwODMwMjAyODE2KzA4JzAwJykgL1Byb2R1Y2VyIChSZXBvcnRMYWIgUERGIExpYnJhcnkgLSBcKG9wZW5zb3VyY2VcKSkgCiAgL1N1YmplY3QgKHVuc3BlY2lmaWVkKSAvVGl0bGUgKHVudGl0bGVkKSAvVHJhcHBlZCAvRmFsc2UKPj4KZW5kb2JqCjcgMCBvYmoKPDwKL0NvdW50IDEgL0tpZHMgWyA0IDAgUiBdIC9UeXBlIC9QYWdlcwo+PgplbmRvYmoKOCAwIG9iago8PAovRmlsdGVyIFsgL0FTQ0lJODVEZWNvZGUgL0ZsYXRlRGVjb2RlIF0gL0xlbmd0aCAxNjcKPj4Kc3RyZWFtCkdhcnAkM3Q/aj0mNFlXTTxMY3I9T0xfbjZDL0hHZiZnbzpzXEwrKSdNPjVgO0xkbDcqLF8nZmtEaE9vTikwWGNNPmFaQFozLTlyTmZWOWBjTko/az9ybjFRbUJBWT1bLCdCXEY1b1c6PT88Vl1LPXFqcyFFM2pMKlVPLitSVSYjUS0tKnIpI250T15kZyNhLVVbXi8kIVxtMCM0ckZlUzBQRHEwc34+ZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgOQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwNjEgMDAwMDAgbiAKMDAwMDAwMDEwMiAwMDAwMCBuIAowMDAwMDAwMjA5IDAwMDAwIG4gCjAwMDAwMDAzMjEgMDAwMDAgbiAKMDAwMDAwMDUyNCAwMDAwMCBuIAowMDAwMDAwNTkyIDAwMDAwIG4gCjAwMDAwMDA4NTMgMDAwMDAgbiAKMDAwMDAwMDkxMiAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9JRCAKWzxkMmM1NzE2MDk2YWE5NDJiMDllNDI4YjQ3YTA2NWE2Nj48ZDJjNTcxNjA5NmFhOTQyYjA5ZTQyOGI0N2EwNjVhNjY+XQolIFJlcG9ydExhYiBnZW5lcmF0ZWQgUERGIGRvY3VtZW50IC0tIGRpZ2VzdCAob3BlbnNvdXJjZSkKCi9JbmZvIDYgMCBSCi9Sb290IDUgMCBSCi9TaXplIDkKPj4Kc3RhcnR4cmVmCjExNjkKJSVFT0YK',
      'base64',
    ),
  )
  await writeFile(
    join(fixtures, 'top.gtl'),
    '%FSLAX24Y24*%%MOMM*%X000000Y000000D02*X010000Y020000D01*M02*',
  )
  await writeFile(join(fixtures, 'prefix.txt'), 'a'.repeat(2097151) + '图' + 'b'.repeat(4096))
  // 16 seconds of stereo PCM. Seeking near the end crosses the 2 MiB read boundary.
  const pcm = Buffer.alloc(44 + 16 * 48000 * 4)
  pcm.write('RIFF')
  pcm.writeUInt32LE(pcm.length - 8, 4)
  pcm.write('WAVEfmt ', 8)
  pcm.writeUInt32LE(16, 16)
  pcm.writeUInt16LE(1, 20)
  pcm.writeUInt16LE(2, 22)
  pcm.writeUInt32LE(48000, 24)
  pcm.writeUInt32LE(192000, 28)
  pcm.writeUInt16LE(4, 32)
  pcm.writeUInt16LE(16, 34)
  pcm.write('data', 36)
  pcm.writeUInt32LE(pcm.length - 44, 40)
  await writeFile(join(fixtures, 'seek.wav'), pcm)
  await writeFile(
    join(fixtures, 'seek.mp4'),
    await readFile(
      join(
        repository,
        'docs/design/ai-glasses-suite-2026-11-26/02-video/camera-layout/c0/probe-16x9.mp4',
      ),
    ),
  )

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
  const domHasToken = async () => (await page.content()).includes(token)

  const shot = (name) => page.screenshot({ path: join(evidence, name) })
  const openPicker = async () => {
    await page.getByRole('button', { name: '新建或打开项目' }).click()
    await page.locator('.wo-panel').getByRole('button', { name: '远程项目', exact: true }).click()
    await page.getByRole('button', { name: /CodexHost 远程/ }).click()
    await page.locator('.chs-picker-title', { hasText: 'Acceptance Mac' }).waitFor()
  }

  // P2-1 folder browser: only folders, step into a folder under $HOME and open it.
  await openPicker()
  await page.getByLabel('搜索项目名或粘贴路径').fill(join(homeProject, 'missing-folder'))
  await page.getByRole('button', { name: '检查并打开', exact: true }).click()
  await page
    .getByText(/不存在|无法访问|不可访问/)
    .first()
    .waitFor()
  pass('a typed folder that does not exist is refused before opening')
  await page.getByRole('button', { name: '浏览目录' }).click()
  const browser = page.locator('.chf')
  await browser.getByRole('button', { name: '进入 ' + basename(homeProject), exact: true }).click()
  await browser.getByRole('button', { name: 'inner', exact: true }).waitFor()
  const names = await browser.locator('.chf-list .chs-picker-row').allInnerTexts()
  assert.deepEqual(names, ['inner'], 'only folders are listed')
  await shot('p2-1-browse.png')
  await browser.getByRole('button', { name: '打开“' + basename(homeProject) + '”' }).click()
  await page
    .getByText(`CodexHost · Acceptance Mac · ${basename(homeProject)}`)
    .first()
    .waitFor()
  await selectCapability(page, '文件')
  await page.locator('.remote-file-tree .remote-tree-row', { hasText: 'inner' }).first().waitFor()
  await shot('p2-1-opened.png')
  pass('浏览目录 lists only folders, steps into a $HOME folder and opens it with its file tree')

  // Open the main fixture project.
  await openPicker()
  await page.getByLabel('搜索项目名或粘贴路径').fill(project)
  await page.getByRole('button', { name: '检查并打开', exact: true }).click()
  await page
    .getByText(`CodexHost · Acceptance Mac · ${basename(project)}`)
    .first()
    .waitFor()
  await selectCapability(page, '文件')
  const tree = page.locator('.remote-file-tree')
  await tree.locator('.remote-tree-row', { hasText: 'README.md' }).waitFor()
  const viewer = page.locator('.remote-file-viewer')

  await tree.locator('.remote-tree-row', { hasText: basename(fixtures) }).click()
  const openFixture = async (name) => {
    await tree.locator('.remote-tree-row', { hasText: name }).click()
    await viewer.locator('.remote-file-heading strong', { hasText: name }).waitFor()
  }
  await openFixture('direct.pdf')
  await viewer.locator('[data-pdf-preview-status="ready"] canvas').waitFor()
  await openFixture('drawing.SchDoc')
  await viewer.locator('[data-testid="altium-drawing"] img').waitFor()
  await page.waitForFunction(
    () => document.querySelector('[data-testid="altium-drawing"] img')?.naturalWidth > 0,
  )
  // Optional real-world Altium files placed at the project root (e.g. a 4.4 MB PcbDoc).
  for (const name of ['LCD.PcbDoc', 'MCU.schdoc']) {
    if (!existsSync(join(project, name))) continue
    await tree.getByRole('button', { name, exact: true }).first().click()
    await viewer.locator('.remote-file-heading strong', { hasText: name }).waitFor()
    await page.waitForFunction(
      () => document.querySelector('[data-testid="altium-drawing"] img')?.naturalWidth > 0,
      null,
      { timeout: 90_000 },
    )
    await page.screenshot({ path: join(evidence, 'real-' + name + '.png') })
    pass(name + ' (real project file) renders read-only')
  }
  await openFixture('top.gtl')
  await viewer.locator('svg.gerber-render-svg path').first().waitFor()
  await openFixture('prefix.txt')
  await viewer.getByText(/只显示前 2,097,151 字节/).waitFor()
  assert.equal(await viewer.locator('pre').evaluate((el) => el.textContent.length), 2097151)
  for (const [name, tag] of [
    ['seek.wav', 'audio'],
    ['seek.mp4', 'video'],
  ]) {
    await openFixture(name)
    const media = viewer.locator(tag)
    await media.waitFor()
    await page.waitForFunction(
      (tag) => Number.isFinite(document.querySelector('.remote-file-viewer ' + tag)?.duration),
      tag,
    )
    await media.evaluate(async (el) => {
      el.muted = true
      await el.play()
      const seeked = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('media seek timed out')), 10000)
        el.addEventListener(
          'seeked',
          () => {
            clearTimeout(timeout)
            resolve()
          },
          { once: true },
        )
      })
      el.currentTime = el.duration * 0.8
      await seeked
      if (el.currentTime < el.duration * 0.79) throw new Error('media seek missed target')
    })
    await page.waitForFunction((tag) => {
      const el = document.querySelector('.remote-file-viewer ' + tag)
      return el && !el.seeking && el.currentTime > el.duration * 0.81
    }, tag)
  }
  pass('direct PDF, Altium, Gerber, UTF-8 prefix and seekable WAV/MP4 rendered')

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
    .getByText(/只显示前/)
    .first()
    .waitFor()
  await shot('p2-3-large.png')
  pass('blob.bin shows a placeholder and big.txt shows its prefix')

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
    'Office preview did not show a page or a fallback',
  )
  assert.ok(await viewer.getByRole('button', { name: '下载到本机' }).count())
  pass(
    'sample.docx: ' +
      ((await viewer.locator('canvas').count())
        ? 'PDF preview rendered'
        : 'shows a fallback with 下载到本机'),
  )

  // P3: Claude Code is offered only when ready; this Host has no claude CLI.
  const runtime = page.locator('.chs-panel button[data-agent-action="runtime"]')
  if (await runtime.count()) {
    await runtime.click()
    const option = page.locator('[data-runtime-option="claude-code"]')
    // The row is there, disabled, before the Host has answered; wait for the real verdict.
    await option.filter({ hasText: '未就绪' }).waitFor({ timeout: 30000 })
    assert.equal(await option.isDisabled(), true)
    pass('Claude Code is greyed out: “' + (await option.innerText()) + '”')
    await page.keyboard.press('Escape')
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
  clearTimeout(guard)
  await app?.close().catch(() => {})
  await rm(fixtures, { recursive: true, force: true })
  await rm(temporary, { recursive: true, force: true })
  console.log('cleaned', temporary)
}
