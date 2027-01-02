// Real Electron: a whole-window crash must stay readable after reload and restart.
// Run `electron-vite build --outDir .cache/diary-build` first. Uses a disposable profile.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
import { closeFirstUseDialog } from './first-use-dialog.mjs'

const MARK = 'renderer-crash-smoke'
await mkdir(resolve('.cache'), { recursive: true })
const root = await mkdtemp(resolve('.cache/renderer-crash-'))
const s = await makeHome(root, 'studio', { browserAutomationMode: 'legacy-cdp', background: true })
const deadline = setTimeout(() => {
  console.error('FAIL 超过 60 秒')
  s.app?.process().kill('SIGKILL')
  process.exit(1)
}, 60_000)
try {
  let page = await s.launch()
  await closeFirstUseDialog(page)
  assert.deepEqual(
    await page.evaluate(() => window.cclinkStudio.diagnostics.getRendererErrors()),
    [],
  )

  // Break a method the title bar uses while rendering, then make the real UI render again.
  await page.evaluate((mark) => {
    Array.prototype.flatMap = () => {
      throw new TypeError(mark + ' token=smoke-secret')
    }
  }, MARK)
  await page.locator('.app-topbar-settings').click()
  await page.getByText('CCLink Studio 遇到了问题').waitFor()

  await page.getByRole('button', { name: '重新加载' }).click()
  await page.locator('.main-window').waitFor()
  const list = () => page.evaluate(() => window.cclinkStudio.diagnostics.getRendererErrors())
  const [entry] = await list()
  assert.equal(entry.area, '整个窗口')
  assert.match(entry.message, new RegExp(MARK))
  assert.ok(entry.stack && entry.componentStack)
  console.log('PASS 重新加载后仍可查')

  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer(),
  )
  const file = join(s.profile, 'renderer-errors.json')
  let saved = ''
  for (let i = 0; i < 50 && !saved.includes('process-gone'); i++) {
    await new Promise((done) => setTimeout(done, 100))
    saved = await readFile(file, 'utf8')
  }
  assert.match(saved, /process-gone/)
  assert.doesNotMatch(saved, /smoke-secret/)
  console.log('PASS 界面进程退出已落盘，凭证已隐藏')
  // Users force quit a blank window; a graceful close would wait for the dead renderer.
  const main = s.app.process()
  const exited = once(main, 'exit')
  main.kill('SIGKILL')
  await exited

  page = await s.launch()
  await closeFirstUseDialog(page)
  assert.equal((await list()).length, 2)
  await s.app.evaluate(({ clipboard }) => {
    globalThis.__copied = ''
    clipboard.writeText = (text) => void (globalThis.__copied = text)
  })
  await page.evaluate(() => {
    const write = async (text) => void (window.__copied = text)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: write },
    })
  })
  await page.locator('.app-topbar-settings').click()
  await page.getByText('运行状态与诊断').first().click()
  await page.getByRole('button', { name: '复制脱敏诊断报告' }).click()
  let report = ''
  for (let i = 0; i < 100 && !report; i++) {
    await new Promise((done) => setTimeout(done, 100))
    report =
      (await page.evaluate(() => window.__copied)) ||
      (await s.app.evaluate(() => globalThis.__copied))
  }
  const section = report.split('## 界面崩溃记录')[1]?.split('\n## ')[0] ?? ''
  assert.match(section, new RegExp(MARK))
  assert.match(section, /界面进程退出/)
  console.log('PASS 重启后可从诊断报告复制\n' + section.slice(0, 1500))
  await s.close()
} catch (error) {
  await s.fail(error)
} finally {
  clearTimeout(deadline)
  await rm(root, { recursive: true, force: true })
}
