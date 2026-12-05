#!/usr/bin/env node
// Real Electron acceptance for W4 短工作 · 零件修改 (ADR 0035): isolated Studio, real main process,
// the real local Agent and the real OpenCascade kernel. It walks the W4 acceptance steps of
// docs/features/work-modes-development-plan.md through the UI.
import { cp, mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { openSync, closeSync, existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-work-part-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(46500 + Math.floor(Math.random() * 1000))
const { runDir, logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const workspace = await mkdtemp(join(homedir(), '.cclink-studio-work-part-smoke-'))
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

const FIXTURE = join(process.cwd(), 'scripts', 'fixtures', 'part-edit', '底座')
const part = join(workspace, '结构设计', '底座')
await cp(FIXTURE, part, { recursive: true })
const original = JSON.parse(await readFile(join(part, 'revision.json'), 'utf8'))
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

/** Allows Studio's cad_run_script confirmations (and reads) until the task waits for you. */
async function driveUntilWaiting(taskPath, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (readTask(taskPath).status === 'waiting') return
    const pending = await page.evaluate(async () => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      return useAgentStore
        .getState()
        .pendingConfirmations.map((r) => ({
          id: r.id,
          toolName: r.toolName,
          riskLevel: r.riskLevel,
        }))
    })
    for (const request of pending) {
      const allowed = /cad_run_script$/.test(request.toolName) || request.riskLevel === 'read'
      observed.confirmations = [...(observed.confirmations ?? []), { ...request, allowed }]
      if (/cad_run_script$/.test(request.toolName)) await shot('confirm-cad')
      const item = page
        .locator('.conversation-confirmation-item')
        .filter({ hasText: request.toolName })
        .first()
      if (await item.isVisible().catch(() => false))
        await item.getByRole('button', { name: allowed ? '允许' : '拒绝', exact: true }).click()
      else
        await page.evaluate(
          async ({ rid, allowed }) => {
            await window.cclinkStudio.agent.resolveToolConfirmation(rid, allowed)
            const { useAgentStore } = await import('/src/stores/agent-store.ts')
            useAgentStore.getState().removePendingConfirmation(rid)
          },
          { rid: request.id, allowed },
        )
      await sleep(500)
    }
    await sleep(1000)
  }
  throw new Error(`任务没有变成等你确认，最后是 ${readTask(taskPath).status}`)
}

const taskDir = join(workspace, '任务', '短工作')

try {
  await launch('first')

  // 1. 右键零件目录 →「对它开始短工作」，方式自动是零件修改，开始。
  await nav('文件')
  const tree = page.locator('.file-tree-shell')
  await tree.getByText('结构设计', { exact: true }).click()
  const folder = tree.getByText('底座', { exact: true })
  await folder.waitFor({ timeout: 15_000 })
  await folder.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /对它发起工作/ }).click()
  const form = page.locator('form.work-task-form')
  await form.waitFor({ timeout: 10_000 })
  assert(await form.getByLabel('零件修改').isChecked(), '方式没有自动选成零件修改')
  assert(
    (await form.getByLabel('资源 1 路径').inputValue()) === '结构设计/底座',
    '没有带入零件目录',
  )
  await form.getByLabel('标题').fill('底座右边加宽 5 mm')
  await form
    .getByLabel('要做什么')
    .fill(
      '把底座沿 +X 方向（右边）加宽 5 mm：X 方向总长 60 → 65 mm，左端面位置、Y/Z 尺寸、竖边 R2 圆角不变；四个 M3 孔跟原来的位置一样（不随加宽移动）。',
    )
  await shot('1-form')
  await form.getByRole('button', { name: '开始', exact: true }).click()
  const taskPath = join(taskDir, '底座右边加宽 5 mm.work.md')
  await waitStatus(taskPath, ['running', 'waiting'], 60_000)
  step('1 右键零件目录开始零件修改', { task: readTask(taskPath).text })

  // 2. 上半部分是零件 3D，下半部分是零件修改的五个步骤。
  await page.locator('.part-edit-viewer canvas').waitFor({ timeout: 30_000 })
  const steps = page.locator('[aria-label="零件修改步骤"]')
  await steps.waitFor({ timeout: 10_000 })
  const stepText = await steps.textContent()
  for (const label of ['开始', '生成新外形', '核验', '等你确认', '提交到 Git'])
    assert(stepText.includes(label), `步骤缺少「${label}」：${stepText}`)
  await shot('2-running')
  step('2 上面显示零件 3D，下面显示五个步骤', { steps: stepText })

  // 3. Agent 用 cad_run_script 原地修改零件；结束后等你确认。
  await driveUntilWaiting(taskPath, 10 * 60_000)
  const revision = JSON.parse(await readFile(join(part, 'revision.json'), 'utf8'))
  const size = revision.measurements.bounds.size
  assert(revision.id !== original.id, '零件没有生成新版本')
  assert(revision.parentId === original.id, `版本链不对：${revision.parentId}`)
  assert(Math.abs(size.x - 65) < 0.05, `X 方向不是 65 mm：${JSON.stringify(size)}`)
  assert(
    Math.abs(size.y - 40) < 0.05 && Math.abs(size.z - 20) < 0.05,
    `Y/Z 变了：${JSON.stringify(size)}`,
  )
  assert(revision.measurements.valid, '新外形不是有效实体')
  assert(!existsSync(join(workspace, '产品造型')), '不应新建 产品造型/ 版本目录')
  const leftovers = (await readdir(part)).filter((name) => name.startsWith('.'))
  assert(leftovers.length === 0, `零件目录留下了临时文件：${leftovers.join(', ')}`)
  step('3 Agent 原地修改零件，实测 65 × 40 × 20 mm', { revision })

  // 4. 叠加对比改前改后，尺寸变化浮标显示 X +5；核验通过。
  await page.getByRole('radio', { name: '叠加对比' }).waitFor({ timeout: 20_000 })
  const badges = await page.locator('[aria-label="尺寸变化"]').textContent()
  assert(/X 65\s*\+5/.test(badges), `尺寸浮标不对：${badges}`)
  const verify = await steps.locator('li', { hasText: '核验' }).getAttribute('class')
  assert(verify?.includes('done'), `核验没有通过：${await steps.textContent()}`)
  await shot('4-overlay')
  await page.getByRole('radio', { name: '改前' }).click()
  await shot('4-before')
  await page.getByRole('radio', { name: '叠加对比' }).click()
  step('4 叠加对比改前改后，尺寸浮标 X +5，核验通过', { badges })

  // 5. 单击模型表面点选位置，「告诉 Agent 这里」把坐标放进右侧输入框。
  const canvas = page.locator('.part-edit-viewer canvas')
  const box = await canvas.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  const pick = page.locator('.part-edit-pick')
  await pick.getByText(/点选 \(/).waitFor({ timeout: 5_000 })
  const pickText = await pick.textContent()
  await pick.getByRole('button', { name: '告诉 Agent 这里' }).click()
  const draft = await page.evaluate(async (taskPath) => {
    const session = await window.cclinkStudio.workTask.getSession({ path: taskPath })
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const state = useAgentStore.getState()
    const input = state.conversations[session.data]?.input ?? ''
    state.setInput('', session.data)
    return input
  }, taskPath)
  assert(
    /点选位置 \(-?[\d.]+, -?[\d.]+, -?[\d.]+\) mm/.test(draft),
    `输入框里没有点选位置：${draft}`,
  )
  await shot('5-pick')
  step('5 点选模型表面，坐标放进 Agent 输入框', { pick: pickText, draft })

  // 6. 确认并提交：提交只含零件目录和任务文件。
  await page.getByRole('button', { name: '确认并提交' }).click()
  await waitStatus(taskPath, ['done'], 30_000)
  {
    const deadline = Date.now() + 60_000
    while (!git('log', '-1', '--format=%B').includes('Studio-Work: ')) {
      if (readTask(taskPath).text.includes('未提交到 Git'))
        throw new Error(`提交失败：${readTask(taskPath).text.split('\n').slice(-2).join(' ')}`)
      if (Date.now() > deadline) throw new Error('确认后 60 秒内没有生成提交')
      await sleep(1000)
    }
  }
  const committed = git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort()
  assert(
    committed.every(
      (file) =>
        file.startsWith('结构设计/底座/') || file === '任务/短工作/底座右边加宽 5 mm.work.md',
    ) && committed.includes('结构设计/底座/model.step'),
    `提交文件不对：${committed.join(', ')}`,
  )
  const previous = JSON.parse(git('show', 'HEAD~1:结构设计/底座/revision.json'))
  assert(previous.id === original.id, 'Git 里没有保留改前版本')
  await shot('6-done')
  step('6 确认后只提交零件目录和任务文件，旧外形在 Git 历史里', { committed })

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
