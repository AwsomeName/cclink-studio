#!/usr/bin/env node
// Real Electron acceptance for W1 短工作 · 写作 (ADR 0035): isolated Studio, real main process and
// the real local Agent. It walks the six user acceptance steps (plus three follow-ups) of
// docs/features/work-modes-development-plan.md through the UI.
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { openSync, closeSync, existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-longterm-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(46500 + Math.floor(Math.random() * 1000))
const { runDir, logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const workspace = await mkdtemp(join(homedir(), '.cclink-studio-longterm-smoke-'))
let userData = join(runDir, 'user-data')
const writeSettings = async () => {
  await mkdir(userData, { recursive: true })
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      componentSetupPageSeenVersion: 99,
      permissionMode: 'auto-except-destructive',
    }),
  )
}
await writeSettings()

const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const observed = { steps: [] }
const step = (name, detail = {}) => {
  observed.steps.push({ name, at: new Date().toISOString(), ...detail })
  console.log(`✓ ${name}`)
}
const git = (...args) =>
  execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: workspace, encoding: 'utf8' })
const shot = (name) => page.screenshot({ path: join(runDir, `${name}.png`) })

await mkdir(join(workspace, '主板资料'))
await writeFile(
  join(workspace, '主板资料', 'BOM.md'),
  '# 主板 BOM\n\n| 位号 | 型号 |\n| --- | --- |\n| U1 | LT6911C |\n| U2 | RT8010 |\n| C1 | 10uF |\n',
)
await writeFile(
  join(workspace, '主板资料', '坐标.md'),
  '# 贴片坐标\n\n| 位号 | X | Y |\n| --- | --- | --- |\n| U1 | 36.2 | 11.1 |\n| C1 | 20.0 | 5.0 |\n',
)
git('init', '-q')
git('config', 'user.email', 'smoke@example.invalid')
git('config', 'user.name', 'Studio Smoke')
git('add', '-A')
git('commit', '-q', '-m', 'init')

let child
let browser
let page

