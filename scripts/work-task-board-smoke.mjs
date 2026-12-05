#!/usr/bin/env node
// Real Electron acceptance for W1 短工作 · 写作 (ADR 0035): isolated Studio, real main process and
// the real local Agent. It walks the six user acceptance steps (plus three follow-ups) of
// docs/features/work-modes-development-plan.md through the UI.
import { cp, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { openSync, closeSync, existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-work-board-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(46500 + Math.floor(Math.random() * 1000))
const { runDir, logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const workspace = await mkdtemp(join(homedir(), '.cclink-studio-work-board-smoke-'))
const userData = join(runDir, 'user-data')
await mkdir(userData)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
    componentSetupPageSeenVersion: 99,
    permissionMode: 'auto-except-destructive',
  }),
)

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

const SAMPLE = join(process.cwd(), '生产', 'AR单眼方案_4cm')
assert(existsSync(SAMPLE), `缺少真实板子样本：${SAMPLE}`)
const board = join(workspace, '主板')
await cp(join(SAMPLE, 'Hardware'), join(board, 'Hardware'), {
  recursive: true,
  filter: (path) => !path.split('/').pop().startsWith('._'),
})
await cp(join(SAMPLE, '生产文件V2'), join(board, '生产文件V2'), {
  recursive: true,
  filter: (path) => !path.split('/').pop().startsWith('._'),
})
// A real defect: U5 (LT6911C) loses its placement row, so BOM and coordinates disagree.
const coordPath = join(board, '生产文件V2', 'coord_VX049FHP-NH2', 'Pick Place for VX049FHP-NH2.csv')
const coordBytes = await readFile(coordPath)
const lines = coordBytes.toString('latin1').split('\n')
const kept = lines.filter((line) => !line.startsWith('"U5",'))
assert(kept.length === lines.length - 1, '样本坐标文件里没有找到 U5')
await writeFile(coordPath, Buffer.from(kept.join('\n'), 'latin1'))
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
  const already = name === '写作' ? '.work-task-sidebar' : '.file-tree-shell'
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

const taskDir = join(workspace, '任务', '短工作')

