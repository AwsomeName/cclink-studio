import { createServer } from 'node:http'
import { makeHome } from './diary-acceptance-lib.mjs'
import { selectHosting, selectCapability } from './sidebar-entry-lib.mjs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

await mkdir('.cache', { recursive: true })
const server = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' })
  res.end('<title>URL preview</title>')
})
const dir = await mkdtemp(resolve('.cache/frontend-hosting-'))
const s = await makeHome(dir, 'frontend', {
  browserAutomationMode: 'legacy-cdp',
  background: true,
  launchTimeout: 90000,
})
try {
  const root = join(s.home, 'project')
  await mkdir(root)
  let page = await s.launch()
  page.setDefaultTimeout(40000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('新建或打开项目').waitFor()
  if (await button('关闭首次使用').isVisible()) await button('关闭首次使用').click()
  await s.pickDirectory(root)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page.locator('.project-strip-item.active[data-project-path="' + root + '"]').waitFor()
  await selectHosting(page, 'frontend')
  await page.locator('.hosting-landing').getByRole('button', { name: '新建 HTML' }).waitFor()
  assert.equal(await page.locator('.hosting-landing button').count(), 3)
  await page
    .locator('.hosting-sidebar')
    .getByRole('button', { name: '＋ 添加', exact: true })
    .click()
  await page.locator('.hosting-sidebar').getByText('新建 HTML', { exact: true }).click()
  await page.getByLabel('页面地址', { exact: true }).fill('web/demo.html')
  await button('创建并预览').click()
  await button('源码').waitFor()
  const agent = () =>
    page.locator('.bound-video-title').filter({ hasText: /demo.html.*web\/demo.html/ })
  await agent().waitFor()
  const tabId = () =>
    page.locator('.tab.active[data-workbench-tab-id]').first().getAttribute('data-workbench-tab-id')
  const id = await tabId()
  await page
    .locator('.frontend-sidebar')
    .getByRole('button', { name: 'demo.html', exact: true })
    .click()
  assert.equal(await tabId(), id)
  const measure = async (narrow = false, manual = false) => {
    let facts
    for (let n = 0; n < 100; n++) {
      facts = await s.app.evaluate(async ({ webContents }) => {
        const wc = webContents
          .getAllWebContents()
          .find((w) => w.getURL().includes('/web/demo.html'))
        if (!wc) return
        return {
          zoom: wc.getZoomFactor(),
          ...(await wc.executeJavaScript(
            '({width:innerWidth,scale:visualViewport.scale,title:document.title})',
          )),
        }
      })
      if (
        facts?.zoom === (manual ? 0.3 : 1) &&
        facts.scale === 1 &&
        (narrow ? facts.width === 390 : facts.width > 390)
      )
        return facts
      await delay(150)
    }
    throw Error('viewport ' + JSON.stringify(facts))
  }
  await measure()
  await button('源码').click()
  const editor = page.locator('.source-text-editor textarea').first()
  await editor.waitFor()
  assert.notEqual(await tabId(), id)
  await editor.fill(
    '<!doctype html><title>saved</title><body><a href="#test">demo</a><div style="width:2110px">overflow</div></body>',
  )
  await button('用浏览器预览').click()
  await button('窄屏').waitFor()
  assert.equal(await tabId(), id)
  assert.match(await readFile(join(root, 'web/demo.html'), 'utf8'), /saved/)
  await button('窄屏').click()
  assert.equal((await measure(true)).title, 'saved')
  await s.app.evaluate(async ({ webContents }) =>
    webContents
      .getAllWebContents()
      .find((w) => w.getURL().includes('/web/demo.html'))
      .executeJavaScript("location.hash='test'"),
  )
  await delay(1200)
  await measure(true)
  await button('桌面').click()
  await measure()
  await page.evaluate((id) => window.cclinkStudio.browser.setZoom(id, 0.3), id)
  await measure(false, true)
  await page.evaluate((id) => window.cclinkStudio.browser.fitWidth(id), id)
  await delay(1200)
  await measure()
  await s.close()
  page = await s.launch()
  await page
    .locator('.frontend-sidebar')
    .getByRole('button', { name: 'demo.html', exact: true })
    .waitFor({ timeout: 40000 })
  await agent().waitFor()
  await measure()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  await page
    .locator('.hosting-sidebar')
    .getByRole('button', { name: '＋ 添加', exact: true })
    .click()
  await page.locator('.hosting-sidebar').getByText('添加网址', { exact: true }).click()
  const address = page.getByLabel('页面地址', { exact: true })
  await address.fill(origin + '/one?test=private#fragment')
  await page.getByLabel('页面名称', { exact: true }).fill('登记测试')
  await button('保存登记').click()
  const registered = page
    .locator('.hosting-sidebar')
    .getByRole('button', { name: '登记测试', exact: true })
  await registered.click()
  const header = page.locator('.bound-video-title')
  await header.filter({ hasText: origin + '/one' }).waitFor()
  assert.doesNotMatch(await header.innerText(), /private|fragment/)
  assert.equal(await registered.getAttribute('title'), origin + '/one')
  const first = await tabId()
  await registered.click()
  assert.equal(await tabId(), first)
  await button('更多操作 登记测试').click()
  await page.getByRole('menuitem', { name: '编辑', exact: true }).click()
  await address.fill(origin + '/two')
  await button('保存登记').click()
  await address.waitFor({ state: 'detached' })
  await registered.click()
  await header.filter({ hasText: origin + '/two' }).waitFor()
  assert.notEqual(await tabId(), first)
  await registered.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '移除登记', exact: true }).click()
  await registered.waitFor({ state: 'detached' })
  await header.waitFor({ state: 'detached' })
  assert.match(await readFile(join(root, 'web/demo.html'), 'utf8'), /saved/)
  const discovered = join(s.home, 'discovered')
  await mkdir(discovered)
  const shots = resolve('.cache/agent-artifacts/frontend-pure-html')
  await mkdir(shots, { recursive: true })
  for (let i = 0; i < 220; i++) {
    const folder = join(discovered, '示例', String(i))
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'index.html'), '<title>示例</title>')
  }
  for (const path of ['舵机调研/科普图解', '产品页', '手册']) {
    await mkdir(join(discovered, path), { recursive: true })
    await writeFile(
      join(discovered, path, 'index.html'),
      `<!doctype html><html lang="zh"><meta charset="utf-8">
<title>舵机调研</title>
<style>body { margin: 10%; color: #18324a; font-family: system-ui; background: #f3faf9 }
small { color: #147b70 } input { accent-color: #147b70; width: 100% }</style>
<small>关节实验室　/　科普图解</small>
<h1>一颗关节，怎么动？</h1>
<p>拖动滑块，设置舵机的目标转角。</p>
<input type="range" max="180" oninput="angle.value=this.value+'°'">
<output id="angle">90°</output></html>`,
    )
  }
  await writeFile(join(discovered, '手册', '接线指南.html'), '<h1>接线指南</h1>')
  await s.pickDirectory(discovered)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page.locator('.project-strip-item.active[data-project-path="' + discovered + '"]').waitFor()
  await selectHosting(page, 'frontend')
  const sidebar = page.locator('.frontend-sidebar')
  const items = sidebar.locator('.hosting-item')
  const manifest = join(discovered, '.cclink-studio/frontends.json')
  await page.locator('.hosting-landing').getByText('新建 HTML').waitFor()
  assert.equal(await items.count(), 0)
  await page.screenshot({ scale: 'css', path: join(shots, 'frontend-empty.png') })
  const fromTree = async () => {
    await selectCapability(page, '文件')
    const row = (name) => page.locator('.file-tree-item').getByText(name, { exact: true }).first()
    if (!(await row('科普图解').isVisible())) await row('舵机调研').click()
    const target = page.locator('.file-tree-item[title$="舵机调研/科普图解/index.html"]')
    if (!(await target.isVisible())) await row('科普图解').click()
    await target.click()
    await page.locator('.tab.active .tab-title').filter({ hasText: 'index.html' }).first().waitFor()
    await page
      .locator('.tab-title')
      .filter({ hasText: /^前端$/ })
      .waitFor({ state: 'detached' })
    await selectHosting(page, 'frontend')
    await sidebar.getByRole('button', { name: '固定 index.html' }).waitFor()
    await button('源码').waitFor()
    await header.filter({ hasText: '舵机调研/科普图解/index.html' }).waitFor()
  }
  await fromTree()
  const localId = await tabId()
  await selectHosting(page, 'frontend')
  await items.first().click()
  assert.equal(await tabId(), localId)
  assert.equal(await page.locator('.tab-title').getByText('前端', { exact: true }).count(), 0)
  await assert.rejects(readFile(manifest), { code: 'ENOENT' })
  await page.locator('.tab.active .tab-close').first().click()
  await items.first().waitFor({ state: 'detached' })
  await assert.rejects(readFile(manifest), { code: 'ENOENT' })
  await selectHosting(page, 'frontend')
  await page.locator('.hosting-landing').getByText('选择项目已有 HTML').click()
  const picker = page.getByRole('dialog', { name: '选择项目已有 HTML' })
  await picker.getByText('示例/219/index.html', { exact: true }).waitFor()
  assert.equal(await picker.getByRole('checkbox').count(), 224)
  await picker.getByRole('searchbox').fill('手册/')
  await picker.getByText('手册/接线指南.html').click()
  await picker.getByText('手册/index.html').click()
  await page.screenshot({ scale: 'css', path: join(shots, 'frontend-empty-and-picker.png') })
  await picker.getByRole('searchbox').fill('产品页')
  await picker.getByText('产品页/index.html').click()
  await picker.getByText('添加所选').click()
  await picker.waitFor({ state: 'detached' })
  await button('源码').waitFor()
  assert.equal(await items.count(), 3)
  await page.locator('.tab.active .tab-close').first().click()
  await selectHosting(page, 'frontend')
  await header.filter({ hasText: '手册/接线指南.html' }).waitFor()
  assert.equal(
    await page
      .locator('.tab-title')
      .filter({ hasText: /^前端$/ })
      .count(),
    0,
  )
  await sidebar.getByText('＋ 添加').click()
  await sidebar.getByText('添加网址', { exact: true }).click()
  await address.fill(origin + '/docs?test=private#fragment')
  await page.getByLabel('页面名称', { exact: true }).fill('舵机在线文档')
  await button('保存登记').click()
  await header.filter({ hasText: origin + '/docs' }).waitFor()
  await page.locator('.tab.active .tab-close').first().click()
  await fromTree()
  assert.equal(await items.count(), 5)
  const activeRow = items.first()
  assert.equal(await activeRow.getAttribute('title'), '舵机调研/科普图解/index.html')
  assert.equal(await activeRow.getAttribute('aria-pressed'), 'true')
  assert.equal(await items.locator('em').count(), 0)
  assert.ok((await activeRow.boundingBox()).height <= 30)
  assert.doesNotMatch(await sidebar.innerText(), /示例|新建自定义应用|原版管理端|发版测试清单/)
  assert.equal(JSON.parse(await readFile(manifest, 'utf8')).entries.length, 4)
  await button('源码').click()
  await page.locator('.source-text-editor textarea').first().waitFor()
  assert.equal(await items.count(), 5)
  const shot = (name) => page.screenshot({ scale: 'css', path: join(shots, name + '.png') })
  await page.locator('.agent-input[data-placeholder*="index.html"]:visible').first().waitFor()
  await shot('frontend-clean-many-html')
  const before = await activeRow.boundingBox()
  await sidebar.getByText('＋ 添加').click()
  await sidebar.getByText('选择项目已有 HTML').waitFor()
  assert.deepEqual(await activeRow.boundingBox(), before)
  await shot('frontend-add-popover')
  await page.keyboard.press('Escape')
  await sidebar.getByRole('button', { name: '固定 index.html' }).click()
  await sidebar.locator('.frontend-pin').waitFor({ state: 'detached' })
  assert.equal(JSON.parse(await readFile(manifest, 'utf8')).entries.length, 5)
  assert.equal(await items.count(), 5)
  console.log(
    'PASS 224 HTML, empty actions, search and multi-select, temporary tab cleanup, single-line rows, floating menu, pin, tab reuse',
  )
  console.log('PASS URL register, reuse, redaction, update, remove without deleting HTML')
  console.log(
    'PASS frontend creation, bound context, dual tabs, saved preview, narrow 390, navigation, desktop, manual 30% to fit, restart',
  )
} catch (e) {
  console.error(
    (
      await s.page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 1800),
  )
  throw e
} finally {
  server.close()
  await s.close()
  await rm(dir, { force: true, recursive: true })
}
