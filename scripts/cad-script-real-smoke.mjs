#!/usr/bin/env node
// Real acceptance for free-form AI modelling (cad_run_script):
// isolated Studio + the user's real local Claude Agent, no Runtime stubs.
// Turn 1 creates a part, turn 2 revises it; Studio's own confirmation button is clicked,
// and the version chain on disk plus the auto-opened model tab are checked.
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-cad-script-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(44500 + Math.floor(Math.random() * 1000))
const { runDir, logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const workspace = await mkdtemp(join(homedir(), '.cclink-studio-cad-script-smoke-'))
const userData = join(runDir, 'user-data')
await mkdir(userData)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({ lastWorkspacePath: workspace, recentWorkspacePaths: [workspace] }),
)
const id = 'cad-script-smoke'
const TURNS = [
  '做一个 60×40×20 mm 的盒子，四个角各打一个 M3 螺丝通孔（距边 5mm），四条竖边倒 2mm 圆角。零件名叫「底座」。',
  '在这个底座 +Y 的侧面开一个 USB-C 口：9×3.5 mm，圆角 1.5 mm，中心高 10 mm，切穿侧壁。基于上一版修改。',
]
const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let child
let browser
let page
const observed = { confirmations: [], turns: [] }

async function listVersions() {
  const folder = join(workspace, '产品造型')
  const names = (await readdir(folder).catch(() => [])).filter((name) => !name.startsWith('.'))
  const versions = []
  for (const name of names) {
    const raw = await readFile(join(folder, name, 'revision.json'), 'utf8').catch(() => null)
    if (raw) versions.push(JSON.parse(raw))
  }
  return versions.sort((a, b) => a.generation - b.generation)
}

async function runTurn(text, expectedVersions) {
  const composer = page.locator('[data-agent-panel-runtime="local"] textarea').first()
  await composer.fill(text)
  await composer.press('Enter')
  const deadline = Date.now() + 8 * 60_000
  let started = false
  while (Date.now() < deadline) {
    const state = await page.evaluate(async (id) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const s = useAgentStore.getState()
      const c = s.conversations[id]
      return {
        loading: Boolean(c?.loading),
        pending: s.pendingConfirmations
          .filter((r) => r.conversationId === id)
          .map((r) => ({
            id: r.id,
            toolName: r.toolName,
            riskLevel: r.riskLevel,
            summary: r.summary,
          })),
      }
    }, id)
    if (state.loading) started = true
    for (const request of state.pending) {
      const allowed = /cad_run_script$/.test(request.toolName) || request.riskLevel === 'read'
      observed.confirmations.push({ ...request, allowed })
      if (/cad_run_script$/.test(request.toolName))
        await page.screenshot({
          path: join(runDir, `confirm-${observed.confirmations.length}.png`),
        })
      const item = page
        .locator('.conversation-confirmation-item')
        .filter({ hasText: request.toolName })
        .first()
      if (await item.isVisible().catch(() => false)) {
        await item.getByRole('button', { name: allowed ? '允许' : '拒绝', exact: true }).click()
      } else {
        await page.evaluate(
          async ({ rid, allowed }) => {
            await window.cclinkStudio.agent.resolveToolConfirmation(rid, allowed)
            const { useAgentStore } = await import('/src/stores/agent-store.ts')
            useAgentStore.getState().removePendingConfirmation(rid)
          },
          { rid: request.id, allowed },
        )
      }
      await sleep(500)
    }
    if (started && !state.loading && state.pending.length === 0) break
    await sleep(500)
  }
  const versions = await listVersions()
  const tabs = await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const s = useTabStore.getState()
    return (s.tabs ?? []).map((t) => ({ type: t.type, filePath: t.filePath, title: t.title }))
  })
  const reply = await page.evaluate(async (id) => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const messages = useAgentStore.getState().conversations[id]?.messages ?? []
    return messages.filter((m) => m.role === 'assistant').at(-1)?.rawText ?? ''
  }, id)
  observed.turns.push({ text, versions: versions.length, tabs, reply: reply.slice(-1200) })
  await sleep(2500)
  await page.screenshot({ path: join(runDir, `turn-${observed.turns.length}.png`) })
  assert(
    versions.length >= expectedVersions,
    `第 ${observed.turns.length} 轮结束后只有 ${versions.length} 个版本`,
  )
  return versions
}

try {
  const fd = openSync(logFile, 'w')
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
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const log = await readFile(logFile, 'utf8').catch(() => '')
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
  assert(page, 'Studio renderer did not start')
  await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {})
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await page.evaluate(
    async ({ workspace, id }) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({ kind: 'local', path: workspace })
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useAgentStore.getState().createConversation({
        id,
        activate: true,
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: { kind: 'local', path: workspace },
        },
      })
      useUIStore.getState().setAgentPanelMode('right', 'user')
    },
    { workspace, id },
  )
  await page.locator('[data-agent-panel-runtime="local"] textarea').first().waitFor()

  const first = await runTurn(TURNS[0], 1)
  const v1 = first.at(-1)
  assert(v1.measurements.valid && v1.measurements.solidCount >= 1, '第 1 版不是有效实体')
  const second = await runTurn(TURNS[1], 2)
  const v2 = second.at(-1)
  assert(v2.parentId && second.some((v) => v.id === v2.parentId), '第 2 版没有指向父版')
  assert(v2.generation >= 2 && v2.partName === v1.partName, '第 2 版没有沿用零件版本链')
  assert(v2.measurements.volumeMm3 < v1.measurements.volumeMm3, '第 2 版体积没有因开口变小')
  const opened = observed.turns
    .at(-1)
    .tabs.some((t) => t.type === 'model' && t.filePath?.endsWith(join(v2.id, 'model.stl')))
  assert(opened, '第 2 版预览没有自动打开')
  const result = {
    ok: true,
    runtimeWasStubbed: false,
    workspace,
    runDir,
    versions: second,
    observed,
  }
  await writeFile(join(runDir, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ ok: true, runDir, workspace, versions: second.length }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  await writeFile(join(runDir, 'observed.json'), JSON.stringify(observed, null, 2)).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: error.message, runDir, workspace }))
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => {})
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
    await sleep(1000)
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {}
  }
}
