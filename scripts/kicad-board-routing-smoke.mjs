#!/usr/bin/env node
// Real Electron acceptance for routing and copper zones (ADR 0054, MVP-4).
// Usage: node scripts/kicad-board-routing-smoke.mjs [--agent [--manual | --live-view [--frames] [--new-board]]]
// Builds a small project through Studio's own IPC (schematic, board, update from schematic,
// placement), then routes it in the board editor with the mouse and keyboard: tracks, a via
// with a layer change, a GND zone filled by KiCad. Saves and checks KiCad's DRC: every net
// connected, no errors. --agent leaves +3V3 for the real default Agent to route.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { manual } from './smoke-pdf-sample.mjs'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39880'
const studio = createDevelopmentSmoke(import.meta.url, {
  requires: process.argv.includes('--agent') ? 'agent' : undefined,
})
const { rootDir, runDir } = studio
const withAgent = process.argv.includes('--agent')
const live = process.argv.includes('--live-view')
const checkManual = process.argv.includes('--manual')
if (checkManual)
  assert(withAgent && !live && !studio.offline, '--manual requires --agent without --live-view')
if (live) assert(withAgent && !studio.offline, '--live-view requires --agent and a local Agent')
const kicadApp = process.env.KICAD_APP ?? join(homedir(), 'Applications/KiCad/KiCad.app')
const kicadCli = process.env.KICAD_CLI ?? join(kicadApp, 'Contents/MacOS/kicad-cli')
const template = join(kicadApp, 'Contents/SharedSupport/template/kicad.kicad_pro')
assert(existsSync(kicadCli) && existsSync(template), 'KiCad 10 in ~/Applications is required')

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

const workspace = await mkdtemp(join(studio.home, 'kicad-routing-smoke-'))
const project = join(workspace, 'ring')
await mkdir(project)
await copyFile(template, join(project, 'ring.kicad_pro'))
const schematicPath = join(project, 'ring.kicad_sch')
const boardPath = join(project, 'ring.kicad_pcb')

let page
const errors = []
const checks = []
const pass = (name) => {
  checks.push(name)
  console.log(`  ok ${name}`)
}

