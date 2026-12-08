// Run with node scripts/download-location-real-smoke.mjs. Builds and launches only this profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  rmdir,
  symlink,
  unlink,
  realpath,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { _electron } from 'playwright-core'

// Pass --screenshots <directory> to export verification views from this run.
const screenshotArg = process.argv.indexOf('--screenshots')
const screenshotDir = screenshotArg < 0 ? undefined : process.argv[screenshotArg + 1]
if (screenshotArg >= 0 && !screenshotDir) throw new Error('--screenshots requires a directory')
const repo = fileURLToPath(new URL('..', import.meta.url))
const root = await realpath(await mkdtemp(join(homedir(), '.cclink-download-smoke-')))
const profile = join(root, 'profile'),
  custom = join(root, '素材'),
  system = join(root, 'Downloads'),
  ask = join(root, '已选')
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jqWQAAAAASUVORK5CYII=',
  'base64',
)
const server = createServer((req, res) => {
  if (req.url.endsWith('.txt')) {
    res.writeHead(200, {
      'content-disposition': 'attachment; filename="manual.txt"',
      'content-type': 'application/octet-stream',
    })
    res.end('Studio download smoke')
  } else {
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(png)
  }
})
let app
console.log('隔离运行目录', root)
try {
  for (const dir of [profile, custom, system, ask]) await mkdir(dir)
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({ componentSetupPageSeenVersion: 99, startupWorkspaceTarget: 'unfiled' }),
  )
  await symlink(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir')
  const out = join(root, 'build')
  execFileSync('pnpm', ['exec', 'electron-vite', 'build', '--outDir', out], {
    cwd: repo,
    stdio: 'pipe',
    maxBuffer: 32 * 1024 * 1024,
  })
  const launcher = join(root, 'launch.cjs')
  await writeFile(
    launcher,
    `const {app}=require('electron');app.setAppPath(${JSON.stringify(resolve(repo))});app.setPath('home',__dirname);app.setPath('documents',__dirname);app.setPath('downloads',${JSON.stringify(system)});require('./build/main/index.js');`,
  )
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  app = await _electron.launch({
    executablePath: electron,
    args: [launcher],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
    },
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  await page.setViewportSize({ width: 1440, height: 900 })
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true })
  const screenshot = async (filename) => {
    if (screenshotDir)
      await page.screenshot({ path: join(screenshotDir, filename), animations: 'disabled' })
  }
  await page.locator('.main-window').waitFor()
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
  await page.getByRole('button', { name: '关闭首次使用' }).click()
  await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
  await page
    .locator('#studio-settings-page')
    .getByRole('button', { name: '浏览器', exact: true })
    .click()
  const radio = (name) => page.getByRole('radio', { name: new RegExp(name) })
  assert(await radio('系统下载文件夹').isChecked())
  const section = page.locator('.download-location')
  await section.getByText('已就绪', { exact: true }).waitFor()
  const widths = await section.evaluate((el) => {
    const referenceRow = el.nextElementSibling.querySelector('.settings-row')
    const bounds = referenceRow.getBoundingClientRect()
    const style = getComputedStyle(referenceRow)
    const left = bounds.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth)
    const right = bounds.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth)
    const cards = el.querySelector('.download-location-modes').getBoundingClientRect()
    const detail = el.querySelector('.download-location-detail').getBoundingClientRect()
    return { left, right, cards: [cards.left, cards.right], detail: [detail.left, detail.right] }
  })
  for (const [left, right] of [widths.cards, widths.detail]) {
    assert(
      Math.abs(left - widths.left) <= 1 && Math.abs(right - widths.right) <= 1,
      JSON.stringify(widths),
    )
  }
  console.log('PASS 下载卡片、路径面板和浏览器设置行左右边界', widths)
  await screenshot('01-settings-width.png')

  // Exercise the renderer's real public contract and a forbidden choice from the native picker.
  const spoofed = await page.evaluate(
    (path) => window.cclinkStudio.settings.set({ customDownloadDirectory: path }),
    custom,
  )
  assert.equal(spoofed.success, false)
  await app.evaluate(({ dialog }, profile) => {
    globalThis.downloadSmokePickerCalls = 0
    globalThis.downloadSmokePickerPath = profile
    dialog.showOpenDialog = async () => {
      globalThis.downloadSmokePickerCalls++
      return { canceled: false, filePaths: [globalThis.downloadSmokePickerPath] }
    }
  }, profile)
  const denied = await page.evaluate(() => window.cclinkStudio.settings.chooseDownloadDirectory())
  assert.equal(denied.errorCode, 'forbidden_path')
  const settings = () => page.evaluate(() => window.cclinkStudio.settings.getAll())
  assert.equal((await settings()).customDownloadDirectory, '')
  await app.evaluate((_electron, path) => {
    globalThis.downloadSmokePickerPath = path
  }, custom)
  const pickerCalls = () => app.evaluate(() => globalThis.downloadSmokePickerCalls)
  const beforeChoice = await pickerCalls()
  await radio('自定义文件夹').check()
  const ready = section.getByText('已验证可写', { exact: true })
  await ready.waitFor()
  const afterChoice = await pickerCalls()
  assert.equal(afterChoice, beforeChoice + 1)
  for (const other of ['系统下载文件夹', '每次下载前询问']) {
    await radio(other).check()
    await section.getByText('已就绪', { exact: true }).waitFor()
    await radio('自定义文件夹').check()
    await ready.waitFor()
    const stored = await settings()
    assert.equal(stored.downloadLocationMode, 'custom')
    assert.equal(stored.customDownloadDirectory, custom)
    assert.equal(await pickerCalls(), afterChoice)
  }
  console.log('PASS 首选自定义目录调用选择器一次；从系统、询问模式切回复用目录，额外调用零次')
  await screenshot('02-reused-custom.png')
  const imageUrl = base + '/native.png'
  const identity = await page.evaluate(async (url) => {
    const api = window.cclinkStudio.browser
    await api.createView('smoke-image', undefined, { profileId: 'download-location-smoke' })
    await api.navigate('smoke-image', url)
    return api.getRuntimeIdentity('smoke-image')
  }, imageUrl)
  await page.waitForFunction(
    async (url) => (await window.cclinkStudio.browser.getCurrentURL('smoke-image')) === url,
    imageUrl,
  )
  const save = (sourceUrl, fromTab = false) =>
    page.evaluate(
      ({ sourceUrl, sourceTabId, workspaceKey }) =>
        window.cclinkStudio.browser.saveImage({
          workspaceKey,
          sourceTabId,
          sourceUrl,
          destination: 'downloads',
        }),
      {
        sourceUrl,
        workspaceKey: identity.workspaceKey,
        sourceTabId: fromTab ? identity.tabId : undefined,
      },
    )
  const manual = async (suffix, dir) => {
    const url = base + '/' + suffix + '.txt'
    await app.evaluate(
      ({ webContents }, { imageUrl, url }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === imageUrl)
        wc.downloadURL(url)
      },
      { imageUrl, url },
    )
    await page.waitForFunction(
      async (url) =>
        (await window.cclinkStudio.browser.listDownloads()).some(
          (d) => d.sourceUrl === url && ['completed', 'failed'].includes(d.status),
        ),
      url,
    )
    const records = await page.evaluate(() => window.cclinkStudio.browser.listDownloads())
    const record = records.find((d) => d.sourceUrl === url)
    assert.equal(record.status, 'completed', record.errorMessage)
    assert.equal(record.savedPath, join(dir, 'manual.txt'))
    assert.equal(await readFile(record.savedPath, 'utf8'), 'Studio download smoke')
    return record
  }
  const browserImage = await save(imageUrl, true)
  const messageImage = await save(base + '/card.png')
  for (const [result, name] of [
    [browserImage, 'native.png'],
    [messageImage, 'card.png'],
  ]) {
    assert.equal(result.success, true, result.errorMessage)
    assert.equal(result.download.savedPath, join(custom, name))
    assert.deepEqual(await readFile(result.download.savedPath), png)
  }
  const customRecord = await manual('custom', custom)
  const toast = page.locator('.toast')
  await toast.getByText('已下载：manual.txt（素材）', { exact: true }).waitFor()
  assert.equal(await toast.getAttribute('title'), customRecord.savedPath)
  console.log('PASS 自定义目录，浏览器普通下载、来源标签页图片、消息图片保存，逐文件核对内容')
  for (const name of ['card.png', 'native.png', 'manual.txt']) await unlink(join(custom, name))
  await rmdir(custom)
  await page.getByRole('button', { name: '返回工作台', exact: true }).click()
  const fallback = await save(base + '/fallback.png')
  assert.equal(fallback.download.savedPath, join(system, 'fallback.png'))
  assert.deepEqual(await readFile(fallback.download.savedPath), png)
  assert.equal((await manual('fallback', system)).fallbackReason.code, 'missing')
  await toast.getByText(/改存至 ~\/Downloads：manual\.txt/).waitFor()
  assert.equal(await toast.getAttribute('title'), join(system, 'manual.txt'))
  await page.locator('.toast').getByRole('button', { name: '修改目录' }).click()
  await page.locator('.download-location-detail.degraded').waitFor()
  const finder = section.getByRole('button', { name: '在 Finder 中打开' })
  assert(await finder.isDisabled())
  const disabledStyle = await finder.evaluate((el) => ({
    opacity: Number(getComputedStyle(el).opacity),
    cursor: getComputedStyle(el).cursor,
  }))
  assert(
    disabledStyle.opacity > 0 &&
      disabledStyle.opacity < 1 &&
      disabledStyle.cursor === 'not-allowed',
    JSON.stringify(disabledStyle),
  )
  console.log('PASS 目录失效时 Finder 按钮禁用', disabledStyle)
  await screenshot('03-disabled-finder.png')
  const history = await page.evaluate(() => window.cclinkStudio.browser.listDownloads())
  assert(history.find((d) => d.id === messageImage.download.id).fileMissing)
  assert(!existsSync(custom))
  assert.equal(
    (await page.evaluate(() => window.cclinkStudio.settings.getAll())).customDownloadDirectory,
    custom,
  )
  console.log('PASS 两类下载回落、Toast 跳转设置、缺失警告、历史 savedPath 与 fileMissing')
  // Validation must keep the former mode and offer an explicit replacement, including in ask mode.
  for (const [mode, label] of [
    ['system', '系统下载文件夹'],
    ['ask', '每次下载前询问'],
  ]) {
    await radio(label).check()
    await section.getByText('已就绪', { exact: true }).waitFor()
    await radio('自定义文件夹').click()
    await section.getByRole('alert').filter({ hasText: '目录不存在' }).waitFor()
    assert(await radio(label).isChecked())
    assert.equal((await settings()).downloadLocationMode, mode)
    assert.equal((await settings()).customDownloadDirectory, custom)
    assert.equal(await pickerCalls(), afterChoice)
    assert(await section.getByRole('button', { name: '选择自定义文件夹…' }).isEnabled())
  }
  await screenshot('04-reselect-missing.png')
  const replacement = join(root, '替代文件夹')
  await mkdir(replacement)
  await app.evaluate((_electron, path) => {
    globalThis.downloadSmokePickerPath = path
  }, replacement)
  await section.getByRole('button', { name: '选择自定义文件夹…' }).click()
  await ready.waitFor()
  assert.equal((await settings()).customDownloadDirectory, replacement)
  assert.equal(await pickerCalls(), afterChoice + 1)
  assert(!existsSync(custom))
  console.log('PASS 失效记忆目录保留原模式，展示原因；显式重选后新目录生效')
  await radio('每次下载前询问').check()
  await section.getByText('已就绪', { exact: true }).waitFor()
  await app.evaluate(
    ({ dialog }, path) => {
      dialog.showSaveDialog = async (_parent, options) => {
        globalThis.downloadSmokeDefault = options.defaultPath
        return { canceled: false, filePath: path }
      }
    },
    join(ask, 'renamed.png'),
  )
  const picked = await save(base + '/ask.png')
  assert.deepEqual(await readFile(picked.download.savedPath), png)
  assert.equal(picked.download.savedPath, join(ask, 'renamed.png'))
  assert.equal(await app.evaluate(() => globalThis.downloadSmokeDefault), join(system, 'ask.png'))
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async (_parent, options) => {
      globalThis.downloadSmokeDefault = options.defaultPath
      return { canceled: true, filePath: '' }
    }
  })
  const cancelled = await save(base + '/cancel.png')
  assert.equal(cancelled.errorCode, 'cancelled')
  assert.equal(await app.evaluate(() => globalThis.downloadSmokeDefault), join(ask, 'cancel.png'))
  assert(
    !(await page.evaluate(() => window.cclinkStudio.browser.listDownloads())).some(
      (d) => d.sourceUrl === base + '/cancel.png',
    ),
  )
  console.log('PASS 图片询问模式，保存、上次目录、取消。原生对话框的响应由隔离进程注入。')
  // Observe the real DownloadItem after Studio configures it. Supply only the native
  // panel's decision in the isolated session so CI needs no macOS Accessibility access.
  for (const cancel of [false, true]) {
    const sourceUrl = base + (cancel ? '/dialog-cancel.txt' : '/dialog-save.txt')
    const chosen = join(ask, 'chosen-name.txt')
    const observation = await app.evaluate(
      async ({ webContents }, { imageUrl, sourceUrl, chosen, cancel }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === imageUrl)
        return new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('未收到原生下载完成事件')), 10000)
          wc.session.once('will-download', (_event, item) => {
            const before = item.getSavePath()
            const proposed = item.getSaveDialogOptions().defaultPath
            item.once('done', (_event, state) => {
              clearTimeout(timeout)
              resolve({ before, proposed, state })
            })
            if (cancel) item.cancel()
            else item.setSavePath(chosen)
          })
          wc.downloadURL(sourceUrl)
        })
      },
      { imageUrl, sourceUrl, chosen, cancel },
    )
    assert.equal(observation.before, '')
    assert.equal(observation.proposed, join(ask, 'manual.txt'))
    assert.equal(observation.state, cancel ? 'cancelled' : 'completed')
    const records = await page.evaluate(() => window.cclinkStudio.browser.listDownloads())
    const record = records.find((d) => d.sourceUrl === sourceUrl)
    if (cancel) assert.equal(record, undefined)
    else {
      assert.equal(record.savedPath, chosen)
      assert.equal(await readFile(chosen, 'utf8'), 'Studio download smoke')
    }
  }
  console.log(
    'PASS 原生 DownloadItem 询问模式：未预设路径、上次目录、改名完成和取消清账。保存面板仍需真人点击。',
  )
} finally {
  try {
    await app?.close()
  } finally {
    server.closeAllConnections()
    if (server.listening) await new Promise((resolve) => server.close(resolve))
    await rm(root, { recursive: true, force: true })
    assert(!existsSync(root))
  }
}
