#!/usr/bin/env node
// Route the USB pair across both layers, tune DDR, and check the saved board with KiCad.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-kicad-p5-acceptance-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39885'
const { rootDir, runDir, logFile, rendererOrigin } = createSmokeRuntime(import.meta.url)
const kicadCli =
  process.env.KICAD_CLI ?? join(homedir(), 'Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli')
assert(existsSync(kicadCli), 'KiCad 10 is required')

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function waitFor(predicate, label, timeout = 45_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await predicate()
    if (value) return value
    await sleep(200)
  }
  throw new Error(`Timeout: ${label}`)
}

await mkdir(join(rootDir, '.cache'), { recursive: true })
const workspace = await mkdtemp(join(rootDir, '.cache', 'kicad-p5-smoke-'))
const project = join(workspace, 'usb-ddr')
await cp(join(rootDir, 'scripts/fixtures/kicad-tuning'), project, { recursive: true })
const boardPath = join(project, 'usb-ddr.kicad_pcb')

const tee = await readFile(
  join(rootDir, 'scripts/fixtures/kicad-editing-regressions/tee.kicad_pcb'),
  'utf8',
)
const teePath = join(project, 'tee.kicad_pcb')
const lockedPath = join(project, 'locked.kicad_pcb')
const locked =
  tee.trimEnd().slice(0, -1) +
  '(group "fixed" (uuid "79d8d643-2249-4f27-a2dc-34b16a724963") (locked yes) (members "dc878d4e-b642-5460-97f6-9a5be535a838")))'
