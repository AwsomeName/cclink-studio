// Real Electron. Local first use is independent of GitHub credentials and AI.
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { lstat, readdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'

const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-first-use-')))
const shots = process.argv[2] || root
const s = await makeHome(root, 'first', { browserAutomationMode: 'legacy-cdp' })
const defaultDir = join(s.home, 'CCLink Studio', '我的空间')
const result = {}
try {
  const page = await s.launch({
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    CODEX_HOME: join(root, 'codex'),
  })
  page.on('dialog', (d) => void d.accept())
  // A new user lands on first use directly; nothing exists on disk yet.
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  const enter = wizard.getByRole('button', { name: '进入我的空间' })
  await enter.waitFor()
  assert.equal(await wizard.locator('input').count(), 0)
  await page.screenshot({ path: join(shots, 'first-use.png') })
  await wizard.getByRole('button', { name: /导入本地日记/ }).click()
  await wizard.getByRole('button', { name: '取消' }).click()
  assert.equal(await lstat(defaultDir).catch(() => null), null)
  await enter.click()
  await wizard.waitFor({ state: 'detached', timeout: 30000 })
  assert.equal(await s.fixedRoot(), defaultDir)
  const tasks = await page.evaluate((p) => window.cclinkStudio.scheduledTasks.list(p), defaultDir)
  result.tasks = tasks.tasks.map((t) => ({
    title: t.definition.title,
    enabled: t.activation.enabled,
  }))
  assert.deepEqual(Object.fromEntries(result.tasks.map((t) => [t.title, t.enabled])), {
    每日起草: false,
    周度计划: false,
    月度计划: false,
    年度计划: false,
  })
  const home = page.locator('.personal-diary-home')
  await home.getByRole('article', { name: '今天的日记' }).waitFor()
  assert.equal(await lstat(join(defaultDir, '.git')).catch(() => null), null)
  // Today's file is open right on the home page and can be typed into and saved directly.
  const todayEditor = home
    .getByRole('article', { name: '今天的日记' })
    .locator('.tiptap[contenteditable=true]')
  await todayEditor.waitFor()
  await todayEditor.click()
  await page.keyboard.press('Meta+End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('首页直接写的一行')
  // Markdown shortcuts work in the embedded editor exactly as in a Markdown tab (⌘B, ⌘S).
  const saveState = page.locator('.diary-today-editor .toolbar-save-control')
  await page.keyboard.press('Meta+b')
  await page.keyboard.insertText('粗体')
  await page.keyboard.press('Meta+b')
  await saveState.filter({ hasText: '保存' }).waitFor()
  await page.keyboard.press('Meta+s')
  await saveState.filter({ hasText: '已保存' }).waitFor()
  const written = await page.evaluate(
    async (dir) => {
      const walk = async (d) => {
        for (const e of await window.cclinkStudio.fs.readDir(d)) {
          if (e.type === 'directory') {
            const found = await walk(e.path)
            if (found) return found
          } else if (/^\d{4}_.+\.md$/.test(e.name))
            return (await window.cclinkStudio.fs.readTextDocument(e.path)).content
        }
        return ''
      }
      return walk(dir)
    },
    join(defaultDir, '个人计划'),
  )
  assert(written.includes('首页直接写的一行'), 'typing on the home page did not save to the file')
  assert(written.includes('**粗体**'), '⌘B did not bold in the embedded editor: ' + written)
  await page.screenshot({ path: join(shots, 'v3-today-editable.png') })
  // The status bar stays one line even in a narrow window.
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700))
  await page.waitForTimeout(500)
  const wrapped = await page.evaluate(() => {
    const bar = document.querySelector('.status-bar')
    const limit = bar.getBoundingClientRect().height
    return [...bar.querySelectorAll('.status-bar-left > *, .status-bar-right > *')]
      .filter((el) => el.getBoundingClientRect().height > limit + 1)
      .map((el) => el.textContent)
  })
  assert.deepEqual(wrapped, [], 'status bar items wrapped: ' + wrapped.join(' | '))
  // My Space has no header row; the editor toolbar shows the Markdown save state and stays one
  // line. AI edits go through the conversation panel, so there is no 让 AI 修改 button.
  assert.equal(await page.locator('.project-home-header').count(), 0, 'no header row')
  const toolbar = page.locator('.diary-today-editor .editor-toolbar')
  await toolbar.locator('.toolbar-save-control').filter({ hasText: '已保存' }).waitFor()
  assert.equal(await page.getByRole('button', { name: '让 AI 修改…' }).count(), 0)
  await page.getByRole('button', { name: '项目设置', exact: true }).waitFor()
  const actionsTop = await page.evaluate(() => {
    const a = document.querySelector('.diary-today-actions').getBoundingClientRect()
    const t = document.querySelector('.diary-today-editor .editor-toolbar').getBoundingClientRect()
    return { a: a.height, t: t.height }
  })
  assert(actionsTop.a < 32, 'toolbar actions wrapped: ' + JSON.stringify(actionsTop))
  await page.screenshot({ path: join(shots, 'v3-status-bar-narrow.png') })
  await page.locator('.status-bar .diary-sync').click()
  await page.getByText('当前仅保存在本机').waitFor()
  await page
    .locator('.workspace-sidebar-shell')
    .getByRole('button', { name: '今天', exact: true })
    .first()
    .click()
  await todayEditor.getByText('首页直接写的一行', { exact: false }).first().waitFor()
  assert.equal(await lstat(join(defaultDir, '.git')).catch(() => null), null)
  const month = join(defaultDir, '个人计划')
  const years = await readdir(month)
  result.files = years
  console.log('PASS v2 first use', JSON.stringify(result))
} catch (e) {
  console.log('PARTIAL', JSON.stringify(result))
  await s.fail(e)
} finally {
  await s.close()
  await rm(root, { recursive: true, force: true })
}
