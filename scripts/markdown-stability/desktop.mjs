// Local Electron only. No real workspace, system clipboard, user files or model calls.
import { selectCapability } from '../sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, mkdir, readFile, writeFile, rename, chmod, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { _electron } from 'playwright-core'
import executablePath from 'electron'
const repository = resolve(import.meta.dirname, '../..')
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-md-audit-')))
const home = join(root, 'home'),
  profile = join(root, 'profile'),
  workspace = join(home, 'workspace'),
  launcher = join(root, 'launch.cjs')
let app, page
const results = [],
  errors = []
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const disk = (name) => readFile(join(workspace, name), 'utf8')
const put = (name, text) => writeFile(join(workspace, name), text)
const editor = () => page.locator('.tiptap[contenteditable="true"]')
const tree = (name) => page.locator('.file-tree-name').getByText(name, { exact: true })
const openDoc = async (name) => {
  await tree(name).click()
  await editor().waitFor()
  await pause(300)
}
const check = async (id, fn) => {
  try {
    const detail = await fn()
    results.push({ id, status: 'PASS', detail })
  } catch (e) {
    results.push({
      id,
      status: e.code === 'ERR_ASSERTION' ? 'FAIL' : 'ERROR',
      detail: String(e).replaceAll(root, '<temp>').slice(0, 480),
    })
    process.exitCode = 1
  }
  console.log(JSON.stringify(results.at(-1)))
}
async function launch() {
  app = await _electron.launch({
    executablePath,
    args: [launcher],
    cwd: repository,
    env: {
      ...process.env,
      HOME: home,
      CFFIXED_USER_HOME: home,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      CLAUDE_CONFIG_DIR: join(root, 'cli'),
    },
    timeout: 45000,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(9000)
  page.on('pageerror', (err) => errors.push(String(err).replaceAll(root, '<temp>').slice(0, 220)))
  await page.waitForSelector('.main-window')
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  if (await wizard.isVisible()) {
    await wizard.getByRole('button', { name: '关闭首次使用' }).click()
    await wizard.waitFor({ state: 'detached' })
  }
  if (
    !(await tree('doc.md').isVisible()) &&
    !(await page.locator('.tab-title').getByText('crash.md', { exact: true }).count())
  ) {
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page
      .getByRole('button', { name: /新建.*打开/ })
      .first()
      .click()
    await page
      .getByRole('button', { name: /打开已有项目/ })
      .first()
      .click()
    await pause(1200)
  }
  if (
    !(await tree('doc.md').isVisible()) &&
    !(await page.locator('.tab-title').getByText('crash.md', { exact: true }).count())
  )
    await selectCapability(page, '文件')
}
async function shutdown(crash = false) {
  if (!app) return
  const child = app.process()
  const timer = setTimeout(() => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
  }, 8000)
  try {
    if (crash) {
      const ended = once(child, 'exit')
      child.kill('SIGKILL')
      await ended
    } else await app.close()
  } finally {
    clearTimeout(timer)
    app = null
  }
}
try {
  await mkdir(workspace, { recursive: true })
  await mkdir(profile)
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      // Playwright Electron needs a DevTools endpoint in this disposable profile.
      browserAutomationMode: 'legacy-cdp',
      componentSetupPageSeenVersion: 2,
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      claudeRuntimeSource: 'system',
      markdownAutoSave: true,
    }),
  )
  await writeFile(
    launcher,
    `const {app}=require('electron');app.setPath('home',${JSON.stringify(home)});app.setPath('documents',${JSON.stringify(home)});app.setAppPath(${JSON.stringify(repository)});require(${JSON.stringify(join(repository, 'out/main/index.js'))});`,
  )
  const docs = {
    'doc.md': 'first',
    'other.markdown': 'other',
    'crash.md': 'baseline',
    'delete.md': 'original',
    'conflict.md': 'original',
    'link.md': '[中文](<a b.md> "title")',
    'ref.md': '[名字][ref]\n\n[ref]: ./ref.md',
    'entity.md': '&copy; &amp; &#42; &lt;tag&gt;',
    'raw.md': '::: info\n内容\n:::',
  }
  for (const [name, text] of Object.entries(docs))
    await put(
      name,
      text + (['link.md', 'ref.md', 'entity.md', 'raw.md'].includes(name) ? '\n\nEND_MARK\n' : ''),
    )
  await launch()
  await check('E01', async () => {
    await openDoc('doc.md')
    await editor().fill('后台自动保存')
    await openDoc('other.markdown')
    await editor().fill('前台自动保存')
    await pause(2500)
    const pair = [(await disk('doc.md')).trim(), (await disk('other.markdown')).trim()]
    assert.deepEqual(pair, ['后台自动保存', '前台自动保存'])
    return pair
  })
  await check('E02', async () => {
    await openDoc('conflict.md')
    await editor().fill('本地未保存')
    await put('temp', '外部新版')
    await rename(join(workspace, 'temp'), join(workspace, 'conflict.md'))
    await pause(2200)
    assert.equal(await disk('conflict.md'), '外部新版')
    assert.match(await editor().innerText(), /本地未保存/)
    await page.locator('.markdown-conflict-banner').waitFor()
    await page.getByRole('button', { name: '重新载入', exact: true }).click()
    await editor().getByText('外部新版').waitFor()
    return 'local and disk retained until explicit reload'
  })
  await check('E03', async () => {
    await openDoc('doc.md')
    const prior = await disk('doc.md')
    await chmod(workspace, 0o500)
    try {
      await editor().fill('失败重试')
      await page.getByRole('button', { name: '重试保存', exact: true }).waitFor()
      assert.equal(await disk('doc.md'), prior)
      assert.match(await editor().innerText(), /失败重试/)
    } finally {
      await chmod(workspace, 0o700)
    }
    await page.getByRole('button', { name: '重试保存', exact: true }).click()
    await pause(900)
    assert.equal((await disk('doc.md')).trim(), '失败重试')
    return 'retry persisted'
  })
  await check('E04', async () => {
    await openDoc('delete.md')
    const offset = errors.length
    await rename(join(workspace, 'delete.md'), join(workspace, 'away.md'))
    await pause(1300)
    const warning = await page
      .locator('.markdown-conflict-banner,[role=alert],.toast')
      .allInnerTexts()
    assert.match(await editor().innerText(), /original/)
    assert.equal(errors.length, offset, JSON.stringify({ warning, errors: errors.slice(offset) }))
    assert.match(warning.join(' '), /删除|不存在|外部|找不到/)
    return warning
  })
  await page.locator('[title="Studio 设置"]').first().click()
  await page.getByText('编辑器', { exact: true }).first().click()
  const toggle = page
    .locator('.settings-row')
    .filter({ hasText: 'Markdown 自动保存' })
    .getByRole('switch')
  if ((await toggle.getAttribute('aria-checked')) === 'true') await toggle.click()
  await page.waitForFunction(
    async () => !(await window.cclinkStudio.settings.getAll()).markdownAutoSave,
    null,
    { timeout: 6000 },
  )
  await page.getByRole('button', { name: '返回工作台', exact: true }).click()
  for (const name of ['link.md', 'entity.md', 'ref.md', 'raw.md'])
    await check('E05-' + name, async () => {
      await openDoc(name)
      await editor().getByText('END_MARK').click()
      await page.keyboard.press('Meta+ArrowRight')
      await page.keyboard.insertText('改')
      await page.keyboard.press('Meta+s')
      await pause(750)
      const actual = await disk(name)
      const warning = await page.locator('.markdown-editor-wrapper [role=alert]').allInnerTexts()
      assert.equal(actual, docs[name] + '\n\nEND_MARK改\n', JSON.stringify({ actual, warning }))
      return actual
    })
  await check('E06', async () => {
    await openDoc('crash.md')
    await editor().fill('已输入未写回的正文')
    await pause(2500)
    assert.equal(await disk('crash.md'), 'baseline', 'precondition: autosave must be off')
    await shutdown(true)
    await put('crash.md', '退出期间外部版本')
    await launch()
    const tab = page.locator('.tab-title').getByText('crash.md', { exact: true })
    if (await tab.count()) await tab.first().click()
    else await openDoc('crash.md')
    await editor().waitFor()
    await pause(1250)
    const restored = await editor().innerText()
    assert.match(restored, /已输入未写回的正文/)
    const warningOnRestore = await page.locator('.markdown-conflict-banner').isVisible()
    await page.keyboard.press('Meta+s')
    await pause(800)
    assert.equal(await disk('crash.md'), '退出期间外部版本')
    assert.ok(await page.locator('.markdown-conflict-banner').isVisible())
    assert.ok(warningOnRestore, 'missing external-change warning before save')
    return { restored, warningOnRestore, protectedOnSave: true }
  })
} finally {
  console.log('RESULTS ' + JSON.stringify({ results, errors }))
  try {
    await shutdown()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
