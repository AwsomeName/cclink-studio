import { selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-project-hub-links-')))
console.log(root)
let s
try {
  s = await makeHome(root, 'test', { browserAutomationMode: 'legacy-cdp' })
  const project = join(s.home, 'sample-app')
  const source = join(root, 'hub')
  await mkdir(project)
  await mkdir(join(source, 'projects'), { recursive: true })
  await mkdir(join(source, 'changes'))
  await writeFile(
    join(source, 'projects', 'registry.json'),
    JSON.stringify({
      projects: [{ id: 'reports', repo: 'demo/reports', scope: '报表导出', state: 'active' }],
    }),
  )
  const page = await s.launch({ HOME: s.home, GH_CONFIG_DIR: join(s.home, 'empty-gh') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('新建或打开项目').waitFor()
  if (await button('关闭首次使用').isVisible()) await button('关闭首次使用').click()
  await s.pickDirectory(project)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /从本地文件夹打开已有项目/ }).click()
  const active = page.locator('[data-project-path="' + project + '"][aria-current="page"]')
  await active.waitFor()
  await page.locator('.workbench .tab.active').first().waitFor()
  // Serve a fixture inside each real Electron session. An ordinary project and the fixed Hub must use separate site drafts.
  await s.app.evaluate(({ app }) => {
    const seen = new WeakSet()
    app.on('web-contents-created', (_, contents) => {
      const session = contents.session
      if (seen.has(session)) return
      seen.add(session)
      session.protocol.handle('https', (req) => {
        return new Response(
          '<title>Repo</title><body><script>' +
            (req.url.endsWith('/demo/seed') ? 'localStorage.setItem("account","tester");' : '') +
            'document.body.innerText=localStorage.getItem("account")||"signed out"</script>',
          { headers: { 'content-type': 'text/html' } },
        )
      })
    })
  })
  const tabs = () =>
    page
      .locator('.workbench .tab')
      .evaluateAll((list) =>
        list.map((e) => [e.dataset.workbenchTabId, e.classList.contains('active')]),
      )
  async function verifyAccount(path, expected = 'tester') {
    for (let i = 0; i < 100; i++) {
      const label = await s.app.evaluate(async ({ BrowserWindow }, url) => {
        const children = BrowserWindow.getAllWindows()[0].contentView.children
        const view = children.find(
          (v) => v.webContents?.getURL() === url && v.getVisible() && v.getBounds().width > 0,
        )
        return view?.webContents.executeJavaScript('document.body?.innerText')
      }, 'https://github.com/demo/' + path)
      if (label) {
        assert.equal(label, expected)
        return
      }
      await delay(100)
    }
    throw new Error('No visible authenticated browser view for ' + path)
  }
  await selectCapability(page, '浏览器')
  await page.locator('.browser-new-tab').waitFor()
  const addr = page.locator('input.url-input')
  await addr.fill('https://github.com/demo/seed')
  await addr.press('Enter')
  await verifyAccount('seed')
  const original = await tabs()
  await selectCapability(page, '文件')
  const files = page.locator('.activity-panel[data-panel="files"]')
  await files.waitFor()
  const hub = button('项目管理')
  await hub.click()
  await s.pickDirectory(source)
  const panel = page.locator('.project-hub')
  await panel.getByText('选择汇总目录').click()
  const link = page.locator('.hub-card').getByRole('button', { name: 'GitHub', exact: true })
  await link.waitFor()
  await panel.getByRole('searchbox').fill('reports')
  const home = await tabs()
  assert.equal(home.length, 1)
  await link.click()
  await addr.waitFor()
  await verifyAccount('reports', 'signed out')
  assert.equal((await tabs()).length, 2)
  assert.equal(await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
  await page.locator('.workbench .tab.active .tab-close').click()
  await link.waitFor()
  assert.equal(await panel.getByRole('searchbox').inputValue(), 'reports')
  assert.deepEqual(await tabs(), home)
  await page.locator('.hub-card-body').first().click()
  await page.locator('.hub-detail-tabs').waitFor()
  const detail = await tabs()
  assert.equal(detail.length, 2)
  await panel.getByRole('button', { name: 'GitHub', exact: true }).click()
  // Closing the last unsaved tab discards its site draft. Sign into this one once.
  await verifyAccount('reports', 'signed out')
  await s.app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
      (v) => v.webContents?.getURL() === 'https://github.com/demo/reports' && v.getVisible(),
    )
    await view.webContents.executeJavaScript(
      'localStorage.setItem("account","hub-tester");document.body.innerText=localStorage.getItem("account")',
    )
  })
  await verifyAccount('reports', 'hub-tester')
  assert.equal(await hub.getAttribute('aria-current'), 'page')
  const withWeb = await tabs()
  assert.equal(withWeb.length, 3)
  await page.locator('.workbench .tab.active').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '固定标签', exact: true }).waitFor()
  assert.equal(await page.getByRole('menuitem', { name: /发送到.*会话/ }).count(), 0)
  await page.keyboard.press('Escape')
  assert.deepEqual(
    withWeb.slice(0, 2).map((t) => t[0]),
    detail.map((t) => t[0]),
  )
  await page.locator('[data-workbench-tab-id="' + detail[1][0] + '"]').click()
  await page.locator('.hub-detail-tabs').waitFor()
  await button('返回工作台').click()
  await active.waitFor()
  await files.waitFor()
  await verifyAccount('seed')
  assert.deepEqual(await tabs(), original)
  await page.locator('.workbench .tab.active').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '发送到当前会话', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await hub.click()
  await page.locator('.hub-detail-tabs').waitFor()
  assert.deepEqual((await tabs()).slice(0, 2), detail)
  await page.locator('[data-workbench-tab-id="' + withWeb[2][0] + '"]').click()
  await verifyAccount('reports', 'hub-tester')
  assert.deepEqual(await tabs(), withWeb)
  console.log(
    'PASS: shared Workbench, isolated site drafts, close, project selection and hub detail return',
  )
} catch (error) {
  console.log(
    (
      await s?.page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 550),
  )
  throw error
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
