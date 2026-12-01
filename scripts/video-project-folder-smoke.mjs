#!/usr/bin/env node
// Real Electron acceptance for W5a 视频工程放进项目目录 (ADR 0035): isolated Studio and real main
// process. Through the UI: create a video project in a folder you chose, open it from the file
// tree, move an old hidden project into the project, and check what Git sees.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { openSync, closeSync, existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-video-folder-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(46500 + Math.floor(Math.random() * 1000))
const { runDir, logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const workspace = await mkdtemp(join(homedir(), '.cclink-studio-video-folder-smoke-'))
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

await mkdir(join(workspace, '运营'), { recursive: true })
await writeFile(
  join(workspace, '运营', '样机评测.md'),
  '# 样机评测\n\n这副眼镜，一次充电能用 40 小时。\n\n镜腿只有 9 克。\n\n拍照一键完成。\n',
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

async function nav(name) {
  const panel = name === '文件' ? 'files' : 'video-creation'
  await page.evaluate(async (panel) => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setActivePanel(panel)
  }, panel)
}

try {
  await launch('first')
  page.on('dialog', (dialog) => void dialog.accept())

  // 1. 视频侧栏：打开稿件，「保存到」填项目里的文件夹，创建。
  await page.evaluate(
    async (path) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      useTabStore
        .getState()
        .openTab({ type: 'editor', title: '样机评测.md', icon: '📄', filePath: path })
    },
    join(workspace, '运营', '样机评测.md'),
  )
  await nav('视频创作')
  const sidebar = page.locator('.promotional-video-sidebar')
  await sidebar.waitFor({ timeout: 15_000 })
  await sidebar.getByLabel('保存到').fill('运营/视频/样机 30 秒介绍')
  await shot('1-form')
  await sidebar.getByRole('button', { name: '从当前 Markdown 创建' }).click()
  await page.locator('.video-creation-workspace').waitFor({ timeout: 20_000 })
  const folder = join(workspace, '运营', '视频', '样机 30 秒介绍')
  assert(existsSync(join(folder, 'video-project.json')), '没有在选定的文件夹里创建工程')
  const stored = JSON.parse(await readFile(join(folder, 'video-project.json'), 'utf8'))
  assert(stored.source.path === '运营/样机评测.md', `稿件路径不是相对路径：${stored.source.path}`)
  assert(stored.workspaceRef.path === '.', '工作区路径不是相对的')
  const row = await sidebar.locator('.promotional-video-project-item').first().textContent()
  assert(row.includes('运营/视频/样机 30 秒介绍'), `侧栏没有显示位置：${row}`)
  await shot('1-created')
  step('1 新建视频时选保存位置，工程是项目里的可见文件夹', { stored: stored.source })

  // 2. 文件树里能看到这个文件夹；右键「打开视频工程」。
  await nav('文件')
  const tree = page.locator('.file-tree-shell')
  for (const name of ['运营', '视频', '样机 30 秒介绍']) {
    const node = tree.getByText(name, { exact: true }).first()
    await node.waitFor({ timeout: 15_000 })
    if (name !== '样机 30 秒介绍') await node.click()
  }
  const projectNode = tree.getByText('样机 30 秒介绍', { exact: true }).first()
  await projectNode.click()
  await tree.getByText('video-project.json', { exact: true }).waitFor({ timeout: 10_000 })
  await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const state = useTabStore.getState()
    for (const tab of state.tabs.filter((t) => t.type === 'media-production'))
      state.closeTab(tab.id)
  })
  await projectNode.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /打开视频工程/ }).click()
  await page.locator('.video-creation-workspace').waitFor({ timeout: 20_000 })
  await shot('2-open-from-tree')
  step('2 文件树里显示工程文件夹，右键「打开视频工程」')

  // 3. 旧的隐藏工程：侧栏提示，确认后移到项目目录，原文件保留为 .moved。
  const created = await page.evaluate(
    async ({ workspacePath, sourcePath }) =>
      window.cclinkStudio.mediaProjects.create({
        workspacePath,
        sourcePath,
        platform: 'douyin',
        aspectRatio: '16:9',
        targetDurationSeconds: 30,
        folder: '临时/旧工程',
      }),
    { workspacePath: workspace, sourcePath: join(workspace, '运营', '样机评测.md') },
  )
  assert(created.success, '旧工程样本创建失败')
  const hidden = join(workspace, '.cclink-studio', 'media-projects', created.project.id)
  await mkdir(hidden, { recursive: true })
  await writeFile(join(hidden, 'project.json'), JSON.stringify(created.project))
  await rm(join(workspace, '临时'), { recursive: true })
  // Restart, as a user would come back to an old project.
  await stop()
  await launch('second')
  page.on('dialog', (dialog) => void dialog.accept())
  await nav('视频创作')
  const sidebar2 = page.locator('.promotional-video-sidebar')
  const legacy = sidebar2.locator('.promotional-video-legacy')
  await legacy.waitFor({ timeout: 20_000 })
  await shot('3-legacy')
  await legacy.getByRole('button', { name: /移到项目目录/ }).click()
  await legacy.waitFor({ state: 'detached', timeout: 20_000 })
  const moved = join(workspace, '运营', '视频', '样机评测')
  assert(existsSync(join(moved, 'video-project.json')), '旧工程没有移到稿件旁的 视频/ 文件夹')
  assert(existsSync(join(hidden, 'project.json.moved')), '原隐藏工程没有保留为 .moved')
  await shot('3-moved')
  step('3 旧的隐藏工程在侧栏提示，确认后移到项目目录')

  // 4. Git 看得到两个工程文件夹；隐藏目录里的运行记录不进 Git。
  const status = git('status', '--porcelain', '--untracked-files=all')
  assert(
    status.includes('运营/视频/样机 30 秒介绍/video-project.json'),
    `Git 看不到新工程：${status}`,
  )
  assert(
    status.includes('运营/视频/样机评测/video-project.json'),
    `Git 看不到移过来的工程：${status}`,
  )
  step('4 工程文件夹出现在 Git 未跟踪文件里', { status })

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