await writeFile(teePath, tee)
await writeFile(lockedPath, locked)
let child
let browser
let page
const errors = []
const checks = []
const pass = (name) => {
  checks.push(name)
  console.log(`  ok ${name}`)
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
          workspaceKey: project,
          workspacePath: project,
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
      lastWorkspacePath: project,
      recentWorkspacePaths: [project],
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
    120_000,
  )
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  page = await waitFor(
    () =>
      browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url().startsWith(`${rendererOrigin}/`)),
    'renderer',
  )
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1560, height: 1000 })
  await page.waitForSelector('.main-window', { timeout: 60_000 })
  await waitFor(
    () =>
      page.evaluate(async () => {
        const { useFsStore } = await import('/src/stores/fs-store.ts')
        return !useFsStore.getState().loading && !useFsStore.getState().switchingPath
      }),
    'initial workspace',
  )
  assert(
    await page.evaluate(async (path) => {
      await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      return openWorkspaceRef({ kind: 'local', path })
    }, project),
  )
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('hidden')
    useUIStore.getState().showPanel('files')
  })
  /** Board or schematic millimetres to screen pixels through the editor's SVG overlay. */
  const toScreen = (selector, x, y) =>
    page.evaluate(
      ({ selector, x, y }) => {
        const svg = document.querySelector(selector)
        const point = svg.createSVGPoint()
        point.x = x
        point.y = y
        const screen = point.matrixTransform(svg.getScreenCTM())
        return { x: screen.x, y: screen.y }
      },
      { selector, x, y },
    )
  const board = page.locator('[data-testid="kicad-board-editor"]')
  const pcb = (x, y) =>
    toScreen('[data-testid="kicad-board-editor"] .pcb-canvas svg.pcb-overlay', x, y)
  const clickAt = async (point) => {
    const screen = await pcb(point.x, point.y)
    const bounds = await board.locator('.pcb-canvas').boundingBox()
    assert(
      bounds &&
        screen.x > bounds.x &&
        screen.x < bounds.x + bounds.width &&
        screen.y > bounds.y &&
        screen.y < bounds.y + bounds.height,
      'point outside board viewport ' + JSON.stringify({ point, screen, bounds }),
    )
    await page.mouse.move(screen.x, screen.y)
    await sleep(60)
    await page.mouse.click(screen.x, screen.y)
    await sleep(60)
  }

  await page.locator('.file-tree-item.file').filter({ hasText: 'usb-ddr.kicad_pcb' }).click()
  await board.waitFor()
  await board.getByTestId('board-rules').waitFor()
  const revision = async () => Number(await board.getAttribute('data-revision'))
  const text = () =>
    page.evaluate(async (f) => (await window.cclinkStudio.eda.checkDocumentDisk(f)).text, boardPath)
  const original = await text()
  const hint = board.getByTestId('board-tool-hint')
  await board.getByRole('button', { name: /差分对/ }).click()
  await clickAt({ x: 10, y: 10 })
  await waitFor(async () => (await hint.textContent()).includes('差分对 USB_D+'), 'paired start')
  const v = await pcb(32, 10.5)
  await page.mouse.move(v.x, v.y)
  await page.keyboard.press('v')
  await waitFor(async () => (await hint.textContent()).includes('B.Cu'), 'via pair switches layer')
  const before = await revision()
  await clickAt({ x: 55, y: 10 })
  await waitFor(async () => (await revision()) > before, 'complete USB pair')
  const routed = await text()
  assert.equal((routed.match(/\(via\s/g) ?? []).length, 2)
  await page.keyboard.press('Meta+z')
  await waitFor(
    async () => (await text()) === original,
    'single undo restores both polarities and both vias',
  )
  await page.keyboard.press('Meta+Shift+z')
  await waitFor(async () => (await text()) === routed, 'redo USB pair')
  await page.keyboard.press('Escape')
  pass('route USB pair, place two vias, finish on opposite layer, undo and redo in one step')
  await clickAt({ x: 26, y: 23 })
  await page.keyboard.press('t')
  const probe = await pcb(28, 26)
  await page.mouse.move(probe.x, probe.y)
  await waitFor(
    async () => (await hint.textContent()).includes('38.500'),
    'live meander reaches DDR target',
  )
  const r = await revision()
  await clickAt({ x: 28, y: 26 })
  await waitFor(async () => (await revision()) > r, 'commit DDR meander')
  const panel = board.getByTestId('board-length-panel')
  assert.match(await panel.innerText(), /38.500/)
  await panel.getByRole('button', { name: 'DQ0' }).click()
  await board.locator('.pcb-canvas').click({ position: { x: 20, y: 20 } })
  await page.keyboard.press('Meta+s')
  await waitFor(
    async () => (await readFile(boardPath, 'utf8')) === (await text()),
    'saved routed and tuned PCB',
  )
  const report = join(runDir, 'after.json')
  execFileSync(kicadCli, ['pcb', 'drc', '--format', 'json', '-o', report, boardPath])
  const drc = JSON.parse(await readFile(report, 'utf8'))
  assert.deepEqual(drc.unconnected_items, [])
  assert.deepEqual(
    drc.violations.filter((v) => /clearance|length|shorting|diff_pair|skew/.test(v.type)),
    [],
  )
  await page.screenshot({ path: join(runDir, 'length-panel.png') })
  pass(
    'DDR length panel, selection and capped T preview; saved USB/DDR copper has no KiCad length, pair, clearance or open-net violations',
  )
  const checkBoard = async (file, reportName) => {
    const out = join(runDir, reportName + '.json')
    execFileSync(
      kicadCli,
      ['pcb', 'drc', '--format', 'json', '--severity-error', '-o', out, file],
      { stdio: 'pipe' },
    )
    const report = JSON.parse(await readFile(out, 'utf8'))
    assert.deepEqual(report.unconnected_items, [])
    assert.deepEqual(report.violations, [])
  }
  const memory = (path) =>
    page.evaluate(async (f) => (await window.cclinkStudio.eda.checkDocumentDisk(f)).text, path)
  await checkBoard(teePath, 'tee-before')
  await page.locator('.file-tree-item.file').filter({ hasText: 'tee.kicad_pcb' }).click()
  await waitFor(async () => (await board.innerText()).includes('tee.kicad_pcb'), 'tee open')
  await clickAt({ x: 18, y: 23 })
  await page.keyboard.press('d')
  await clickAt({ x: 18, y: 20 })
  await waitFor(async () => (await memory(teePath)) !== tee, 'T-junction track drag')
  const dragged = await memory(teePath)
  await board.focus()
  await page.keyboard.press('Meta+z')
  await waitFor(async () => (await memory(teePath)) === tee, 'exact T-junction undo')
  await page.keyboard.press('Meta+Shift+z')
  await waitFor(async () => (await memory(teePath)) === dragged, 'exact T-junction redo')
  await page.keyboard.press('Meta+s')
  await waitFor(async () => (await readFile(teePath, 'utf8')) === dragged, 'drag saved')
  await checkBoard(teePath, 'tee-after')
  await waitFor(async () => !(await board.locator('.sch-dirty').count()), 'save acknowledged')
  await board.focus()
  await page.keyboard.press('Meta+z')
  await waitFor(async () => (await memory(teePath)) === tee, 'undo after saving the drag')
  assert.equal(await readFile(teePath, 'utf8'), dragged)
  pass(
    'dragging a trace with a midpoint T keeps all three pads connected in KiCad, undo restores bytes',
  )
  await page.locator('.file-tree-item.file').filter({ hasText: 'locked.kicad_pcb' }).click()
  await waitFor(
    async () => (await board.innerText()).includes('locked.kicad_pcb'),
    'locked board open',
  )
  await clickAt({ x: 18, y: 23 })
  await page.keyboard.press('t')
  await waitFor(
    async () => (await page.locator('body').innerText()).includes('走线所在组已锁定'),
    'group lock message',
  )
  await clickAt({ x: 18, y: 26 })
  assert.equal(await memory(lockedPath), locked)
  assert.equal(await readFile(lockedPath, 'utf8'), locked)
  await checkBoard(lockedPath, 'locked-group')
  pass('length tuning on a locked group leaves KiCad geometry and group membership unchanged')
  assert.deepEqual(errors, [])
  console.log(`PASS ${checks.length} checks; evidence: ${runDir}`)
} catch (error) {
  console.error(error)
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => undefined)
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
  await rm(workspace, { recursive: true, force: true })
}
