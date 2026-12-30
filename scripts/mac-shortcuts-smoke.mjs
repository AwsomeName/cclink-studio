#!/usr/bin/env node
import { composerValue, fillComposer } from './lib/agent-composer.mjs'
import { selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { createFromTabMenu } from './tab-create-menu.mjs'

assert.equal(process.platform, 'darwin', 'macOS only')
const repository = resolve(import.meta.dirname, '..')
await mkdir(join(repository, '.cache'), { recursive: true })
const root = await realpath(await mkdtemp(join(repository, '.cache', 'studio-shortcuts-')))
console.log('Isolated test directory', root)
const profile = join(root, 'profile')
const workspace = join(root, 'project')
let renderer
let app,
  page,
  loads = 0
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'text/html')
  if (req.url === '/') loads++
  res.end(
    '<title>KeyboardFixture</title><a href="#later">Next</a><div style="width:3500px">Wide</div>',
  )
})
async function launch() {
  app = await _electron.launch({
    executablePath: electronPath,
    args: [join(root, 'launcher.cjs')],
    cwd: repository,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: renderer?.resolvedUrls?.local[0] ?? '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
    },
    timeout: 60000,
  })
  page = await app.firstWindow({ timeout: 60000 })
  page.setDefaultTimeout(20000)
  page.on('pageerror', (error) => console.error('renderer', error.message.slice(0, 200)))
  await page.waitForSelector('.main-window', { timeout: renderer ? 240000 : 90000 })
  const wizard = page.getByRole('button', { name: '关闭首次使用', exact: true })
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).waitFor()
  if (await wizard.isVisible()) await wizard.click()
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'))
  console.log('READY')
  await page.bringToFront()
  await page.evaluate(() => {
    window.__shortcutSmoke = true
  })
}
async function stop() {
  if (!app) return
  const child = app.process()
  const timer = setTimeout(() => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
  }, 12000)
  await app
    .evaluate(({ app }) => {
      setImmediate(() => app.exit(0))
    })
    .catch(() => {})
  try {
    await app.close({ timeout: 10000 })
  } catch {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
  }
  clearTimeout(timer)
  app = null
}
const press = (key) => page.keyboard.press(key)
const active = () => page.locator('.tab-strip .tab.active .tab-title').first()
const focused = (selector) =>
  page.waitForFunction((selector) => document.activeElement?.matches(selector), selector)
const waitFor = async (fn, label) => {
  const end = Date.now() + 20000
  while (Date.now() < end) {
    if (await fn()) return
    await delay(120)
  }
  throw Error('timeout ' + label)
}
const setting = (name) =>
  page.evaluate(async (name) => (await window.cclinkStudio.settings.getAll())[name], name)
const nativeKey = async (keyCode) =>
  app.evaluate(
    ({ webContents }, { keyCode, url }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))
      if (!wc) throw Error('fixture missing')
      wc.focus()
      for (const type of ['keyDown', 'keyUp'])
        wc.sendInputEvent({ type, keyCode, modifiers: ['meta'] })
    },
    { keyCode, url: 'http://127.0.0.1:' + server.address().port + '/' },
  )
const menuLabels = () =>
  app.evaluate(
    ({ Menu }) =>
      Menu.getApplicationMenu()?.items.flatMap((i) => i.submenu?.items.map((x) => x.label) ?? []) ??
      [],
  )
const originalMarkdown =
  [
    '# Weekend',
    '',
    'Before the trip.',
    '',
    '1. Book tickets',
    '2. Pack bags',
    '   - Camera',
    '   - Raincoat',
    '3. Leave early',
    '',
    '- [x] Water plants',
    '- [ ] Close windows',
    '',
    'After the trip.',
  ].join('\n') + '\n'

async function nativeSelectAll() {
  // Playwright's Meta+KeyA injects selectAll itself, masking a missing macOS accelerator.
  const win = await app.browserWindow(page)
  await win.evaluate((win) => {
    win.focus()
    for (const type of ['keyDown', 'keyUp'])
      win.webContents.sendInputEvent({ type, keyCode: 'A', modifiers: ['meta'] })
  })
}

