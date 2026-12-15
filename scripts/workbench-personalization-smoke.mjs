// Real packaged-app check on macOS: custom name and icon, and the Finder alias on the real Desktop.
// Only touches the alias it creates itself, and removes it at the end.
//   node scripts/workbench-personalization-smoke.mjs <Studio.app> <photo> <artwork> [screenshot-dir]
// The app must carry LSEnvironment with CCLINK_STUDIO_PACKAGED_SMOKE=1 and
// CCLINK_STUDIO_TEST_USER_DATA_PATH, so a launch from Finder also uses an isolated profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { _electron as electron, chromium } from 'playwright-core'
import { closeFirstUseDialog } from './first-use-dialog.mjs'

const [appPath, photo, artwork, shots = '.cache/personalization-smoke'] = process.argv
  .slice(2)
  .map((path) => resolve(path))
const shotDirectory = resolve(shots)
mkdirSync(shotDirectory, { recursive: true })
const plist = JSON.parse(
  execFileSync('/usr/bin/plutil', [
    '-convert',
    'json',
    '-o',
    '-',
    join(appPath, 'Contents/Info.plist'),
  ]),
)
const userData = plist.LSEnvironment?.CCLINK_STUDIO_TEST_USER_DATA_PATH
assert(userData && plist.LSEnvironment.CCLINK_STUDIO_PACKAGED_SMOKE === '1', 'need isolated app')
const executable = join(appPath, 'Contents/MacOS', plist.CFBundleExecutable)
const desktop = join(homedir(), 'Desktop')
const tag = `验收${Date.now().toString(36)}`
const names = { first: `${tag}甲`, second: `${tag}乙`, taken: `${tag}丙` }
const defaultName = 'CCLink Studio 开源版'
const created = new Set()
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const ok = (text) => console.log(`✓ ${text}`)

/** Main processes of this copy only. Matches its folder because ps escapes Chinese characters. */
const folder = `${dirname(appPath)}/`
const pids = () =>
  execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\n')
    .map((line) => line.trim().match(/^(\d+) (.*)$/))
    .filter((match) => match?.[2].startsWith(folder) && !match[2].includes(' --type='))
    .map((match) => Number(match[1]))
const jxa = (source, ...args) =>
  execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', source, ...args], {
    encoding: 'utf8',
  }).trim()
/**
 * Custom icon stored in the alias file itself. This proves the data, not the drawing:
 * NSWorkspace.iconForFile always returns the target's icon for an alias, so what Finder shows
 * on the Desktop has to be checked by eye.
 */
const storedIcon = (path) => {
  const info = execFileSync('/usr/bin/xattr', ['-px', 'com.apple.FinderInfo', path], {
    encoding: 'utf8',
  }).replace(/\s/g, '')
  if (!(parseInt(info.slice(16, 20), 16) & 0x0400)) return null
  const fork = readFileSync(`${path}/..namedfork/rsrc`)
  const start = fork.indexOf('icns')
  assert(start > 0, 'custom icon flag without icon data')
  return fork.subarray(start, start + fork.readUInt32BE(start + 4))
}
/** Asks the file system rather than Spotlight, which indexes new files late. */
const isAlias = (path) =>
  jxa(
    `ObjC.import('Foundation')
     function run([path]) {
       const keys = $(['NSURLIsAliasFileKey', 'NSURLIsSymbolicLinkKey'])
       const values = ObjC.deepUnwrap($.NSURL.fileURLWithPath(path).resourceValuesForKeysError(keys, $()))
       return String(values.NSURLIsAliasFileKey && !values.NSURLIsSymbolicLinkKey)
     }`,
    path,
  ) === 'true'
const onDesktop = (name) => existsSync(join(desktop, name))
const defaultAlias = () =>
  existsSync(join(userData, 'personalization/desktop-alias.json'))
    ? JSON.parse(readFileSync(join(userData, 'personalization/desktop-alias.json'), 'utf8')).path
    : null

