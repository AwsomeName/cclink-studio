#!/usr/bin/env node
// Real Electron acceptance harness for Phase 1 image save / context menu / Cmd+C copy
// (docs/design/agent-image-save-copy-2026-12-08/README.md).
// Launches an isolated Studio instance via scripts/dev.sh (never touching any running Studio),
// connects over CDP, runs all 6 acceptance domains without aborting early on a single failure,
// captures screenshots/evidence, and cleans up child processes, temp directories, and only the
// exact files this run created in ~/Downloads.
import {
  copyFile,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { closeSync, existsSync, openSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

const args = process.argv.slice(2)
const exportDirIndex = args.indexOf('--export-dir')
const exportDir = exportDirIndex >= 0 ? args[exportDirIndex + 1] : null
const keepTemp = args.includes('--keep-temp')

// Real 64x64 image fixtures generated with ffmpeg/cwebp (PNG, JPEG, WebP).
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAY0lEQVR4nO3PQQ3AIADAQEiwgWYkMxE8Lkt6Ctq5zx1/tnTAqwa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0D5ygAqmWZhpuAAAAAElFTkSuQmCC',
  'base64',
)
const SAMPLE_JPG = Buffer.from(
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAE0AAQEAAAAAAAAAAAAAAAAAAAAGAQEBAQAAAAAAAAAAAAAAAAAABAcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCABAAEADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCTAQtgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf/2Q==',
  'base64',
)
const SAMPLE_WEBP = Buffer.from(
  'UklGRiQAAABXRUJQVlA4TBcAAAAvP8APAAfQx3b0v/8BICH8f69F9D/1AwA=',
  'base64',
)

const DOWNLOADS_DIR = join(homedir(), 'Downloads')
const REAL_NET_URL = 'https://www.baidu.com/img/flexible/logo/pc/result.png'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-image-save-copy-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(46500 + Math.floor(Math.random() * 1000))
const { runDir, logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const workspace = await mkdtemp(join(homedir(), '.cclink-studio-image-save-copy-smoke-'))
const userData = join(runDir, 'user-data')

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
await writeFile(join(workspace, 'README.md'), '# Image Save/Copy Acceptance Workspace\n')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function clipboardInfo() {
  return execFileSync('osascript', ['-e', 'clipboard info'], { encoding: 'utf8' }).trim()
}
function pbpaste() {
  return execFileSync('pbpaste', [], { encoding: 'utf8' })
}
function setClipboardSentinel(text) {
  execFileSync('pbcopy', [], { input: text })
}
function probeSystemEvents() {
  try {
    const out = execFileSync(
      'osascript',
      [
        '-e',
        'tell application "System Events" to get name of first application process whose frontmost is true',
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim()
    return { allowed: true, frontmost: out }
  } catch (error) {
    return {
      allowed: false,
      error: (error.stderr?.toString() || error.message || 'unknown').trim(),
    }
  }
}

async function safeReaddirDownloads() {
  try {
    return { ok: true, entries: await readdir(DOWNLOADS_DIR) }
  } catch (error) {
    return { ok: false, errorCode: error?.code ?? 'ERR', entries: [] }
  }
}

const downloadsBeforeProbe = await safeReaddirDownloads()
const downloadsBefore = new Set(downloadsBeforeProbe.entries)
const createdDownloadPaths = new Set()

const report = {
  startedAt: new Date().toISOString(),
  runDir,
  workspace,
  rendererOrigin,
  downloadsReaddirProbe: {
    ok: downloadsBeforeProbe.ok,
    errorCode: downloadsBeforeProbe.errorCode ?? null,
  },
  systemEvents: probeSystemEvents(),
  checks: [],
  screenshots: [],
  browserImageLogs: [],
  cleanup: {
    deletedDownloads: [],
    remainingTestDownloads: [],
    tempDirsRemoved: false,
  },
}

function recordCheck(id, title, status, verificationKind, detail = {}) {
  const entry = { id, title, status, verificationKind, detail, at: new Date().toISOString() }
  report.checks.push(entry)
  console.log(`[${status}] ${id} (${verificationKind}) — ${title}`)
}

function trackNewDownloads(path) {
  if (path && dirname(path) === DOWNLOADS_DIR && !downloadsBefore.has(basename(path)))
    createdDownloadPaths.add(path)
}

const server = createServer((req, res) => {
  const reqUrl = req.url || '/'
  if (
    reqUrl === '/assets/cclink-smoke-blue-panel.png' ||
    reqUrl === '/dup/cclink-smoke-blue-panel.png' ||
    reqUrl === '/assets/cclink-smoke-direct-tab.png' ||
    reqUrl === '/assets/cclink-smoke-page-img.png' ||
    reqUrl === '/assets/cclink-smoke-agent-reply.png'
  ) {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': SAMPLE_PNG.length })
    res.end(SAMPLE_PNG)
    return
  }
  if (
    reqUrl === '/assets/cclink-smoke-webp-banner.webp' ||
    reqUrl === '/assets/cclink-smoke-direct-tab.webp'
  ) {
    res.writeHead(200, { 'content-type': 'image/webp', 'content-length': SAMPLE_WEBP.length })
    res.end(SAMPLE_WEBP)
    return
  }
  if (reqUrl.startsWith('/it/u=3404750680,3323511159')) {
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': SAMPLE_JPG.length })
    res.end(SAMPLE_JPG)
    return
  }
  if (reqUrl === '/fake-image.jpg') {
    const body = Buffer.from('<!doctype html><html><body><h1>Login Required</h1></body></html>')
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': body.length,
    })
    res.end(body)
    return
  }
  if (reqUrl === '/spoofed-mime.jpg') {
    const body = Buffer.from('<!doctype html><html><body>Spoofed image/jpeg HTML</body></html>')
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': body.length })
    res.end(body)
    return
  }
  if (reqUrl === '/forbidden.jpg') {
    const body = Buffer.from('<html><body>403 Forbidden Hotlink</body></html>')
    res.writeHead(403, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': body.length,
    })
    res.end(body)
    return
  }
  if (reqUrl === '/manual-download.txt') {
    const body = Buffer.from('CCLink Studio manual download smoke payload 2026-12-08\n')
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="cclink-smoke-manual-download.txt"',
      'content-length': body.length,
    })
    res.end(body)
    return
  }
  if (reqUrl === '/page-with-image.html') {
    const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Normal Page With Image</title></head>
<body style="font-family: -apple-system, sans-serif; padding: 32px; background: #fff; color: #111;">
  <h1>普通网页图片与文本选区验收页</h1>
  <p id="selectable-text" style="font-size: 18px; user-select: text;">CCLink Studio 图片验收可选中文本 20261208</p>
  <div style="margin: 20px 0;">
    <img id="page-img" src="/assets/cclink-smoke-page-img.png" alt="网页内嵌图片" width="128" height="128" style="border: 2px solid #222; display: block;" />
  </div>
  <div style="display: flex; flex-direction: column; gap: 8px; font-size: 16px;">
    <a id="manual-dl" href="/manual-download.txt" download="cclink-smoke-manual-download.txt">手动下载测试文件</a>
    <a id="dl-png" href="/assets/cclink-smoke-blue-panel.png" download="cclink-smoke-blue-panel.png">手动下载PNG</a>
    <a id="dl-webp" href="/assets/cclink-smoke-webp-banner.webp" download="cclink-smoke-webp-banner.webp">手动下载WebP</a>
    <a id="dl-direct-png" href="/assets/cclink-smoke-direct-tab.png" download="cclink-smoke-direct-tab.png">手动下载DirectPNG</a>
  </div>
</body>
</html>`
    const body = Buffer.from(html)
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': body.length,
    })
    res.end(body)
    return
  }
  res.writeHead(404)
  res.end('Not found')
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}`
report.serverOrigin = baseUrl

let mainInspector
let child
let browser
let page

async function stopChild() {
  await browser?.close().catch(() => {})
  browser = undefined
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
    await sleep(1500)
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {}
    child = undefined
  }
}

let cleaningUp = false
async function cleanupAll() {
  if (cleaningUp) return
  cleaningUp = true
  server.close()

  // Extract [BrowserImage] save logs before killing & cleaning runDir.
  const fullLog = await readFile(logFile, 'utf8').catch(() => '')
  const matches = fullLog.match(/\[BrowserImage\] save \{[\s\S]*?\}/g)
  if (matches) report.browserImageLogs = matches

  // Recover completed writes (including re-save) from this isolated profile on early exit.
  const owned = (d) =>
    d.status === 'completed' &&
    (d.sourceUrl?.startsWith(baseUrl + '/') || d.sourceUrl === REAL_NET_URL)
  const records = await listDownloads().catch(() => [])
  for (const record of records.filter(owned)) trackNewDownloads(record.savedPath)
  await stopChild()
  const persisted = JSON.parse(
    await readFile(join(userData, 'browser-downloads.json'), 'utf8').catch(() => '[]'),
  )
  for (const record of persisted.filter(owned)) trackNewDownloads(record.savedPath)

  // Delete ONLY exact files created by this run in ~/Downloads.
  for (const filePath of [...createdDownloadPaths].sort()) {
    const name = basename(filePath)
    if (downloadsBefore.has(name)) continue
    if (existsSync(filePath)) {
      await rm(filePath, { force: true })
      report.cleanup.deletedDownloads.push(filePath)
    }
  }
  const downloadsAfterProbe = await safeReaddirDownloads()
  report.cleanup.remainingTestDownloads = [...createdDownloadPaths].filter((p) => existsSync(p))
  report.cleanup.leftoverStagingDirs = downloadsAfterProbe.ok
    ? downloadsAfterProbe.entries.filter((name) => name.startsWith('.cclink-image-'))
    : 'unreadable-via-shell-readdir-EPERM'

  if (exportDir) {
    await mkdir(exportDir, { recursive: true })
    for (const shot of report.screenshots) {
      const src = join(runDir, shot)
      if (existsSync(src)) {
        await copyFile(src, join(exportDir, shot))
      }
    }
    await writeFile(join(exportDir, 'smoke-report.json'), JSON.stringify(report, null, 2))
  }

  if (!keepTemp) {
    await rm(runDir, { recursive: true, force: true }).catch(() => {})
    await rm(workspace, { recursive: true, force: true }).catch(() => {})
    report.cleanup.tempDirsRemoved = !existsSync(runDir) && !existsSync(workspace)
    if (exportDir) {
      await writeFile(join(exportDir, 'smoke-report.json'), JSON.stringify(report, null, 2))
    }
  }
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await cleanupAll()
    process.exit(130)
  })
}