async function checkSourceSelectAll() {
  await page.locator('.file-tree-item').filter({ hasText: 'worker.js' }).first().click()
  const area = page.getByRole('textbox', { name: '文件源码', exact: true })
  await area.click()
  await area.evaluate((el) => el.setSelectionRange(2, 2))
  await nativeSelectAll()
  await page.waitForFunction(
    () => {
      const el = document.activeElement
      return (
        el instanceof HTMLTextAreaElement &&
        el.value.length > 0 &&
        el.selectionStart === 0 &&
        el.selectionEnd === el.value.length
      )
    },
    null,
    { timeout: 3000 },
  )
  console.log('PASS native Cmd+A selects the entire source file')
  // Later steps depend on the tab order.
  await press('Meta+KeyW')
  await page.locator('.tab-title', { hasText: 'worker.js' }).waitFor({ state: 'detached' })
  await page.locator('.file-tree-item').filter({ hasText: 'original.md' }).first().click()
}

async function checkComposerSelectAll() {
  await page.locator('.app-topbar-new').click()
  const input = page.getByRole('textbox', { name: '对话消息', exact: true })
  const draft = '第一行草稿\nSecond line 👋'
  await fillComposer(input, draft)
  await input.press('ArrowLeft')
  assert.equal(await input.evaluate(() => window.getSelection()?.isCollapsed), true)
  await nativeSelectAll()
  await page.waitForFunction(
    (draft) => {
      const el = document.activeElement
      const selection = window.getSelection()
      return (
        el?.matches('.agent-input') &&
        selection?.rangeCount === 1 &&
        el.contains(selection.anchorNode) &&
        el.contains(selection.focusNode) &&
        selection.getRangeAt(0).cloneContents().textContent === draft
      )
    },
    draft,
    { timeout: 3000 },
  )
  await page.keyboard.insertText('替换草稿')
  assert.equal(await composerValue(input), '替换草稿')
  await input.fill('')
  console.log('PASS native Cmd+A selects and replaces the entire conversation draft')
}