async function openAppearance(page) {
  await closeFirstUseDialog(page)
  if (await page.locator('.app-topbar-settings[aria-expanded="false"]').count())
    await page.getByRole('button', { name: 'Studio 设置' }).click()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  const section = page.locator('.personalization-settings')
  await section.locator('[data-alias-status]').waitFor()
  return section
}
async function waitStatus(section, status) {
  await section.locator(`[data-alias-status="${status}"]`).waitFor({ timeout: 30_000 })
}
const brand = (page) => page.locator('.workbench-brand')

/** Started by macOS itself, exactly as a double click in Finder does. */
async function launchFrom(path) {
  rmSync(join(userData, 'DevToolsActivePort'), { force: true })
  execFileSync('/usr/bin/open', [path])
  const portFile = join(userData, 'DevToolsActivePort')
  for (let i = 0; i < 60 && !existsSync(portFile); i++) await sleep(500)
  const port = readFileSync(portFile, 'utf8').split('\n')[0]
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  let page
  for (let i = 0; i < 60 && !page; i++) {
    page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => candidate.url().includes('/renderer/index.html'))
    if (!page) await sleep(500)
  }
  await page.locator('.app-topbar').waitFor({ timeout: 60_000 })
  return { browser, page }
}
async function quit() {
  for (const pid of pids()) process.kill(pid, 'SIGTERM')
  for (let i = 0; i < 60 && pids().length; i++) await sleep(500)
  assert.deepEqual(pids(), [], 'app did not quit')
}

async function start() {
  const app = await electron.launch({
    executablePath: executable,
    env: { ...process.env, ...plist.LSEnvironment },
  })
  const page = await app.firstWindow()
  await page.locator('.app-topbar').waitFor({ timeout: 60_000 })
  return { app, page }
}

const appDigest = () =>
  execFileSync('/bin/sh', [
    '-c',
    'cd "$1" && find . -exec stat -f "%N %z %m" {} + | sort | shasum',
    'sh',
    appPath,
  ]).toString()
const digestBefore = appDigest()
assert.deepEqual(pids(), [], 'app already running')
writeFileSync(join(desktop, names.taken), '用户自己的文件', { flag: 'wx' })
created.add(join(desktop, names.taken))

