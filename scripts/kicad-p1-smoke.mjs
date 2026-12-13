#!/usr/bin/env node
// Real Electron acceptance for P1 of the KiCad editors (ADR 0054): free-form shapes, rule
// areas and vertex editing on a board; older-format boards; dragging schematic parts with
// their wires. Every interaction goes through the mouse and keyboard in the running app.
// Usage: node scripts/kicad-p1-smoke.mjs [KiCad demos folder, default scripts/fixtures/kicad-demos]
// The older-format step needs KiCad's ecc83 demo: set KICAD_DEMOS to KiCad's full demos folder.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-kicad-p1-acceptance-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39880'
const { rootDir, runDir, logFile, rendererOrigin } = createSmokeRuntime(import.meta.url)
const demos = resolve(
  process.argv.slice(2).find((arg) => !arg.startsWith('--')) ??
    new URL('./fixtures/kicad-demos', import.meta.url).pathname,
)
const fullDemos = process.env.KICAD_DEMOS ?? ''
const ecc83 = fullDemos ? join(fullDemos, 'ecc83') : ''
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
const workspace = await mkdtemp(join(rootDir, '.cache', 'kicad-p1-smoke-'))
const project = join(workspace, 'pic_programmer')
await cp(join(demos, 'pic_programmer'), project, { recursive: true })
const boardPath = join(project, 'pic_programmer.kicad_pcb')
const schematicPath = join(project, 'pic_programmer.kicad_sch')
const oldBoardPath = join(project, 'ecc83-pp.kicad_pcb')
const withOldFormat = ecc83 !== '' && existsSync(join(ecc83, 'ecc83-pp.kicad_pcb'))
if (withOldFormat) await cp(join(ecc83, 'ecc83-pp.kicad_pcb'), oldBoardPath)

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

  // ---------- Board: free-form outline shapes ----------
  await page.locator('.file-tree-item.file').filter({ hasText: 'pic_programmer.kicad_pcb' }).click()
  await board.waitFor({ timeout: 60_000 })
  await waitFor(async () => (await board.getAttribute('data-revision')) !== null, 'board open')
  const before = await parsed(boardPath)
  const edge = before.graphics.filter((g) => g.layer === 'Edge.Cuts').flatMap((g) => g.points)
  const box = {
    minX: Math.min(...edge.map((p) => p.x)),
    maxX: Math.max(...edge.map((p) => p.x)),
    minY: Math.min(...edge.map((p) => p.y)),
    maxY: Math.max(...edge.map((p) => p.y)),
  }
  const inside = (fx, fy) => ({
    x: Math.round((box.minX + (box.maxX - box.minX) * fx) * 10) / 10,
    y: Math.round((box.minY + (box.maxY - box.minY) * fy) * 10) / 10,
  })

  // Polygon cut-out inside the board: four clicks, Enter.
  await board.getByRole('button', { name: /板框/ }).first().click()
  await board.locator('[data-testid="draw-polygon"]').click()
  assert.match(await board.locator('[data-testid="board-tool-hint"]').innerText(), /多边形板框/)
  const hole = [inside(0.45, 0.05), inside(0.55, 0.05), inside(0.55, 0.12), inside(0.45, 0.12)]
  for (const point of hole) await clickAt(point)
  await page.keyboard.press('Enter')
  const polygon = await waitFor(async () => {
    const graphics = (await parsed(boardPath)).graphics
    return graphics.find((g) => g.kind === 'poly' && g.layer === 'Edge.Cuts')
  }, 'polygon outline')
  assert.equal(polygon.points.length, 4)
  pass('draw-polygon-outline')

  // Select it by its edge, drag a vertex.
  const edgeMid = { x: (hole[0].x + hole[1].x) / 2, y: hole[0].y }
  await clickAt(edgeMid)
  await waitFor(
    async () => (await board.locator('[data-testid="shape-vertex"]').count()) === 4,
    'vertex handles',
  )
  const from = await pcb(hole[2].x, hole[2].y)
  const to = await pcb(hole[2].x + 3, hole[2].y + 2)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
  await waitFor(async () => {
    const graphic = (await parsed(boardPath)).graphics.find((g) => g.uuid === polygon.uuid)
    return graphic && Math.abs(graphic.points[2].x - (hole[2].x + 3)) < 0.06
  }, 'vertex dragged')
  pass('drag-outline-vertex')
  await page.keyboard.press('Escape')

  // An arc alone leaves the outline open: Studio marks two open ends; deleting it closes again.
  await board.getByRole('button', { name: /板框/ }).first().click()
  await board.locator('[data-testid="draw-arc"]').click()
  for (const point of [inside(0.2, 0.9), inside(0.3, 0.9), inside(0.25, 0.85)]) await clickAt(point)
  const arc = await waitFor(
    async () =>
      (await parsed(boardPath)).graphics.find((g) => g.kind === 'arc' && g.layer === 'Edge.Cuts'),
    'arc',
  )
  await waitFor(
    async () => /2 个断点/.test(await board.locator('.sch-status').innerText()),
    'gaps shown',
  )
  await shot('01-open-outline')
  await page.evaluate(
    ({ path, uuid }) =>
      window.cclinkStudio.eda.checkDocumentDisk(path).then((snap) =>
        window.cclinkStudio.eda.editDocument({
          path,
          revision: snap.revision,
          ops: [{ op: 'delete_board_items', uuids: [uuid] }],
        }),
      ),
    { path: boardPath, uuid: arc.uuid },
  )
  await waitFor(
    async () => (await board.locator('[data-testid="outline-gaps"]').count()) === 0,
    'gaps gone',
  )
  pass('outline-gaps')

  // ---------- Board: rule area and copper zone drawn as polygons ----------
  await board.getByRole('button', { name: /铺铜/ }).click()
  await board.locator('select[aria-label="区域类型"]').selectOption('keepout')
  await board.locator('[data-testid="draw-zone"]').click()
  for (const point of [inside(0.05, 0.3), inside(0.2, 0.3), inside(0.2, 0.45), inside(0.05, 0.45)])
    await clickAt(point)
  await page.keyboard.press('Enter')
  await waitFor(
    async () => (await parsed(boardPath)).zones.some((z) => z.keepout?.tracks),
    'rule area',
  )
  pass('draw-rule-area')

  await board.getByRole('button', { name: /铺铜/ }).click()
  await board.locator('select[aria-label="区域类型"]').selectOption('copper')
  await board.locator('select[aria-label="铺铜网络"]').selectOption('GND')
  await board.locator('[data-testid="draw-zone"]').click()
  const area = [inside(0.02, 0.2), inside(0.3, 0.2), inside(0.3, 0.6), inside(0.02, 0.6)]
  for (const point of area) await clickAt(point)
  await clickAt(area[0])
  await waitFor(
    async () =>
      (await parsed(boardPath)).zones.some((z) => z.net === 'GND' && !z.keepout && z.filled > 0),
    'GND zone filled by KiCad',
    180_000,
  )
  await shot('02-zones')
  pass('draw-copper-zone-filled-by-kicad')

  // Save: KiCad validates the edited board; its DRC accepts the outline.
  await page.keyboard.press('Meta+s')
  await waitFor(
    async () => (await board.locator('.sch-status').innerText()).includes('校验通过'),
    'saved',
    120_000,
  )
  const drcReport = join(runDir, 'drc.json')
  execFileSync(kicadCli, ['pcb', 'drc', '--format', 'json', '-o', drcReport, boardPath], {
    stdio: 'pipe',
  })
  const drc = JSON.parse(await readFile(drcReport, 'utf8'))
  assert.deepEqual(
    (drc.violations ?? []).filter((v) => v.type === 'invalid_outline'),
    [],
  )
  pass('kicad-accepts-saved-shapes')

  // ---------- Older-format board ----------
  if (withOldFormat) {
    await page.locator('.file-tree-item.file').filter({ hasText: 'ecc83-pp.kicad_pcb' }).click()
    const upgrade = page.locator('[data-testid="board-upgrade-format"]')
    await upgrade.waitFor({ timeout: 60_000 })
    assert.equal((await parsed(oldBoardPath)).namedNets, false)
    await upgrade.click()
    await waitFor(async () => (await parsed(oldBoardPath)).namedNets === true, 'upgraded', 120_000)
    await upgrade.waitFor({ state: 'detached' })
    await page.keyboard.press('Meta+z')
    await waitFor(async () => (await parsed(oldBoardPath)).namedNets === false, 'undo upgrade')
    pass('older-format-upgrade-is-explicit-and-undoable')
  } else console.log('  skip older-format (set KICAD_DEMOS to KiCad’s full demos folder)')

  // ---------- Schematic: drag a part, its wires follow ----------
  const groups = () =>
    page.evaluate(
      async ({ file, root }) => {
        const { parseKicadSchematic } = await import(
          `/@fs${root}/src/shared/eda/kicad-schematic.ts`
        )
        const { computeConnectivity } = await import(
          `/@fs${root}/src/shared/eda/kicad-connectivity.ts`
        )
        const sch = parseKicadSchematic(
          (await window.cclinkStudio.eda.checkDocumentDisk(file)).text,
        )
        const connectivity = computeConnectivity(sch)
        const nets = new Map()
        for (const [pin, net] of connectivity.pinNet) nets.set(net, [...(nets.get(net) ?? []), pin])
        return [...nets.values()]
          .filter((group) => group.length > 1)
          .map((group) => group.sort().join(' '))
          .sort()
      },
      { file: schematicPath, root: rootDir },
    )
  await page.locator('.file-tree-item.file').filter({ hasText: 'pic_programmer.kicad_sch' }).click()
  const schEditor = page.locator('[data-testid="kicad-schematic-editor"]')
  await schEditor.waitFor({ timeout: 60_000 })
  await waitFor(
    async () => (await schEditor.locator('svg g[data-uuid]').count()) > 0,
    'schematic drawn',
  )
  const c2 = await page.evaluate(
    async ({ file, root }) => {
      const { parseKicadSchematic } = await import(`/@fs${root}/src/shared/eda/kicad-schematic.ts`)
      const sch = parseKicadSchematic((await window.cclinkStudio.eda.checkDocumentDisk(file)).text)
      const symbol = sch.symbols.find((s) => s.reference === 'C2')
      return { uuid: symbol.uuid, at: symbol.at }
    },
    { file: schematicPath, root: rootDir },
  )
  const connectionsBefore = await groups()
  const sch = (x, y) => toScreen('[data-testid="kicad-schematic-editor"] .sch-canvas svg', x, y)
  const start = await sch(c2.at.x, c2.at.y)
  const end = await sch(c2.at.x + 2.54, c2.at.y + 5.08)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 6 })
  await page.mouse.move(end.x, end.y, { steps: 6 })
  assert.match(await schEditor.locator('[data-testid="drag-hint"]').innerText(), /导线跟随/)
  await shot('03-schematic-drag')
  await page.mouse.up()
  await waitFor(async () => {
    const moved = await page.evaluate(
      async ({ file, root, uuid }) => {
        const { parseKicadSchematic } = await import(
          `/@fs${root}/src/shared/eda/kicad-schematic.ts`
        )
        const sch = parseKicadSchematic(
          (await window.cclinkStudio.eda.checkDocumentDisk(file)).text,
        )
        return sch.symbols.find((s) => s.uuid === uuid).at
      },
      { file: schematicPath, root: rootDir, uuid: c2.uuid },
    )
    return (
      Math.abs(moved.x - (c2.at.x + 2.54)) < 0.01 && Math.abs(moved.y - (c2.at.y + 5.08)) < 0.01
    )
  }, 'C2 moved')
  assert.deepEqual(await groups(), connectionsBefore, 'connections changed by the drag')
  pass('schematic-drag-keeps-connections')

  // Saved, KiCad's own netlist has the same connections as before the drag.
  /** KiCad's netlist of the folder's schematic, as sorted groups of joined `ref:pin`. */
  const netlistOf = async (dir) => {
    execFileSync(
      kicadCli,
      [
        'sch',
        'export',
        'netlist',
        '-o',
        join(dir, 'out.net'),
        join(dir, 'pic_programmer.kicad_sch'),
      ],
      { stdio: 'pipe' },
    )
    const text = await readFile(join(dir, 'out.net'), 'utf8')
    return page.evaluate(
      async ({ text, root }) => {
        const { parseNetlist } = await import(`/@fs${root}/src/shared/eda/kicad-board-update.ts`)
        const nets = new Map()
        for (const [pin, net] of parseNetlist(text).pinNets)
          nets.set(net, [...(nets.get(net) ?? []), pin])
        return [...nets.values()]
          .filter((group) => group.length > 1)
          .map((group) => group.sort().join(' '))
          .sort()
      },
      { text, root: rootDir },
    )
  }
  const original = await mkdtemp(join(workspace, 'orig-'))
  await cp(join(demos, 'pic_programmer'), original, { recursive: true })
  const netsBefore = await netlistOf(original)
  await page.keyboard.press('Meta+s')
  await waitFor(
    async () => (await schEditor.locator('.sch-status').innerText()).includes('校验通过'),
    'schematic saved',
    120_000,
  )
  const netsAfter = await netlistOf(project)
  assert.deepEqual(netsAfter, netsBefore)
  pass('kicad-netlist-unchanged-after-drag')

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
