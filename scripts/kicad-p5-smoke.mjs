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
  '(group "fixed" (uuid "79d8d643-2249-4f27-a2dc-34b16a724963") (locked yes) (members "DC878D4E-B642-5460-97F6-9A5BE535A838")))'
const offset = tee.replace('(start 25 23)', '(start 25 23.1)')
const offsetPath = join(project, 'offset.kicad_pcb')
const branchesPath = join(project, 'branches.kicad_pcb')
const branches = await readFile(
  join(rootDir, 'scripts/fixtures/kicad-editing-regressions/shove-tee.kicad_pcb'),
  'utf8',
)
const readCase = (name) =>
  readFile(join(rootDir, 'scripts/fixtures/kicad-editing-regressions', name + '.kicad_pcb'), 'utf8')
const edgePad = await readCase('edge-pad')
const secondPad = tee.indexOf('(footprint', tee.indexOf('(footprint') + 1)
const rim =
  tee.slice(0, secondPad) +
  tee
    .slice(secondPad)
    .trimEnd()
    .slice(0, -1)
    .replaceAll('"F.Cu"', '"B.Cu"')
    .replaceAll('"F.Mask"', '"B.Mask"')
    .replace('(start 10 23)', '(start 10.4 23)') +
  '(via (at 10.4 23) (size 0.7) (drill 0.3) (layers "F.Cu" "B.Cu") (net "DQ0") (uuid "ef5ad5ea-8452-5654-b4e7-51d6ca669518")))'
const corner = (edgePad.slice(0, edgePad.lastIndexOf('(footprint')) + ')')
  .replace('(segment (start 25.25 28)', '(segment (locked yes) (start 25.34 28.34)')
  .replaceAll('45 28)', '45 28.34)')
const cross = await readCase('cross')
for (const name of [
  'chamfer',
  'chamfer-lock',
  'arc-drag',
  'arc-short',
  'arc-walk',
  'arc-across',
  'arc-edge',
  'tangent-drag',
  'tangent-lock',
  'default-cut',
  'wide-cut',
  'cut-zone',
])
  await writeFile(join(project, name + '.kicad_pcb'), await readCase(name))
await writeFile(join(project, 'edge-project.kicad_pcb'), await readCase('arc-edge'))
await writeFile(
  join(project, 'edge-project.kicad_pro'),
  JSON.stringify({ board: { design_settings: { rules: { min_copper_edge_clearance: 0.5 } } } }),
)
const blocked = [
  ['locked-oval', 10, 23, 8, 23, /锁定连接/],
  ['contact-arc', 12, 25, 12, 28, /断开网络 DQ0/],
]
for (const name of ['cross', ...blocked.map((row) => row[0])])
  await writeFile(join(project, name + '.kicad_pcb'), await readCase(name.split('-').at(-1)))
