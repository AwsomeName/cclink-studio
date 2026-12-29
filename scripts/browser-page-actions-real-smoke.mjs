// Run from the repository root. Never attach to an existing Studio or its renderer.
import { selectCapability } from './sidebar-entry-lib.mjs'
import {
  mkdtemp,
  rmdir,
  stat,
  mkdir,
  symlink,
  writeFile,
  readFile,
  realpath,
  rm,
  unlink,
} from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve, dirname } from 'node:path'
import { homedir } from 'node:os'
import { strict as assert } from 'node:assert'
import electron from 'electron'
import { _electron } from 'playwright-core'

const repo = process.cwd()
// macOS rejects custom download locations under /private, including the OS temp directory.
const root = await realpath(await mkdtemp(join(homedir(), '.studio-page-tools-')))
console.log('Isolated profile root', root)
const profile = join(root, 'profile'),
  downloads = join(root, 'Downloads')
const evidence = resolve('docs/testing/browser-toolbar-2026-12-19')
let app, page
const server = createServer((req, res) => {
  if (req.url === '/slow') return
  res.setHeader('content-type', 'text/html;charset=utf-8')
  res.end(
    `<!doctype html><meta charset="utf-8"><title>山屿 · 山湖行记</title><style>body{margin:0;background:#faf9f4;color:#284842;font:18px/1.8 system-ui}header{padding:20px 8%}section{background:linear-gradient(145deg,#245554,#58958b);color:white;padding:55px 8%}p{margin:36px 8%}input{padding:8px}</style><header>山屿　 /　 自然笔记</header><section>FIELD NOTES　/　023<h1>雾散之前，去见山湖</h1>林越 · 秋日行记</section><p>湖边手记　<input value="未提交的表单"></p>${Array.from({ length: 16 }, (_, i) => '<p>第 ' + (i + 1) + ' 段　风从山谷深处吹来，把湖上的雾推向了东岸。清晨的颜色每一分钟都在变。</p>').join('')}<p>长截图 · 文章末尾</p>`,
  )
})
// Bundle the real three entry points into a private directory without writing to a live dev build.
async function build() {
  const require = createRequire(import.meta.url)
  const { build } = createRequire(require.resolve('vite'))('esbuild')
  const common = {
    bundle: true,
    logLevel: 'error',
    target: 'chrome142',
    define: {
      'import.meta.env.DEV': 'false',
      'import.meta.env.PROD': 'true',
      'process.env.NODE_ENV': '"production"',
    },
    alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src') },
  }
  await build({
    ...common,
    entryPoints: ['src/main/index.ts'],
    outfile: join(root, 'main/index.js'),
    platform: 'node',
    target: 'node22',
    packages: 'external',
    define: { ...common.define, 'import.meta.url': '__filename' },
    loader: { '.md': 'text', '.py': 'text', '.yaml': 'text' },
  })
  await build({
    ...common,
    entryPoints: [
      'src/preload/index.ts',
      'src/preload/auxiliary.ts',
      'src/preload/browser-http-auth.ts',
    ],
    outdir: join(root, 'preload'),
    platform: 'browser',
    format: 'cjs',
    external: ['electron'],
  })
  await build({
    ...common,
    entryPoints: ['src/renderer/src/main.tsx'],
    outdir: join(root, 'renderer'),
    platform: 'browser',
    jsx: 'automatic',
    format: 'esm',
    splitting: true,
    loader: {
      '.svg': 'file',
      '.png': 'file',
      '.ttf': 'file',
      '.woff': 'file',
      '.woff2': 'file',
      '.wasm': 'file',
    },
    plugins: [
      {
        name: 'url',
        setup(b) {
          b.onLoad({ filter: /\.(m?js)$/ }, async (args) =>
            args.suffix === '?url'
              ? { contents: await readFile(args.path), loader: 'file' }
              : undefined,
          )
        },
      },
    ],
  })
  await writeFile(
    join(root, 'renderer/index.html'),
    (await readFile('src/renderer/index.html', 'utf8'))
      .replace('./src/main.tsx', './main.js')
      .replace('</head>', '<link rel="stylesheet" href="./main.css"></head>'),
  )
}
try {
  await Promise.all([profile, downloads, evidence].map((dir) => mkdir(dir, { recursive: true })))
  await symlink(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir')
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'unfiled',
      browserAddressBarAutoHide: false,
    }),
  )
  await build()
  console.log('Built main, preload and renderer')
  const launcher = join(root, 'launch.cjs')
  await writeFile(
    launcher,
    `const {app}=require('electron');app.setAppPath(${JSON.stringify(repo)});app.setPath('home',__dirname);app.setPath('documents',__dirname);app.setPath('downloads',${JSON.stringify(downloads)});app.setPath('userData',${JSON.stringify(profile)});require('./main/index.js')`,
  )
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const base = 'http://127.0.0.1:' + server.address().port
  const url = base + '/lake?q=field#top'
  app = await _electron.launch({
    executablePath: electron,
    args: [launcher],
    timeout: 120000,
    env: {
      ...process.env,
      HOME: root,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
    },
  })
  app.process().stderr.on('data', (data) => {
    if (/Error:/.test(String(data))) console.log(String(data).slice(0, 450))
  })
  page = await app.firstWindow({ timeout: 90000 })
  page.setDefaultTimeout(45000)
  page.on('pageerror', (err) => console.log('Renderer', err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('Console', msg.text().slice(0, 280))
  })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForFunction(() => window.cclinkStudio !== undefined, undefined, { timeout: 15000 })
  await page.locator('.main-window').waitFor({ timeout: 60000 })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = async (name) => {
    console.log('Click', name)
    await button(name).click()
  }
  const screenshot = async (name) => {
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    )
    const target = ['00-page', '01-stop', '06-find'].includes(name)
      ? page.locator('.browser-page-bar')
      : page
    await target.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
  }
  await click('关闭首次使用')
  await selectCapability(page, '浏览器')
  const input = page.locator('.url-input')
  await input.waitFor()
  await input.fill(url)
  await input.press('Enter')
  await button('刷新').waitFor()
  const id = await (
    await page.waitForFunction(async (url) => {
      const api = window.cclinkStudio.browser,
        id = await api.getActiveViewId()
      return id && (await api.getCurrentURL(id)) === url ? id : null
    }, url)
  ).jsonValue()
  assert(id)
  console.log('Loaded test page')

  // Keep native OS handoffs inside this process. Exercise real print layout via printToPDF.
  await app.evaluate(({ clipboard, dialog, webContents, shell }, url) => {
    const wc = webContents.getAllWebContents().find((item) => item.getURL() === url)
    if (!wc) throw Error('fixture WebContents not found')
    const out = (globalThis.testOutput = { id: wc.id })
    clipboard.writeText = (value) => {
      out.text = value
    }
    clipboard.writeImage = (image) => {
      out.size = image.getSize()
    }
    dialog.showMessageBox = async (_win, options) => {
      if (!options.message.includes('系统浏览器')) throw Error('Unexpected dialog')
      out.detail = options.detail
      return { response: out.allow ? 1 : 0 }
    }
    shell.openExternal = async (link) => {
      out.link = link
    }
    wc.print = (options, done) => {
      out.silent = options.silent
      wc.printToPDF({}).then(
        (buffer) => {
          out.pdf = buffer.subarray(0, 5).toString()
          done(true, '')
        },
        (e) => done(false, e.message),
      )
    }
  }, url)
  const output = () => app.evaluate(() => globalThis.testOutput)
  const waitOutput = async (key) => {
    for (let i = 0; i < 120; i++) {
      const value = (await output())[key]
      if (value) return value
      await new Promise((done) => setTimeout(done, 200))
    }
    throw Error('Missing ' + key)
  }
  const native = await app.evaluate(async ({ webContents }) => {
    const wc = webContents.fromId(globalThis.testOutput.id)
    await wc.executeJavaScript('document.querySelector("input").value="保留输入"')
    return (await wc.capturePage()).toPNG().toString('base64')
  })
  await writeFile(join(evidence, '00-native-page.png'), Buffer.from(native, 'base64'))
  await screenshot('00-page')
  await input.fill(base + '/slow')
  await input.press('Enter')
  await button('停止加载网页').waitFor()
  await screenshot('01-stop')
  await click('停止加载网页')
  await button('刷新').waitFor()
  await page.waitForFunction(
    async (id) => (await window.cclinkStudio.browser.getActiveViewId()) === id,
    id,
  )
  assert.equal(await page.evaluate((id) => window.cclinkStudio.browser.getCurrentURL(id), id), url)
  assert.equal(await page.locator('.browser-navigation-status').count(), 0)
  console.log('PASS stop retained previous page')
  await input.fill('未提交的网址草稿')
  await click('复制当前网址')
  assert.equal(await waitOutput('text'), url)
  assert.equal(await input.inputValue(), '未提交的网址草稿')
  await screenshot('02-copy')
  await input.press('Escape')
  if ((await input.inputValue()) !== url) await input.press('Escape')
  const more = () => click('更多浏览器操作')
  const item = (label) =>
    page.locator('.browser-action-panel button').filter({ hasText: label }).first().click()
  await more()
  await screenshot('03-more')
  await item('在系统浏览器中打开')
  assert((await waitOutput('detail')).includes(url))
  assert.equal((await output()).link, undefined)
  await app.evaluate(() => {
    globalThis.testOutput.allow = true
  })
  await more()
  await item('在系统浏览器中打开')
  assert.equal(await waitOutput('link'), url)
  console.log('PASS copy and external cancel/confirm (OS boundary intercepted)')
  // Stress the smallest real workbench pane with a draft, a task and find at once.
  const draftTask = await page.evaluate(
    (id) => window.cclinkStudio.browser.startTask(id, '核对湖边手记'),
    id,
  )
  await button('暂停任务').waitFor()
  await page.setViewportSize({ width: 760, height: 800 })
  await more()
  await item('在网页中查找')
  await page.getByLabel('在网页中查找', { exact: true }).fill('湖')
  await page.waitForFunction(() =>
    document.querySelector('.status-bar-left')?.textContent.includes('/18'),
  )
  const narrow = await page.locator('.browser-page-bar').evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const targets = [...el.querySelectorAll('button,input')].filter(
      (x) => x.getClientRects().length,
    )
    return {
      width: rect.width,
      height: rect.height,
      scroll: el.scrollWidth,
      items: targets.map((b) => [b.getAttribute('aria-label'), b.getBoundingClientRect().width]),
      inside: targets.every(
        (b) =>
          b.getBoundingClientRect().right <= rect.right + 1 &&
          b.getBoundingClientRect().left >= rect.left - 1,
      ),
    }
  })
  console.log('Task geometry', narrow)
  assert.equal(narrow.width, narrow.scroll)
  assert.equal(narrow.height, 36)
  assert(narrow.inside)
  for (const name of [
    '暂停任务',
    '终止网页任务',
    '保存账号和登录状态',
    '关闭查找',
    '下一个匹配项',
    '上一个匹配项',
  ])
    assert(await button(name).isVisible())
  await page.locator('.browser-page-bar').screenshot({ path: join(evidence, '07-task-find.png') })
  await click('关闭查找')
  await page.locator('.browser-page-bar').screenshot({ path: join(evidence, '07-task-draft.png') })
  await page.evaluate((task) => window.cclinkStudio.browser.cancelTask(task), draftTask.id)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.locator('.browser-task-controls').waitFor({ state: 'hidden' })
  const save = async (name) => {
    await click('保存账号和登录状态')
    await page.getByLabel('账号手机号或平台用户名').fill(name)
    await page.locator('.browser-resource-save').locator('button.primary').click()
    console.log('Saving', name)
    await page.locator('.browser-account-button').filter({ hasText: name }).waitFor()
  }
  await save('林越')
  await page.locator('.browser-account-button').click()
  await item('添加账号')
  await button('保存账号和登录状态').waitFor()
  await page.waitForFunction(async (id) => {
    const api = window.cclinkStudio.browser
    const current = await api.getActiveViewId()
    return (
      current && current !== id && (await api.getCurrentURL(current)).startsWith('http://127.0.0.1')
    )
  }, id)
  await button('刷新').waitFor()
  const second = await page.evaluate(() => window.cclinkStudio.browser.getActiveViewId())
  assert.notEqual(
    (await page.evaluate((id) => window.cclinkStudio.browser.getRuntimeDiagnostics(id), second))
      .profileId,
    (await page.evaluate((id) => window.cclinkStudio.browser.getRuntimeDiagnostics(id), id))
      .profileId,
  )
  await save('工作账号')
  await page.locator('.browser-account-button').click()
  await page.locator('.browser-action-panel').getByText('林越', { exact: true }).waitFor()
  await screenshot('04-accounts')
  await item('林越')
  await page.waitForFunction(
    async (id) => (await window.cclinkStudio.browser.getActiveViewId()) === id,
    id,
  )
  assert.equal(
    await app.evaluate(({ webContents }) =>
      webContents
        .fromId(globalThis.testOutput.id)
        .executeJavaScript('document.querySelector("input").value'),
    ),
    '保留输入',
  )
  console.log('PASS accounts create, switch and original WebContents')
  const task = await page.evaluate(
    (id) => window.cclinkStudio.browser.startTask(id, '读取山湖行记中的路线信息'),
    id,
  )
  const status = async () =>
    page.evaluate(async (id) => (await window.cclinkStudio.browser.getTask(id)).status, task.id)
  await button('暂停任务').waitFor()
  await page.locator('.task-info').click()
  await screenshot('05-task')
  await item('关闭')
  await click('暂停任务')
  await button('继续任务').waitFor()
  assert.equal(await status(), 'paused')
  await page.locator('.task-info').click()
  await screenshot('05-paused')
  await item('关闭')
  await click('继续任务')
  await button('暂停任务').waitFor()
  assert.equal(await status(), 'running')
  await click('终止网页任务')
  await item('取消')
  assert.equal(await status(), 'running')
  await click('终止网页任务')
  await screenshot('05-terminate')
  await item('终止任务')
  await page.locator('.browser-task-controls').waitFor({ state: 'hidden' })
  assert.equal(await status(), 'cancelled')
  console.log('PASS task pause resume cancel')
  await more()
  await item('在网页中查找')
  const find = page.getByLabel('在网页中查找', { exact: true })
  await find.fill('湖')
  await page.waitForFunction(
    () => Number(document.querySelector('.browser-find-count')?.textContent.split('/')[1]) > 0,
  )
  await click('下一个匹配项')
  await screenshot('06-find')
  await click('关闭查找')
  await more()
  await item('打印')
  assert.equal(await waitOutput('pdf'), '%PDF-')
  assert.equal((await output()).silent, false)
  console.log('PASS find and native page PDF output (print dialog intercepted)')
  const capture = async (full) => {
    await more()
    await item('网页截图')
    await item(full ? '整页长截图' : '截取可见区域')
    await page.locator('.browser-shot-preview img').waitFor()
    await page.locator('.browser-shot-preview img').evaluate((img) => img.decode())
    await screenshot(full ? '06-full' : '06-visible')
  }
  const diagnostics = () =>
    page.evaluate((id) => window.cclinkStudio.browser.getRuntimeDiagnostics(id), id)
  const before = await diagnostics()
  await capture(false)
  await item('复制图片')
  const size = await waitOutput('size')
  assert(size.width > 100 && size.height > 100)
  await capture(true)
  await item('保存 PNG')
  await page.waitForFunction(async () =>
    (await window.cclinkStudio.browser.listDownloads()).some(
      (d) => d.status === 'completed' && d.suggestedFilename.startsWith('网页截图-'),
    ),
  )
  const saved = await page.evaluate(async () =>
    (await window.cclinkStudio.browser.listDownloads()).find(
      (d) => d.status === 'completed' && d.suggestedFilename.startsWith('网页截图-'),
    ),
  )
  assert.equal(dirname(saved.savedPath), downloads)
  const png = await readFile(saved.savedPath)
  assert(png.readUInt32BE(20) > size.height)
  console.log('PASS screenshots', size, png.readUInt32BE(16), png.readUInt32BE(20))
  await unlink(saved.savedPath)
  // Exercise the same preview/output contract with each location policy.
  const custom = join(root, 'MyShots')
  await mkdir(custom)
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, custom)
  assert(
    (await page.evaluate(() => window.cclinkStudio.settings.chooseDownloadDirectory())).success,
  )
  const saveVisible = async () =>
    page.evaluate(async (id) => {
      const api = window.cclinkStudio.browser
      const prev = await api.listDownloads()
      const shot = await api.previewScreenshot(id, 'visible')
      await api.outputScreenshot(id, shot.token, 'save')
      return (await api.listDownloads()).filter((item) => !prev.some((d) => d.id === item.id))
    }, id)
  await page.waitForFunction(
    async (id) => (await window.cclinkStudio.browser.getActiveViewId()) === id,
    id,
  )
  const [local] = await saveVisible()
  assert.equal(local.status, 'completed')
  assert.equal(dirname(local.savedPath), custom)
  await unlink(local.savedPath)
  await rmdir(custom)
  const [fallback] = await saveVisible()
  assert.equal(fallback.status, 'completed')
  assert.equal(dirname(fallback.savedPath), downloads)
  assert(fallback.fallbackReason)
  await unlink(fallback.savedPath)
  await assert.rejects(stat(custom), { code: 'ENOENT' })
  assert(
    (await page.evaluate(() => window.cclinkStudio.settings.set({ downloadLocationMode: 'ask' })))
      .success,
  )
  const choice = join(root, 'chosen.png')
  await app.evaluate(({ dialog }, dest) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: dest })
  }, choice)
  const [asked] = await saveVisible()
  assert.equal(asked.savedPath, choice)
  await unlink(choice)
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' })
  })
  assert.deepEqual(await saveVisible(), [])
  console.log('PASS screenshot custom directory, no-recreate fallback, ask output and cancellation')
  const after = await diagnostics()
  assert.equal(before.viewState.zoomMode, after.viewState.zoomMode)
  assert.equal(before.viewState.zoomFactor, after.viewState.zoomFactor)
  await more()
  await page.getByLabel('浏览器缩放百分比').fill('177')
  await page.keyboard.press('Escape')
  assert.equal((await diagnostics()).viewState.zoomMode, before.viewState.zoomMode)
  await more()
  await item('浏览历史')
  await page.locator('.browser-history-popover').waitFor()
  await page.keyboard.press('Escape')
  await item('显示与设备')
  await click('并入标签行')
  await page.locator('.browser-strip-controls').waitFor()
  await page.keyboard.press('Escape')
  if (await page.locator('.browser-action-panel').isVisible()) await page.keyboard.press('Escape')
  await page
    .locator('.tab-browser-controls-slot')
    .screenshot({ path: join(evidence, '07-compact.png') })
  await page.setViewportSize({ width: 760, height: 800 })
  await page.locator('.browser-page-bar').waitFor()
  await more()
  await screenshot('07-narrow')
  await page.keyboard.press('Escape')
  const box = await page
    .locator('.browser-page-bar')
    .evaluate((el) => [el.clientWidth, el.scrollWidth, el.offsetHeight])
  assert.equal(box[0], box[1])
  assert.equal(box[2], 36)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.locator('.browser-strip-controls').waitFor()
  console.log('PASS geometry and zoom', box, after.viewState)
  const nativeState = () =>
    app.evaluate(async ({ webContents }) => {
      const wc = webContents.fromId(globalThis.testOutput.id)
      return {
        zoom: wc.getZoomFactor(),
        visual: await wc.executeJavaScript('visualViewport.scale'),
        scroll: await wc.executeJavaScript('window.scrollY'),
      }
    })
  assert.deepEqual(await nativeState(), { zoom: 1, visual: 1, scroll: 0 })
  const background = page.locator('[data-workbench-tab-id="' + second + '"]')
  const backgroundUrl = await page.evaluate(
    (id) => window.cclinkStudio.browser.getCurrentURL(id),
    second,
  )
  assert.notEqual(backgroundUrl, url)
  await background.click({ button: 'right' })
  const copyItem = page.getByText('复制当前网址', { exact: true })
  await copyItem.waitFor()
  await screenshot('08-background')
  await copyItem.click()
  await page.waitForFunction(
    async (id) => (await window.cclinkStudio.browser.getActiveViewId()) === id,
    id,
  )
  assert.equal((await output()).text, backgroundUrl)
  await background.click({ button: 'right' })
  await page.getByText('在系统浏览器中打开', { exact: true }).click()
  await page.waitForFunction(
    async (id) => (await window.cclinkStudio.browser.getActiveViewId()) === id,
    id,
  )
  assert.equal((await output()).link, backgroundUrl)
  console.log('PASS both context actions on background account')
  await click('向右拆分')
  const focused = page.locator('.editor-group.focused')
  await focused.locator('.browser-page-bar').waitFor()
  assert.equal(await page.locator('.browser-page-bar').count(), 2)
  await page.waitForFunction(
    async (id) => (await window.cclinkStudio.browser.getActiveViewId()) === id,
    id,
  )
  await focused.locator('.url-input').click()
  await page.keyboard.press('Meta+l')
  await page.waitForFunction(
    () => document.activeElement === document.querySelector('.editor-group.focused .url-input'),
  )
  await page.keyboard.press('Escape')
  await focused.locator('.browser-more-button').click()
  await item('在网页中查找')
  await focused.locator('.browser-find-bar input').fill('湖')
  await page.waitForFunction(() =>
    document
      .querySelector('.editor-group.focused .browser-find-count')
      ?.textContent.includes('/18'),
  )
  await click('关闭查找')
  await focused.locator('.browser-more-button').click()
  await item('网页截图')
  await item('截取可见区域')
  await page.locator('.browser-shot-preview img').waitFor()
  await page.locator('.browser-shot-preview img').evaluate((img) => img.decode())
  await screenshot('08-split')
  await item('取消')
  await app.evaluate(() => {
    globalThis.testOutput.pdf = null
  })
  await focused.locator('.browser-more-button').click()
  await item('打印')
  assert.equal(await waitOutput('pdf'), '%PDF-')
  assert.equal(
    await page.evaluate((id) => window.cclinkStudio.browser.getCurrentURL(id), second),
    backgroundUrl,
  )
  console.log('PASS split focus, find, capture, print, native scale', await nativeState())
} catch (error) {
  if (page && !page.isClosed())
    console.log(
      (
        await page
          .locator('body')
          .innerText({ timeout: 3000 })
          .catch(() => '')
      ).slice(-720),
    )
  throw error
} finally {
  if (app) {
    const child = app.process()
    if (child.exitCode === null) {
      await Promise.race([
        app.close().catch(() => {}),
        new Promise((done) => setTimeout(done, 8000).unref()),
      ])
      if (child.exitCode === null && child.signalCode === null)
        await new Promise((done) => {
          const timer = setTimeout(() => child.kill('SIGKILL'), 6000)
          child.once('exit', () => {
            clearTimeout(timer)
            done()
          })
        })
    }
  }
  server.closeAllConnections()
  server.close()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
  console.log('Removed', root)
}
