#!/usr/bin/env node
// Actual Electron + a real user-supplied xlsx file. Never adds fixtures to the repository.
// Usage: node scripts/xlsx-preview-smoke.mjs <path/to/file.xlsx>
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-xlsx-acceptance-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39877'
const { rootDir, runDir, logFile, rendererOrigin } = createSmokeRuntime(import.meta.url)
const xlsxPath = resolve(
  process.argv.slice(2).find((arg) => arg !== '--') ||
    join(rootDir, '生产/CF2605060/CF2605060/CF2605060.xlsx'),
)
const workspacePath = dirname(xlsxPath)
const fileName = basename(xlsxPath)
const hash = async () =>
  createHash('sha256')
    .update(await readFile(xlsxPath))
    .digest('hex')
const before = await hash()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const errors = []
let child, browser

async function waitFor(predicate, label, timeout = 45_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await predicate()
    if (value) return value
    await sleep(250)
  }
  throw new Error(`Timeout: ${label}`)
}

try {
  await mkdir(join(runDir, 'user-data'), { recursive: true })
  await writeFile(
    join(runDir, 'user-data', 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        0: {
          workspaceKey: workspacePath,
          workspacePath,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  await writeFile(
    join(runDir, 'user-data', 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspacePath,
      recentWorkspacePaths: [workspacePath],
      componentSetupPageSeenVersion: 2,
    }),
  )
  const fd = openSync(logFile, 'w')
  child = spawn('bash', ['scripts/dev.sh'], {
    cwd: rootDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: join(runDir, 'user-data'),
      CCLINK_STUDIO_RENDERER_PORT: process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT,
    },
    detached: true,
    stdio: ['ignore', fd, fd],
  })
  closeSync(fd)
  const port = await waitFor(
    async () => {
      const log = await readFile(logFile, 'utf8').catch(() => '')
      return (
        log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1] ||
        log.match(/\[CCLink Studio\] CDP .*?:\s*(\d+)/)?.[1]
      )
    },
    'Electron CDP',
    90_000,
  )
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  const page = await waitFor(
    () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url().startsWith(`${rendererOrigin}/`)),
    'renderer',
  )
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForSelector('.main-window')
  await waitFor(
    () =>
      page.evaluate(async () => {
        const { useFsStore } = await import('/src/stores/fs-store.ts')
        return !useFsStore.getState().loading && !useFsStore.getState().switchingPath
      }),
    'initial workspace',
  )
  const opened = await page.evaluate(async (path) => {
    await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    return openWorkspaceRef({ kind: 'local', path })
  }, workspacePath)
  assert(opened, 'workspace opened')
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('hidden')
    useUIStore.getState().showPanel('files')
  })

  // 用户动作：在文件树里点击 xlsx。
  await page.locator('.file-tree-item.file').filter({ hasText: fileName }).click()
  await page.locator('.file-preview.spreadsheet').waitFor({ timeout: 20_000 })
  assert.equal(await page.getByText('暂无内置预览器', { exact: true }).count(), 0)

  const result = await page.evaluate((path) => window.cclinkStudio.fs.renderFile(path), xlsxPath)
  assert.equal(result.kind, 'spreadsheet-preview')
  assert(result.sheets.length > 0, 'has sheets')

  const tabs = page.locator('.spreadsheet-preview-tab')
  assert.equal(await tabs.count(), result.sheets.length)
  for (let index = 0; index < result.sheets.length; index += 1) {
    const sheet = result.sheets[index]
    await tabs.nth(index).click()
    await waitFor(
      async () => (await tabs.nth(index).getAttribute('aria-selected')) === 'true',
      `select ${sheet.name}`,
    )
    const domCells = await page
      .locator('.spreadsheet-preview-grid tbody td')
      .evaluateAll((cells) => cells.map((cell) => cell.textContent).filter(Boolean))
    const dataCells = sheet.rows.flat().filter((cell) => cell?.text).length
    assert(sheet.rows.length === 0 || domCells.length > 0, `sheet ${sheet.name} renders cells`)
    await page.screenshot({ path: join(runDir, `sheet-${index + 1}.png`) })
    console.log(
      `PASS sheet "${sheet.name}": ${sheet.totalRows}×${sheet.totalColumns}, ${dataCells} cells, ${sheet.merges.length} merges`,
    )
    console.log(`  sample: ${domCells.slice(0, 12).join(' | ')}`)
  }

  assert.equal(await hash(), before, 'xlsx unchanged')
  assert.deepEqual(errors, [])
  console.log(`PASS real Electron xlsx preview; evidence: ${runDir}`)
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await browser?.close()
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
    await sleep(750)
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {}
  }
}
