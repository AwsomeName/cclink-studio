#!/usr/bin/env node
// Real acceptance for "an image the Agent draws shows in the conversation and opens in a tab".
// Uses the installed Codex with its own login (the model call consumes that account), the built
// app, an isolated Studio profile and a temp workspace. The request deliberately says nothing
// about where to save or how to cite the image: the Studio prompt has to make that happen.
// Run `pnpm build` first.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, resolve, extname } from 'node:path'
import { _electron as electron } from 'playwright-core'

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp'])
const runDir = await mkdtemp(join(tmpdir(), 'studio-codex-draw-'))
const workspace = await mkdtemp(join(homedir(), '.cclink-codex-draw-smoke-'))
const userData = join(runDir, 'user-data')
await mkdir(userData)
await mkdir(join(workspace, '规划'))
await writeFile(join(workspace, '规划', '说明.md'), '# 产品规划\n')
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
    componentSetupPageSeenVersion: 99,
    permissionMode: 'auto-except-destructive',
  }),
)

async function imagesIn(dir) {
  const found = []
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && IMAGE.has(extname(entry.name).toLowerCase()))
      found.push(join(entry.parentPath ?? entry.path, entry.name))
  }
  return found
}

let app
let page
try {
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: userData }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  delete env.CCLINK_STUDIO_EXPERIMENTAL_AGENT_BACKEND
  app = await electron.launch({ args: [resolve('.')], env })
  page = await app.firstWindow()
  await page.waitForSelector('.main-window', { timeout: 30000 })
  await page.evaluate(() => {
    window.__draw = { text: '', tools: [], completions: 0, errors: [] }
    const api = window.cclinkStudio.agent
    api.onStreamEvent((e) => {
      if (e.event?.type === 'text-delta') window.__draw.text += e.event.text
      const name = e.event?.name ?? e.event?.toolName
      if (name) window.__draw.tools.push(name)
    })
    api.onComplete(() => window.__draw.completions++)
    api.onError((e) => window.__draw.errors.push({ code: e.code, message: e.message }))
  })
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, workspace)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator('.app-topbar-agent-actions')
    .getByRole('button', { name: '新建项目会话', exact: true })
    .last()
    .click()
  await page
    .locator('[data-agent-landmark="composer"] textarea:visible')
    .last()
    .fill(
      '帮我画一张简单的产品架构示意图：AI 眼镜 → 智能戒指 → 机器人 三个阶段，用 SVG 画就行。画好后在回复里给我看。',
    )
  await page.locator('[data-agent-action="send"]:visible').last().click()
  await page.waitForFunction(
    () => window.__draw.completions > 0 || window.__draw.errors.length,
    null,
    {
      timeout: 300000,
    },
  )
  const run = await page.evaluate(() => window.__draw)
  await writeFile(join(runDir, 'run.json'), JSON.stringify(run, null, 2))
  assert.deepEqual(run.errors, [], 'Codex run failed')

  // 1. The image was saved inside the conversation's workspace.
  const saved = await imagesIn(workspace)
  console.log('saved:', saved)
  assert.ok(saved.length > 0, 'Codex saved no image inside the workspace')

  // 2. The reply cites it and Studio shows the real image inline.
  const card = page.locator('.agent-message.assistant .message-image-card').last()
  await card.waitFor({ state: 'visible', timeout: 20000 })
  const cardState = await card.evaluate((node) => ({
    status: node.querySelector('.message-image-status')?.textContent,
    location: node.querySelector('.message-image-location')?.textContent,
  }))
  console.log('card:', cardState)
  assert.ok(saved.includes(cardState.location), 'Reply image does not point at the saved file')
  await page.waitForFunction(
    () => {
      const image = [...document.querySelectorAll('img.message-image-local')].at(-1)
      return image?.complete && image.naturalWidth > 0
    },
    null,
    { timeout: 20000 },
  )
  await page
    .locator('.agent-message.assistant')
    .last()
    .screenshot({ path: join(runDir, 'reply.png') })

  // 3. Clicking the card opens it in the image preview tab.
  await card.locator('.message-image-details strong').click()
  await page
    .locator('.file-preview.image img')
    .first()
    .waitFor({ state: 'visible', timeout: 15000 })
  await page.screenshot({ path: join(runDir, 'tab.png') })
  console.log(`PASS real Codex drew ${cardState.location}\nARTIFACTS ${runDir}`)
} catch (error) {
  if (page) {
    await page.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
    const run = await page.evaluate(() => window.__draw).catch(() => null)
    await writeFile(join(runDir, 'run.json'), JSON.stringify(run, null, 2)).catch(() => {})
    console.error('reply text:', run?.text?.slice(-1500))
    console.error('files:', await imagesIn(workspace).catch(() => []))
  }
  console.error(`FAIL ${error.stack}\nARTIFACTS ${runDir}`)
  process.exitCode = 1
} finally {
  await app?.close().catch(() => {})
  await rm(workspace, { recursive: true, force: true })
}
