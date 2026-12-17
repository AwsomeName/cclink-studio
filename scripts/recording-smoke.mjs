// Build Studio first. DIARY_BUILD can point to a separate electron-vite output directory.
// Uses only local fixtures, an isolated home and real, silent H.264 recordings.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, realpath, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
import { closeFirstUseDialog } from './first-use-dialog.mjs'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-recording-smoke-')))
const output = process.env.RECORDING_TEST_OUTPUT
const extended = process.env.RECORDING_EXTENDED === '1'
let s
try {
  s = await makeHome(root, 'test')
  const pcb = join(s.home, 'PCB 调试'),
    cad = join(s.home, '眼镜结构')
  for (const path of [pcb, cad]) {
    await mkdir(path)
    execFileSync('git', ['init', '-q', path])
  }
  await copyFile('scripts/fixtures/kicad-demos/video/video.kicad_pcb', join(pcb, 'video.kicad_pcb'))
  await copyFile('scripts/fixtures/part-edit/底座/model.stl', join(cad, 'model.stl'))
  const page = await s.launch({ HOME: s.home })
  page.setDefaultTimeout(10000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const strip = (path) =>
    page.locator('.project-strip-item[data-project-path="' + path + '"]').first()
  const status = () =>
    page.evaluate(() => window.cclinkStudio.window.recording({ action: 'status' }))
  await closeFirstUseDialog(page)
  async function open(path, file) {
    await s.pickDirectory(path)
    await button('新建或打开项目').first().click()
    await page
      .getByRole('button', { name: /打开已有项目/ })
      .first()
      .click()
    await strip(path).waitFor()
    await button('文件').first().click()
    await page.locator('.file-tree-item').filter({ hasText: file }).first().click()
  }
  const model = page.locator('.model-viewer-canvas canvas').first()
  const board = page.getByTestId('board-canvas').first()
  await open(cad, 'model.stl')
  await model.waitFor()
  await open(pcb, 'video.kicad_pcb')
  await board.waitFor()
  async function start(n) {
    await button('录屏').click()
    await button(n + '×').click()
    if (output && n === 30) await page.screenshot({ path: join(output, 'setup.png'), scale: 'css' })
    await button('开始录制').click()
    await button('停止录制').waitFor()
    assert.equal((await status()).speed, n)
  }
  async function stop(path, n) {
    await button('停止录制').click()
    await page.getByText('录屏已保存', { exact: true }).waitFor()
    const info = await status()
    console.log(info)
    assert.equal(info.workspacePath, path)
    assert.equal(info.message, undefined)
    const file = join(path, '录屏', info.fileName)
    const probe = JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-count_frames',
        '-show_streams',
        '-of',
        'json',
        file,
      ]),
    )
    assert.equal(probe.streams.length, 1)
    const stream = probe.streams[0]
    assert.equal(stream.codec_name, 'h264')
    assert.equal(stream.r_frame_rate, '30/1')
    assert.equal(Number(stream.nb_read_frames), info.frames)
    assert.ok(Math.abs(Number(stream.duration) - info.elapsedMs / 1000 / n) < 0.08)
    assert.equal(
      execFileSync('git', ['status', '--porcelain', '--', '录屏'], { cwd: path, encoding: 'utf8' }),
      '',
    )
    if (output) await copyFile(file, join(output, 'clip-' + n + '.mp4'))
    await button('关闭录屏面板').click()
    return file
  }
  await start(1)
  await board.hover({ force: true })
  await page.mouse.wheel(0, -120)
  await page.waitForTimeout(900)
  await strip(cad).click()
  await model.waitFor()
  await model.hover()
  await page.mouse.down()
  await page.mouse.move(600, 360, { steps: 25 })
  await page.mouse.up()
  await page.waitForTimeout(900)
  await stop(pcb, 1)
  assert.deepEqual(await readdir(join(cad, '录屏')).catch(() => []), [])
  await strip(pcb).click()
  await board.waitFor()
  await start(30)
  await page.waitForTimeout(extended ? 29500 : 3500)
  await stop(pcb, 30)
  await strip(cad).click()
  await model.waitFor()
  await start(60)
  await page.waitForTimeout(extended ? 59500 : 4500)
  await stop(cad, 60)
  assert.equal((await readdir(join(pcb, '录屏'))).length, 2)
  assert.equal((await readdir(join(cad, '录屏'))).length, 1)
  await start(2)
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1000, 670),
  )
  await page.waitForTimeout(1300)
  await stop(cad, 2)
  await s.app.evaluate(async ({ BrowserWindow, WebContentsView }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const child = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    child.setBounds({ x: 160, y: 150, width: 150, height: 100 })
    win.contentView.addChildView(child)
    await child.webContents.loadURL('data:text/html,<body style="background:lime">')
  })
  await start(10)
  await page.waitForTimeout(1500)
  const embedded = await stop(cad, 10)
  const rgb = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    embedded,
    '-vf',
    'crop=8:8:208:190',
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ])
  assert.ok(rgb[0] < 30 && rgb[1] > 220 && rgb[2] < 30, 'Missing native WebContentsView')
  await s.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const child = win.contentView.children.at(-1)
    win.contentView.removeChildView(child)
    child.webContents.close()
  })
  const before = await readdir(join(cad, '录屏'))
  await start(5)
  await page.waitForTimeout(1000)
  await s.close()
  const files = await readdir(join(cad, '录屏'))
  assert.equal(files.length, before.length + 1)
  const finalFile = files.find((file) => !before.includes(file))
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-xerror',
    '-i',
    join(cad, '录屏', finalFile),
    '-f',
    'null',
    '-',
  ])
  assert.ok(files.every((file) => file.endsWith('.mp4')))
  console.log('PASS recording, time lapse, workspace switch, Git excludes and MP4 decode')
} catch (error) {
  if (s?.page && !s.page.isClosed()) {
    console.error((await s.page.locator('body').innerText()).slice(-950))
    if (output) await s.page.screenshot({ path: join(output, 'failure.png') })
  }
  throw error
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true })
}
