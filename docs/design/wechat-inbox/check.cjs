const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
async function run() {
  const tmp = fs.mkdtempSync('/private/tmp/studio-inbox-check-')
  console.log(tmp)
  let browser
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true, downloadsPath: tmp })
    const page = await browser.newPage({ viewport: { width: 1220, height: 780 } })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route(/^https?:/, (r) => {
      errors.push('external request')
      return r.abort()
    })
    page.setDefaultTimeout(5000)
    await page.goto(pathToFileURL(path.join(__dirname, 'index.html')).href)
    const click = (s) => page.locator(s).click()
    const text = (s) => page.locator(s).innerText()
    assert.match(await text('#state'), /7 条消息/)
    await click('#pause')
    await click('#burst')
    assert.match(await text('#state'), /7 条消息/)
    await click('#pause')
    assert.match(await text('#state'), /108 条消息/)
    assert.equal(await page.locator('#thread p').count(), 105)
    assert.equal(await page.getByText('收到', { exact: true }).count(), 2)
    await page.fill('#draft', '只给第一组')
    await click('[data-tab=group]')
    await page.locator('#list button').nth(1).click()
    assert.equal(await page.inputValue('#draft'), '')
    await page.locator('#list button').first().click()
    assert.equal(await page.inputValue('#draft'), '只给第一组')
    await page.fill('#search', '交期')
    assert.equal(await page.locator('#thread p').count(), 1)
    await page.fill('#search', '')
    await click('[data-tab=friend]')
    await page.locator('#list button').last().click()
    assert.match(await text('#thread'), /暂无历史/)
    const download = page.waitForEvent('download')
    await click('#sample')
    const p = path.join(tmp, 'input.json')
    await (await download).saveAs(p)
    const doc = JSON.parse(fs.readFileSync(p))
    await page.locator('#picker').setInputFiles(p)
    await page.waitForFunction(() => document.querySelector('#source').innerText.includes('单次'))
    assert.equal(await page.inputValue('#draft'), '')
    // Supply only the test fixture as a file handle. No browser permission dialog is automated.
    await page.exposeFunction('readFixture', () => fs.readFileSync(p, 'utf8'))
    await page.evaluate(() => {
      window.showOpenFilePicker = async () => [
        { getFile: async () => new File([await window.readFixture()], 'sample.json') },
      ]
    })
    await click('#choose')
    await page.waitForFunction(() =>
      document.querySelector('#source').innerText.includes('每 2 秒'),
    )
    const save = () => fs.writeFileSync(p, JSON.stringify(doc))
    const extra = { ...doc.messages[0], id: 'x', text: '<img onerror=alert(42)>新消息' }
    doc.messages.push(extra, extra)
    save()
    await page.waitForFunction(() =>
      document.querySelector('#state').innerText.includes('8 条消息'),
    )
    assert.match(await text('#state'), /排除 1 条/)
    assert.equal(await page.locator('img').count(), 0)
    assert.match(await text('#thread'), /新消息/)
    fs.writeFileSync(p, '{')
    await page.waitForFunction(() =>
      document.querySelector('#state').innerText.includes('更新失败'),
    )
    assert.match(await text('#thread'), /新消息/)
    doc.account = 'different'
    save()
    await page.waitForFunction(() =>
      document.querySelector('#notice').innerText.includes('身份变化'),
    )
    assert.equal(await page.locator('#list button').count(), 0)
    await click('#reset')
    for (const width of [390, 870, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    assert.deepEqual(errors, [])
    console.log(
      'PASS: 101 on resume, same-second records, room draft isolation, search, silent contact, file import, polling (test handle), deduplication, escape, invalid JSON, identity reset, layout, no HTTP(S)',
    )
  } finally {
    await browser?.close()
    fs.rmSync(tmp, { recursive: true, force: true })
    assert.ok(!fs.existsSync(tmp))
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