async function launch(label) {
  const fd = openSync(logFile, 'a')
  try {
    child = spawn('bash', ['scripts/dev.sh'], {
      cwd: rootDir,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: userData,
        CCLINK_STUDIO_RENDERER_PORT: new URL(rendererOrigin).port,
      },
      detached: true,
      stdio: ['ignore', fd, fd],
    })
  } finally {
    closeSync(fd)
  }
  const seen = (await readFile(logFile, 'utf8').catch(() => '')).length
  const deadline = Date.now() + 120_000
  page = undefined
  while (Date.now() < deadline) {
    const log = (await readFile(logFile, 'utf8').catch(() => '')).slice(seen)
    const match = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
    if (match) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${match[1]}`)
      page = browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url().startsWith(rendererOrigin))
      if (page) break
      await browser.close()
    }
    await sleep(300)
  }
  assert(page, `Studio renderer did not start (${label})`)
  await page.setViewportSize({ width: 1500, height: 950 }).catch(() => {})
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await page.evaluate(async (workspace) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path: workspace })
  }, workspace)
  await page.evaluate(() => {
    window.__workCheck = { text: '', tools: [], errors: [] }
    window.cclinkStudio.agent.onStreamEvent((event) => {
      const e = event.event
      if (e?.type === 'text-delta') window.__workCheck.text += e.text
      if (e?.type === 'tool') window.__workCheck.tools.push(JSON.stringify(e).slice(0, 600))
    })
    window.cclinkStudio.agent.onError((error) =>
      window.__workCheck.errors.push({ code: error.code, message: error.message }),
    )
  })
}

async function stop() {
  await browser?.close().catch(() => {})
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
    await sleep(1500)
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {}
  }
  child = undefined
  await sleep(1000)
}

function readTask(path) {
  const text = existsSync(path) ? execFileSync('cat', [path], { encoding: 'utf8' }) : ''
  return { text, status: text.match(/^status: (\w+)$/m)?.[1] ?? null }
}

async function waitStatus(path, wanted, timeout) {
  const deadline = Date.now() + timeout
  let last = null
  while (Date.now() < deadline) {
    last = readTask(path).status
    if (wanted.includes(last)) return last
    await sleep(1500)
  }
  throw new Error(`任务状态没有变成 ${wanted.join('/')}，最后是 ${last}`)
}

async function nav(name) {
  const already =
    name === '周期值守'
      ? '.work-task-sidebar[aria-label="周期值守"]'
      : name === '写作'
        ? '.work-task-sidebar[aria-label="写作"]'
        : '.file-tree-shell'
  if (
    await page
      .locator(already)
      .isVisible()
      .catch(() => false)
  )
    return
  const button = page.locator('.activity-bar').getByRole('button', { name, exact: true }).first()
  if (!(await button.isVisible().catch(() => false))) {
    await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').click()
    await button.waitFor({ timeout: 10_000 })
  }
  await button.click()
}

const ltDir = join(workspace, '任务', '长期任务')
const ltPath = join(ltDir, '主板资料核对.longterm.md')
const sharedDir = join(workspace, '.cclink-studio', 'shared', 'scheduled-tasks')

try {
  await launch('first')

  // 1. 长期任务面板为空；右键资料目录「为它建长期任务」，填写后「创建并试运行一次」。
  await nav('周期值守')
  await page.getByText('这个项目还没有周期值守。').waitFor({ timeout: 15_000 })
  await nav('文件')
  const folder = page.locator('.file-tree-shell').getByText('主板资料', { exact: true })
  await folder.waitFor({ timeout: 15_000 })
  await folder.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /为它建周期值守/ }).click()
  const form = page.locator('form.work-task-form')
  await form.waitFor({ timeout: 10_000 })
  assert(
    (await form.getByLabel('要看的资源（每行一个，只读）').inputValue()) === '主板资料',
    '表单没有带入右键的目录',
  )
  await form.getByLabel('名称').fill('主板资料核对')
  await form
    .getByLabel('职责')
    .fill('核对 BOM.md 里的每个位号在 坐标.md 里都有坐标；缺坐标的位号算问题。')
  await form.getByLabel('运行周期').selectOption('daily')
  await shot('1-form')
  await form.getByRole('button', { name: '创建并试运行一次' }).click()
  await page.locator('[data-testid="longterm-view"]').waitFor({ timeout: 30_000 })
  assert(existsSync(ltPath), '没有生成 .longterm.md')
  const created = readTask(ltPath).text
  assert(
    /scheduled_task: \S+/.test(created) && !/scheduled_task: null/.test(created),
    '没有登记定时任务',
  )
  const shared = execFileSync('ls', [sharedDir], { encoding: 'utf8' }).trim()
  assert(shared.endsWith('.json'), `共享定时任务定义没有写进项目：${shared}`)
  step('1 新建长期任务：写出 .longterm.md 并登记定时任务', { task: created, shared })

  // 2. 试运行由真实 Agent 完成，运行记录追加一行，上半部分显示结果。
  {
    const deadline = Date.now() + 8 * 60_000
    while (!/手动运行 · (完成|失败)/.test(readTask(ltPath).text)) {
      if (Date.now() > deadline) throw new Error(`试运行没有结束：${readTask(ltPath).text}`)
      await sleep(3000)
    }
  }
  const afterRun = readTask(ltPath).text
  assert(/手动运行 · 完成 · 结论：发现问题/.test(afterRun), `运行记录不对：${afterRun}`)
  await page
    .locator('.longterm-runs')
    .getByText(/手动运行 · 完成/)
    .waitFor({ timeout: 20_000 })
  await page.locator('.work-task-top-body').getByText(/U2/).first().waitFor({ timeout: 20_000 })
  const status = await page.locator('.longterm-enabled').textContent()
  assert(status.includes('本机已启用'), `状态不对：${status}`)
  await shot('2-after-trial')
  step('2 试运行完成：运行记录多一行，显示结论和结果', { runs: afterRun.split('## 运行记录')[1] })

  // 3. 侧栏列出这件长期任务和下次运行时间。
  await nav('周期值守')
  const row = page.locator('.longterm-tree-task', { hasText: '主板资料核对' })
  await row.waitFor({ timeout: 15_000 })
  const rowText = await row.textContent()
  assert(rowText.includes('下次'), `侧栏没有显示下次运行：${rowText}`)
  await shot('3-sidebar')
  step('3 侧栏显示长期任务与下次运行时间', { rowText })

  // 4. 换一台电脑（全新 Studio 配置）打开同一项目：默认未在本机启用，启用后才排期。
  await stop()
  userData = join(runDir, 'user-data-other-computer')
  await writeSettings()
  await launch('other computer')
  await nav('周期值守')
  const other = page.locator('.longterm-tree-task', { hasText: '主板资料核对' })
  await other.waitFor({ timeout: 20_000 })
  assert((await other.textContent()).includes('本机未启用'), '新电脑上不应已启用')
  await other.click()
  await page.locator('.longterm-enabled', { hasText: '本机未启用' }).waitFor({ timeout: 20_000 })
  const runsBefore = (readTask(ltPath).text.match(/运行 [0-9a-f]{8}/g) ?? []).length
  await shot('4-other-computer-disabled')
  await page.getByRole('button', { name: '在本机启用' }).click()
  await page.locator('.longterm-enabled', { hasText: '本机已启用' }).waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '立即运行一次' }).waitFor({ timeout: 10_000 })
  const runsAfter = (readTask(ltPath).text.match(/运行 [0-9a-f]{8}/g) ?? []).length
  assert(runsAfter === runsBefore, '启用本身不应运行')
  await shot('4-other-computer-enabled')
  step('4 换电脑默认未启用，手动启用后才排期')

  const result = { ok: true, workspace, runDir, observed }
  await writeFile(join(runDir, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ ok: true, runDir, workspace }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  await writeFile(join(runDir, 'observed.json'), JSON.stringify(observed, null, 2)).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: error.message, runDir, workspace }))
  process.exitCode = 1
} finally {
  await stop()
}
