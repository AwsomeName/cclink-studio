#!/usr/bin/env node
// Replay the copper audit through the actual editor, then check each drop in KiCad.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39889'
const studio = createDevelopmentSmoke(import.meta.url)
const { rootDir, runDir } = studio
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

const workspace = await mkdtemp(join(studio.home, 'kicad-audit-smoke-'))

const project = workspace
const filename = (name) => name + '.kicad_pcb'
const path = (name) => join(project, filename(name))
const sources = new Map()
for (const name of [
  'cut-arc-before',
  'trap-move-before',
  'lock-tangent',
  'rect-tangent-before',
  'pad-pair-before',
  'width-before',
  'slot-before',
  'roundhole-before',
  'trap-before',
  'fp-before',
  'arc-edge-before',
]) {
  await cp(join(rootDir, 'scripts/fixtures/kicad-audit', filename(name)), path(name))
  sources.set(name, await readFile(path(name), 'utf8'))
}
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
  page = (await studio.launch()).page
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

  const checkBoard = async (file, reportName, opens = 0) => {
    const out = join(runDir, reportName + '.json')
    execFileSync(
      kicadCli,
      ['pcb', 'drc', '--format', 'json', '--severity-error', '-o', out, file],
      { stdio: 'pipe' },
    )
    const report = JSON.parse(await readFile(out, 'utf8'))
    assert.equal(report.unconnected_items.length, opens)
    assert.deepEqual(report.violations, [])
  }
  const memory = (path) =>
    page.evaluate(async (f) => (await window.cclinkStudio.eda.checkDocumentDisk(f)).text, path)
  const openBoard = async (name) => {
    await page.getByRole('treeitem', { name, exact: true }).click()
    await waitFor(
      async () => (await board.locator('.sch-title').textContent()) === name,
      name + ' open',
    )
    await board.getByTestId('board-rules').waitFor()
    await board.getByLabel('布线模式').selectOption('shove')
    await board.focus()
    await page.keyboard.press('0')
    await board.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))),
        ),
    )
  }
  const dragPad = async (x = 10, y = 23, toX = 10, toY = 20) => {
    const start = await pcb(x, y),
      end = await pcb(toX, toY)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 10 })
    await page.mouse.up()
  }

  const message = async (text) => (await page.locator('body').innerText()).includes(text)
  const verify = async (name, opens = 0) => {
    const original = sources.get(name)
    await waitFor(async () => (await memory(path(name))) !== original, name + ' drop')
    const copy = join(runDir, filename(name))
    await writeFile(copy, await memory(path(name)))
    await checkBoard(copy, name, opens)
    await board.focus()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+z')
    await waitFor(async () => (await memory(path(name))) === original, name + ' exact undo')
    pass(name + ' DRC and exact undo')
  }
  for (const [name, x] of [
    ['rect-tangent-before', 7.85],
    ['pad-pair-before', 8.1],
  ]) {
    await openBoard(filename(name))
    await waitFor(async () => !(await message('断开网络 DQ0')), 'toast closed')
    await dragPad(x, 15, x - 2, 15)
    await waitFor(() => message('断开网络 DQ0'), name + ' protected')
    assert.equal(await memory(path(name)), sources.get(name))
    pass(name + ' prevents split')
  }
  for (const name of ['cut-arc-before', 'trap-move-before', 'lock-tangent']) {
    await openBoard(filename(name))
    await dragPad(10, 15, 8, 15)
    await verify(name, name === 'lock-tangent' ? 1 : 0)
  }
  const hint = board.getByTestId('board-tool-hint')
  for (const [name, x, y, toX, toY, width, net] of [
    ['width-before', 22, 22, 38, 22, '0.15', 'GND'],
    ['arc-edge-before', 22, 24.4, 28, 27, '0.3', 'GND'],
    ['trap-before', 12.5, 10, 12.5, 20, '0.2', 'SIG'],
    ['slot-before', 26, 17, 34, 17, '0.2', 'SIG'],
    ['roundhole-before', 26, 15, 34, 15, '0.2', 'SIG'],
    ['fp-before', 22, 20.3, 38, 20.3, '0.2', 'SIG'],
  ]) {
    await openBoard(filename(name))
    await board.getByLabel('线宽', { exact: true }).selectOption(width)
    await board.focus()
    await page.keyboard.press('x')
    await clickAt({ x, y })
    await waitFor(async () => (await hint.innerText()).includes('布线 ' + net), name + ' start')
    await clickAt({ x: toX, y: toY })
    if (width === '0.15') {
      await waitFor(() => message('最小线宽'), 'fixed width rejected')
      assert.equal(await memory(path(name)), sources.get(name))
      await page.keyboard.press('Escape')
      pass(name + ' refuses undersize track')
    } else await verify(name)
  }
  assert.deepEqual(errors, [])
  assert.equal(checks.length, 11)
} catch (error) {
  console.error(error)
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => undefined)
  process.exitCode = 1
} finally {
  await studio.stop()
  await rm(workspace, { recursive: true, force: true })
}