try {
  await launch('first')

  // 1. 右键板子目录 →「对它开始短工作」，方式自动是板子检查，开始。
  await nav('文件')
  const folder = page.locator('.file-tree-shell').getByText('主板', { exact: true })
  await folder.waitFor({ timeout: 15_000 })
  await folder.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /对它发起工作/ }).click()
  const form = page.locator('form.work-task-form')
  await form.waitFor({ timeout: 10_000 })
  assert(await form.getByLabel('板子检查').isChecked(), '方式没有自动选成板子检查')
  assert((await form.getByLabel('资源 1 路径').inputValue()) === '主板', '没有带入板子目录')
  assert(
    (await form.getByLabel('资源 2 路径').inputValue()) === '主板/检查报告.md',
    '没有带入检查报告',
  )
  await form.getByLabel('标题').fill('检查主板')
  await shot('1-form')
  await form.getByRole('button', { name: '开始', exact: true }).click()
  const taskPath = join(taskDir, '检查主板.work.md')
  await waitStatus(taskPath, ['running', 'waiting'], 60_000)
  step('1 右键板子目录开始板子检查', { task: readTask(taskPath).text })

  // 2. 上半部分是板子：真实 PCB 加器件位置。
  const top = page.locator('[data-testid="board-check-top"]')
  await top.waitFor({ timeout: 60_000 })
  await top.locator('img').waitFor({ timeout: 30_000 })
  const markers = await top.locator('.altium-board-marker').count()
  assert(markers > 50, `板上器件标记太少：${markers}`)
  await shot('2-board')
  step('2 上半部分显示真实 PCB 和器件位置', { markers })

  // 3. 下半部分列出真实问题；点问题里的 U5，板上定位并显示它的信息。
  const issues = page.locator('.board-check-issues')
  await issues.waitFor({ timeout: 30_000 })
  const issueText = await issues.textContent()
  assert(/缺少贴片坐标/.test(issueText), `没有发现 U5 缺坐标：${issueText.slice(0, 800)}`)
  assert(
    (await top.locator('.altium-board-marker.problem[data-designator="U5"]').count()) === 1,
    'U5 没有在板上标成问题',
  )
  await issues.getByRole('button', { name: 'U5', exact: true }).click()
  await top
    .locator('.altium-board-marker.selected[data-designator="U5"]')
    .waitFor({ timeout: 5_000 })
  const selected = page.locator('.board-check-selected')
  const u5 = await selected.textContent()
  assert(u5.includes('LT6911C'), `U5 的信息不对：${u5}`)
  assert(u5.includes('坐标文件里没有这个位号'), 'U5 应显示坐标缺失')
  await shot('3-issue-u5')
  step('3 点问题里的位号，板上定位并显示器件信息', { selected: u5.slice(0, 300) })

  // 4. 在板上点一个器件，下面显示它的 BOM 和坐标行。
  await page.getByRole('button', { name: '适合窗口' }).click()
  await top.locator('[data-designator="R36"]').dispatchEvent('pointerdown')
  await top
    .locator('.altium-board-marker.selected[data-designator="R36"]')
    .waitFor({ timeout: 5_000 })
  const r36 = await selected.textContent()
  assert(r36.includes('R36') && r36.includes('R0402'), `R36 的信息不对：${r36}`)
  await shot('4-pick-r36')
  step('4 在板上点器件，下面显示 BOM 与坐标', { selected: r36.slice(0, 300) })

  // 5. Agent 只写检查报告；结束后等你确认，确认后提交只含报告和任务文件。
  await waitStatus(taskPath, ['waiting'], 8 * 60_000)
  const reportPath = join(board, '检查报告.md')
  assert(existsSync(reportPath), `Agent 没有写检查报告：${readTask(taskPath).text}`)
  const report = await readFile(reportPath, 'utf8')
  assert(report.includes('U5'), `检查报告没有写出 U5：${report.slice(0, 600)}`)
  const check = await page.evaluate(() => window.__workCheck)
  const relativeFailures = check.tools.filter(
    (tool) =>
      tool.includes('OUTSIDE_WORKSPACE') && tool.includes('/Users/apple/Desktop/cclink-studio/'),
  )
  assert(relativeFailures.length === 0, `仍有相对路径被解析到 Studio 目录：${relativeFailures[0]}`)
  await page.locator('.work-task-status-waiting').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '确认并提交' }).click()
  await waitStatus(taskPath, ['done'], 30_000)
  {
    // 「已完成」先写入任务文件，提交随后进行；等提交真正落地或失败记录出现。
    const deadline = Date.now() + 60_000
    while (!git('log', '-1', '--format=%B').includes('Studio-Work: ')) {
      if (readTask(taskPath).text.includes('未提交到 Git'))
        throw new Error(`提交失败：${readTask(taskPath).text.split('\n').slice(-2).join(' ')}`)
      if (Date.now() > deadline) throw new Error('确认后 60 秒内没有生成提交')
      await sleep(1000)
    }
  }
  const committed = git('show', '--name-only', '--format=%B', 'HEAD')
  const files = committed
    .trim()
    .split('\n')
    .filter((line) => line.endsWith('.md'))
    .sort()
  assert(
    JSON.stringify(files) ===
      JSON.stringify(['主板/检查报告.md', '任务/短工作/检查主板.work.md'].sort()),
    `提交文件不对：${files.join(', ')}`,
  )
  const untouched = git('status', '--porcelain', '--', '主板/Hardware', '主板/生产文件V2')
  assert(!untouched.trim(), `板子资料被改动了：${untouched}`)
  await shot('5-done')
  step('5 Agent 只写检查报告，确认后只提交报告和任务文件', {
    report: report.slice(0, 1500),
    commit: committed,
  })

  const result = { ok: true, workspace, runDir, observed }
  await writeFile(join(runDir, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ ok: true, runDir, workspace }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  observed.agent = await page?.evaluate(() => window.__workCheck).catch(() => null)
  await writeFile(join(runDir, 'observed.json'), JSON.stringify(observed, null, 2)).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: error.message, runDir, workspace }))
  process.exitCode = 1
} finally {
  await stop()
}
