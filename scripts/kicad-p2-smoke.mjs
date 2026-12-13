#!/usr/bin/env node
// Real Electron acceptance for P2 of the KiCad editors (ADR 0054): KiCad's design rules in
// the board editor (rules panel, net-class track widths), live clearance conflicts while routing
// (shown, refused, or allowed with "允许违规"), and footprints dragged with their tracks (⌘-drag
// moves them alone). Mouse and keyboard in the running app, on KiCad's pic_programmer demo.
// Usage: node scripts/kicad-p2-smoke.mjs [KiCad demos folder, default scripts/fixtures/kicad-demos]
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-kicad-p2-acceptance-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39880'
const { rootDir, runDir, logFile, rendererOrigin } = createSmokeRuntime(import.meta.url)
const demos = resolve(
  process.argv.slice(2).find((arg) => !arg.startsWith('--')) ??
    new URL('./fixtures/kicad-demos', import.meta.url).pathname,
)
const kicadCli =
  process.env.KICAD_CLI ?? join(homedir(), 'Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli')
assert(existsSync(join(demos, 'pic_programmer')), `KiCad demos not found at ${demos}`)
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
const workspace = await mkdtemp(join(rootDir, '.cache', 'kicad-p2-smoke-'))
const project = join(workspace, 'pic_programmer')
await cp(join(demos, 'pic_programmer'), project, { recursive: true })
const boardPath = join(project, 'pic_programmer.kicad_pcb')

