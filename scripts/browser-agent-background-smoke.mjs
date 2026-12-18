import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { symlink, mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { _electron, chromium } from 'playwright-core'
import electron from 'electron'
const root = await mkdtemp(join(tmpdir(), 'studio-agent-background-'))
const workspace = join(root, 'workspace')
console.log(root)
let app, page, browser
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html;charset=utf-8')
  res.end(
    '<title>cs</title><input autofocus id=q><button id=b onclick="this.textContent=123">test</button><a id=link href="/child" target="_blank">查看详情</a><button id=pay>付款</button>',
  )
})
let guard
try {
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
  execFileSync(
    'node_modules/.bin/electron-vite',
    ['build', '--outDir', join(root, 'out'), '--logLevel', 'error'],
    { stdio: 'inherit' },
  )
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port + '/focus'
  for (const name of ['home', 'profile', 'documents', 'workspace']) await mkdir(join(root, name))
  await writeFile(
    join(root, 'profile/settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      componentSetupPageSeenVersion: 99,
    }),
  )
  // Expose the existing tool instance only inside the disposable build, never to renderer IPC.
  const main = join(root, 'out/main/index.js')
  const code = await readFile(main, 'utf8')
  const marker = 'class BrowserToolModule {'
  assert(code.includes(marker))
  await writeFile(main, code.replace(marker, marker + ' smoke = (globalThis.browserTools = this);'))
  const entry = join(root, 'launch.cjs')
  await writeFile(
    entry,
    `const {app}=require('electron');app.setPath('home',${JSON.stringify(join(root, 'home'))});app.setPath('documents',${JSON.stringify(join(root, 'documents'))});app.setAppPath(${JSON.stringify(resolve('.'))});require(${JSON.stringify(join(root, 'out/main/index.js'))})`,
  )
  app = await _electron.launch({
    executablePath: electron,
    args: [entry],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: join(root, 'profile'),
    },
  })
  guard = setTimeout(() => app.process().kill('SIGTERM'), 65000)
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.locator('.agent-workspace').waitFor()
  await page
    .getByRole('button', { name: '关闭首次使用' })
    .click({ timeout: 2500 })
    .catch(() => {})
  await page
    .getByRole('button', { name: '返回工作台', exact: true })
    .click({ timeout: 2000 })
    .catch(() => {})
  await wait(350)
  const port = (await readFile(join(root, 'profile/DevToolsActivePort'), 'utf8')).split('\n')[0]
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true })
  const input = page.locator('.agent-workspace textarea.agent-input:visible').first()

  const conversationId = await page
    .locator('[data-agent-command-conversation]')
    .first()
    .getAttribute('data-agent-command-conversation')
  assert(conversationId)
  const context = {
    conversationId,
    agentRunId: randomUUID(),
    workspaceKey: null,
    agentGoal: '检查后台网页',
  }
  const invoke = (name, params = {}) =>
    app.evaluate(
      async (_, args) =>
        globalThis.browserTools.execute('browser_' + args.name, args.params, args.context),
      { name, params, context },
    )
  const current = () =>
    page
      .locator('.tab.active')
      .first()
      .getAttribute('data-workbench-tab-id', { timeout: 500 })
      .catch(() => null)
  const focused = () => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.id)
  const status = () =>
    app.evaluate(() => globalThis.browserTools.browserManager.listViewsForWorkspace(null))
  const view = page.getByRole('button', { name: '查看网页', exact: true }).first()
  const waitWeb = async (u) => {
    for (let i = 0; i < 80; i++) {
      const web = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url() === u)
      if (web) return web
      await wait(100)
    }
    throw new Error('page missing ' + u)
  }
  await input.click()
  await input.fill('测试输入')
  const firstFocus = await focused()
  const firstActive = await current()
  console.log('initial', firstFocus, firstActive)
  const first = await invoke('navigate', { url: url + '?one' })
  console.log('created', first, await current(), await focused(), await status())
  assert.equal(await focused(), firstFocus)
  assert.equal(await current(), firstActive)
  await app.evaluate(({ webContents }) => webContents.getFocusedWebContents().insertText('继续'))
  assert.equal(await input.inputValue(), '测试输入继续')
  console.log(
    'dimensions',
    await (await waitWeb(url + '?one')).evaluate(() => [innerWidth, innerHeight]),
  )
  await invoke('fill', { selector: '#q', value: '后台一' })
  await invoke('click', { selector: '#b' })
  assert.equal((await invoke('extract', { selector: '#b' })).text, '123')
  await view.click()
  await wait(450)
  assert.equal(await current(), first.tabId)
  // Reproduce typing next to an already visible task page.
  await input.click()
  await input.fill('输入途中')
  await invoke('navigate', { url: url + '?beside' })
  await invoke('fill', { selector: '#q', value: '网页输入' })
  assert.equal(await current(), first.tabId)
  assert.equal(await focused(), firstFocus)
  assert(await input.evaluate((el) => document.activeElement === el))
  await page.keyboard.insertText('继续')
  assert.equal(await input.inputValue(), '输入途中继续')
  await page.locator('.tab-create-plus-button').first().click()
  await page.getByRole('menuitem', { name: 'Markdown', exact: true }).click()
  const editor = page.locator('.ProseMirror:visible').last()
  await editor.click()
  await page.keyboard.insertText('笔记内容')
  const noteId = await current()
  assert(noteId && noteId !== first.tabId)
  const noteFocus = await focused()
  const ime = await page.context().newCDPSession(page)
  await editor.evaluate((el) => {
    globalThis.imeEnds = 0
    el.addEventListener('compositionend', () => globalThis.imeEnds++)
  })
  await ime.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 })
  assert((await editor.innerText()).includes('zhong'))
  await invoke('navigate', { url: url + '?note' })
  await invoke('wait_for_selector', { selector: '#b' })
  await invoke('click', { selector: '#b' })
  assert.equal(await current(), noteId)
  assert.equal(await focused(), noteFocus)
  assert.equal(
    await editor.evaluate((el) => el.contains(document.activeElement) && globalThis.imeEnds === 0),
    true,
  )
  await ime.send('Input.insertText', { text: '中' })
  assert((await editor.innerText()).includes('笔记内容中'))
  await ime.detach()
  // A separate focused window must stay in front while the page navigates.
  const foreground = await app.evaluate(async ({ BrowserWindow }) => {
    const win = new BrowserWindow({
      width: 320,
      height: 160,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    await win.loadURL('data:text/html,<textarea autofocus></textarea>')
    globalThis.foregroundBlurs = 0
    win.on('blur', () => globalThis.foregroundBlurs++)
    win.show()
    win.focus()
    return win.id
  })
  await wait(150)
  const frontWindow = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id)
  assert.equal(await frontWindow(), foreground)
  await invoke('navigate', { url: url + '?one' })
  await invoke('wait_for_selector', { selector: '#b' })
  await invoke('click', { selector: '#b' })
  assert.equal(await frontWindow(), foreground)
  assert.equal(await app.evaluate(() => globalThis.foregroundBlurs), 0)
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).destroy(), foreground)
  await view.click()
  await wait(350)
  const userWeb = await waitWeb(url + '?one')
  await app.evaluate(
    ({ webContents }, u) =>
      webContents
        .getAllWebContents()
        .find((w) => w.getURL() === u)
        .focus(),
    url + '?one',
  )
  console.log(
    'on screen',
    await userWeb.evaluate(() => [innerWidth, innerHeight, visualViewport.scale]),
  )
  await userWeb.locator('#q').fill('我在前台')
  await userWeb.locator('#q').evaluate((el) => el.setSelectionRange(1, 3))
  const webFocus = await focused()
  assert.notEqual(webFocus, firstFocus)
  const watch = () =>
    app.evaluate(({ webContents }) => {
      globalThis.blurs = 0
      webContents.getFocusedWebContents().on('blur', () => globalThis.blurs++)
    })
  await watch()
  const keep = async () => {
    assert.equal(await current(), first.tabId)
    assert(
      await app.evaluate(
        ({ webContents, BrowserWindow }, id) =>
          webContents.fromId(id)?.isFocused() &&
          BrowserWindow.getFocusedWindow()?.contentView.children.some(
            (v) => v.webContents?.id === id,
          ),
        webFocus,
      ),
    )
    assert.equal(await app.evaluate(() => globalThis.blurs), 0)
    assert.deepEqual(
      await userWeb.locator('#q').evaluate((e) => [e.value, e.selectionStart, e.selectionEnd]),
      ['我在前台', 1, 3],
    )
  }
  // Leave the first page with the user. A separate run must never take it back.
  await app.evaluate((_, id) => {
    const runtime = globalThis.browserTools.browserTaskRuntime
    runtime.finishTask(runtime.getActiveTaskForConversation(id).id)
  }, conversationId)
  context.agentRunId = randomUUID()
  const second = await invoke('new_tab', { url: url + '?two' })
  console.log('second', second, await current(), await focused())
  await keep()
  await invoke('navigate', { url: url + '?three' })
  await invoke('fill', { selector: '#q', value: '后台二' })
  const agentWeb = await waitWeb(url + '?three')
  assert.equal(await agentWeb.locator('#q').inputValue(), '后台二')
  await keep()
  await invoke('click', { selector: '#link' })
  await wait(550)
  console.log('popup', await status())
  const child = (await status()).find((v) => v.url.endsWith('/child'))
  assert(child)
  await invoke('switch_tab', { tabId: child.tabId })
  await invoke('click', { selector: '#b' })
  assert.equal((await invoke('extract', { selector: '#b' })).text, '123')
  await invoke('switch_tab', { tabId: second.tabId })
  await keep()
  await assert.rejects(invoke('switch_tab', { tabId: first.tabId }), /只允许/)
  await assert.rejects(invoke('close_tab', { tabId: first.tabId }), /只允许/)
  const other = { ...context, conversationId: randomUUID(), agentRunId: randomUUID() }
  await assert.rejects(
    app.evaluate(
      async (_, args) =>
        globalThis.browserTools.execute('browser_close_tab', { tabId: args.id }, args.context),
      { id: first.tabId, context: other },
    ),
    /未绑定/,
  )
  await keep()
  await assert.rejects(invoke('click', { selector: '#pay' }), /付款|人工/)
  await keep()
  await page.getByRole('button', { name: '去处理', exact: true }).first().click()
  await wait(350)
  assert.equal(await current(), second.tabId)
  await page
    .locator('.agent-panel-activity')
    .getByRole('button', { name: '继续', exact: true })
    .first()
    .click()
  await wait(200)
  await invoke('extract', { selector: '#b' })
  await page
    .locator('[data-workbench-tab-id="' + first.tabId + '"]')
    .first()
    .click()
  await page.locator('[data-workbench-tab-id="' + second.tabId + '"] .tab-close').click()
  await wait(350)
  await assert.rejects(invoke('navigate', { url: url + '?unwanted' }), /中断|失效|关闭/)
  assert.equal(await current(), first.tabId)
  assert.equal(userWeb.url(), url + '?one')
  console.log('PASS')
} catch (e) {
  console.error(e)
  console.error(
    (
      await page
        ?.locator('body')
        .innerText({ timeout: 1000 })
        .catch(() => '')
    )?.slice(0, 400),
  )
  process.exitCode = 1
} finally {
  clearTimeout(guard)
  await browser?.close().catch(() => {})
  await app?.close().catch(() => {})
  server.close()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