async function checkMarkdownSelectAll() {
  const editor = page.locator('.tiptap:visible').first()
  const line = (text) => editor.getByText(text, { exact: true }).first()
  const selected = () => page.evaluate(() => window.getSelection().toString().trim())
  const select = async () => {
    await press('Meta+KeyA')
    return selected()
  }
  await line('Before the trip.').click()
  const before = await editor.innerText()
  assert.equal(await select(), 'Before the trip.')
  const all = await select()
  assert.ok(all.includes('Weekend') && all.endsWith('After the trip.'), all)
  assert.equal(await select(), all)
  await line('Pack bags').click()
  assert.equal(await select(), 'Pack bags')
  const parent = await select()
  assert.ok(
    ['Book tickets', 'Pack bags', 'Camera', 'Raincoat', 'Leave early'].every((s) =>
      parent.includes(s),
    ) &&
      !parent.includes('Water plants') &&
      !parent.includes('Before the trip.'),
    parent,
  )
  assert.equal(await select(), all)
  await line('Camera').click()
  assert.equal(await select(), 'Camera')
  const child = await select()
  assert.ok(
    child.includes('Camera') &&
      child.includes('Raincoat') &&
      !child.includes('Pack bags') &&
      !child.includes('Leave early'),
    child,
  )
  assert.equal(await select(), all)
  await line('Water plants').click()
  assert.equal(await select(), 'Water plants')
  await editor.evaluate((el) => {
    for (const props of [{ repeat: true }, { isComposing: true }]) {
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          code: 'KeyA',
          key: 'a',
          metaKey: true,
          ...props,
        }),
      )
    }
  })
  assert.equal(await selected(), 'Water plants')
  const tasks = await select()
  assert.ok(
    tasks.includes('Water plants') &&
      tasks.includes('Close windows') &&
      !tasks.includes('Leave early') &&
      !tasks.includes('After the trip.'),
    tasks,
  )
  assert.equal(await select(), all)
  assert.equal(await editor.innerText(), before)
  assert.equal(await page.locator('.tab.active .tab-dirty-dot').count(), 0)
  console.log('PASS paragraph, parent, nested and task ranges, repeat and composition guards')
  // Playwright can send DOM events to a background window. Native menu
  // commands require the actual macOS key window and its focused WebContents.
  const win = await app.browserWindow(page)
  await app.evaluate(({ app: electronApp }) => electronApp.focus({ steal: true }))
  await win.evaluate((window) => {
    window.show()
    window.focus()
  })
  await page.bringToFront()
  await line('Camera').click({ position: { x: 12, y: 8 } })
  await waitFor(
    () =>
      app.evaluate(({ BrowserWindow, webContents }) => {
        const active = BrowserWindow.getFocusedWindow()
        return !!active && active.webContents === webContents.getFocusedWebContents()
      }),
    'main window and web contents focus before Edit menu',
  )
  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()
      .items.flatMap((i) => i.submenu?.items ?? [])
      .find((i) => i.label.endsWith('⌘A'))
    if (!item) throw Error('missing Edit > Select All')
    item.click()
  })
  await waitFor(async () => (await selected()) === 'Camera', 'native Edit menu selects item')
  await line('Before the trip.').click()
  await line('Before the trip.').click({ button: 'right' })
  await page.locator('[data-context-action="editor.select-all"]').click()
  await waitFor(
    async () => (await selected()) === 'Before the trip.',
    'context menu selects paragraph',
  )
  console.log('PASS native Edit menu and editor context menu')
  // Do both in one task so Chromium cannot send selectionchange before keydown.
  await line('Camera').evaluate((line) => {
    document.getSelection().collapse(line.firstChild, 2)
    line.closest('.tiptap').dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'a',
        code: 'KeyA',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
  assert.equal(await selected(), 'Camera')
  console.log('PASS immediate selection after caret relocation')
  await line('Pack bags').click()
  assert.equal(await select(), 'Pack bags')
  const copied = await editor.evaluate((el) => {
    const clipboardData = new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }))
    return clipboardData.getData('text/plain')
  })
  assert.equal(copied, 'Pack bags')
  await page.keyboard.insertText('Revised')
  await line('Revised').waitFor()
  assert.equal(await editor.innerText(), before.replace('Pack bags', 'Revised'))
  await press('Meta+KeyZ')
  await line('Pack bags').waitFor()
  assert.equal(await editor.innerText(), before)
  console.log('PASS copy payload, item replacement, untouched children and undo')
}
try {
  await writeFile(
    join(root, 'launcher.cjs'),
    `const {app}=require('electron');app.setPath('home',${JSON.stringify(root)});app.setPath('documents',${JSON.stringify(root)});app.setAppPath(${JSON.stringify(repository)});require(${JSON.stringify(join(repository, 'out/main/index.js'))})`,
  )
  await mkdir(profile)
  await mkdir(workspace)
  await writeFile(join(workspace, 'original.md'), originalMarkdown)
  await writeFile(join(workspace, 'worker.js'), 'const a = 1\nconst b = 2\n')
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({ componentSetupPageSeenVersion: 2, browserAutomationMode: 'legacy-cdp' }),
  )
  if (process.argv.includes('--source')) {
    const { createServer: vite, loadConfigFromFile } = await import('vite')
    const entry = await loadConfigFromFile(
      { command: 'serve', mode: 'development' },
      join(repository, 'electron.vite.config.ts'),
    )
    renderer = await vite({
      ...entry.config.renderer,
      configFile: false,
      root: join(repository, 'src/renderer'),
      cacheDir: join(root, 'cache'),
      server: { host: '127.0.0.1', port: 0, hmr: false },
    })
    await renderer.listen()
  }
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  await launch()
  await checkComposerSelectAll()
  assert.equal(await setting('macShortcutLayout'), 'pending')
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, workspace)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page.locator('[data-project-path="' + workspace + '"][aria-current="page"]').waitFor()
  const item = page.locator('.file-tree-item').filter({ hasText: 'original.md' }).first()
  if (!(await page.locator('.file-tree').isVisible())) await selectCapability(page, '文件')
  await item.click()
  console.log('Opened original.md')
  await checkSourceSelectAll()
  await checkMarkdownSelectAll()
  await page.locator('.tiptap').first().click()
  await press('Meta+KeyT')
  await page.locator('.tab.active .tab-title', { hasText: '未命名' }).waitFor()
  await page.locator('.tiptap:visible').first().waitFor()
  await focused('.tiptap')
  assert.match(await active().innerText(), /未命名/)
  await press('Meta+Comma')
  await page.locator('.settings-nav-item', { hasText: '快捷键' }).click()
  await page.getByText('应用新版键位', { exact: true }).click()
  await waitFor(async () => (await setting('macShortcutLayout')) === 'standard', 'settings')
  await page.locator('.shortcut-settings:not(:disabled)').waitFor()
  const search = page.getByLabel('搜索快捷键')
  await search.fill('draft query')
  await press('Meta+KeyA')
  assert.equal(
    await search.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)),
    'draft query',
  )
  await search.fill('cmd+t')
  assert.equal(await page.locator('.keybindings-row').count(), 1)
  await search.fill('terminal.newTab')
  await page.locator('.keybindings-row').getByText('修改', { exact: true }).click()
  await page.getByText('录制中', { exact: true }).waitFor()
  await press('Meta+KeyT')
  await page.getByText('确认改绑', { exact: true }).waitFor()
  await page.locator('.keybindings-conflict').getByText('取消', { exact: true }).click()
  assert.deepEqual(await setting('keybindingOverrides'), [])
  await page.locator('.keybindings-row').getByText('修改', { exact: true }).click()
  await page.getByText('录制中', { exact: true }).waitFor()
  await press('Meta+Shift+KeyU')
  await waitFor(
    async () => (await menuLabels()).some((x) => x.startsWith('新建终端') && x.endsWith('⇧⌘U')),
    'native menu remap',
  )
  await page.locator('.keybindings-row').getByText('恢复默认', { exact: true }).click()
  await waitFor(async () => (await setting('keybindingOverrides')).length === 0, 'restore single')
  await waitFor(
    async () => (await menuLabels()).some((x) => x.startsWith('新建标签') && x.endsWith('⌘T')),
    'native menu',
  )
  console.log('PASS upgrade, conflict preview, cancel and native menu')
  await page.locator('#studio-settings-page').getByRole('button', { name: '返回工作台' }).click()
  const collapse = page.getByRole('button', { name: '收起对话面板', exact: true })
  await collapse.click()
  await page.getByRole('button', { name: '当前对话', exact: true }).waitFor()
  await page.locator('.tiptap:visible').first().click()
  assert.ok((await menuLabels()).includes('新建项目会话　⌘N'))
  const drafts = page.locator('.tab-title', { hasText: '未命名' })
  const conversation = () =>
    page
      .locator('[data-agent-command-conversation]:visible')
      .first()
      .getAttribute('data-agent-command-conversation')
  const composerInput = page.getByRole('textbox', { name: '对话消息', exact: true })
  await press('Meta+KeyN')
  await focused('.agent-input[aria-label="对话消息"]')
  const first = await conversation()
  assert.ok(first)
  await composerInput.fill('unsent draft')
  await press('Meta+KeyN')
  await waitFor(async () => (await conversation()) !== first, 'second conversation')
  await focused('.agent-input[aria-label="对话消息"]')
  assert.equal(await composerValue(composerInput), '')
  assert.equal(await drafts.count(), 1)
  const second = await conversation()
  await page.locator('.tab-title', { hasText: 'original.md' }).first().click()
  await drafts.first().click()
  await focused('.tiptap')
  await collapse.waitFor({ timeout: 3000 })
  assert.equal(await conversation(), second)
  console.log(
    'PASS Cmd+N opens project chat from Markdown and the composer without creating a file',
  )
  await createFromTabMenu(page, 'Markdown')
  await page.locator('.tab-title', { hasText: '未命名' }).nth(1).waitFor()
  await focused('.tiptap')
  console.log('New draft focused')
  await page.keyboard.insertText('Keep me')
  await press('Enter')
  await press('Meta+KeyA')
  assert.equal(await page.evaluate(() => document.getSelection().isCollapsed), true)
  await page.keyboard.insertText('Other paragraph')
  assert.match(await page.locator('.tiptap:visible').first().innerText(), /Keep me/)
  await press('Meta+KeyA')
  await press('Meta+KeyA')
  console.log('PASS input field selection and empty paragraph protection')
  await page.keyboard.insertText('retained draft')
  await app.evaluate(({ dialog }) => {
    globalThis.saveDialogCount = 0
    dialog.showSaveDialog = async () => {
      globalThis.saveDialogCount++
      return { canceled: true, filePath: '' }
    }
  })
  await press('Meta+Shift+KeyS')
  await waitFor(() => app.evaluate(() => globalThis.saveDialogCount === 1), 'Save As')
  assert.equal(await page.locator('.tiptap:visible s').count(), 0)
  await press('Meta+Shift+KeyX')
  await page.keyboard.insertText('strike')
  await page.locator('.tiptap:visible s').waitFor()
  await press('Meta+Shift+KeyX')
  console.log('PASS Save As cancel and independent strikethrough')
  await createFromTabMenu(page, 'Markdown')
  await page.locator('.tab-title', { hasText: '未命名' }).nth(2).waitFor()
  await focused('.tiptap')
  await press('Control+Shift+Tab')
  await page.locator('.tiptap:visible', { hasText: 'retained draft' }).waitFor()
  await press('Control+Tab')
  await page.locator('.tiptap:visible s').waitFor({ state: 'hidden' })
  await press('Meta+KeyW')
  await page.locator('.tiptap:visible', { hasText: 'retained draft' }).waitFor()
  const original = page.locator('.tab-title', { hasText: 'original.md' })
  await original.click()
  await press('Meta+KeyW')
  await original.waitFor({ state: 'detached' })
  await page.locator('.tiptap:visible').first().click()
  await press('Meta+Shift+KeyT')
  await original.waitFor()
  await page.locator('.tab-title', { hasText: '未命名' }).last().click()
  await page.locator('.tiptap:visible', { hasText: 'retained draft' }).waitFor()
  console.log('PASS Control-Tab, close and reopen in Markdown')
  await press('Meta+KeyR')
  await press('Meta+KeyT')
  await focused('.xterm-helper-textarea')
  const count = () => page.locator('.tab-strip .tab').count()
  await page.keyboard.type('pwd')
  await press('Enter')
  await page.waitForFunction(
    (path) =>
      [...document.querySelectorAll('.xterm-rows>div')]
        .map((x) => x.textContent.trim())
        .join('')
        .includes(path),
    workspace,
  )
  console.log('PASS interactive shell working directory')
  const n = await count()
  await press('Control+Shift+Backquote')
  await waitFor(async () => (await count()) === n + 1, 'second terminal')
  await focused('.xterm-helper-textarea')
  await press('Control+Backquote')
  await focused('.tiptap')
  assert.match(await page.locator('.tiptap:visible').first().innerText(), /retained draft/)
  await press('Control+Backquote')
  await focused('.xterm-helper-textarea')
  assert.equal(await count(), n + 1)
  console.log('PASS independent terminal tabs and round trip to unsaved editor')
  await createFromTabMenu(page, '网页')
  await focused('.url-input')
  const input = page.locator('.url-input:visible').first()
  await input.fill('http://127.0.0.1:' + server.address().port + '/')
  await input.press('Enter')
  await page.locator('.tab.active .tab-title', { hasText: 'KeyboardFixture' }).first().waitFor()
  let browserId = await page.evaluate(() => window.cclinkStudio.browser.getActiveViewId())
  const diagnostics = () =>
    page.evaluate((id) => window.cclinkStudio.browser.getRuntimeDiagnostics(id), browserId)
  const healthy = async () => {
    const { fitWidth, viewState } = await diagnostics()
    return (
      viewState?.zoomFactor === 1 &&
      fitWidth?.actualVisualScale === 1 &&
      fitWidth.actualZoomFactor === 1
    )
  }
  await waitFor(healthy, 'initial wide page zoom')
  const initial = await diagnostics()
  await app.evaluate(
    ({ webContents }, id) =>
      webContents.fromId(id).executeJavaScript('document.querySelector("a").click()'),
    initial.webContentsId,
  )
  await waitFor(
    async () => (await diagnostics()).visibleUrl?.endsWith('#later') && (await healthy()),
    'in-page navigation',
  )
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.isVisible())
    const [, h] = win.getSize()
    win.setSize(1100, h)
  })
  await waitFor(
    async () =>
      (await diagnostics()).fitWidth?.paneWidth !== initial.fitWidth.paneWidth && (await healthy()),
    'pane resized',
  )
  const narrow = await diagnostics()
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.isVisible())
    const [, h] = win.getSize()
    win.setSize(1540, h)
  })
  await waitFor(
    async () =>
      (await diagnostics()).fitWidth?.paneWidth > narrow.fitWidth.paneWidth && (await healthy()),
    'pane widened',
  )
  console.log(
    'PASS in-page navigation and pane resize',
    narrow.fitWidth.paneWidth,
    (await diagnostics()).fitWidth.paneWidth,
  )
  await page.evaluate((id) => window.cclinkStudio.browser.setZoom(id, 0.3), browserId)
  await waitFor(async () => (await diagnostics()).viewState?.zoomFactor === 0.3, 'manual zoom')
  await nativeKey('0')
  await waitFor(healthy, 'web zoom reset')
  console.log('PASS wide page and manual 30% reset')
  const before = loads
  await nativeKey('R')
  await waitFor(() => loads > before, 'native web reload')
  await nativeKey('L')
  await focused('.url-input')
  assert.equal(loads, before + 1)
  const total = await count()
  await press('Meta+KeyT')
  await waitFor(async () => (await count()) === total + 1, 'address bar new tab')
  await focused('.url-input')
  await press('Meta+KeyW')
  await waitFor(async () => (await count()) === total, 'close')
  await page.locator('.tab.active .tab-title', { hasText: 'KeyboardFixture' }).first().waitFor()
  await nativeKey('T')
  await waitFor(async () => (await count()) === total + 1, 'native web new tab')
  await focused('.url-input')
  assert.equal(await page.evaluate(() => window.__shortcutSmoke), true)
  console.log('PASS native WebContentsView and address bar, no workbench reload')
  await press('Meta+KeyW')
  await page.locator('.tab.active .tab-title', { hasText: 'KeyboardFixture' }).first().waitFor()
  await waitFor(healthy, 'before restart')
  await stop()
  await launch()
  assert.equal(await setting('macShortcutLayout'), 'standard')
  assert.equal(await setting('macNewTabTarget'), 'terminal')
  const restored = page.locator('.tab-title', { hasText: 'KeyboardFixture' }).first()
  await restored.waitFor()
  await restored.click()
  await waitFor(async () => {
    browserId = await page.evaluate(() => window.cclinkStudio.browser.getActiveViewId())
    return browserId && (await healthy())
  }, 'restored web zoom')
  console.log('PASS shortcut preferences and zoom persisted after restart')
} catch (e) {
  if (page && !page.isClosed())
    console.error(
      await page
        .evaluate(() => ({
          visible: document.body.innerText.slice(-215),
          focus: document.hasFocus(),
          selection: document.getSelection()?.toString().slice(0, 90),
          anchor: document.getSelection()?.anchorNode?.textContent?.slice(0, 50),
          editor: document.querySelector('.tiptap')?.outerHTML.slice(0, 150),
          active: document.activeElement?.className,
          tabs: [...document.querySelectorAll('.tab-title')].map((x) => x.innerText),
          messages: [
            ...document.querySelectorAll('[role="alert"],.toast,.keybindings-message'),
          ].map((x) => x.innerText),
        }))
        .catch(() => null),
    )
  throw e
} finally {
  await stop()
  server.close()
  await renderer?.close()
  await rm(root, { recursive: true, force: true })
}