let child
let browser
let page
const errors = []
const checks = []
const pass = (name) => {
  checks.push(name)
  console.log(`  ok ${name}`)
}
const toasts = async () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[class*=toast]')].map((node) => node.textContent),
  )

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
  const shot = (name) => page.screenshot({ path: join(runDir, `${name}.png`) })
  const parsed = (path) =>
    page.evaluate(
      async ({ file, root }) => {
        const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
        const board = parseKicadBoard((await window.cclinkStudio.eda.checkDocumentDisk(file)).text)
        return {
          namedNets: board.namedNets,
          graphics: board.graphics.map((g) => ({
            uuid: g.uuid,
            kind: g.kind,
            layer: g.layer,
            points: g.points,
          })),
          tracks: board.tracks.map((t) => ({ uuid: t.uuid, start: t.start, end: t.end })),
          zones: board.zones.map((z) => ({
            uuid: z.uuid,
            net: z.net,
            keepout: z.keepout,
            outline: z.outline,
            filled: z.filled.length,
          })),
        }
      },
      { file: path, root: rootDir },
    )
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
    await page.mouse.move(screen.x, screen.y)
    await sleep(60)
    await page.mouse.click(screen.x, screen.y)
    await sleep(60)
  }

  const routeHint = () => board.locator('[data-testid="board-tool-hint"]').innerText()
  const trackCount = async () => (await parsed(boardPath)).tracks
  /** Pads, a footprint with tracks on its pads, and footprint positions, read with Studio's code. */
  const info = (what, uuid) =>
    page.evaluate(
      async ({ file, root, what, uuid }) => {
        const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
        const { placedPads } = await import(`/@fs${root}/src/shared/eda/kicad-pcb-connectivity.ts`)
        const { planFootprintMove } = await import(`/@fs${root}/src/shared/eda/kicad-pcb-edit.ts`)
        const board = parseKicadBoard((await window.cclinkStudio.eda.checkDocumentDisk(file)).text)
        if (what === 'pads')
          return placedPads(board)
            .filter((p) => p.pad.net && p.pad.type !== 'np_thru_hole' && p.layers.includes('F.Cu'))
            .map((p) => ({ net: p.pad.net, at: p.center }))
        if (what === 'routed') {
          const fp = board.footprints.find(
            (f) => !f.locked && planFootprintMove(board, [f.uuid], 1, 0).tracks.length >= 2,
          )
          return {
            uuid: fp.uuid,
            at: fp.at,
            ref: fp.reference,
            tracks: planFootprintMove(board, [fp.uuid], 1, 0).tracks.map((t) => t.uuid),
          }
        }
        return board.footprints.find((f) => f.uuid === uuid).at
      },
      { file: boardPath, root: rootDir, what, uuid },
    )

  await page.locator('.file-tree-item.file').filter({ hasText: 'pic_programmer.kicad_pcb' }).click()
  await board.waitFor({ timeout: 60_000 })
  await waitFor(async () => (await board.getAttribute('data-revision')) !== null, 'board open')

  // 1. KiCad's rules, from the project file.
  const rulesPanel = board.locator('[data-testid="board-rules"]')
  await rulesPanel.waitFor({ timeout: 30_000 })
  const rulesText = await rulesPanel.innerText()
  assert.match(rulesText, /来自 KiCad 工程/)
  assert.match(rulesText, /POWER\s+0\.28 \/ 0\.8/)
  pass('rules-panel-from-kicad-project')

  // 2. Route from a GND pad (net class POWER): width 0.8 from the class; ending on another net's
  // pad is a conflict, shown and refused.
  await board.getByRole('combobox', { name: '布线模式' }).selectOption('highlight')
  const pads = await info('pads')
  const gnd = pads.find((pad) => pad.net === 'GND')
  const other = pads
    .filter((pad) => pad.net !== 'GND')
    .sort(
      (a, b) =>
        Math.hypot(a.at.x - gnd.at.x, a.at.y - gnd.at.y) -
        Math.hypot(b.at.x - gnd.at.x, b.at.y - gnd.at.y),
    )[0]
  const tracksBefore = (await trackCount()).length
  await page.keyboard.press('Escape')
  await board.getByRole('button', { name: /布线/ }).first().click()
  await clickAt(gnd.at)
  assert.match(await routeHint(), /线宽 0\.8 mm/)
  const target = await pcb(other.at.x, other.at.y)
  await page.mouse.move(target.x, target.y, { steps: 6 })
  await waitFor(
    async () => (await board.locator('[data-testid="route-conflict"]').count()) > 0,
    'conflict marked',
  )
  assert.match(await routeHint(), /冲突/)
  await shot('01-route-conflict')
  await page.mouse.click(target.x, target.y)
  await sleep(500)
  await page.keyboard.press('Escape')
  await sleep(800)
  assert.equal((await trackCount()).length, tracksBefore, 'conflicting segment was refused')
  pass('route-conflict-shown-and-refused')

  // 3. "允许违规": the same segment goes down (then undone).
  await board.locator('input[aria-label="允许违规"]').check()
  await clickAt(gnd.at)
  await page.mouse.move(target.x, target.y, { steps: 6 })
  await page.mouse.click(target.x, target.y)
  await sleep(300)
  await page.keyboard.press('Escape')
  await waitFor(async () => (await trackCount()).length > tracksBefore, 'allowed segment added')
  await page.keyboard.press('Escape')
  await board.locator('input[aria-label="允许违规"]').uncheck()
  await board.click({ position: { x: 5, y: 5 } }).catch(() => undefined)
  await page.keyboard.press('Meta+z')
  await waitFor(async () => (await trackCount()).length === tracksBefore, 'undo allowed segment')
  pass('allow-violations-switch')

  // 4. Drag a routed footprint: tracks on its pads follow.
  const routed = await info('routed')
  const before = new Map((await trackCount()).map((track) => [track.uuid, track]))
  const from = await pcb(routed.at.x, routed.at.y)
  const to = await pcb(routed.at.x + 1, routed.at.y)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, from.y, { steps: 6 })
  await page.mouse.move(to.x, to.y, { steps: 6 })
  await shot('02-drag-follow')
  await page.mouse.up()
  await waitFor(async () => {
    const now = new Map((await trackCount()).map((track) => [track.uuid, track]))
    return routed.tracks.every((uuid) => {
      const a = before.get(uuid)
      const b = now.get(uuid)
      return (
        b && (Math.abs(b.start.x - a.start.x - 1) < 0.01 || Math.abs(b.end.x - a.end.x - 1) < 0.01)
      )
    })
  }, 'tracks followed')
  pass(`drag-footprint-tracks-follow (${routed.ref}, ${routed.tracks.length} tracks)`)

  // 5. ⌘-drag: the footprint alone.
  const fixed = new Map((await trackCount()).map((track) => [track.uuid, track]))
  const from2 = await pcb(routed.at.x + 1, routed.at.y)
  const to2 = await pcb(routed.at.x + 2, routed.at.y)
  await page.mouse.move(from2.x, from2.y)
  await page.keyboard.down('Meta')
  await page.mouse.down()
  await page.mouse.move(to2.x, to2.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.up('Meta')
  await waitFor(async () => {
    const fp = await info('at', routed.uuid)
    return Math.abs(fp.x - (routed.at.x + 2)) < 0.01
  }, 'footprint moved alone')
  const now = new Map((await trackCount()).map((track) => [track.uuid, track]))
  for (const uuid of routed.tracks) assert.deepEqual(now.get(uuid).start, fixed.get(uuid).start)
  pass('cmd-drag-moves-footprint-alone')

  // 6. Save: KiCad validates.
  await page.keyboard.press('Meta+s')
  await waitFor(
    async () => (await board.locator('.sch-status').innerText()).includes('校验通过'),
    'saved',
    120_000,
  )
  pass('saved-validated-by-kicad')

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
