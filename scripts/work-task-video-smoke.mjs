#!/usr/bin/env node
// Real Electron acceptance for W5b 短工作 · AI 视频生成 (ADR 0035): isolated Studio, real main
// process and the real local Agent. With FFmpeg on this computer it also renders and confirms the
// new video; without it, it checks the visible degradation and commits only the storyboard.
import { cp, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { openSync, closeSync, existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-work-video-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(46500 + Math.floor(Math.random() * 1000))
const { runDir, logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const workspace = await mkdtemp(join(homedir(), '.cclink-studio-work-video-smoke-'))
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
  '# 样机评测\n\n这副眼镜，一次充电能用 40 小时。\n\n镜腿只有 9 克，戴一天也不累。\n\n拍照一键完成，照片自动同步到手机。\n\n现在预约，首发价 1299 元。\n',
)
await cp(join(process.cwd(), 'images', 'icon_108x108.png'), join(workspace, '运营', '画面.png'))
git('init', '-q')
git('config', 'user.email', 'smoke@example.invalid')
git('config', 'user.name', 'Studio Smoke')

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

/** Allows Studio's video_update_storyboard confirmations (and reads) until the task waits for you. */
async function driveUntilWaiting(taskPath, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (readTask(taskPath).status === 'waiting') return
    const pending = await page.evaluate(async () => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      return useAgentStore.getState().pendingConfirmations.map((r) => ({
        id: r.id,
        toolName: r.toolName,
        riskLevel: r.riskLevel,
      }))
    })
    for (const request of pending) {
      const allowed =
        /video_update_storyboard$/.test(request.toolName) || request.riskLevel === 'read'
      observed.confirmations = [...(observed.confirmations ?? []), { ...request, allowed }]
      if (/video_update_storyboard$/.test(request.toolName)) await shot('confirm-cad')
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
const projectRel = '运营/视频/样机介绍'
const projectDir = join(workspace, ...projectRel.split('/'))

try {
  await launch('first')
  page.on('dialog', (dialog) => void dialog.accept())

  // 准备：一个每个镜头都有画面的视频工程，并提交到 Git（相当于用户之前做好的视频）。
  const seeded = await page.evaluate(
    async ({ workspace, projectRel }) => {
      const api = window.cclinkStudio.mediaProjects
      const created = await api.create({
        workspacePath: workspace,
        sourcePath: `${workspace}/运营/样机评测.md`,
        platform: 'douyin',
        aspectRatio: '9:16',
        targetDurationSeconds: 30,
        folder: projectRel,
      })
      if (!created.success) return { error: created.error.message }
      const asset = await api.importAsset({
        workspacePath: workspace,
        projectId: created.project.id,
        sourcePath: `${workspace}/运营/画面.png`,
      })
      if (!asset.success) return { error: asset.error.message }
      const saved = await api.save({
        workspacePath: workspace,
        expectedRevision: created.project.revision,
        project: {
          ...created.project,
          assets: [asset.asset],
          scenes: created.project.scenes.map((scene) => ({
            ...scene,
            durationSeconds: 6,
            assetId: asset.asset.id,
            materialKind: 'workspace',
          })),
        },
      })
      return saved.success
        ? { id: saved.project.id, revision: saved.project.revision, scenes: saved.project.scenes }
        : { error: saved.error.message }
    },
    { workspace, projectRel },
  )
  assert(!seeded.error, `准备视频工程失败：${seeded.error}`)
  git('add', '-A')
  git('commit', '-q', '-m', 'init')
  const runtime = await page.evaluate(() => window.cclinkStudio.mediaRender.getRuntimeStatus())
  const hasFfmpeg = runtime.success && runtime.runtime.available
  observed.ffmpeg = runtime
  step('0 准备好一个已提交的视频工程', { scenes: seeded.scenes.length, hasFfmpeg })

  // 1. 右键视频工程文件夹 →「对它开始短工作」，方式自动是 AI 视频生成。
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setActivePanel('files')
  })
  const tree = page.locator('.file-tree-shell')
  for (const name of ['运营', '视频']) {
    const node = tree.getByText(name, { exact: true }).first()
    await node.waitFor({ timeout: 15_000 })
    await node.click()
  }
  const folder = tree.getByText('样机介绍', { exact: true }).first()
  await folder.waitFor({ timeout: 15_000 })
  await folder.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /对它开始短工作/ }).click()
  const form = page.locator('form.work-task-form')
  await form.waitFor({ timeout: 10_000 })
  assert(await form.getByLabel('AI 视频生成').isChecked(), '方式没有自动选成 AI 视频生成')
  assert(
    (await form.getByLabel('资源 1 路径').inputValue()) === projectRel,
    '没有带入视频工程文件夹',
  )
  const target = seeded.scenes[1]
  await form.getByLabel('标题').fill('样机视频 · 第二个镜头改短')
  await form
    .getByLabel('要做什么')
    .fill(
      `把第二个镜头（sceneId ${target.id}）缩到 4 秒，字幕改成「一次充电，用 40 小时」。其他镜头一律不动，不要换素材。`,
    )
  await shot('1-form')
  await form.getByRole('button', { name: '开始', exact: true }).click()
  const taskPath = join(taskDir, '样机视频 · 第二个镜头改短.work.md')
  await waitStatus(taskPath, ['running', 'waiting'], 60_000)
  step('1 右键视频工程开始 AI 视频短工作', { task: readTask(taskPath).text })

  // 2. 上面是预览和场景时间线，下面是四个步骤。
  await page.locator('[aria-label="场景时间线"]').waitFor({ timeout: 30_000 })
  const steps = page.locator('[aria-label="AI 视频步骤"]')
  await steps.waitFor({ timeout: 10_000 })
  const stepText = await steps.textContent()
  for (const label of ['改分镜', '渲染 MP4', '你确认成片', '提交到 Git'])
    assert(stepText.includes(label), `步骤缺少「${label}」：${stepText}`)
  await shot('2-running')
  step('2 上面显示时间线，下面显示四个步骤', { steps: stepText })

  // 3. Agent 只通过分镜工具改了第二个镜头。
  await driveUntilWaiting(taskPath, 10 * 60_000)
  const stored = JSON.parse(await readFile(join(projectDir, 'video-project.json'), 'utf8'))
  const after = stored.scenes.find((scene) => scene.id === target.id)
  assert(after.durationSeconds === 4, `第二个镜头时长不是 4 秒：${after.durationSeconds}`)
  assert(after.subtitle.includes('40 小时'), `字幕没改：${after.subtitle}`)
  const others = stored.scenes.filter((scene) => scene.id !== target.id)
  assert(
    others.every((scene) => scene.durationSeconds === 6),
    `其他镜头被改了：${others.map((s) => s.durationSeconds).join(',')}`,
  )
  const tools = (await page.evaluate(() => window.__workCheck.tools)).join('\n')
  assert(tools.includes('video_update_storyboard'), '没有通过分镜工具修改')
  await page.locator('.ai-video-scene.changed').first().waitFor({ timeout: 20_000 })
  const changedCount = await page.locator('.ai-video-scene.changed').count()
  assert(changedCount === 1, `时间线上标黄的镜头不是 1 个：${changedCount}`)
  const changes = await page.locator('[aria-label="这一轮改了什么"]').textContent()
  assert(changes.includes('时长 6 → 4 秒'), `改动说明不对：${changes}`)
  await shot('3-edited')
  step('3 Agent 用分镜工具只改了第二个镜头，时间线标黄', { changes })

  if (hasFfmpeg) {
    // 4. Studio 自动渲染，渲染完成后播放新成片。
    const render = steps.locator('li', { hasText: '渲染 MP4' })
    const deadline = Date.now() + 5 * 60_000
    while (!(await render.getAttribute('class'))?.includes('done')) {
      if ((await render.getAttribute('class'))?.includes('failed'))
        throw new Error(`渲染失败：${await render.textContent()}`)
      if (Date.now() > deadline) throw new Error('5 分钟内没有渲染完成')
      await shot('4-rendering').catch(() => {})
      await sleep(2000)
    }
    await page.locator('video[aria-label="新成片"]').waitFor({ timeout: 30_000 })
    const mp4 = join(projectDir, '成片', '样机评测.mp4')
    assert(existsSync(mp4), '成片文件不存在')
    await shot('4-rendered')
    step('4 Studio 渲染新成片并在上方播放', { render: await render.textContent() })

    // 5. 确认并提交：工程文件夹（含成片）和任务文件一起提交。
    await page.getByRole('button', { name: '确认并提交' }).click()
  } else {
    // 4'. 没有 FFmpeg：渲染一步标红说明原因，可以只提交分镜。
    const render = steps.locator('li', { hasText: '渲染 MP4' })
    await page.waitForFunction(
      (el) => el?.className.includes('failed'),
      await render.elementHandle(),
      { timeout: 20_000 },
    )
    const reason = await render.textContent()
    assert(reason.includes('没有 FFmpeg'), `没有说明缺 FFmpeg：${reason}`)
    assert(
      await page.getByRole('button', { name: '确认并提交' }).isDisabled(),
      '没有成片时「确认并提交」应不可用',
    )
    await shot('4-no-ffmpeg')
    step("4' 没有 FFmpeg：渲染标红说明原因，确认按钮不可用", { reason })
    await page.getByRole('button', { name: '只提交分镜' }).click()
  }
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
        file.startsWith(`${projectRel}/`) ||
        file === '任务/短工作/样机视频 · 第二个镜头改短.work.md',
    ) && committed.includes(`${projectRel}/video-project.json`),
    `提交文件不对：${committed.join(', ')}`,
  )
  if (hasFfmpeg)
    assert(
      committed.includes(`${projectRel}/成片/样机评测.mp4`),
      `成片没有进提交：${committed.join(', ')}`,
    )
  await shot('5-done')
  step('5 提交只含视频工程文件夹和任务文件', { committed })

  const result = { ok: true, workspace, runDir, observed }
  await writeFile(join(runDir, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ ok: true, runDir, workspace, hasFfmpeg }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  observed.agent = await page?.evaluate(() => window.__workCheck).catch(() => null)
  await writeFile(join(runDir, 'observed.json'), JSON.stringify(observed, null, 2)).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: error.message, runDir, workspace }))
  process.exitCode = 1
} finally {
  await stop()
}
