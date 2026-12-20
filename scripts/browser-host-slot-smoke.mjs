#!/usr/bin/env node
// Verify the same offline browser view across workbench and task slots.
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'

import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-host-slot-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(46500 + Math.floor(Math.random() * 1000))
const studio = createDevelopmentSmoke(import.meta.url)
const { runDir } = studio
const workspace = await mkdtemp(join(studio.home, '.cclink-studio-host-slot-smoke-'))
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

await writeFile(join(workspace, '说明.md'), '# 说明\n')
git('init', '-q')
git('config', 'user.email', 'smoke@example.invalid')
git('config', 'user.name', 'Studio Smoke')
git('add', '-A')
git('commit', '-q', '-m', 'init')

let browser
let page

async function launch() {
  browser = await studio.launch()
  page = browser.page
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

const stop = studio.stop

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>slot</title></head><body style="margin:0">
<div id="wide" style="width:300vw;height:40px;background:#eee">overflow</div><p>正文</p>
<script>sessionStorage.loads=String(Number(sessionStorage.loads||0)+1)</script></body></html>`
const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(PAGE)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const pageUrl = `http://127.0.0.1:${server.address().port}/slot`

const measure = async (web) =>
  web.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    scale: window.visualViewport?.scale ?? null,
    loads: Number(sessionStorage.loads),
  }))
const zoomOf = (tabId) =>
  page.evaluate(async (id) => {
    const { useBrowserStore } = await import('/src/stores/browser-store.ts')
    const tab = useBrowserStore.getState().tabs[id]
    return { mode: tab?.zoomMode, factor: tab?.zoomFactor }
  }, tabId)
const settle = () => sleep(1800)
const near = (a, b) => Math.abs(a - b) <= 2

try {
  await launch()
  const browserTabId = await page.evaluate(
    async ({ url, workspace }) => {
      const { openDefaultBrowserTab } =
        await import('/src/features/web-resources/open-default-browser-tab.ts')
      return (await openDefaultBrowserTab({ kind: 'local', path: workspace }, { initialUrl: url }))
        .tabId
    },
    { url: pageUrl, workspace },
  )
  const web = await browser.view(browserTabId, pageUrl)
  await settle()
  const full = await measure(web)
  assert(full.scale === 1, `全屏时视觉缩放不是 1：${JSON.stringify(full)}`)
  assert((await zoomOf(browserTabId)).factor >= 0.99, '全屏时缩放不是 100%（外溢页应拒绝适宽）')
  step('1 普通浏览器 Tab：外溢页保持 100%', full)

  // 2. A short work hosts the same page in its slot.
  const taskPath = await page.evaluate(async () => {
    const created = await window.cclinkStudio.workTask.create({
      title: '槽位测试',
      goal: '测试',
      mode: 'writing',
      resources: [{ path: '说明.md', access: 'write' }],
    })
    if (!created.success) throw new Error(created.error)
    const { openWorkTaskTab } = await import('/src/features/work-task/work-task-actions.ts')
    openWorkTaskTab(created.data.path, '槽位测试')
    return created.data.path
  })
  await page.locator('.work-task-view .work-task-top-body').waitFor({ timeout: 15_000 })
  const slotRect = await page.evaluate(async (browserTabId) => {
    const host = document.querySelector('.work-task-view .work-task-top-body')
    const element = document.createElement('div')
    element.id = 'slot-under-test'
    element.style.cssText = 'position:absolute;inset:0;background:transparent'
    host.style.position = 'relative'
    host.appendChild(element)
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { useBrowserHostSlotStore } = await import('/src/features/browser/browser-host-slot.ts')
    useBrowserHostSlotStore.getState().setSlot({
      ownerTabId: useTabStore.getState().activeTabId,
      browserTabId,
      element,
    })
    const rect = element.getBoundingClientRect()
    return { width: rect.width, height: rect.height }
  }, browserTabId)
  await settle()
  const inSlot = await measure(web)
  assert(
    near(inSlot.width, slotRect.width),
    `网页宽度 ${inSlot.width} 与槽位 ${slotRect.width} 不一致`,
  )
  assert(
    near(inSlot.height, slotRect.height),
    `网页高度 ${inSlot.height} 与槽位 ${slotRect.height} 不一致`,
  )
  assert(inSlot.scale === 1, `槽位里视觉缩放不是 1：${inSlot.scale}`)
  assert((await zoomOf(browserTabId)).factor >= 0.99, '槽位里缩放不是 100%')
  assert(inSlot.loads === full.loads, '移进槽位时网页被重新加载了')
  await shot('2-in-slot')
  step('2 短工作里显示同一网页：尺寸与槽位一致，100%，未重新加载', { slotRect, inSlot })

  // 3. The strip opens: only the height changes, zoom does not.
  await page.evaluate(() => {
    document.getElementById('slot-under-test').style.bottom = '50%'
  })
  await settle()
  const shorter = await measure(web)
  assert(near(shorter.width, inSlot.width), '变矮时宽度不应变化')
  assert(shorter.height < inSlot.height * 0.7, `槽位变矮后网页没有变矮：${shorter.height}`)
  assert(shorter.scale === 1 && (await zoomOf(browserTabId)).factor >= 0.99, '变矮后缩放变了')
  step('3 执行条展开（只变矮）：缩放不变', shorter)

  // 4. Full browser Tab and back: same page, no reload.
  await page.evaluate(async (id) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    useTabStore.getState().activateTab(id)
  }, browserTabId)
  await settle()
  const backFull = await measure(web)
  assert(near(backFull.width, full.width), `回到浏览器 Tab 宽度 ${backFull.width} ≠ ${full.width}`)
  await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const task = useTabStore.getState().tabs.find((tab) => tab.type === 'work-task')
    useTabStore.getState().activateTab(task.id)
  })
  await page.locator('.work-task-view').waitFor({ timeout: 10_000 })
  step('4 在浏览器 Tab 与短工作之间切换，同一网页不重载', { backFull })
  assert((await measure(web)).loads === full.loads, '切换时网页被重新加载了')

  // 5. Verify a real in-workspace file became active, then check the projection.
  await page.evaluate(
    async (filePath) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      useTabStore
        .getState()
        .openTab({ type: 'editor', title: '说明.md', filePath, icon: '📄', forceNew: true })
      const { tabs, activeTabId } = useTabStore.getState()
      if (tabs.find((t) => t.id === activeTabId)?.filePath !== filePath)
        throw Error('File tab not active')
    },
    join(workspace, '说明.md'),
  )
  await settle()
  const hidden = await page.evaluate(async () => {
    const { useBrowserHostSlotStore } = await import('/src/features/browser/browser-host-slot.ts')
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { slotBrowserTabFor } = await import('/src/features/browser/browser-host-slot.ts')
    return slotBrowserTabFor(
      useTabStore.getState().activeTabId ?? undefined,
      useBrowserHostSlotStore.getState().slot,
    )
  })
  assert(hidden === null, '切到其他 Tab 后槽位仍在投影网页')
  await shot('5-other-tab')
  step('5 切到其他 Tab 后不再投影网页', { taskPath })

  const result = { ok: true, workspace, runDir, observed }
  await writeFile(join(runDir, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ ok: true, runDir, workspace }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  await writeFile(join(runDir, 'observed.json'), JSON.stringify(observed, null, 2)).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: error.message, runDir, workspace }))
  process.exitCode = 1
} finally {
  server.close()
  await stop()
}
