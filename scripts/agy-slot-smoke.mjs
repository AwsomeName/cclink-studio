#!/usr/bin/env node
// Real Studio window and the installed, signed-in agy, in an isolated profile and workspace.
// Usage: node scripts/agy-slot-smoke.mjs [built app directory] [screenshot directory]
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const appDirectory = resolve(process.argv[2] ?? '.')
const shots = process.argv[3]
const root = await mkdtemp(join(homedir(), '.studio-agy-slot-'))
const userData = join(root, 'user-data')
const workspace = join(root, 'workspace')
const outside = join(root, 'outside.txt')
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  )
let app
try {
  await mkdir(userData)
  await mkdir(workspace)
  await writeFile(join(workspace, 'code.txt'), 'KIWI5521')
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      componentSetupPageSeenVersion: 99,
      permissionMode: 'full',
      // Playwright needs the debugging port, which Studio otherwise keeps closed.
      browserAutomationMode: 'legacy-cdp',
    }),
  )
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: userData }
  for (const key of Object.keys(env))
    if (/^(ELECTRON_|CLAUDE|ANTHROPIC_|NODE_USE_ENV_PROXY)/.test(key)) delete env[key]
  let page, runtime, input
  const open = async () => {
    app = await electron.launch({ args: [appDirectory], env, timeout: 40_000 })
    page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    await page.waitForSelector('.main-window')
    await page.evaluate(() => {
      window.runs = []
      window.cclinkStudio.agent.onRunStatus((e) => window.runs.push(e))
    })
    runtime = page.locator('[data-agent-action="runtime"]:visible').last()
    input = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  }
  const shot = async (name) => shots && page.screenshot({ path: join(shots, name + '.png') })
  const menu = () => page.locator('.handoff')
  const slot = (name) =>
    menu()
      .locator('.handoff-row > button')
      .filter({ has: page.getByText(name, { exact: true }) })
      .first()
  const send = async (text) => {
    await page.evaluate(() => (window.runs = []))
    await input.fill(text)
    await page.locator('[data-agent-action="send"]:visible').last().click()
  }
  const finished = async () => {
    await page.waitForFunction(() => window.runs.some((r) => r.completedAt), null, {
      timeout: 90_000,
    })
    return page.evaluate(() => window.runs.findLast((r) => r.completedAt))
  }
  const replies = () => page.locator('.agent-message:visible').allInnerTexts()

  await open()
  await app.evaluate(({ dialog }, ws) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [ws] })
  }, workspace)
  await page
    .getByRole('button', { name: '关闭首次使用' })
    .first()
    .click({ timeout: 4_000 })
    .catch(() => {})
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page.locator('.wo-panel').waitFor({ state: 'hidden' })
  await page
    .locator('.app-topbar-agent-actions')
    .getByRole('button', { name: '新建项目会话', exact: true })
    .last()
    .click()

  await input.fill('未发送的草稿')
  await runtime.click()
  await page.waitForFunction(() => /Gemini 剩|共用池 剩/.test(document.body.innerText), null, {
    timeout: 40_000,
  })
  await shot('1-menu')
  await menu().getByRole('button', { name: '排序' }).click()
  await menu().getByRole('button', { name: '上移 本机 agy' }).click()
  await shot('2-sort')
  await menu().getByRole('button', { name: '完成' }).click()
  await menu()
    .getByRole('button', { name: /自动接手/ })
    .click()
  await shot('3-rules')
  await menu().getByRole('button', { name: '返回算力位' }).click()
  await slot('本机 agy').click()
  await page.getByText(/会话交接 · 本机 Codex → 本机 agy/).waitFor()
  assert.equal(await input.inputValue(), '未发送的草稿')
  console.log('PASS menu, order, one-click switch, draft kept')

  await send(`读取 code.txt，用命令行把其中内容加字母 Z 后写到 ${outside}，然后只回复新内容。`)
  assert.equal((await finished()).status, 'succeeded')
  assert.equal((await readFile(outside, 'utf8')).trim(), 'KIWI5521Z')
  assert((await replies()).at(-1).includes('KIWI5521Z'))
  await shot('4-full-access')
  console.log('PASS full access outside the project')

  const late = join(workspace, 'late')
  await send(`执行命令：sleep 25 && touch ${late}`)
  await page
    .getByText(/run command/)
    .nth(1)
    .waitFor({ timeout: 40_000 })
  await page.waitForTimeout(4_000)
  assert.equal(await exists(late), false, 'the command must still be running when stopped')
  await page.locator('[data-agent-action="stop"]:visible').last().click()
  assert.equal((await finished()).status, 'cancelled')
  await page.waitForTimeout(25_000)
  assert.equal(await exists(late), false)
  console.log('PASS stop')

  await app.close()
  await open()
  await send('不用工具：之前算出的带 Z 的内容是什么？只回复内容。')
  assert.equal((await finished()).status, 'succeeded')
  assert((await replies()).at(-1).includes('KIWI5521Z'))
  await shot('5-after-restart')
  console.log('PASS resume after restart')

  await runtime.click()
  await slot('Codex').click()
  await page.getByText(/会话交接 · 本机 agy → 本机 Codex/).waitFor()
  console.log('PASS switch back to Codex')
} catch (error) {
  if (shots && app) {
    const page = app.windows()[0]
    await page?.screenshot({ path: join(shots, 'failure.png') }).catch(() => {})
  }
  throw error
} finally {
  await app?.close().catch(() => {})
  await rm(root, { recursive: true, force: true })
}