const contacts = [
  [
    'unassigned',
    await readCase('unassigned'),
    10,
    23,
    9,
    23,
    /\(at 9 23\)[\s\S]*\(via \(locked yes\) \(at 10\.85 23\)/,
  ],
  [
    'free-oval',
    (await readCase('oval')).replace('(locked yes)', ''),
    10,
    23,
    8,
    23,
    /\(start 11\.075094 23\.273191\)/,
  ],
  ['via-rim', rim, 10, 23, 10, 20, /\(via \(at 10\.4 20\)/],
  ['edge-pad', edgePad, 25, 28, 25, 25, /\(at 25 25\)/],
  ['corner', corner, 25, 28, 22, 28, /\(at 22 28\)/],
  ['crossing', tee.replace('(start 25 23)', '(start 25 22)'), 10, 23, 10, 19, /\(at 10 19\)/],
  ['annulus', await readCase('offset-via'), 10, 23, 10, 20, /\(at 10 20\)/],
]
for (const [name, text] of contacts) await writeFile(join(project, name + '.kicad_pcb'), text)
await writeFile(branchesPath, branches)
await writeFile(offsetPath, offset)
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
  const checkBoard = async (file, reportName, open = false) => {
    const out = join(runDir, reportName + '.json')
    execFileSync(
      kicadCli,
      ['pcb', 'drc', '--format', 'json', '--severity-error', '-o', out, file],
      { stdio: 'pipe' },
    )
    const report = JSON.parse(await readFile(out, 'utf8'))
    if (open) {
      assert.equal(report.unconnected_items.length, 1)
      for (const item of report.unconnected_items[0].items) assert.match(item.description, /\[S\]/)
    } else assert.deepEqual(report.unconnected_items, [])
    assert.deepEqual(report.violations, [])
  }
  const memory = (path) =>
    page.evaluate(async (f) => (await window.cclinkStudio.eda.checkDocumentDisk(f)).text, path)
  await checkBoard(teePath, 'tee-before')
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
  await openBoard('tee.kicad_pcb')
  await clickAt({ x: 18, y: 23 })
  await page.keyboard.press('d')
  await board.locator('.pcb-route-hint').waitFor({ timeout: 5000 })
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
  const checkEdit = async (path, source, name, pattern) => {
    await waitFor(async () => (await memory(path)) !== source, name)
    const current = await memory(path)
    assert.match(current, pattern)
    const copy = join(runDir, name + '.kicad_pcb')
    await writeFile(copy, current)
    await checkBoard(copy, name)
    await board.focus()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+z')
    await waitFor(async () => (await memory(path)) === source, name + ' exact undo')
    pass(name + ' keeps all pads connected in KiCad, exact undo')
  }
  const dragPad = async (x = 10, y = 23, toX = 10, toY = 20) => {
    const start = await pcb(x, y),
      end = await pcb(toX, toY)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 10 })
    await page.mouse.up()
  }
  await clickAt({ x: 18, y: 23 })
  await page.keyboard.press('t')
  await clickAt({ x: 21, y: 21 })
  await checkEdit(teePath, tee, 'tee-tune', /\(start [^ ]+ (?:20\.9\d*|21[.\d]*)\)/)
  await dragPad()
  await checkEdit(teePath, tee, 'tee-follow', /\(at 10 20\)/)
  await board.getByLabel('布线模式').selectOption('highlight')
  await dragPad()
  await checkEdit(teePath, tee, 'tee-plain', /\(at 10 20\)/)
  await checkBoard(offsetPath, 'offset-before')
  await openBoard('offset.kicad_pcb')
  await clickAt({ x: 18, y: 23 })
  await page.keyboard.press('d')
  await board.locator('.pcb-route-hint').waitFor({ timeout: 5000 })
  await clickAt({ x: 18, y: 20 })
  await checkEdit(offsetPath, offset, 'offset-drag', /\(start [^ ]+ (?:19\.9\d*|20[.\d]*)\)/)
  await checkBoard(branchesPath, 'shove-before', true)
  await openBoard('branches.kicad_pcb')
  await board.getByLabel('线宽', { exact: true }).selectOption('0.3')
  await board.focus()
  await page.keyboard.press('x')
  await clickAt({ x: 23, y: 23.4 })
  await waitFor(async () => (await hint.innerText()).includes('布线 S'), 'S route active')
  await clickAt({ x: 27, y: 23.4 })
  await checkEdit(
    branchesPath,
    branches,
    'tee-shove',
    /\(width 0\.3\)[^)]*\(layer "F.Cu"\)\s*\(net "S"\)/,
  )
  for (const [name, source, x, y, toX, toY, pattern] of contacts) {
    const file = name + '.kicad_pcb',
      path = join(project, file)
    await checkBoard(path, name + '-before')
    await openBoard(file)
    for (const mode of ['shove', 'highlight']) {
      await board.getByLabel('布线模式').selectOption(mode)
      await board.focus()
      await dragPad(x, y, toX, toY)
      await checkEdit(path, source, name + '-' + mode, pattern)
    }
    assert.equal(await readFile(path, 'utf8'), source)
  }
  for (const [name, x, y, tx, ty, message] of blocked) {
    const file = name + '.kicad_pcb',
      path = join(project, file)
    await openBoard(file)
    await checkBoard(path, name + '-before')
    const initial = await revision()
    await dragPad(x, y, tx, ty)
    await waitFor(
      async () => message.test(await page.locator('body').innerText()),
      name + ' protection',
    )
    assert.equal(await revision(), initial)
    assert.equal(await memory(path), await readCase(name.split('-').at(-1)))
    pass(name + ' refuses a disconnected move without editing')
  }
  const verifyDrop = async (name, opens, types) => {
    const copy = join(runDir, name + '.kicad_pcb'),
      report = join(runDir, name + '.json')
    const snapshot = await memory(join(project, name + '.kicad_pcb'))
    await writeFile(copy, snapshot)
    execFileSync(kicadCli, [
      'pcb',
      'drc',
      '--format',
      'json',
      '--severity-error',
      '-o',
      report,
      copy,
    ])
    const result = JSON.parse(await readFile(report, 'utf8'))
    assert.equal(result.unconnected_items.length, opens)
    assert.deepEqual(
      result.violations.map((v) => v.type),
      types,
    )
    return snapshot
  }
  await openBoard('chamfer.kicad_pcb')
  await dragPad(10, 15, 10, 17)
  await waitFor(
    async () => /断开网络 DQ0/.test(await page.locator('body').innerText()),
    'clipped corner disconnect refused',
    5000,
  )
  assert.equal(await verifyDrop('chamfer', 0, []), await readCase('chamfer'))
  await openBoard('chamfer-lock.kicad_pcb')
  await dragPad(10, 15, 8, 15)
  const lockFile = join(project, 'chamfer-lock.kicad_pcb')
  await waitFor(async () => (await memory(lockFile)).includes('(at 8 15)'), 'unrelated locked end')
  assert.equal(
    await verifyDrop('chamfer-lock', 1, []),
    (await readCase('chamfer-lock')).replace('(at 10 15)', '(at 8 15)'),
  )
  await board.focus()
  await page.keyboard.press('Meta+z')
  await waitFor(
    async () => (await memory(lockFile)) === (await readCase('chamfer-lock')),
    'chamfer undo',
  )
  pass('clipped corner protects real contacts without catching locked tracks across the cut')

  await openBoard('default-cut.kicad_pcb')
  const initialCut = await revision()
  await dragPad(10, 15, 8, 15)
  await waitFor(
    async () => /锁定连接/.test(await page.locator('body').innerText()),
    'implicit chamfer lock',
  )
  assert.equal(await revision(), initialCut)
  assert.equal(await verifyDrop('default-cut', 0, []), await readCase('default-cut'))
  pass('implicit 20% chamfer retains contact with the locked track')
  await openBoard('wide-cut.kicad_pcb')
  const wide = await readCase('wide-cut')
  const widePath = join(project, 'wide-cut.kicad_pcb')
  await dragPad(10, 15, 8, 15)
  await waitFor(async () => (await memory(widePath)) !== wide, 'wide cut moved')
  assert.equal(await verifyDrop('wide-cut', 1, []), wide.replace('(at 10 15)', '(at 8 15)'))
  await board.focus()
  await page.keyboard.press('Meta+z')
  await waitFor(async () => (await memory(widePath)) === wide, 'wide cut undo')
  pass('60% chamfer does not pick up a disconnected locked track')
  await openBoard('tangent-drag.kicad_pcb')
  const tangentRevision = await revision()
  const disconnected = async () => (await page.locator('body').innerText()).includes('断开网络 DQ0')
  for (const mode of ['shove', 'walk', 'highlight']) {
    await waitFor(async () => !(await disconnected()), 'previous protection message cleared')
    await board.getByLabel('布线模式').selectOption(mode)
    await dragPad(7.85, 15, 5.85, 15)
    await waitFor(disconnected, mode + ' blocks a disconnected tangent')
    assert.equal(await revision(), tangentRevision)
    assert.equal(await verifyDrop('tangent-drag', 0, []), await readCase('tangent-drag'))
    pass(mode + ' protects the true connection beside adjacent 60% chamfers')
  }
  await openBoard('tangent-lock.kicad_pcb')
  const tangentPath = join(project, 'tangent-lock.kicad_pcb')
  const originalCut = await readCase('tangent-lock')
  const movedCut = originalCut.replace('(at 10 15)', '(at 8 15)')
  await dragPad(10, 15, 8, 15)
  await waitFor(
    async () => (await memory(tangentPath)) === movedCut,
    'locked tangent stays stationary',
  )
  assert.equal(await verifyDrop('tangent-lock', 1, []), movedCut)
  pass('adjacent chamfers allow moving a pad past a disconnected locked tangent')
  // Force another disk check after undo, irrespective of the normal polling interval.
  const outside = originalCut.replace('"A2"', '"A200"')
  await writeFile(tangentPath, outside)
  const status = await page.evaluate(
    async (path) => (await window.cclinkStudio.eda.saveDocument(path, false)).status,
    tangentPath,
  )
  assert.equal(status, 'conflict')
  await board.focus()
  await page.keyboard.press('Meta+z')
  await waitFor(async () => (await memory(tangentPath)) === originalCut, 'undo after save conflict')
  await writeFile(tangentPath, outside + '\n')
  const afterPoll = await page.evaluate(
    (path) => window.cclinkStudio.eda.checkDocumentDisk(path),
    tangentPath,
  )
  assert.equal(afterPoll.text, originalCut)
  assert(afterPoll.externalChange && afterPoll.canRedo)
  await page.keyboard.press('Meta+Shift+z')
  await waitFor(async () => (await memory(tangentPath)) === movedCut, 'redo after external poll')
  assert.equal(await readFile(tangentPath, 'utf8'), outside + '\n')
  pass('conflict, keyboard undo, repeated external change and keyboard redo preserve both versions')
  await openBoard('cut-zone.kicad_pcb')
  const flightCount = async (n) =>
    (await board.locator('.sch-status').innerText()).includes('· ' + n + ' 条飞线')
  await waitFor(() => flightCount(0), 'narrow zone contact')
  await verifyDrop('cut-zone', 0, [])
  await dragPad(10, 15, 8, 15)
  await waitFor(() => flightCount(1), 'separated zone')
  await verifyDrop('cut-zone', 1, [])
  await board.focus()
  await page.keyboard.press('Meta+z')
  await waitFor(() => flightCount(0), 'zone contact restored')
  assert.equal(await memory(join(project, 'cut-zone.kicad_pcb')), await readCase('cut-zone'))
  pass('narrow zone at the straight pad side connects, separates and reconnects on undo')

  const selectEnds = async (x, y, x2) => {
    await board.focus()
    await clickAt({ x, y })
    await page.keyboard.down('Shift')
    await clickAt({ x: x2, y })
    await page.keyboard.up('Shift')
  }
  await openBoard('arc-drag.kicad_pcb')
  await selectEnds(12.2, 30.8, 47.8)
  await dragPad(12.2, 30.8, 12.2, 27.8)
  await waitFor(
    async () => (await page.locator('body').innerText()).includes('封装拖动无法保持走线间距'),
    'arc clearance refusal',
    5000,
  )
  assert.equal(await verifyDrop('arc-drag', 0, []), await readCase('arc-drag'))
  pass('shove refuses 0.1992 mm clearance on a 0.2 mm arc rule')
  await openBoard('arc-short.kicad_pcb')
  await board.getByLabel('布线模式').selectOption('highlight')
  await selectEnds(12, 25, 48)
  await dragPad(12, 25, 12, 28)
  const marker = board.getByTestId('drop-conflict').first()
  await marker.waitFor({ timeout: 5000 })
  assert(Math.abs(Number(await marker.getAttribute('cx')) - 30) < 1e-5)
  assert(Math.abs(Number(await marker.getAttribute('cy')) - 10) < 1e-5)
  await verifyDrop('arc-short', 0, ['shorting_items'])
  await board.focus()
  await page.keyboard.press('Meta+z')
  await waitFor(
    async () =>
      !(await marker.count()) &&
      (await memory(join(project, 'arc-short.kicad_pcb'))) === (await readCase('arc-short')),
    'arc undo',
  )
  pass('KiCad short marked at the apex of the moved arc and cleared on undo')
  for (const [name, x, y, endY = y] of [
    ['arc-walk', 28, 24.4],
    ['arc-across', 38, 22],
    ['arc-edge', 28, 24.4, 27],
    ['edge-project', 28, 24.4, 27],
  ]) {
    await openBoard(name + '.kicad_pcb')
    for (const mode of ['walk', 'shove']) {
      await board.getByLabel('布线模式').selectOption(mode)
      await board.getByLabel('线宽', { exact: true }).selectOption('0.2')
      await board.focus()
      await page.keyboard.press('x')
      await clickAt({ x: 22, y })
      await waitFor(async () => (await hint.innerText()).includes('布线 GND'), 'arc walk start')
      await clickAt({ x, y: endY })
      await checkEdit(
        join(project, name + '.kicad_pcb'),
        await readCase(name === 'edge-project' ? 'arc-edge' : name),
        name + '-' + mode,
        /\(segment\s/,
      )
    }
  }
  const crossPath = join(project, 'cross.kicad_pcb')
  await openBoard('cross.kicad_pcb')
  await checkBoard(crossPath, 'cross-before')
  await board.getByLabel('布线模式').selectOption('highlight')
  await board.focus()
  await clickAt({ x: 20, y: 15 })
  await page.keyboard.down('Shift')
  for (const [x, y] of [
    [30, 15],
    [25, 10],
    [25, 20],
  ])
    await clickAt({ x, y })
  await page.keyboard.up('Shift')
  await dragPad(20, 15, 23, 18)
  await waitFor(async () => (await memory(crossPath)) !== cross, 'group drag')
  const translated = await memory(crossPath)
  assert.equal((translated.match(/\(segment /g) ?? []).length, 2)
  assert.match(translated, /\(start 23 18\) \(end 33 18\)/)
  assert.equal(await board.getByTestId('drop-conflict').count(), 0)
  await checkEdit(crossPath, cross, 'moving-cross', /\(start 28 13\) \(end 28 23\)/)
  // Move only R2. This time the crossing must stay, and the new second
  // span intentionally shorts X1. Verify Studio marks it and undo clears it.
  await board.focus()
  await page.keyboard.press('Escape')
  await clickAt({ x: 8, y: 10 })
  await dragPad(30, 15, 33, 18)
  await board.getByTestId('drop-conflict').first().waitFor({ timeout: 5000 })
  assert.match(await page.locator('body').innerText(), /X1.*短路/)
  const split = await memory(crossPath)
  assert.match(split, /\(start 25 15\) \(end 33 18\)/)
  const conflictFile = join(runDir, 'intentional-short.kicad_pcb'),
    conflictReport = join(runDir, 'intentional-short.json')
  await writeFile(conflictFile, split)
  execFileSync(kicadCli, [
    'pcb',
    'drc',
    '--format',
    'json',
    '--severity-error',
    '-o',
    conflictReport,
    conflictFile,
  ])
  const intentional = JSON.parse(await readFile(conflictReport, 'utf8'))
  assert.deepEqual(intentional.unconnected_items, [])
  assert(intentional.violations.some((v) => v.type === 'shorting_items'))
  await board.focus()
  await page.keyboard.press('Meta+z')
  await waitFor(
    async () =>
      (await memory(crossPath)) === cross && !(await board.getByTestId('drop-conflict').count()),
    'undo split and clear markers',
  )
  pass('newly split copper short matches KiCad and undo clears the marker')
  // Force an invalid explicit reload, then edit the cached second
  // footprint, verify the resulting board with KiCad and undo.
  const invalid = cross
    .replace('(at 20 15)', '(at 20000 15)')
    .replace('(segment', '('.repeat(260) + 'x' + ')'.repeat(260) + ' (segment (locked yes)')
  const beforeReload = await revision()
  await writeFile(crossPath, invalid)
  try {
    await assert.rejects(
      page.evaluate((path) => window.cclinkStudio.eda.reloadDocument(path), crossPath),
      /嵌套/,
    )
  } finally {
    await writeFile(crossPath, cross)
  }
  assert.equal(await memory(crossPath), cross)
  assert.equal(await revision(), beforeReload)
  await board.focus()
  await dragPad(30, 15, 31, 15)
  await checkEdit(crossPath, cross, 'reload-rollback', /\(at 31 15\) \(property "Reference" "R2"/)
  // Race a real KiCad validation with a reload of a later external revision.
  await dragPad(30, 15, 31, 15)
  await waitFor(async () => (await memory(crossPath)) !== cross, 'pending local move')
  const local = await memory(crossPath)
  const external = cross.replace('"R4"', '"R400"')
  await writeFile(crossPath, external)
  const race = await page.evaluate(async (path) => {
    const api = window.cclinkStudio.eda
    const disk = await api.checkDocumentDisk(path)
    if (!disk.externalChange) throw Error('missing external conflict')
    const saving = api.saveDocument(path, false).then(
      (result) => result.status,
      (error) => String(error),
    )
    const loaded = await api.reloadDocument(path)
    return { saving: await saving, text: loaded.text, rev: loaded.revision }
  }, crossPath)
  assert.match(race.saving, /文档已变化/)
  assert.equal(race.text, external)
  assert.equal(await readFile(crossPath, 'utf8'), external)
  await waitFor(async () => (await revision()) === race.rev, 'reload wins over pending save')
  await board.focus()
  await page.keyboard.press('Meta+z')
  await waitFor(async () => (await memory(crossPath)) === local, 'undo reload')
  await page.keyboard.press('Meta+Shift+z')
  await waitFor(async () => (await memory(crossPath)) === external, 'redo reload')
  assert.equal(await readFile(crossPath, 'utf8'), external)
  pass('reload wins over in-flight KiCad save and keeps undo and redo without overwriting disk')
  await openBoard('locked.kicad_pcb')
  await clickAt({ x: 18, y: 23 })
  await page.keyboard.press('t')
  await waitFor(
    async () => (await page.locator('body').innerText()).includes('走线或所在组已锁定'),
    'group lock message',
  )
  await clickAt({ x: 18, y: 26 })
  await clickAt({ x: 18, y: 23 })
  await page.keyboard.press('Delete')
  await waitFor(
    async () => (await page.locator('body').innerText()).includes('对象或所在组已锁定'),
    'group deletion refused',
  )
  assert.equal(await memory(lockedPath), locked)
  await waitFor(
    async () => !(await page.locator('body').innerText()).includes('对象或所在组已锁定'),
    'delete toast cleared',
  )
  await board.getByLabel('布线模式').selectOption('highlight')
  await dragPad()
  await waitFor(
    async () => (await page.locator('body').innerText()).includes('对象或所在组已锁定'),
    'pad movement refused',
  )
  assert.equal(await memory(lockedPath), locked)
  assert.equal(await readFile(lockedPath, 'utf8'), locked)
  await checkBoard(lockedPath, 'locked-group')
  pass(
    'length tuning, deletion and pad following on a locked group leaves KiCad geometry and group membership unchanged',
  )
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