try {
  let { app, page } = await start()
  assert.equal(pids().length, 1)
  const title = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())
  const pick = (path) =>
    app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, path)
  assert.equal(await title(), defaultName)
  assert.equal(await brand(page).count(), 0)
  let section = await openAppearance(page)
  await waitStatus(section, 'none')
  await page.screenshot({ path: join(shotDirectory, '1-default.png') })
  ok('未配置：标题和顶栏与原来一致，桌面没有新增文件')

  await pick(photo)
  await section.getByRole('button', { name: '选择图片…' }).click()
  await section.getByText('未保存').waitFor()
  await section.getByLabel('名称').fill(names.first)
  assert.equal(await brand(page).count(), 0)
  await page.screenshot({ path: join(shotDirectory, '2-preview.png') })
  await section.getByRole('button', { name: '保存', exact: true }).click()
  await brand(page).getByText(names.first).waitFor()
  assert.equal(await title(), names.first)
  ok('选择图片只预览；保存后顶栏和窗口标题改变')

  await section.getByRole('button', { name: '一键创建桌面替身' }).click()
  await waitStatus(section, 'synced')
  const first = join(desktop, names.first)
  created.add(first)
  assert(isAlias(first))
  const firstIcon = storedIcon(first)
  assert(firstIcon?.length > 1_000)
  await page.screenshot({ path: join(shotDirectory, '3-created.png') })
  ok('桌面出现真正的 Finder 替身，名称正确')

  await pick(artwork)
  await section.getByRole('button', { name: '选择图片…' }).click()
  await section.getByText('未保存').waitFor()
  await section.getByLabel('名称').fill(names.second)
  await section.getByRole('button', { name: '保存', exact: true }).click()
  await brand(page).getByText(names.second).waitFor()
  await waitStatus(section, 'synced')
  const second = join(desktop, names.second)
  created.add(second)
  assert(!onDesktop(names.first) && onDesktop(names.second))
  const secondIcon = storedIcon(second)
  assert(secondIcon && !secondIcon.equals(firstIcon))
  ok('修改名称和图标后，原替身被同步，没有多出第二个')

  await section.getByLabel('名称').fill(names.taken)
  await section.getByRole('button', { name: '保存', exact: true }).click()
  await brand(page).getByText(names.taken).waitFor()
  const numbered = join(desktop, `${names.taken} 2`)
  created.add(numbered)
  await section.getByText(`${names.taken} 2`).waitFor()
  assert.equal(readFileSync(join(desktop, names.taken), 'utf8'), '用户自己的文件')
  await section.getByLabel('名称').fill(names.second)
  await section.getByRole('button', { name: '保存', exact: true }).click()
  await brand(page).getByText(names.second).waitFor()
  ok('与用户文件重名时自动编号，用户文件内容不变')

  await app.close()
  assert.deepEqual(pids(), [])
  assert(onDesktop(names.second))
  assert(storedIcon(second).equals(secondIcon))
  ok('退出 Studio 后替身仍在')

  let running = await launchFrom(second)
  page = running.page
  await brand(page).getByText(names.second).waitFor()
  assert((await brand(page).locator('img').getAttribute('src')).startsWith('data:image/png'))
  assert.equal(pids().length, 1)
  const [pid] = pids()
  execFileSync('/usr/bin/open', [second])
  await sleep(3_000)
  assert.deepEqual(pids(), [pid])
  ok('从替身启动的就是这份 Studio，重启后名称图标仍在；再次打开不会多开')

  await page.screenshot({ path: join(shotDirectory, '4-from-alias.png') })
  await running.browser.close()
  await quit()

  // Started by macOS, the app asks for Desktop access under its own name and waits for a person to
  // answer. The remaining edits therefore run in a copy started here, which inherits this
  // terminal's access; editing after a Finder launch stays a manual check.
  ;({ app, page } = await start())
  assert.equal(await title(), names.second)

  // The startup screen is only up for a moment, so hold the call it waits for.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('identity:getLocalIdentity')
    ipcMain.handle('identity:getLocalIdentity', () => new Promise(() => undefined))
  })
  await page.reload()
  await page.locator('.loading-title').getByText(names.second).waitFor()
  assert((await page.locator('.loading-logo img').getAttribute('src')).startsWith('data:image'))
  await sleep(1_000)
  await page.screenshot({ path: join(shotDirectory, '5-startup.png') })
  ok('启动页显示自定义名称和图标')
  // The held startup cannot shut down normally.
  app.process().kill('SIGKILL')
  while (pids().length) await sleep(200)
  ;({ app, page } = await start())
  section = await openAppearance(page)
  await waitStatus(section, 'synced')
  await section.getByRole('button', { name: '恢复默认' }).click()
  await brand(page).waitFor({ state: 'detached' })
  await section.getByText(`已创建「${defaultName}`).waitFor()
  const restored = defaultAlias()
  created.add(restored)
  assert(!onDesktop(names.second))
  assert(restored.startsWith(join(desktop, defaultName)))
  assert.equal(storedIcon(restored), null)
  assert.equal(await title(), defaultName)
  await page.screenshot({ path: join(shotDirectory, '6-restored.png') })
  await app.close()
  assert(existsSync(restored))
  running = await launchFrom(restored)
  assert.equal(await brand(running.page).count(), 0)
  await running.browser.close()
  await quit()
  ok('一键恢复默认：界面和替身都回到默认，替身仍可启动')

  rmSync(restored)
  ;({ app, page } = await start())
  section = await openAppearance(page)
  await waitStatus(section, 'missing')
  await section.getByLabel('名称').fill(names.first)
  await section.getByRole('button', { name: '保存', exact: true }).click()
  await brand(page).getByText(names.first).waitFor()
  await sleep(1_000)
  assert(!onDesktop(names.first))
  ok('用户删掉替身后，修改设置不会擅自重建')
  await app.close()
  assert.equal(appDigest(), digestBefore)
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath])
  ok('.app 内容没有变化，签名仍有效')
} finally {
  for (const pid of pids()) process.kill(pid, 'SIGTERM')
  for (const path of created) if (path) rmSync(path, { force: true })
}
