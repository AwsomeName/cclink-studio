#!/usr/bin/env node
// Real Electron check that a Markdown image in an Agent reply pointing at a workspace file shows
// inline and opens in the image preview tab. Only the model's reply is injected; file reads, the
// fs boundary and the tab are the real ones. Runs in an isolated profile and temp workspace.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-reply-image-smoke-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(43500 + Math.floor(Math.random() * 1500))
const { runDir, logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const workspace = await mkdtemp(join(homedir(), '.cclink-studio-reply-image-smoke-'))
const outside = await mkdtemp(join(tmpdir(), 'studio-reply-image-outside-'))
const userData = join(runDir, 'user-data')
await mkdir(userData)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({ lastWorkspacePath: workspace, recentWorkspacePaths: [workspace] }),
)
await writeFile(
  join(userData, 'workspace-state.json'),
  JSON.stringify({
    version: 2,
    workspaces: {},
    localWorkspaces: {
      'reply-image-smoke': {
        workspaceKey: workspace,
        workspacePath: workspace,
        ownerKey: null,
        updatedAt: Date.now(),
        storage: 'fallback',
        projectId: null,
      },
    },
  }),
)

/** A solid-colour RGB PNG, enough for the renderer to decode and measure. */
function png(width, height, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf) => {
    let c = 0xffffffff
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3)])
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3)
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const folder = '个人职业与创业规划'
const fileName = '2026-12-12 从 AI 眼镜到机器人.png'
const imagePath = join(workspace, folder, fileName)
await mkdir(join(workspace, folder))
await writeFile(imagePath, png(360, 480, [22, 52, 73]))
await writeFile(join(outside, 'outside.png'), png(40, 40, [200, 0, 0]))

let browser
let runtimeChild
function startRuntime() {
  const fd = openSync(logFile, 'w')
  try {
    runtimeChild = spawn('bash', ['scripts/dev.sh'], {
      cwd: rootDir,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: userData,
        CCLINK_STUDIO_RENDERER_PORT: new URL(rendererOrigin).port,
        CLAUDE_CONFIG_DIR: join(runDir, 'claude-config'),
      },
      detached: true,
      stdio: ['ignore', fd, fd],
    })
  } finally {
    closeSync(fd)
  }
}
async function stopRuntime() {
  if (!runtimeChild) return
  const pid = runtimeChild.pid
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    return
  }
  await new Promise((resolve) => setTimeout(resolve, 1000))
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // Already exited.
  }
  runtimeChild = null
}
function assert(value, message) {
  if (!value) throw new Error(message)
}
async function connect() {
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    const log = await readFile(logFile, 'utf8').catch(() => '')
    const match = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
    if (match) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${match[1]}`)
      const page = browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url().startsWith(rendererOrigin))
      if (page) {
        await page.waitForSelector('.main-window', { timeout: 30000 })
        return page
      }
      await browser.close()
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  throw new Error('Isolated Studio renderer did not become ready')
}

const encodedRelative = encodeURI(`${folder}/${fileName}`)
const reply = [
  '架构图如下：',
  '',
  `![相对路径·已编码](${encodedRelative})`,
  '',
  `![绝对路径](<${imagePath}>)`,
  '',
  `![工作空间外](<${join(outside, 'outside.png')}>)`,
].join('\n')

let failed = false
try {
  startRuntime()
  const page = await connect()
  await page.evaluate(async (path) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path })
  }, workspace)
  await page.evaluate(async (text) => {
    const [{ useAgentStore }, { useWorkspaceStore }, { useUIStore }, { useAppPageStore }] =
      await Promise.all([
        import('/src/stores/agent-store.ts'),
        import('/src/stores/workspace-store.ts'),
        import('/src/stores/ui-store.ts'),
        import('/src/stores/app-page-store.ts'),
      ])
    // A fresh profile opens on the component settings page; the conversation lives in the workbench.
    useAppPageStore.getState().showWorkbench()
    const store = useAgentStore.getState()
    const id = store.createConversation({
      id: 'reply-image-smoke',
      activate: true,
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
      },
    })
    store.addUserMessage('画一张架构图', id)
    store.startStreamingMessage('reply-image-smoke-reply', id, 'run-1')
    store.appendStreamDelta(text, id)
    store.finishStreamingMessage(id, 'run-1')
    store.switchConversation(id)
    useUIStore.getState().setAgentPanelMode('right', 'user')
  }, reply)

  const cards = page.locator('.agent-message.assistant .message-image-card')
  await cards.nth(2).waitFor({ state: 'visible', timeout: 20000 })
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.message-image-card img.message-image-local')].filter(
        (image) => image.complete && image.naturalWidth === 360 && image.naturalHeight === 480,
      ).length === 2,
    undefined,
    { timeout: 20000 },
  )
  const states = await cards.evaluateAll((nodes) =>
    nodes.map((node) => ({
      status: node.querySelector('.message-image-status')?.textContent,
      location: node.querySelector('.message-image-location')?.textContent,
      openable: node.getAttribute('data-openable'),
    })),
  )
  console.log(JSON.stringify(states, null, 2))
  assert(states[0].location === imagePath, 'Encoded relative path did not resolve to the file')
  assert(states[1].location === imagePath, 'Absolute path did not resolve to the file')
  assert(
    states.slice(0, 2).every((state) => state.status === '本地图片'),
    'Workspace images are not shown as local images',
  )
  assert(
    states[2].status?.startsWith('图片不在当前工作空间内') && states[2].openable !== 'true',
    'Outside image did not explain the failure or still offers to open',
  )
  await page
    .locator('.agent-message.assistant')
    .last()
    .screenshot({ path: join(runDir, 'reply.png') })

  // Clicking the card body (not a button) opens the image in the preview tab, once.
  await cards.nth(0).locator('.message-image-details strong').click()
  await page
    .locator('.file-preview.image img')
    .first()
    .waitFor({ state: 'visible', timeout: 15000 })
  await cards.nth(1).locator('img.message-image-local').click()
  const tabs = await page.evaluate(async (path) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const state = useTabStore.getState()
    const matches = state.tabs.filter((tab) => tab.filePath === path)
    return {
      count: matches.length,
      type: matches[0]?.type,
      active: state.tabs.find((tab) => tab.id === state.activeTabId)?.filePath === path,
    }
  }, imagePath)
  console.log(JSON.stringify(tabs))
  assert(tabs.count === 1 && tabs.type === 'file-preview' && tabs.active, 'Tab did not open once')
  await page.screenshot({ path: join(runDir, 'tab.png') })
  console.log('PASS · screenshots in ' + runDir)
} catch (error) {
  failed = true
  console.error(error)
  const page = browser?.contexts().flatMap((context) => context.pages())[0]
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => undefined)
  console.error(
    await page
      ?.evaluate(() => {
        const card = document.querySelector('.message-image-card')
        const chain = []
        for (let node = card; node; node = node.parentElement) {
          const style = getComputedStyle(node)
          const box = node.getBoundingClientRect()
          if (style.display === 'none' || box.width === 0 || box.height === 0)
            chain.push(
              `${node.tagName}.${node.className} ${style.display} ${box.width}x${box.height}`,
            )
        }
        return chain.slice(0, 6).join('\n')
      })
      .catch(() => ''),
  )
  console.error('Log: ' + logFile)
} finally {
  await browser?.close().catch(() => undefined)
  await stopRuntime()
  await rm(workspace, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
  if (failed) process.exitCode = 1
}