async function launchStudio() {
  const fd = openSync(logFile, 'a')
  try {
    child = spawn('bash', ['scripts/dev.sh'], {
      cwd: rootDir,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        V8_INSPECTOR_PORT: '0',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: userData,
        CCLINK_STUDIO_RENDERER_PORT: new URL(rendererOrigin).port,
      },
      detached: true,
      stdio: ['ignore', fd, fd],
    })
  } finally {
    closeSync(fd)
  }

  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const log = await readFile(logFile, 'utf8').catch(() => '')
    const match = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
    mainInspector = log.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[\w-]+)/)?.[1]
    if (match) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${match[1]}`, { noDefaults: true })
      page = browser
        .contexts()
        .flatMap((ctx) => ctx.pages())
        .find((p) => p.url().startsWith(rendererOrigin))
      if (page) break
      await browser.close()
    }
    await sleep(300)
  }
  if (!page) throw new Error('Isolated Studio renderer did not become ready')
  await page.bringToFront()
  await page.setViewportSize({ width: 1480, height: 920 }).catch(() => {})
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await page.evaluate(async (ws) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path: ws })
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('right', 'user')
  }, workspace)
  await sleep(1000)
}

// Only the spawned test main process has this loopback inspector. Verify its profile
// before sending input to the exact embedded WebContents (CDP page input bypasses Electron).
async function pressBrowserCopy(targetPage, alt = false) {
  if (!mainInspector) {
    report.browserInputFallback = 'Isolated main inspector unavailable; CDP key input only'
    return targetPage.keyboard.press(alt ? 'Alt+Meta+c' : 'Meta+c')
  }
  const socket = new WebSocket(mainInspector)
  const url = targetPage.url()
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Main-process input timed out')), 5000)
      socket.onopen = () =>
        socket.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: {
              expression: `(() => {
          const {app,webContents,BrowserWindow} = process.mainModule.require('electron')
          if (app.getPath('userData') !== ${JSON.stringify(userData)}) throw Error('Unexpected profile')
          const wc = webContents.getAllWebContents().find(w => w.getURL() === ${JSON.stringify(url)})
          if (!wc) throw Error('Missing test WebContents')
          BrowserWindow.fromWebContents(wc)?.focus()
          wc.focus()
          const input = {keyCode: 'C', modifiers: ${JSON.stringify(alt ? ['meta', 'alt'] : ['meta'])}}
          wc.sendInputEvent({...input, type:'keyDown'})
          wc.sendInputEvent({...input, type:'keyUp'})
        })()`,
            },
          }),
        )
      socket.onmessage = ({ data }) => {
        const reply = JSON.parse(data)
        if (reply.id !== 1) return
        clearTimeout(timer)
        const failure = reply.error || reply.result?.exceptionDetails
        if (failure)
          reject(new Error(failure.exception?.description || failure.text || failure.message))
        else resolve()
      }
      socket.onerror = () => {
        clearTimeout(timer)
        reject(new Error('Main inspector connection failed'))
      }
    })
  } catch (error) {
    report.browserInputFallback = error.message
    await targetPage.keyboard.press(alt ? 'Alt+Meta+c' : 'Meta+c')
  } finally {
    socket.close()
  }
}

async function shot(name) {
  const filename = `${name}.png`
  await page.screenshot({ path: join(runDir, filename) })
  if (!report.screenshots.includes(filename)) report.screenshots.push(filename)
  return filename
}

async function waitForBrowserPage(urlPrefix, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = browser
      .contexts()
      .flatMap((ctx) => ctx.pages())
      .find((p) => p.url().startsWith(urlPrefix))
    if (found) return found
    await sleep(200)
  }
  throw new Error(`Embedded browser page not found: ${urlPrefix}`)
}

async function waitForAnyToast(timeoutMs = 10_000) {
  const loc = page.locator('.toast-success, .toast-error').first()
  await loc.waitFor({ state: 'visible', timeout: timeoutMs })
  const className = (await loc.getAttribute('class')) || ''
  const message = (await loc.locator('.toast-message').innerText()).trim()
  const actions = (await loc.locator('.toast-action').allInnerTexts()).map((s) => s.trim())
  const type = className.includes('toast-success')
    ? 'success'
    : className.includes('toast-error')
      ? 'error'
      : 'info'
  const layout = await loc.locator('.toast-message').evaluate((el) => {
    const box = el.getBoundingClientRect()
    return {
      width: el.clientWidth,
      textWidth: el.scrollWidth,
      height: el.clientHeight,
      textHeight: el.scrollHeight,
      visible:
        box.left >= 0 &&
        box.right <= innerWidth &&
        box.top >= 0 &&
        box.bottom <= innerHeight &&
        el.scrollWidth <= el.clientWidth &&
        el.scrollHeight <= el.clientHeight,
    }
  })
  return { loc, type, className, message, actions, layout }
}

async function dismissToast() {
  await page.evaluate(async () => {
    const { useToastStore } = await import('/src/components/common/Toast.tsx')
    useToastStore.getState().dismiss()
  })
}

async function listDownloads() {
  return page.evaluate(() => window.cclinkStudio.browser.listDownloads())
}

async function waitForDownloadTerminal(sourceUrl, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const list = await listDownloads()
    const matches = list.filter(
      (d) => d.sourceUrl === sourceUrl && (d.status === 'completed' || d.status === 'failed'),
    )
    if (matches.length > 0) return matches
    await sleep(200)
  }
  return []
}

async function readMagicHex(filePath, len = 12) {
  const buf = await readFile(filePath)
  return { size: buf.length, magicHex: buf.subarray(0, len).toString('hex') }
}

try {
  await launchStudio()

  await page.evaluate(() => {
    window.__imgSmoke = {
      nativeMenus: [],
      imageCopied: [],
      agentErrors: [],
      agentComplete: false,
    }
    window.cclinkStudio.browser.onNativeContextMenuOpened((payload) => {
      window.__imgSmoke.nativeMenus.push({ ...payload, at: Date.now() })
    })
    window.cclinkStudio.browser.onImageCopied((kind) => {
      window.__imgSmoke.imageCopied.push({ kind, at: Date.now() })
    })
    window.cclinkStudio.agent.onError((err) => {
      window.__imgSmoke.agentErrors.push({ code: err.code, message: err.message })
    })
    window.cclinkStudio.agent.onComplete(() => {
      window.__imgSmoke.agentComplete = true
    })
  })

  // ── 1A: Real local Agent reply with Markdown image + full test card injection ──
  const agentImgUrl = `${baseUrl}/assets/cclink-smoke-agent-reply.png`
  let realAgentResult = { attempted: false }
  try {
    const composer = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
    const sendBtn = page.locator('[data-agent-action="send"]:visible').last()
    if (await composer.isVisible({ timeout: 5000 }).catch(() => false)) {
      realAgentResult.attempted = true
      await composer.fill(
        `请只回复下面这一行 Markdown 图片语法，不要加任何其他文字或代码块：\n![真实Agent测试图](${agentImgUrl})`,
      )
      await sendBtn.click()
      const deadline = Date.now() + 30_000
      while (Date.now() < deadline) {
        const hasCard = await page
          .locator('.message-image-card[aria-label="图片：真实Agent测试图"]')
          .isVisible()
          .catch(() => false)
        const status = await page.evaluate(() => ({
          errors: window.__imgSmoke.agentErrors,
          complete: window.__imgSmoke.agentComplete,
        }))
        if (hasCard) {
          realAgentResult.succeeded = true
          realAgentResult.renderedCard = true
          break
        }
        if (status.errors.length > 0) {
          realAgentResult.succeeded = false
          realAgentResult.errors = status.errors
          break
        }
        if (status.complete) {
          realAgentResult.succeeded = false
          realAgentResult.note = 'Agent completed without rendering exact target card'
          break
        }
        await sleep(500)
      }
      if (realAgentResult.succeeded === undefined) {
        realAgentResult.succeeded = false
        realAgentResult.note = 'Timed out after 30s waiting for real local Agent reply'
      }
    }
  } catch (err) {
    realAgentResult = { attempted: true, succeeded: false, error: err.message }
  }
  report.realAgentAttempt = realAgentResult

  const urls = {
    png: `${baseUrl}/assets/cclink-smoke-blue-panel.png`,
    dupPng: `${baseUrl}/dup/cclink-smoke-blue-panel.png`,
    webp: `${baseUrl}/assets/cclink-smoke-webp-banner.webp`,
    extless: `${baseUrl}/it/u=3404750680,3323511159&fm=253&fmt=auto&app=138&f=JPEG`,
    realNet: REAL_NET_URL,
    fakeHtml: `${baseUrl}/fake-image.jpg`,
    spoofedMime: `${baseUrl}/spoofed-mime.jpg`,
    forbidden403: `${baseUrl}/forbidden.jpg`,
    directPng: `${baseUrl}/assets/cclink-smoke-direct-tab.png`,
    directWebp: `${baseUrl}/assets/cclink-smoke-direct-tab.webp`,
    normalPage: `${baseUrl}/page-with-image.html`,
  }

  await page.evaluate(async (u) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const store = useAgentStore.getState()
    const convId = store.activeConversationId
    const msgId = 'smoke-assistant-images-1'
    store.startStreamingMessage(msgId, convId, 'smoke-run-1')
    store.appendStreamDelta(
      [
        '这里是一段可拖选的会话正文文本_AGENT_SELECT_TEST。',
        '',
        `![PNG蓝色示例图](${u.png})`,
        '',
        `![PNG重名测试图](${u.dupPng})`,
        '',
        `![WebP原格式测试图](${u.webp})`,
        '',
        `![银翼杀手雨中独白](${u.extless})`,
        '',
        `![百度实网图片](${u.realNet})`,
        '',
        `![伪图片HTML](${u.fakeHtml})`,
        '',
        `![伪造MIME图](${u.spoofedMime})`,
        '',
        `![防盗链403图](${u.forbidden403})`,
      ].join('\n'),
      convId,
    )
    store.finishStreamingMessage(convId, 'smoke-run-1')
  }, urls)

  const cardByTitle = (title) =>
    page.locator(`.message-image-card[aria-label="图片：${title}"]`).first()
  const pngCard = cardByTitle('PNG蓝色示例图')
  const dupCard = cardByTitle('PNG重名测试图')
  const webpCard = cardByTitle('WebP原格式测试图')
  const extlessCard = cardByTitle('银翼杀手雨中独白')
  const realNetCard = cardByTitle('百度实网图片')
  const fakeHtmlCard = cardByTitle('伪图片HTML')
  const spoofedCard = cardByTitle('伪造MIME图')
  const forbiddenCard = cardByTitle('防盗链403图')

  await pngCard.waitFor({ state: 'visible', timeout: 10_000 })
  await pngCard.scrollIntoViewIfNeeded()

  const unsavedState = await pngCard.evaluate((el) => ({
    status: el.querySelector('.message-image-status')?.textContent?.trim(),
    dataState: el.querySelector('.message-image-status')?.getAttribute('data-state'),
    location: el.querySelector('.message-image-location')?.textContent?.trim(),
    thumb: el.querySelector('.message-image-thumb')?.textContent?.trim(),
    imgCount: el.querySelectorAll('img').length,
    buttons: Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim()),
  }))
  const storeBeforeClick = await listDownloads()
  await shot('01-cards-unsaved')
  const check11Pass =
    realAgentResult.succeeded &&
    realAgentResult.renderedCard &&
    unsavedState.dataState === 'online' &&
    Boolean(unsavedState.status?.includes('未保存')) &&
    unsavedState.location === '127.0.0.1' &&
    unsavedState.imgCount === 0 &&
    unsavedState.buttons.includes('保存图片') &&
    storeBeforeClick.length === 0
  recordCheck(
    '1.1',
    '未保存消息图片卡片展示、图标占位与不自动下载（含真实本地 Agent 产出）',
    check11Pass ? 'PASS' : 'FAIL',
    '真实UI渲染验证',
    {
      realAgentAttempt: realAgentResult,
      unsavedState,
      storeDownloadsBeforeClick: storeBeforeClick.length,
      screenshot: '01-cards-unsaved.png',
    },
  )

  // ── 1B: Click「保存图片」on PNG, duplicate PNG, WebP, extensionless URL, real network URL ──
  async function tryCardSave(card, url, shotName = null) {
    await dismissToast()
    await card.scrollIntoViewIfNeeded()
    await card.locator('button', { hasText: '保存图片' }).click()
    const toast = await waitForAnyToast(12_000).catch((e) => ({ error: e.message }))
    if (shotName) await shot(shotName)
    const records = await waitForDownloadTerminal(url, 12_000)
    const latest = records.sort((a, b) => b.createdAt - a.createdAt)[0]
    if (latest?.status === 'completed') trackNewDownloads(latest.savedPath)
    let magic = null
    if (latest?.status === 'completed' && latest.savedPath && existsSync(latest.savedPath)) {
      magic = await readMagicHex(latest.savedPath)
    }
    return {
      url,
      toast: toast.error
        ? toast
        : { type: toast.type, message: toast.message, actions: toast.actions },
      record: latest
        ? {
            id: latest.id,
            status: latest.status,
            savedPath: latest.savedPath ?? null,
            suggestedFilename: latest.suggestedFilename,
            imageErrorCode: latest.imageErrorCode ?? null,
            errorMessage: latest.errorMessage ?? null,
            receivedBytes: latest.receivedBytes ?? null,
          }
        : null,
      fileExists: Boolean(latest?.savedPath && existsSync(latest.savedPath)),
      magic,
    }
  }

  const savePng = await tryCardSave(pngCard, urls.png, '02-card-save-png-result')
  let toastCopyPathCheck = null
  if (savePng.record?.status === 'completed' && savePng.toast?.actions?.includes('复制路径')) {
    setClipboardSentinel('SENTINEL_TOAST_COPY_PATH')
    await page
      .locator('.toast .toast-action', { hasText: '复制路径' })
      .click()
      .catch(() => {})
    await sleep(400)
    const pasted = pbpaste()
    toastCopyPathCheck = { pasted, matches: pasted === savePng.record.savedPath }
  }

  const saveDup = await tryCardSave(dupCard, urls.dupPng)
  const saveWebp = await tryCardSave(webpCard, urls.webp)
  const saveExtless = await tryCardSave(extlessCard, urls.extless)
  const saveRealNet = await tryCardSave(realNetCard, urls.realNet)

  const saveAllSucceeded =
    savePng.record?.status === 'completed' &&
    savePng.fileExists &&
    toastCopyPathCheck?.matches &&
    savePng.toast.actions.includes('在 Finder 中显示') &&
    [savePng, saveDup, saveRealNet].every((r) =>
      r.magic?.magicHex.startsWith('89504e470d0a1a0a'),
    ) &&
    saveWebp.magic?.magicHex.endsWith('57454250') &&
    saveExtless.magic?.magicHex.startsWith('ffd8ff') &&
    basename(savePng.record.savedPath) === 'cclink-smoke-blue-panel.png' &&
    saveDup.record?.status === 'completed' &&
    basename(saveDup.record.savedPath) === 'cclink-smoke-blue-panel-1.png' &&
    saveWebp.record?.status === 'completed' &&
    basename(saveWebp.record.savedPath) === 'cclink-smoke-webp-banner.webp' &&
    saveExtless.record?.status === 'completed' &&
    basename(saveExtless.record.savedPath) === '银翼杀手雨中独白.jpg'

  recordCheck(
    '1.2',
    '卡片一键保存（PNG / 重名-1 / WebP / 无扩展名图床 / 实网 URL）→ ~/Downloads + Toast + 复制路径',
    saveAllSucceeded ? 'PASS' : 'FAIL',
    '真实UI点击验证',
    {
      savePng,
      saveDup,
      saveWebp,
      saveExtless,
      saveRealNet,
      toastCopyPathCheck,
      screenshot: '02-card-save-png-result.png',
    },
  )

  // ── 6A: Context menu on unsaved card + Escape close ──
  await forbiddenCard.scrollIntoViewIfNeeded()
  await forbiddenCard.click({ button: 'right', position: { x: 20, y: 12 } })
  const menu = page.locator('[role="menu"]').first()
  await menu.waitFor({ state: 'visible', timeout: 5_000 })
  const unsavedMenuItems = await menu.locator('[role^="menuitem"]').evaluateAll((els) =>
    els.map((el) => ({
      label: el.textContent?.trim(),
      disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
    })),
  )
  await shot('03-card-context-menu-unsaved')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden', timeout: 5_000 })

  // ── 2, 3B, 5: Embedded Browser (Direct PNG/WebP Tab, Normal Page <img>, Text Selection, Manual will-download) ──
  const openBrowserTab = async (url) =>
    page.evaluate(
      async ({ url, ws }) => {
        const { openDefaultBrowserTab } =
          await import('/src/features/web-resources/open-default-browser-tab.ts')
        return (await openDefaultBrowserTab({ kind: 'local', path: ws }, { initialUrl: url })).tabId
      },
      { url, ws: workspace },
    )

  // Open direct PNG image Tab
  const directPngTabId = await openBrowserTab(urls.directPng)
  const directPngPage = await waitForBrowserPage(urls.directPng)
  await directPngPage.waitForLoadState('load')
  await sleep(1000)
  const directPngDims = await directPngPage.evaluate(() => {
    const img = document.body?.firstElementChild
    return {
      contentType: document.contentType,
      isImg: img instanceof HTMLImageElement,
      naturalWidth: img?.naturalWidth ?? 0,
      naturalHeight: img?.naturalHeight ?? 0,
    }
  })
  await shot('04-browser-direct-image-tab')

  // Real right-click on standalone PNG image Tab
  const menusBeforeDirect = await page.evaluate(() => window.__imgSmoke.nativeMenus.length)
  await directPngPage.mouse.click(200, 200, { button: 'right' })
  await sleep(400)
  const menusAfterDirect = await page.evaluate(() => window.__imgSmoke.nativeMenus.length)
  const directMenuTriggered = menusAfterDirect > menusBeforeDirect

  // Standalone PNG Tab ⌘C (bitmap) & ⌥⌘C (unsaved -> URL)
  await directPngPage.mouse.click(200, 200)
  await sleep(300)
  setClipboardSentinel('SENTINEL_DIRECT_PNG_CMDC')
  await dismissToast()
  await pressBrowserCopy(directPngPage)
  await sleep(700)
  const clipDirectPngCmdC = clipboardInfo()
  const toastDirectPngCmdC = await page
    .locator('.toast .toast-message')
    .first()
    .innerText({ timeout: 1500 })
    .catch(() => null)

  setClipboardSentinel('SENTINEL_DIRECT_PNG_OPT_CMDC_UNSAVED')
  await dismissToast()
  await pressBrowserCopy(directPngPage, true)
  await sleep(500)
  const pastedDirectPngUrl = pbpaste()

  // Equivalent IPC browser saveImage (exact handler called by native menu 保存图片)
  const directSaveRes = await page.evaluate(
    ({ sourceUrl, sourceTabId, workspaceKey }) =>
      window.cclinkStudio.browser.saveImage({
        sourceUrl,
        sourceTabId,
        workspaceKey,
        destination: 'downloads',
      }),
    { sourceUrl: urls.directPng, sourceTabId: directPngTabId, workspaceKey: workspace },
  )
  if (directSaveRes.success && directSaveRes.download?.savedPath) {
    await trackNewDownloads(directSaveRes.download.savedPath)
  }

  // Standalone WebP Tab ⌘C (bitmap -> PNG in clipboard!)
  await openBrowserTab(urls.directWebp)
  const directWebpPage = await waitForBrowserPage(urls.directWebp)
  await directWebpPage.waitForLoadState('load')
  await sleep(1000)
  const directWebpDims = await directWebpPage.evaluate(() => {
    const img = document.body?.firstElementChild
    return {
      contentType: document.contentType,
      naturalWidth: img?.naturalWidth ?? 0,
      naturalHeight: img?.naturalHeight ?? 0,
    }
  })
  await directWebpPage.mouse.click(200, 200)
  await sleep(300)
  setClipboardSentinel('SENTINEL_DIRECT_WEBP_CMDC')
  await pressBrowserCopy(directWebpPage)
  await sleep(700)
  const clipDirectWebpCmdC = clipboardInfo()

  // Normal HTML page: text selection ⌘C + <img> right-click + manual <a download> (Playwright decoupling!)
  const normalPageTabId = await openBrowserTab(urls.normalPage)
  const normalPage = await waitForBrowserPage(urls.normalPage)
  await normalPage.waitForLoadState('load')
  await sleep(800)
  await shot('05-browser-normal-page')

  setClipboardSentinel('SENTINEL_WEB_TEXT_SEL')
  await normalPage.evaluate(() => {
    const el = document.getElementById('selectable-text')
    const range = document.createRange()
    range.selectNodeContents(el)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  })
  await normalPage.keyboard.press('Meta+c')
  await sleep(500)
  const pastedWebText = pbpaste()
  const clipWebTextInfo = clipboardInfo()
  await normalPage.evaluate(() => window.getSelection()?.removeAllRanges())

  const menusBeforePageImg = await page.evaluate(() => window.__imgSmoke.nativeMenus.length)
  await normalPage.locator('#page-img').click({ button: 'right' })
  await sleep(400)
  const menusAfterPageImg = await page.evaluate(() => window.__imgSmoke.nativeMenus.length)
  const pageImgMenuTriggered = menusAfterPageImg > menusBeforePageImg

  // Check 5: Trigger real Chromium will-download via <a download> on unclaimed Browser Tab!
  const manualUrl = `${baseUrl}/manual-download.txt`
  await normalPage.locator('#manual-dl').click()
  const manualDone = await waitForDownloadTerminal(manualUrl, 15_000)
  if (manualDone[0]?.savedPath) await trackNewDownloads(manualDone[0].savedPath)

  // Also download PNG, WebP, and DirectPNG via Chromium will-download if saveImage failed, so we can
  // still exercise saved MessageImageCard UI, saved copy bitmap/path, saved context menu, and file-missing!
  let savedViaWillDownloadFallback = false
  let pngSavedPath = savePng.record?.status === 'completed' ? savePng.record.savedPath : null
  let webpSavedPath = saveWebp.record?.status === 'completed' ? saveWebp.record.savedPath : null
  let directPngSavedPath = directSaveRes.success ? directSaveRes.download.savedPath : null

  if (!pngSavedPath) {
    savedViaWillDownloadFallback = true
    await normalPage.locator('#dl-png').click()
    await sleep(600)
    await normalPage.locator('#dl-webp').click()
    await sleep(600)
    await normalPage.locator('#dl-direct-png').click()
    await sleep(1000)
    const dlList = await listDownloads()
    const findDone = (u) => dlList.find((d) => d.sourceUrl === u && d.status === 'completed')
    pngSavedPath = findDone(urls.png)?.savedPath ?? null
    webpSavedPath = findDone(urls.webp)?.savedPath ?? null
    directPngSavedPath = findDone(urls.directPng)?.savedPath ?? null
    for (const p of [pngSavedPath, webpSavedPath, directPngSavedPath]) {
      if (p) await trackNewDownloads(p)
    }
  }

  // Open downloads popover & verify records + zero duplicate accounting for manual download!
  const allDownloads = await listDownloads()
  const manualMatches = allDownloads.filter((d) => d.sourceUrl === manualUrl)
  const dlBtn = page.locator('.browser-downloads-button').first()
  const dlBtnVisible = await dlBtn.isVisible().catch(() => false)
  let popoverItems = []
  if (dlBtnVisible) {
    await dlBtn.click()
    const dlPopover = page.locator('.browser-downloads-popover').first()
    await dlPopover.waitFor({ state: 'visible', timeout: 5_000 })
    popoverItems = await dlPopover.locator('.browser-download-item').evaluateAll((els) =>
      els.map((el) => ({
        name: el.querySelector('.browser-download-name')?.textContent?.trim(),
        status: el.querySelector('.browser-download-status')?.textContent?.trim(),
        title: el.getAttribute('title'),
      })),
    )
    await shot('06-downloads-popover')
    await page.keyboard.press('Escape')
  }

  const manualFileContent = manualMatches[0]?.savedPath
    ? await readFile(manualMatches[0].savedPath, 'utf8').catch(() => null)
    : null
  const check5Pass =
    manualFileContent === 'CCLink Studio manual download smoke payload 2026-12-08\n' &&
    manualMatches.length === 1 &&
    manualMatches[0].status === 'completed' &&
    Boolean(manualMatches[0].savedPath && existsSync(manualMatches[0].savedPath)) &&
    popoverItems.some((item) => item.name?.includes('cclink-smoke-manual-download.txt'))

  recordCheck(
    '5',
    'Playwright 解耦：手动下载记入 BrowserDownloadStore / 下载气泡且不重复记账两条',
    check5Pass ? 'PASS' : 'FAIL',
    '真实UI点击验证',
    {
      normalPageTabId,
      manualFileContent,
      manualDownloadCount: manualMatches.length,
      manualRecord: manualMatches[0] ?? null,
      manualFileExists: Boolean(
        manualMatches[0]?.savedPath && existsSync(manualMatches[0].savedPath),
      ),
      dlBtnVisible,
      popoverItemCount: popoverItems.length,
      popoverItems,
      totalStoreRecords: allDownloads.length,
      screenshot: '06-downloads-popover.png',
    },
  )

  // Now test ⌥⌘C on standalone directPng Tab AFTER it has a completed saved record!
  let pastedDirectPngSavedPath = null
  if (directPngSavedPath) {
    await page.evaluate(async (id) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      useTabStore.getState().activateTab(id)
    }, directPngTabId)
    await sleep(600)
    await directPngPage.mouse.click(200, 200)
    await sleep(300)
    setClipboardSentinel('SENTINEL_DIRECT_PNG_OPT_CMDC_SAVED')
    await dismissToast()
    await pressBrowserCopy(directPngPage, true)
    await sleep(500)
    pastedDirectPngSavedPath = pbpaste()
  }

  recordCheck(
    '2',
    '浏览器独立图片 Tab 与普通网页 <img> 原生右键触发 + 等价保存链路',
    directMenuTriggered && pageImgMenuTriggered && directSaveRes.success ? 'PARTIAL' : 'FAIL',
    '真实 UI 右键触发与等价保存 IPC；原生菜单项与系统对话框待人工点击',
    {
      directPngDims,
      directMenuTriggered,
      pageImgMenuTriggered,
      directSaveRes,
      systemEvents: report.systemEvents,
      screenshots: ['04-browser-direct-image-tab.png', '05-browser-normal-page.png'],
    },
  )

  const check32Pass =
    toastDirectPngCmdC === '已复制图片' &&
    clipDirectPngCmdC.includes('«class PNGf»') &&
    clipDirectWebpCmdC.includes('«class PNGf»') &&
    pastedDirectPngUrl === urls.directPng &&
    directPngSavedPath &&
    pastedDirectPngSavedPath === directPngSavedPath &&
    pastedWebText === 'CCLink Studio 图片验收可选中文本 20261208' &&
    !clipWebTextInfo.includes('«class PNGf»')

  recordCheck(
    '3.2',
    '独立图片 Tab（PNG/WebP）⌘C 位图、⌥⌘C 地址/路径与普通网页选区 ⌘C',
    check32Pass ? 'PASS' : report.browserInputFallback ? 'PARTIAL' : 'FAIL',
    '真实UI键盘验证',
    {
      clipDirectPngCmdC,
      toastDirectPngCmdC,
      clipDirectWebpCmdC,
      directWebpDims,
      pastedDirectPngUrl,
      pastedDirectPngSavedPath,
      expectedSavedPath: directPngSavedPath,
      pastedWebText,
      clipWebTextInfo,
      copiedEvents: await page.evaluate(() => window.__imgSmoke.imageCopied.slice()),
    },
  )

  // ── 3A & 6B: Saved MessageImageCard UI, context menu, copy bitmap (PNG & WebP), focus ⌘C / ⌥⌘C, Agent text selection ──
  await pngCard.scrollIntoViewIfNeeded()
  const pngSavedCardState = await pngCard.evaluate((el) => ({
    status: el.querySelector('.message-image-status')?.textContent?.trim(),
    dataState: el.querySelector('.message-image-status')?.getAttribute('data-state'),
    location: el.querySelector('.message-image-location')?.textContent?.trim(),
    buttons: Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim()),
  }))
  await shot('07-card-saved-state')

  // Saved card context menu + Escape + click「复制路径」
  await pngCard.click({ button: 'right', position: { x: 20, y: 12 } })
  await menu.waitFor({ state: 'visible', timeout: 5_000 })
  const savedMenuItems = await menu.locator('[role^="menuitem"]').evaluateAll((els) =>
    els.map((el) => ({
      label: el.textContent?.trim(),
      disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
    })),
  )
  await shot('08-card-context-menu-saved')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden', timeout: 5_000 })

  let pastedFromContextMenu = null
  if (pngSavedCardState.dataState === 'saved') {
    setClipboardSentinel('SENTINEL_CTX_MENU_COPY_PATH')
    await pngCard.click({ button: 'right', position: { x: 20, y: 12 } })
    await menu.waitFor({ state: 'visible', timeout: 5_000 })
    await menu.locator('[role^="menuitem"]', { hasText: '复制路径' }).click()
    await sleep(400)
    pastedFromContextMenu = pbpaste()
  }

  recordCheck(
    '6',
    '消息图片卡片统一右键菜单（未保存/已保存项、Escape 关闭与菜单执行）',
    unsavedMenuItems.length > 0 &&
      savedMenuItems.length > 0 &&
      (!pngSavedPath || pastedFromContextMenu === pngSavedPath)
      ? 'PASS'
      : 'FAIL',
    '真实UI点击验证',
    {
      savedViaWillDownloadFallback,
      unsavedMenuItems,
      savedMenuItems,
      escapeClosedBoth: true,
      pastedFromContextMenu,
      expectedPngPath: pngSavedPath,
      screenshots: ['03-card-context-menu-unsaved.png', '08-card-context-menu-saved.png'],
    },
  )

  // Copy bitmap & shortcuts on saved/unsaved MessageImageCard + Agent text selection
  let clipPngBtn = null
  let clipWebpBtn = null
  let clipPngCardCmdC = null
  let pastedPngCardOptCmdC = null
  let clipWebpCardCmdC = null
  let activeIsPngCard = false
  let webpShortcut = null

  if (pngSavedCardState.dataState === 'saved') {
    setClipboardSentinel('SENTINEL_PNG_BTN')
    await pngCard.locator('button', { hasText: '复制图片' }).click()
    await sleep(600)
    clipPngBtn = clipboardInfo()

    await pngCard.locator('.message-image-summary').click()
    activeIsPngCard = await pngCard.evaluate((el) => document.activeElement === el)
    setClipboardSentinel('SENTINEL_PNG_CARD_CMDC')
    await dismissToast()
    await page.keyboard.press('Meta+c')
    await sleep(600)
    clipPngCardCmdC = clipboardInfo()

    setClipboardSentinel('SENTINEL_PNG_CARD_OPT_CMDC')
    await dismissToast()
    await page.keyboard.press('Alt+Meta+c')
    await sleep(500)
    pastedPngCardOptCmdC = pbpaste()
  }

  const webpSavedState = await webpCard.evaluate((el) =>
    el.querySelector('.message-image-status')?.getAttribute('data-state'),
  )
  if (webpSavedState === 'saved') {
    await webpCard.scrollIntoViewIfNeeded()
    setClipboardSentinel('SENTINEL_WEBP_BTN')
    await webpCard.locator('button', { hasText: '复制图片' }).click()
    await sleep(600)
    clipWebpBtn = clipboardInfo()

    await webpCard.locator('.message-image-summary').click()
    webpShortcut = await webpCard.evaluate((el) => ({
      focused: document.activeElement === el,
      documentFocused: document.hasFocus(),
      selectedText: window.getSelection()?.toString(),
    }))
    await dismissToast()
    setClipboardSentinel('SENTINEL_WEBP_CARD_CMDC')
    await page.keyboard.press('Meta+c')
    const result = await waitForAnyToast(4000).catch((error) => ({ message: error.message }))
    webpShortcut.toast = result.message
    clipWebpCardCmdC = clipboardInfo()
  }

  // Unsaved card focused ⌘C -> fallback to URL + info toast
  await forbiddenCard.scrollIntoViewIfNeeded()
  await forbiddenCard.locator('.message-image-summary').click()
  setClipboardSentinel('SENTINEL_UNSAVED_CARD_CMDC')
  await dismissToast()
  await page.keyboard.press('Meta+c')
  await sleep(500)
  const pastedUnsavedCmdC = pbpaste()

  // Agent text selection ⌘C -> must copy text, not image
  setClipboardSentinel('SENTINEL_AGENT_TEXT_SEL')
  const selectedAgentText = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      if (node.textContent?.includes('AGENT_SELECT_TEST')) {
        const range = document.createRange()
        range.selectNodeContents(node)
        const sel = window.getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
        return sel.toString()
      }
    }
    return ''
  })
  await page.keyboard.press('Meta+c')
  await sleep(500)
  const pastedAgentText = pbpaste()
  const clipAgentTextInfo = clipboardInfo()
  await page.evaluate(() => window.getSelection()?.removeAllRanges())

  const check31Pass =
    Boolean(clipPngBtn?.includes('«class PNGf»')) &&
    Boolean(clipWebpBtn?.includes('«class PNGf»')) &&
    Boolean(clipPngCardCmdC?.includes('«class PNGf»')) &&
    Boolean(clipWebpCardCmdC?.includes('«class PNGf»')) &&
    pastedPngCardOptCmdC === pngSavedPath &&
    pastedUnsavedCmdC === urls.forbidden403 &&
    pastedAgentText.includes('AGENT_SELECT_TEST') &&
    !clipAgentTextInfo.includes('«class PNGf»')

  recordCheck(
    '3.1',
    '消息卡片复制图片按钮、聚焦 ⌘C 位图（含 WebP）、⌥⌘C 路径与会话文本选区 ⌘C',
    check31Pass ? 'PASS' : 'FAIL',
    savedViaWillDownloadFallback
      ? '真实UI键盘/点击验证（已保存状态通过真实 Chromium will-download 落盘同步至卡片）'
      : '真实UI键盘/点击验证',
    {
      savedViaWillDownloadFallback,
      pngSavedCardState,
      activeIsPngCard,
      clipPngBtn,
      clipWebpBtn,
      clipPngCardCmdC,
      pastedPngCardOptCmdC,
      expectedPngPath: pngSavedPath,
      webpShortcut,
      clipWebpCardCmdC,
      pastedUnsavedCmdC,
      selectedAgentText,
      pastedAgentText,
      clipAgentTextInfo,
      screenshot: '07-card-saved-state.png',
    },
  )

  // ── 4: Degradation (moved file -> missing -> re-save; HTML fake image, spoofed MIME, 403) ──
  let missingState = null
  let resaveOutcome = null
  if (pngSavedPath && existsSync(pngSavedPath)) {
    const movedAwayPath = join(runDir, 'moved-away-blue-panel.png')
    await rename(pngSavedPath, movedAwayPath)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await pngCard.scrollIntoViewIfNeeded()
    await page
      .waitForFunction(
        () => {
          const card = document.querySelector(
            '.message-image-card[aria-label="图片：PNG蓝色示例图"]',
          )
          return (
            card?.querySelector('.message-image-status')?.getAttribute('data-state') === 'missing'
          )
        },
        null,
        { timeout: 10_000 },
      )
      .catch(() => {})
    missingState = await pngCard.evaluate((el) => ({
      status: el.querySelector('.message-image-status')?.textContent?.trim(),
      dataState: el.querySelector('.message-image-status')?.getAttribute('data-state'),
      buttons: Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim()),
    }))
    await shot('09-degraded-file-missing')

    if (missingState.buttons.includes('重新保存')) {
      await dismissToast()
      await pngCard.locator('button', { hasText: '重新保存' }).click()
      const resaveToast = await waitForAnyToast(10_000).catch((e) => ({ error: e.message }))
      await sleep(500)
      const cardAfterResave = await pngCard.evaluate((el) => ({
        status: el.querySelector('.message-image-status')?.textContent?.trim(),
        dataState: el.querySelector('.message-image-status')?.getAttribute('data-state'),
      }))
      resaveOutcome = {
        toast: resaveToast.error
          ? resaveToast
          : { type: resaveToast.type, message: resaveToast.message, actions: resaveToast.actions },
        cardAfterResave,
      }
    }
  }

  // Failure saves: HTML fake image, spoofed MIME, 403 Forbidden
  const beforeFailProbe = await safeReaddirDownloads()
  const beforeFailDownloads = new Set(beforeFailProbe.entries)

  await dismissToast()
  await fakeHtmlCard.scrollIntoViewIfNeeded()
  await fakeHtmlCard.locator('button', { hasText: '保存图片' }).click()
  const fakeHtmlToast = await waitForAnyToast(10_000)
  await shot('10-degraded-html-fake-image')

  await dismissToast()
  await spoofedCard.scrollIntoViewIfNeeded()
  await spoofedCard.locator('button', { hasText: '保存图片' }).click()
  const spoofedToast = await waitForAnyToast(10_000)

  await dismissToast()
  await forbiddenCard.scrollIntoViewIfNeeded()
  await forbiddenCard.locator('button', { hasText: '保存图片' }).click()
  const forbiddenToast = await waitForAnyToast(10_000)
  await shot('11-degraded-403-forbidden')

  await sleep(500)
  const afterFailProbe = await safeReaddirDownloads()
  const unexpectedAfterFail = afterFailProbe.ok
    ? afterFailProbe.entries.filter((name) => !beforeFailDownloads.has(name))
    : [
        'fake-image.jpg',
        'spoofed-mime.jpg',
        'forbidden.jpg',
        '伪图片HTML.jpg',
        '防盗链403图.jpg',
      ].filter((name) => existsSync(join(DOWNLOADS_DIR, name)))
  const stagingLeftovers = afterFailProbe.ok
    ? afterFailProbe.entries.filter((name) => name.startsWith('.cclink-image-'))
    : []
  const failedRecords = (await listDownloads())
    .filter((d) => [urls.fakeHtml, urls.spoofedMime, urls.forbidden403].includes(d.sourceUrl))
    .map((r) => ({
      sourceUrl: r.sourceUrl,
      status: r.status,
      savedPath: r.savedPath ?? null,
      imageErrorCode: r.imageErrorCode ?? null,
      errorMessage: r.errorMessage ?? null,
    }))

  const failCardsStillOnline = await page.evaluate(() =>
    ['图片：伪图片HTML', '图片：伪造MIME图', '图片：防盗链403图'].map((label) => {
      const el = document.querySelector(`.message-image-card[aria-label="${label}"]`)
      return {
        label,
        state: el?.querySelector('.message-image-status')?.getAttribute('data-state'),
        status: el?.querySelector('.message-image-status')?.textContent?.trim(),
      }
    }),
  )

  const check41MissingDetected =
    missingState?.status === '文件已移动或删除' &&
    Boolean(missingState?.buttons?.includes('重新保存'))
  const check41ResaveWorked = resaveOutcome?.cardAfterResave?.dataState === 'saved'
  const check42RejectFakeAnd403 =
    [fakeHtmlToast, spoofedToast, forbiddenToast].every((t) => t.layout.visible) &&
    fakeHtmlToast.type === 'error' &&
    spoofedToast.type === 'error' &&
    forbiddenToast.type === 'error' &&
    forbiddenToast.actions.includes('在浏览器打开') &&
    unexpectedAfterFail.length === 0 &&
    stagingLeftovers.length === 0 &&
    failCardsStillOnline.every((c) => c.state === 'online') &&
    failedRecords.some((r) => r.sourceUrl === urls.fakeHtml && r.imageErrorCode === 'not_image') &&
    failedRecords.some(
      (r) => r.sourceUrl === urls.spoofedMime && r.imageErrorCode === 'not_image',
    ) &&
    failedRecords.some(
      (r) => r.sourceUrl === urls.forbidden403 && r.imageErrorCode === 'referer_or_auth_blocked',
    )

  recordCheck(
    '4.1',
    '降级：已保存文件移走后显示「文件已移动或删除」并支持「重新保存」',
    check41MissingDetected && check41ResaveWorked ? 'PASS' : 'FAIL',
    '真实UI点击验证',
    {
      missingDetected: check41MissingDetected,
      resaveWorked: check41ResaveWorked,
      missingState,
      resaveOutcome,
      screenshot: '09-degraded-file-missing.png',
    },
  )

  recordCheck(
    '4.2',
    '降级：HTML 伪图片、伪造 MIME 与 403 地址拒绝保存、提示清楚且无文件/临时目录残留',
    check42RejectFakeAnd403 ? 'PASS' : 'FAIL',
    '真实UI点击验证',
    {
      fakeHtmlToast: {
        type: fakeHtmlToast.type,
        message: fakeHtmlToast.message,
        actions: fakeHtmlToast.actions,
      },
      spoofedToast: {
        type: spoofedToast.type,
        message: spoofedToast.message,
        actions: spoofedToast.actions,
      },
      forbiddenToast: {
        type: forbiddenToast.type,
        message: forbiddenToast.message,
        actions: forbiddenToast.actions,
      },
      toastLayouts: [fakeHtmlToast.layout, spoofedToast.layout, forbiddenToast.layout],
      unexpectedAfterFail,
      stagingLeftovers,
      downloadsReaddirChecked: afterFailProbe.ok,
      failedRecords,
      failCardsStillOnline,
      screenshots: ['10-degraded-html-fake-image.png', '11-degraded-403-forbidden.png'],
    },
  )

  report.finishedAt = new Date().toISOString()
  report.ok = report.checks.every((c) => c.status === 'PASS')
} catch (error) {
  report.ok = false
  report.fatalError = { message: error.message, stack: error.stack }
  report.logTail = (await readFile(logFile, 'utf8').catch(() => '')).slice(-4000)
  await shot('99-failure').catch(() => {})
  process.exitCode = 1
} finally {
  await cleanupAll()
  console.log(JSON.stringify(report, null, 2))
}
