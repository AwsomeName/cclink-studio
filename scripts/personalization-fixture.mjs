// Fixed checks embedded only into a temporary copy. Advance once per real launch.
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { basename, dirname, join, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { execFileSync as fixtureCommand } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { PlaywrightViewConnection } from '../src/main/playwright/playwright-view-connection'
import { closeFirstUseDialog } from './first-use-dialog.mjs'

const root = dirname(dirname(dirname(process.resourcesPath)))
assert.match(basename(root), /^studio-personalization-[a-zA-Z0-9]{6}$/)
assert(app.isPackaged && !process.send)
const home = join(root, 'home')
const desktop = join(home, 'Desktop')
const userData = join(home, 'Library/Application Support/CCLink Studio')
const dockImage = join(userData, 'personalization/dock.png')
const shotDirectory = join(root, 'shots')
const names = { first: '临时工作台甲', second: '临时工作台乙', taken: '临时工作台丙' }
const defaultName = 'CCLink Studio 开源版'
const file = (prefix) =>
  join(
    root,
    readdirSync(root).find((s) => s.startsWith(prefix + '.') && extname(s)),
  )
const photo = file('photo'),
  artwork = file('artwork')
Object.assign(process.env, {
  HOME: home,
  CFFIXED_USER_HOME: home,
  USERPROFILE: home,
  CODEX_HOME: join(home, 'codex'),
  CLAUDE_CONFIG_DIR: join(home, 'claude'),
  TMPDIR: root,
  CCLINK_STUDIO_PACKAGED_SMOKE: '1',
  CCLINK_STUDIO_TEST_USER_DATA_PATH: userData,
  CCLINK_SMOKE_ALIAS: '1',
})
for (const key of ['home', 'appData', 'downloads', 'documents', 'crashDumps'])
  app.setPath(key, home)
app.setPath('desktop', desktop)
app.setAppLogsPath(home)
const load = createRequire(__filename)
const execFileSync = fixtureCommand
load('./offline.cjs')
const subject = join(process.resourcesPath, 'subject.asar')
load(join(subject, load(join(subject, 'package.json')).main))
const ok = console.log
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
  try {
    await section.locator(`[data-alias-status="${status}"]`).waitFor({ timeout: 30_000 })
  } catch (error) {
    throw Error('Expected ' + status + ' in ' + (await section.innerText()) + ' ' + error.message)
  }
}
const brand = (page) => page.locator('.workbench-brand')