async function exercise() {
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
      permissionMode: 'auto',
    }),
  )
  const browser = await studio.launch()
  page = browser.page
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

  // Set-up through Studio's own IPC: schematic with footprints, saved; board updated and placed.
  await page.evaluate(
    async ({ schematicPath, boardPath, root, live, newBoard }) => {
      const eda = window.cclinkStudio.eda
      const { parseKicadSchematic } = await import(`/@fs${root}/src/shared/eda/kicad-schematic.ts`)
      const { placedPins } = await import(`/@fs${root}/src/shared/eda/kicad-connectivity.ts`)
      const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
      let snap = await eda.createDocument(schematicPath)
      const edit = async (path, ops) => {
        snap = await eda.editDocument({ path, revision: snap.revision, ops })
      }
      await edit(schematicPath, [
        {
          op: 'place_symbol',
          libId: 'Device:R',
          at: { x: 101.6, y: 76.2 },
          value: '1k',
          footprint: 'Resistor_SMD:R_0603_1608Metric',
        },
        {
          op: 'place_symbol',
          libId: 'Device:LED',
          at: { x: 101.6, y: 96.52 },
          footprint: 'LED_SMD:LED_0603_1608Metric',
        },
        {
          op: 'place_symbol',
          libId: 'Device:C',
          at: { x: 127, y: 88.9 },
          value: '100nF',
          footprint: 'Capacitor_SMD:C_0603_1608Metric',
        },
        { op: 'place_symbol', libId: 'power:+3V3', at: { x: 101.6, y: 63.5 } },
        { op: 'place_symbol', libId: 'power:GND', at: { x: 101.6, y: 114.3 } },
      ])
      const pin = (reference, number) => {
        const schematic = parseKicadSchematic(snap.text)
        const symbol = schematic.symbols.find((candidate) => candidate.reference === reference)
        return placedPins(schematic, symbol).find((candidate) => candidate.number === number).at
      }
      await edit(schematicPath, [
        { op: 'add_wire', points: [pin('#PWR1', '1'), pin('R1', '1')] },
        { op: 'add_wire', points: [pin('R1', '2'), pin('D1', '2')] },
        { op: 'add_wire', points: [pin('D1', '1'), pin('#PWR2', '1')] },
        { op: 'add_label', text: '+3V3', at: pin('C1', '1'), kind: 'global_label' },
        { op: 'add_label', text: 'GND', at: pin('C1', '2'), kind: 'global_label' },
      ])
      const saved = await eda.saveDocument(schematicPath, false)
      if (saved.status !== 'saved') throw new Error(`schematic not saved: ${saved.status}`)
      if (newBoard) return
      snap = await eda.createDocument(boardPath)
      if (live) return
      await edit(boardPath, [{ op: 'add_board_outline', x: 100, y: 80, width: 30, height: 20 }])
      snap = (await eda.updateBoardFromSchematic(boardPath)).snapshot
      const board = parseKicadBoard(snap.text)
      const move = (reference, x, y) => {
        const fp = board.footprints.find((candidate) => candidate.reference === reference)
        return { op: 'move_footprint', uuids: [fp.uuid], dx: x - fp.at.x, dy: y - fp.at.y }
      }
      await edit(boardPath, [move('R1', 108, 85), move('D1', 116, 85), move('C1', 112, 94)])
      const done = await eda.saveDocument(boardPath, false)
      if (done.status !== 'saved') throw new Error(`board not saved: ${done.status}`)
    },
    {
      schematicPath,
      boardPath,
      root: rootDir,
      live,
      newBoard: live && process.argv.includes('--new-board'),
    },
  )
  pass('project-set-up-through-studio')

  if (live) {
    const { exerciseLiveBoard } = await import('./exercise-live-board.mjs')
    await exerciseLiveBoard(page, boardPath, runDir, () =>
      browser.fixture('focusMain', 'recording'),
    )
    assert.deepEqual(errors, [])
    pass('live-board-agent')
    return
  }
  // Open the board from the file tree.
  await page.locator('.file-tree-item.file').filter({ hasText: 'ring.kicad_pcb' }).click()
  const editor = page.locator('[data-testid="kicad-board-editor"]')
  await editor.waitFor({ timeout: 30_000 })
  await waitFor(
    async () => /3 条飞线/.test(await editor.locator('.sch-status').innerText()),
    'three ratsnest lines',
  )
  await shot('01-placed-unrouted')

  const docText = () =>
    page.evaluate(
      (path) => window.cclinkStudio.eda.checkDocumentDisk(path).then((s) => s.text),
      boardPath,
    )
  const pads = () =>
    page.evaluate(
      async ({ path, root }) => {
        const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
        const { placedPads } = await import(`/@fs${root}/src/shared/eda/kicad-pcb-connectivity.ts`)
        const { text } = await window.cclinkStudio.eda.checkDocumentDisk(path)
        return Object.fromEntries(
          placedPads(parseKicadBoard(text)).map((pad) => [
            `${pad.footprint.reference}.${pad.pad.number}`,
            pad.center,
          ]),
        )
      },
      { path: boardPath, root: rootDir },
    )
  const click = async (point) => {
    const screen = await page.evaluate(({ x, y }) => {
      const svg = document.querySelector('.pcb-canvas svg')
      const p = svg.createSVGPoint()
      p.x = x
      p.y = y
      const s = p.matrixTransform(svg.getScreenCTM())
      return { x: s.x, y: s.y }
    }, point)
    await page.mouse.move(screen.x, screen.y)
    await sleep(80)
    await page.mouse.click(screen.x, screen.y)
    await sleep(120)
  }
  const ratsnest = async () =>
    Number(/(\d+) 条飞线/.exec(await editor.locator('.sch-status').innerText())[1])

  const p = await pads()
  // 1. R1.2 → D1.2 on F.Cu, above the parts; the route ends itself on the target pad.
  await editor.locator('.sch-canvas').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('x')
  await click(p['R1.2'])
  await click({ x: p['R1.2'].x, y: 83 })
  await click({ x: p['D1.2'].x, y: 83 })
  await click(p['D1.2'])
  await waitFor(async () => (await ratsnest()) === 2, 'R1–D1 routed')
  pass('route-tracks-with-the-mouse')

  // 2. GND: from each GND pad down to a via (V switches to B.Cu), Esc finishes the route.
  for (const pad of ['D1.1', 'C1.2']) {
    await click(p[pad])
    await click({ x: p[pad].x, y: p[pad].y + 2.5 })
    await page.keyboard.press('v')
    await page.keyboard.press('Escape')
    await sleep(300)
  }
  await page.keyboard.press('Escape')
  await waitFor(
    async () => ((await docText()).match(/\n\t\(via\n/g) ?? []).length === 2,
    'two vias',
  )
  pass('via-and-layer-change')

  // 3. GND zone on B.Cu over the whole outline, filled by KiCad.
  await editor.getByRole('button', { name: /铺铜/ }).first().click()
  const zoneForm = editor.locator('[data-testid="zone-form"]')
  await zoneForm.locator('select[aria-label="铺铜网络"]').selectOption('GND')
  await zoneForm.locator('select[aria-label="铺铜层"]').selectOption('B.Cu')
  await zoneForm.getByRole('button', { name: '按板框铺并填充' }).click()
  await waitFor(
    async () => (await docText()).includes('(filled_polygon'),
    'zone filled by KiCad',
    120_000,
  )
  await waitFor(async () => (await ratsnest()) === 1, 'GND joined through the zone')
  await shot('02-routed-zone')
  pass('zone-filled-by-kicad')

  // 4. +3V3: by hand, or by the real Agent for review.
  if (withAgent) {
    await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().setAgentPanelMode('right')
      window.__agentCheck = { events: [], errors: [], complete: false }
      window.cclinkStudio.agent.onStreamEvent((event) => window.__agentCheck.events.push(event))
      window.cclinkStudio.agent.onError((error) => window.__agentCheck.errors.push(error.message))
      window.cclinkStudio.agent.onComplete(() => (window.__agentCheck.complete = true))
    })
    if (checkManual) {
      const path = join(project, 'manual.pdf')
      await writeFile(path, manual())
      await page.evaluate(async (path) => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        useAgentStore.getState().addMountedResource({
          kind: 'file',
          id: 'file:' + path,
          label: 'manual.pdf',
          detail: path,
          ref: { type: 'file', path },
        })
      }, path)
    }
    await page
      .locator('[data-agent-landmark="composer"] textarea:visible')
      .last()
      .fill(
        checkManual
          ? '请查挂载的手册，检索 SDA 并查看原页图片，在回复中给出原页的 REF 编号及页码。另请把这块 PCB 的 +3V3 网络剩下的连接在 F.Cu 用 0.25 mm 走线连好，端点放在焊盘中心，避开其他焊盘和走线，重新填充覆铜。不要保存。'
          : `用 board_read 看 ${boardPath}，然后用 board_edit 的 route 在 F.Cu 上把 +3V3 网络剩下的连接连好（线宽 0.25，端点放在焊盘中心，避开其他焊盘和走线），再用 board_fill_zones 重新填充覆铜。不要保存，不要用其他方式写文件。完成后一句话说明。`,
      )
    await page.locator('[data-agent-action="send"]:visible').last().click()
    const deadline = Date.now() + 480_000
    while (Date.now() < deadline) {
      const state = await page.evaluate(() => window.__agentCheck)
      if (state.complete || state.errors.length) break
      const card = page.locator('.tool-confirmation-card').last()
      if (await card.isVisible().catch(() => false)) {
        await card.getByRole('button', { name: '允许', exact: true }).click()
      }
      await sleep(1000)
    }
    const agent = await page.evaluate(() => window.__agentCheck)
    await writeFile(join(runDir, 'agent-events.json'), JSON.stringify(agent, null, 2))
    assert(agent.complete, `agent run finished (${agent.errors.join('; ')})`)
    const events = agent.events.map(({ event }) => event).filter(Boolean)
    const tools = events.filter((e) => e.type === 'tool' && e.action === 'start').map((e) => e.name)
    console.log('Agent tools', tools.join(', '))
    if (checkManual) {
      assert(tools.includes('pdf_render') && tools.includes('pdf_search'), 'inspect mounted manual')
      const reply = events
        .filter((e) => e.type === 'text-delta')
        .map((e) => e.text)
        .join('')
      assert.match(reply, /REF742/i)
      pass('agent-reads-mounted-manual')
    }
    assert(tools.includes('board_edit'), 'agent routed with board_edit')
    await waitFor(
      async () => (await editor.locator('.sch-review-bar').innerText()).includes('Agent 改了'),
      'agent review',
      30_000,
    )
    await shot('03-agent-route-review')
    await editor.getByRole('button', { name: '全部保留' }).click()
    pass('agent-routes-for-review')
  } else {
    await editor.locator('.sch-canvas').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('x')
    await click(p['R1.1'])
    await click({ x: p['R1.1'].x, y: p['C1.1'].y })
    await click(p['C1.1'])
    await page.keyboard.press('Escape')
  }
  await waitFor(async () => (await ratsnest()) === 0, 'every net routed', 30_000)
  pass('all-nets-connected-in-studio')

  // 5. Save; KiCad's DRC with schematic parity: no errors, nothing unconnected.
  await editor.locator('.sch-canvas').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Meta+s')
  await waitFor(
    async () => (await editor.locator('.sch-status').innerText()).includes('校验通过'),
    'saved',
    120_000,
  )
  await waitFor(
    async () => /与原理图不一致/.test(await editor.locator('.sch-dock-head').innerText()),
    'DRC',
    180_000,
  )
  const head = (await editor.locator('.sch-dock-head').innerText()).split('\n')[0]
  console.log(`  ${head}`)
  assert(/ 0 未连接/.test(head) && / 0 与原理图不一致/.test(head), head)
  await shot('04-saved-drc')
  const copy = await mkdtemp(join(tmpdir(), 'cclink-routing-check-'))
  try {
    await cp(project, join(copy, 'p'), { recursive: true })
    const report = join(copy, 'drc.json')
    execFileSync(
      kicadCli,
      [
        'pcb',
        'drc',
        '--format',
        'json',
        '--schematic-parity',
        '-o',
        report,
        join(copy, 'p', 'ring.kicad_pcb'),
      ],
      {
        stdio: 'pipe',
      },
    )
    const drc = JSON.parse(await readFile(report, 'utf8'))
    const errorsFound = (drc.violations ?? []).filter((item) => item.severity === 'error')
    console.log(
      `  KiCad: ${errorsFound.length} errors, ${(drc.unconnected_items ?? []).length} unconnected, ${(drc.schematic_parity ?? []).length} parity`,
    )
    for (const item of errorsFound) console.log(`    ${item.type}: ${item.description}`)
    assert.equal((drc.unconnected_items ?? []).length, 0)
    assert.equal((drc.schematic_parity ?? []).length, 0)
    assert.equal(errorsFound.length, 0)
  } finally {
    await rm(copy, { recursive: true, force: true })
  }
  pass('kicad-drc-clean')

  assert.deepEqual(errors, [])
  await writeFile(
    join(runDir, 'acceptance.json'),
    JSON.stringify({ project, checks, errors }, null, 2),
  )
}
try {
  await exercise()
  console.log(`PASS ${checks.length} checks; evidence: ${runDir}`)
} catch (error) {
  console.error(error)
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => undefined)
  process.exitCode = 1
} finally {
  await studio.stop()
  await rm(workspace, { recursive: true, force: true })
}
