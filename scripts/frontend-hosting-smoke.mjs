import { createServer } from 'node:http'
import { makeHome } from './diary-acceptance-lib.mjs'
import { selectHosting } from './sidebar-entry-lib.mjs'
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
  assert.equal(await page.locator('.hosting-landing button').count(), 2)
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
  await button('web/demo.html').click()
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
  await button('web/demo.html').waitFor({ timeout: 40000 })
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
  await writeFile(join(discovered, 'index.html'), '<title>Local page</title><h1>Local page</h1>')
  await s.pickDirectory(discovered)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page.locator('.project-strip-item.active[data-project-path="' + discovered + '"]').waitFor()
  await selectHosting(page, 'frontend')
  await button('源码').waitFor()
  const localId = await tabId()
  await button('index.html').click()
  assert.equal(await tabId(), localId)
  assert.equal(await page.locator('.hosting-landing').count(), 0)
  await assert.rejects(readFile(join(discovered, '.cclink-studio/frontends.json')), {
    code: 'ENOENT',
  })
  console.log('PASS empty actions, automatic HTML discovery and tab reuse without registration')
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