const completed = (n) => join(root, 'passed-' + n)
const stage = [1, 2, 3, 4, 5, 6].find((n) => !existsSync(completed(n)))
async function check(page, win) {
  const title = () => win.getTitle()
  const pick = (path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }
  const second = join(desktop, names.second)
  if (stage === 1) {
    assert.equal(await title(), defaultName)
    assert.equal(await brand(page).count(), 0)
    let section = await openAppearance(page)
    await waitStatus(section, 'none')
    const preview = section.locator('[aria-label="预览"]')
    await preview.getByText(defaultName, { exact: true }).waitFor()
    const defaultSrc = await preview.locator('img').getAttribute('src')
    assert(defaultSrc && !defaultSrc.startsWith('data:'))
    await section.getByRole('button', { name: '创建桌面替身', exact: true }).waitFor()
    await page.screenshot({ path: join(shotDirectory, '1-default.png') })
    ok('未配置：标题和顶栏与原来一致，桌面没有新增文件')

    await pick(photo)
    await section.getByRole('button', { name: '选择图片…' }).click()
    await section.getByText('未保存', { exact: true }).waitFor()
    await section.getByLabel('名称').fill(names.first)
    assert.equal(await brand(page).count(), 0)
    assert(!existsSync(dockImage))
    await page.screenshot({ path: join(shotDirectory, '2-preview.png') })
    await section.getByRole('button', { name: '保存并创建桌面替身', exact: true }).click()
    await brand(page).getByText(names.first).waitFor()
    assert.equal(await title(), names.first)
    ok('选择图片只预览；保存后顶栏和窗口标题改变')

    await preview.getByText('未保存', { exact: true }).waitFor({ state: 'detached' })
    await waitStatus(section, 'synced')
    const first = join(desktop, names.first)
    assert(isAlias(first))
    assert(!onDesktop(defaultName))
    assert.equal(await section.getByRole('button', { name: '创建桌面替身' }).count(), 0)
    const firstIcon = storedIcon(first)
    const firstDock = readFileSync(dockImage)
    assert.equal(firstDock.readUInt32BE(16), 512)
    assert(firstIcon?.length > 1_000)
    await page.screenshot({ path: join(shotDirectory, '3-created.png') })
    ok('桌面出现真正的 Finder 替身，名称正确')

    await pick(artwork)
    await section.getByRole('button', { name: '选择图片…' }).click()
    await section.getByText('未保存', { exact: true }).waitFor()
    await section.getByLabel('名称').fill(names.second)
    await section.getByText('将原替身改名为「' + names.second + '」').waitFor()
    await section.getByRole('button', { name: '保存并更新替身', exact: true }).click()
    await brand(page).getByText(names.second).waitFor()
    await waitStatus(section, 'synced')
    assert(!onDesktop(names.first) && onDesktop(names.second))
    const secondIcon = storedIcon(second)
    assert(!readFileSync(dockImage).equals(firstDock))
    assert(secondIcon && !secondIcon.equals(firstIcon))
    ok('修改名称和图标后，原替身被同步，没有多出第二个')

    await section.getByLabel('名称').fill(names.taken)
    await section.getByRole('button', { name: '保存并更新替身', exact: true }).click()
    await brand(page).getByText(names.taken).waitFor()
    assert(onDesktop(names.taken + ' 2'))
    await section.getByText(`${names.taken} 2`).waitFor()
    assert.equal(readFileSync(join(desktop, names.taken), 'utf8'), '用户自己的文件')
    await section.getByLabel('名称').fill(names.second)
    await section.getByRole('button', { name: '保存并更新替身', exact: true }).click()
    await brand(page).getByText(names.second).waitFor()
    ok('与用户文件重名时自动编号，用户文件内容不变')

    writeFileSync(join(root, 'icon'), secondIcon, { flag: 'wx' })
  } else if (stage === 2) {
    assert(storedIcon(second).equals(readFileSync(join(root, 'icon'))))
    await brand(page).getByText(names.second).waitFor()
    assert((await brand(page).locator('img').getAttribute('src')).startsWith('data:image/png'))
    await page.screenshot({ path: join(shotDirectory, '4-from-alias.png') })

    // Re-open through LaunchServices. The original instance must keep running.
    execFileSync('/usr/bin/open', [second])
    await sleep(3000)
    const processes = execFileSync('/bin/ps', ['-axo', 'pid=,command='], {
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    })
    const pids = processes
      .split('\n')
      .map((line) => line.trim().match(/^(\d+) (.*)$/))
      .filter(
        (m) =>
          m?.[2].startsWith(root + '/Studio.app/Contents/MacOS/') && !m[2].includes(' --type='),
      )
      .map((m) => Number(m[1]))
    assert.deepEqual(pids, [process.pid])
  } else if (stage === 3) {
    assert.equal(await title(), names.second)
    ipcMain.removeHandler('identity:getLocalIdentity')
    ipcMain.handle('identity:getLocalIdentity', () => new Promise(() => undefined))
    // Studio owns native navigation. Exercise the actual renderer reload.
    const loaded = once(win.webContents, 'did-finish-load')
    win.webContents.reload()
    await loaded
    await page.locator('.loading-title').getByText(names.second).waitFor()
    assert((await page.locator('.loading-logo img').getAttribute('src')).startsWith('data:image'))
    await sleep(1_000)
    await page.screenshot({ path: join(shotDirectory, '5-startup.png') })
    ok('启动页显示自定义名称和图标')
  } else if (stage === 4) {
    let section = await openAppearance(page)
    await waitStatus(section, 'synced')
    await section.getByRole('button', { name: '恢复默认名称与图标' }).click()
    await section.getByText('未保存', { exact: true }).waitFor()
    assert.equal(await title(), names.second)
    assert(onDesktop(names.second))
    await section.getByRole('button', { name: '保存并更新替身', exact: true }).click()
    await brand(page).waitFor({ state: 'detached' })
    await section.getByText(`已创建「${defaultName}`).waitFor()
    const restored = defaultAlias()
    assert(!onDesktop(names.second))
    assert(restored.startsWith(join(desktop, defaultName)))
    assert.equal(storedIcon(restored), null)
    assert(!existsSync(dockImage))
    assert.equal(await title(), defaultName)
    await page.screenshot({ path: join(shotDirectory, '6-restored.png') })
  } else if (stage === 5) {
    assert(existsSync(defaultAlias()))
    assert.equal(await brand(page).count(), 0)
  } else if (stage === 6) {
    let section = await openAppearance(page)
    await waitStatus(section, 'missing')
    await section.getByLabel('名称').fill(names.first)
    await section.getByRole('button', { name: '保存', exact: true }).click()
    await brand(page).getByText(names.first).waitFor()
    await sleep(1_000)
    assert(!onDesktop(names.first))
    ok('用户删掉替身后，修改设置不会擅自重建')

    await section.getByLabel('名称').fill(names.second)
    chmodSync(desktop, 0o555)
    try {
      await section.getByRole('button', { name: '保存并创建桌面替身' }).click()
      await brand(page).getByText(names.second).waitFor()
      await section.getByText('工作台设置已保存，但替身未创建').waitFor()
      assert(!onDesktop(names.second))
    } finally {
      chmodSync(desktop, 0o755)
    }
    await section.getByRole('button', { name: '重试创建' }).click()
    await waitStatus(section, 'synced')
    assert(isAlias(second))
    assert.equal(storedIcon(second), null)
    ok('临时桌面不可写时保留新设置，恢复权限后重试创建成功')

    // 仅在临时副本的独立资料中验证全局重置，不操作真实设置。
    assert.equal(app.getPath('userData'), userData)
    await pick(photo)
    await section.getByRole('button', { name: '选择图片…' }).click()
    await section.getByText('未保存', { exact: true }).waitFor()
    await section.getByLabel('名称').fill(names.first)
    const preview = section.locator('[aria-label="预览"]')
    const resetAll = async (confirm) => {
      const answer = page.waitForEvent('dialog', { timeout: 10000 }).then((prompt) => {
        assert.equal(prompt.type(), 'confirm')
        assert.match(prompt.message(), /^把所有设置恢复为默认值/)
        return confirm ? prompt.accept() : prompt.dismiss()
      })
      await Promise.all([
        answer,
        page.getByRole('button', { name: '恢复所有设置', exact: true }).click(),
      ])
    }
    const editor = page.locator('.settings-nav-item').getByText('编辑器', { exact: true })
    await editor.click()
    await page.getByRole('button', { name: '继续编辑', exact: true }).click()
    assert.equal(await section.getByLabel('名称').inputValue(), names.first)
    assert((await preview.locator('img').getAttribute('src')).startsWith('data:image'))
    await editor.click()
    await page.getByRole('alertdialog').getByRole('button', { name: '放弃更改' }).click()
    await resetAll(false)
    assert.equal(await title(), names.second)
    await resetAll(true)
    await openAppearance(page)
    await preview.getByText(defaultName, { exact: true }).waitFor({ timeout: 30000 })
    await section.getByText(`已创建「${defaultName}」`).waitFor()
    assert.equal(await section.getByLabel('名称').inputValue(), '')
    assert.equal(await section.getByText('未保存', { exact: true }).count(), 0)
    assert(await section.getByRole('button', { name: '用默认图标' }).isDisabled())
    assert(!onDesktop(names.first) && !onDesktop(names.second))
    assert(isAlias(join(desktop, defaultName)))
    ok('取消离开保留草稿，放弃后从编辑器页执行全局重置，预览和原替身都恢复默认')

    // 只限制临时副本的外观目录，settings.json 仍然可写。
    await pick(artwork)
    await section.getByRole('button', { name: '选择图片…' }).click()
    await section.getByText('未保存', { exact: true }).waitFor()
    await section.getByRole('button', { name: '保存并更新替身' }).click()
    await section.getByText('未保存', { exact: true }).waitFor({ state: 'detached' })
    await waitStatus(section, 'synced')
    assert(existsSync(dockImage))
    const warning = page.locator('.settings-error').filter({ hasText: '固定在 Dock' })
    await editor.click()
    chmodSync(dirname(dockImage), 0o555)
    try {
      await resetAll(true)
      await warning.waitFor()
      await openAppearance(page)
      assert(await section.getByRole('button', { name: '用默认图标' }).isDisabled())
      assert(existsSync(dockImage))
    } finally {
      chmodSync(dirname(dockImage), 0o700)
    }
    await editor.click()
    await resetAll(true)
    await warning.waitFor({ state: 'detached' })
    await openAppearance(page)
    assert(!existsSync(dockImage))
    await waitStatus(section, 'synced')
    ok('固定 Dock 图片无法删除时显示警告，恢复写权限后重置清除旧图和警告')
  } else throw Error('Unexpected personalization launch')
}

async function run() {
  await app.whenReady()
  assert.equal(app.getPath('userData'), userData)
  assert.equal(app.getPath('desktop'), desktop)
  const url = pathToFileURL(join(subject, 'out/renderer/index.html')).href
  const deadline = Date.now() + 60000
  let win
  while (Date.now() < deadline) {
    win = BrowserWindow.getAllWindows().find(
      (w) => w.webContents.getURL() === url && !w.webContents.isLoadingMainFrame(),
    )
    if (win) break
    await sleep(100)
  }
  assert(win)
  const wc = win.webContents
  const bridge = new PlaywrightViewConnection({
    contents: wc,
    signal: AbortSignal.timeout(180000),
    isCurrent: () => !wc.isDestroyed() && wc.getURL() === url,
    isBackgroundTask: () => true,
  })
  try {
    const page = await bridge.acquire()
    await page.locator('.app-topbar').waitFor()
    await check(page, win)
  } finally {
    await bridge.release()
  }
  writeFileSync(completed(stage), String(process.pid), { flag: 'wx' })
}
run().then(
  () => {
    if (stage === 3) app.exit(0)
    else app.quit()
  },
  (err) => {
    writeFileSync(join(root, 'failure'), String(err.stack || err))
    app.exit(1)
  },
)
