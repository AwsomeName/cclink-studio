#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

// Real Electron + the user's local Claude Code login (subscription). One short model turn
// that reads a fixture through Studio MCP. Only fixture files and isolated userData change.
const runDir = await mkdtemp(join(tmpdir(), 'studio-local-claude-'))
const workspace = await mkdtemp(join(homedir(), '.cclink-local-claude-smoke-'))
const userData = join(runDir, 'user-data')
await mkdir(userData)
await writeFile(join(workspace, 'marker.md'), 'STUDIO_LOCAL_CLAUDE_5821')
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
    componentSetupPageSeenVersion: 99,
    permissionMode: 'auto-except-destructive',
  }),
)
let app
let page
let ok = false
try {
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: userData }
  for (const key of Object.keys(env))
    if (/^(ANTHROPIC_|CLAUDE_)/.test(key) || key === 'CLAUDECODE' || key.startsWith('ELECTRON_'))
      delete env[key]
  app = await electron.launch({ args: [resolve('.')], env })
  page = await app.firstWindow()
  await page.waitForSelector('.main-window', { timeout: 30000 })
  await page.evaluate(() => {
    window.__lc = { streams: [], completions: [], errors: [] }
    const api = window.cclinkStudio.agent
    api.onStreamEvent((e) => window.__lc.streams.push(e))
    api.onComplete((e) => window.__lc.completions.push(e))
    api.onError((e) => window.__lc.errors.push(e))
  })
  await app.evaluate(({ dialog }, ws) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [ws] })
  }, workspace)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator('.app-topbar-agent-actions')
    .getByRole('button', { name: '新建项目会话', exact: true })
    .last()
    .click()
  await page.locator('[data-agent-action="runtime"]:visible').last().click()
  await page.getByRole('button', { name: /Claude（Studio Key）/ }).waitFor()
  await page.getByRole('button', { name: /本机 Claude（我的登录）/ }).click()
  const input = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  await input.fill(
    '请调用 Studio 的 editor_read 工具读取当前工作空间的 marker.md，只回复文件里的标记。',
  )
  await page.locator('[data-agent-action="send"]:visible').last().click()
  await page.waitForFunction(
    () => window.__lc.completions.length > 0 || window.__lc.errors.length > 0,
    null,
    { timeout: 180000 },
  )
  const events = await page.evaluate(() => window.__lc)
  await page.screenshot({ path: join(runDir, 'local-claude.png') })
  assert.deepEqual(events.errors, [])
  const text = JSON.stringify(events.streams)
  assert(text.includes('editor_read'), 'used Studio MCP editor_read')
  assert(text.includes('STUDIO_LOCAL_CLAUDE_5821'), 'returned the marker')
  console.log(JSON.stringify({ success: true, runtime: 'claude-local', screenshot: join(runDir, 'local-claude.png') }, null, 2))
  ok = true
} catch (error) {
  if (page) await page.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  if (page) console.error(JSON.stringify(await page.evaluate(() => window.__lc?.errors).catch(() => null)))
  console.error('Local Claude smoke failed', runDir, error)
  process.exitCode = 1
} finally {
  await app?.close().catch(() => {})
  await rm(workspace, { recursive: true, force: true })
  if (ok) console.log('runDir kept for screenshot:', runDir)
}
