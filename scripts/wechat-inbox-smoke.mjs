// Real Electron, disposable workspace and synthetic IPC results. Never run wx or install a component.
import { selectCapability } from './sidebar-entry-lib.mjs'
import { createRequire } from 'node:module'
import { seedWorkspaceProfile } from './smoke-workspace-profile.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

await mkdir('.cache', { recursive: true })
const root = await mkdtemp(resolve('.cache/inbox-check-'))
console.log('Temporary directory', root)
let session
try {
  process.env.DIARY_BUILD = join(root, 'build')
  execFileSync(
    resolve('node_modules/.bin/electron-vite'),
    ['build', '--outDir', process.env.DIARY_BUILD],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  )
  session = await makeHome(root, 'studio', { browserAutomationMode: 'legacy-cdp' })
  const project = join(session.home, 'project')
  await mkdir(project)
  await writeFile(join(project, 'fixture.md'), '# Preview fixture')
  // An existing shortcut can point at a regular project without creating company data.
  const company = join(session.home, 'company')
  const projectId = randomUUID()
  await mkdir(join(company, '.cclink-studio'), { recursive: true })
  await writeFile(
    join(company, '.cclink-studio', 'project.json'),
    JSON.stringify({ version: 1, projectId, createdAt: Date.now() }),
  )
  await seedWorkspaceProfile(session.profile, project, {
    version: 1,
    personal: null,
    legacyDefaultPath: '',
    company: { workspacePath: company, projectId, requireCompanyData: false },
  })
  const profile = join(session.profile, 'workspace-state.json')
  const data = JSON.parse(await readFile(profile, 'utf8'))
  const remoteRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'offline',
    workspaceId: 'fixture',
    path: '/fixture',
    label: '离线微信测试',
  }
  data.workspaces.global = {
    version: 1,
    workspaceId: 'global',
    ownerKey: null,
    workspaceKey: null,
    workspacePath: null,
    updatedAt: Date.now(),
    sections: {
      projectStrip: {
        version: 3,
        openProjectPaths: [project],
        openRemoteWorkspaceRefs: [remoteRef],
      },
    },
  }
  await writeFile(profile, JSON.stringify(data))
  const preferences = join(session.profile, 'settings.json')
  await writeFile(
    preferences,
    JSON.stringify({
      ...JSON.parse(await readFile(preferences, 'utf8')),
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: project,
      recentWorkspacePaths: [project],
      componentSetupPageSeenVersion: 99,
    }),
  )
  const page = await session.launch({
    HOME: session.home,
    CODEX_HOME: join(root, 'codex'),
    TMPDIR: root,
  })
  const local = page.locator(`.project-strip-item[data-project-path="${project}"]`)
  const fixed = (name) =>
    page.locator('.project-strip-spaces').getByRole('button', { name, exact: true })
  const active = (button) => button.and(page.locator('[aria-current="page"]')).waitFor()
  await active(local)
  page.on('pageerror', (error) => console.error('Renderer error', error.message))
  await session.app.evaluate(({ dialog }) => {
    dialog.wechatChooserRequests = 0
    dialog.showOpenDialog = async () => {
      dialog.wechatChooserRequests++
      return { canceled: true, filePaths: [] }
    }
  })
  const entry = page
    .locator('.app-topbar-right')
    .getByRole('button', { name: '个人微信', exact: true })
  const inbox = page.locator('#studio-wechat-page')
  const expired = await page.evaluate(
    (handle) => window.cclinkStudio.wechat.inbox({ action: 'sessions', handle }),
    randomUUID(),
  )
  assert.equal(expired.kind, 'error')
  assert.equal(expired.disconnected, true)
  const denied = await page.evaluate(() =>
    window.cclinkStudio.wechat.inbox({ action: 'connect', browse: true, path: '/bin/false' }),
  )
  assert.equal(denied.kind, 'error')
  assert.equal(await session.app.evaluate(({ dialog }) => dialog.wechatChooserRequests), 0)
  assert.equal(await page.locator('.wx-inbox article').count(), 0)
  const handle = randomUUID()
  await session.app.evaluate(({ ipcMain }, handle) => {
    const state = (ipcMain.wechatTest = {
      component: 'install',
      connected: false,
      connects: 0,
      disconnects: 0,
      fail: true,
    })
    ipcMain.removeHandler('wechat:inbox')
    ipcMain.handle('wechat:inbox', (_, q) => {
      if (q.action === 'inspect') return { kind: 'component', state: state.component }
      if (q.action === 'locate') return { kind: 'located', path: '/fixture/reader' }
      if (q.action === 'connect') {
        state.connects++
        state.connected = true
        return { kind: 'connected', handle }
      }
      if (!state.connected || q.handle !== handle) throw Error('unexpected handle')
      if (q.action === 'disconnect') {
        state.connected = false
        state.disconnects++
        return { kind: 'closed' }
      }
      if (q.action === 'sessions' || q.action === 'contacts') {
        if (state.fail) return { kind: 'error', message: '模拟读取失败' }
        return {
          kind: q.action,
          rows:
            q.action === 'contacts'
              ? []
              : [
                  {
                    id: 'fixture',
                    name: '模拟会话',
                    summary: '仅用于测试',
                    unread: 0,
                    time: 1,
                    group: false,
                  },
                ],
          warning: '',
        }
      }
      throw Error('unexpected query')
    })
    for (const operation of ['install', 'repair']) {
      const channel = 'runtime-components:' + operation + 'RuntimeResource'
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, () => {
        state.component = 'managed'
        return { success: true, status: { health: 'healthy' } }
      })
    }
  }, handle)
  const state = () => session.app.evaluate(({ ipcMain }) => ipcMain.wechatTest)
  const checkPage = async () => {
    await inbox.getByRole('button', { name: '前往设置', exact: true }).waitFor()
    assert.equal(await entry.getAttribute('aria-expanded'), 'true')
    assert.equal(await page.locator('.main-area:visible').count(), 0)
    assert.equal(await inbox.count(), 1)
    assert.equal(await page.locator('[data-workbench-tab-id]:visible').count(), 0)
  }
  const snapshot = () =>
    page
      .locator('[data-workbench-tab-id]')
      .evaluateAll((items) =>
        items.map((el) => [el.dataset.workbenchTabId, el.classList.contains('active')]),
      )
  await entry.waitFor()
  await fixed('我的空间').click()
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  await wizard.getByRole('button', { name: /导入本地日记/ }).click()
  await entry.click()
  await checkPage()
  assert.equal(await wizard.isVisible(), false)
  await inbox.getByRole('button', { name: '前往设置' }).click()
  await page.locator('.wx-settings').waitFor()
  await page.keyboard.press('Escape')
  await checkPage()
  await page.keyboard.press('Escape')
  await wizard.getByRole('button', { name: '返回欢迎页' }).click()
  assert.equal(await session.fixedRoot(), null)
  await firstUse(session)
  await entry.click()
  await checkPage()
  await entry.click()
  await local.click()
  await active(local)
  console.log('PASS first-use wizard, unfinished step preserved, My Space')

  assert.equal(
    await page.locator('#workspace-sidebar [aria-controls="studio-wechat-page"]').count(),
    0,
  )
  assert.ok(
    await entry.evaluate((button) => {
      const group = button.nextElementSibling
      return (
        group?.matches('.app-topbar-global-group') && !!group.querySelector('.app-topbar-settings')
      )
    }),
    'personal WeChat must immediately precede the global group containing Studio settings',
  )
  assert.match(await entry.getAttribute('title'), /未连接/)
  const nav = page.locator('[data-project-nav-button]')
  if ((await nav.getAttribute('aria-pressed')) !== 'true') await nav.click()
  await nav.click()
  const collapsed = page.locator('#workspace-sidebar.collapsed')
  await collapsed.waitFor({ state: 'attached' })
  await entry.click()
  await checkPage()
  await entry.click()
  await inbox.waitFor({ state: 'hidden' })
  assert.equal(await entry.getAttribute('aria-expanded'), 'false')
  assert.equal(await collapsed.count(), 1)
  await nav.click()
  await page.locator('.tab-create-plus-button:visible').first().click()
  const markdown = page.getByRole('menuitem', { name: 'Markdown', exact: true })
  await markdown.waitFor()
  assert.equal(await page.getByRole('menuitem', { name: '个人微信', exact: true }).count(), 0)
  await markdown.click()
  const editor = page.locator('.markdown-editor-wrapper .ProseMirror:visible').last()
  await editor.click()
  await page.keyboard.type('preserve this draft')
  const initial = await snapshot()
  assert.ok(initial.length)
  await entry.click()
  await checkPage()
  await inbox.getByRole('button', { name: '返回工作台', exact: true }).click()
  await editor.waitFor()
  assert.match(await editor.innerText(), /preserve this draft/)
  assert.deepEqual(await snapshot(), initial)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+p' : 'Control+Shift+p')
  await page.locator('.command-palette-text').fill('个人微信')
  await page.locator('.command-palette-label').filter({ hasText: '个人微信' }).first().click()
  await checkPage()
  await page.keyboard.press('Escape')
  await inbox.waitFor({ state: 'hidden' })
  await editor.waitFor()
  assert.match(await editor.innerText(), /preserve this draft/)
  assert.deepEqual(await snapshot(), initial)
  await entry.click()
  await checkPage()
  await inbox.getByRole('button', { name: '前往设置', exact: true }).click()
  const settings = page.locator('.settings-content[data-section="personal-wechat"]')
  const checkSettings = async () => {
    await settings.getByRole('button', { name: '重新检查' }).waitFor()
    assert.equal(await settings.locator('input[type=file]').count(), 0)
    assert.equal(
      await settings.getByRole('button', { name: /选择程序|选择文件|选择 wx/ }).count(),
      0,
    )
    assert.equal(await settings.getByRole('status').innerText(), '未连接')
    assert.equal(await page.locator('.settings-nav-item.active').innerText(), '个人微信')
    assert.equal(await inbox.isVisible(), false)
  }
  await checkSettings()
  await settings.getByRole('button', { name: '重新检查' }).click()
  await checkSettings()
  await page.keyboard.press('Escape')
  await checkPage()
  await page.keyboard.press('Escape')
  await editor.waitFor()
  await page.locator('.app-topbar-settings').click()
  await page.locator('.settings-nav').getByRole('button', { name: '个人微信', exact: true }).click()
  await checkSettings()
  await page.getByPlaceholder('搜索设置', { exact: true }).fill('wechat')
  await page.locator('.settings-search-result').filter({ hasText: '个人微信' }).click()
  await checkSettings()
  await page
    .locator('.studio-settings-center-header')
    .getByRole('button', { name: '返回工作台' })
    .click()
  await editor.waitFor()
  assert.match(await editor.innerText(), /preserve this draft/)
  assert.deepEqual(await snapshot(), initial)
  console.log('PASS draft, tabs, command palette, toggle, Esc, settings and search')
  await page.locator('.app-topbar-settings').click()
  await page.locator('.settings-nav').getByRole('button', { name: '个人微信', exact: true }).click()
  const action = (name) => settings.getByRole('button', { name, exact: true })
  const guide = settings.locator('.wx-init-guide')
  const connected = async () => {
    await page.locator('.wx-entry[data-state="已连接"]').waitFor()
    assert.deepEqual(await state(), {
      component: 'managed',
      connects: 1,
      disconnects: 0,
      connected: true,
      fail: false,
    })
  }
  await action('下载组件').click()
  await settings.locator('.wx-risk-confirm').click()
  await guide.waitFor()
  assert.equal(await settings.getByRole('status').innerText(), '已下载')
  assert.equal((await state()).connects, 0)
  await session.app.evaluate(({ ipcMain }) => {
    ipcMain.wechatTest.component = 'repair'
  })
  await action('重新检查').click()
  await action('修复组件').click()
  await settings.locator('.wx-risk-confirm').click()
  await guide.waitFor()
  assert.equal((await state()).connects, 0)
  await action('连接微信').click()
  await action('重试读取').waitFor()
  await guide.waitFor()
  await session.app.evaluate(({ ipcMain }) => {
    ipcMain.wechatTest.fail = false
  })
  await action('重试读取').click()
  await connected()
  await guide.waitFor({ state: 'hidden' })
  await action('打开收件箱').click()
  const checkConnectedPage = async () => {
    await inbox.getByText('模拟会话', { exact: true }).first().waitFor()
    await connected()
  }
  await checkConnectedPage()
  await page.keyboard.press('Escape')
  await editor.waitFor()
  assert.match(await editor.innerText(), /preserve this draft/)
  assert.deepEqual(await snapshot(), initial)
  console.log(
    'PASS simulated download, manual connection, failure guidance, retry, connected inbox and draft',
  )
  // A direct project click over Settings must not race a restore of the old project.
  await page.locator('.app-topbar-settings').click()
  await action('打开收件箱').click()
  await checkConnectedPage()
  await fixed('我的空间').click()
  await active(fixed('我的空间'))
  await inbox.waitFor({ state: 'hidden' })
  await connected()
  for (const button of ['.app-topbar-settings', '.app-topbar-memory']) {
    await page.locator(button).click()
    await page.locator(button + '[aria-expanded="true"]').waitFor()
    await page
      .locator(button === '.app-topbar-settings' ? '.settings-content' : '#studio-memory-page')
      .waitFor()
    await entry.click()
    await checkConnectedPage()
    await entry.click()
    await active(fixed('我的空间'))
    await connected()
  }
  for (const name of ['我的公司', '项目管理', '主机']) {
    await fixed(name).click()
    await active(fixed(name))
    await entry.click()
    await checkConnectedPage()
    await entry.click()
    await inbox.waitFor({ state: 'hidden' })
    await connected()
  }
  console.log('PASS settings, memory, hub, hosts and company')
  const remote = page
    .locator('.project-strip-remote-item .project-strip-item')
    .filter({ hasText: '离线微信测试' })
  await remote.click()
  await active(remote)
  await entry.click()
  await checkConnectedPage()
  await inbox.getByRole('button', { name: '管理连接' }).click()
  await action('打开收件箱').waitFor()
  await page.keyboard.press('Escape')
  await checkConnectedPage()
  await page.keyboard.press('Escape')
  await active(remote)
  await page.locator('.app-topbar-settings').click()
  await page.locator('.settings-content').waitFor()
  await entry.click()
  await checkConnectedPage()
  await entry.click()
  await active(remote)
  console.log('PASS offline remote entry and settings round trip')
  await local.click()
  await active(local)
  await connected()

  // Run the actual main-process reader on this same WebContents, independent of the IPC fake.
  // Only connect and observe release. The empty fixture is never executed.
  const bundle = join(root, 'reader.cjs')
  const executable = join(root, 'empty-reader')
  await writeFile(executable, '', { mode: 0o700 })
  const { build } = createRequire(createRequire(import.meta.url).resolve('vite'))('esbuild')
  await build({
    entryPoints: ['src/main/wechat/inbox.ts'],
    platform: 'node',
    bundle: true,
    external: ['electron'],
    outfile: bundle,
  })
  const reader = await session.app.evaluateHandle(
    async ({ dialog, BrowserWindow }, { bundle, executable }) => {
      const { InboxReader } = process.getBuiltinModule('module').createRequire(process.execPath)(
        bundle,
      )
      const sender = BrowserWindow.getAllWindows().find((win) =>
        win.webContents.getURL().includes('index.html'),
      ).webContents
      const probe = { releases: 0, subframes: 0, same: 0 }
      sender.on('did-start-navigation', (event) => {
        if (!event.isMainFrame) probe.subframes++
        if (event.isMainFrame && event.isSameDocument) probe.same++
      })
      const reader = new InboxReader({
        listRuntimeResources: () => [
          { componentId: 'wechat-readonly', activation: 'domain-managed', health: 'healthy' },
        ],
        acquireRuntimeResource: async () => ({
          files: { 'wechat-readonly': executable },
          release: () => {
            probe.releases++
          },
        }),
      })
      const original = dialog.showMessageBox
      try {
        dialog.showMessageBox = async () => ({ response: 1 })
        const result = await reader.request(sender, { action: 'connect' })
        if (result.kind !== 'connected') throw Error('Reader probe failed to connect')
      } finally {
        dialog.showMessageBox = original
      }
      return probe
    },
    { bundle, executable },
  )
  const file = page.locator('.file-tree-name').getByText('fixture.md', { exact: true })
  if (!(await file.isVisible())) await selectCapability(page, '文件')
  await file.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /预览微信格式/ }).click()
  await page.frameLocator('iframe.wechat-preview-body').getByText('Preview fixture').waitFor()
  await page.evaluate(() => {
    history.pushState(null, '', '#inbox-test')
  })
  const probe = await reader.jsonValue()
  assert.ok(probe.subframes > 0 && probe.same > 0, JSON.stringify(probe))
  assert.equal(probe.releases, 0)
  await entry.click()
  await checkConnectedPage()
  await inbox.getByRole('button', { name: '管理连接' }).click()
  await action('断开连接').click()
  assert.equal((await state()).disconnects, 0)
  await action('确认断开').click()
  await action('连接微信').waitFor()
  assert.equal((await state()).disconnects, 1)
  assert.equal(await entry.getAttribute('data-state'), '未连接')
  assert.equal(await inbox.getByText('模拟会话').count(), 0)
  await page.reload()
  assert.equal((await reader.jsonValue()).releases, 1)
  assert.doesNotMatch(await readFile(profile, 'utf8'), /模拟会话|仅用于测试/)
  await reader.dispose()
  console.log(
    'PASS actual InboxReader survives preview iframe and same-document navigation, expires on reload. Renderer disconnect clears inbox.',
  )
} catch (error) {
  console.error(
    (
      await session?.page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 1100),
  )
  throw error
} finally {
  try {
    // The disposable draft must not open a native save prompt on quit.
    if (session?.app && session.app.process().exitCode === null) {
      const closed = session.app.waitForEvent('close')
      await session.app.evaluate(({ app }) => {
        setImmediate(() => app.exit(0))
      })
      await closed
    }
  } finally {
    await rm(root, { recursive: true, force: true })
    assert.equal(await stat(root).catch(() => null), null)
  }
}
