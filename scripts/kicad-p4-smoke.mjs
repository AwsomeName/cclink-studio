#!/usr/bin/env node
// Route twenty open networks on a copy of KiCad's video board in Studio. Includes
// actual shove detours, via displacement, independent KiCad DRC and connectivity.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-kicad-p4-acceptance-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39884'
const { rootDir, runDir, logFile, rendererOrigin } = createSmokeRuntime(import.meta.url)
const demos = resolve(
  process.argv.slice(2).find((arg) => !arg.startsWith('--')) ??
    new URL('./fixtures/kicad-demos', import.meta.url).pathname,
)
const kicadCli =
  process.env.KICAD_CLI ?? join(homedir(), 'Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli')
assert(existsSync(join(demos, 'video')), `KiCad demos not found at ${demos}`)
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
const workspace = await mkdtemp(join(rootDir, '.cache', 'kicad-p4-smoke-'))
const project = join(workspace, 'video')
await cp(join(demos, 'video'), project, { recursive: true })
const boardPath = join(project, 'video.kicad_pcb')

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

  const cases = [
    ['d33de328-19eb-4b4f-99ec-e10eebab1987', null],
    ['7c4b89e8-30dd-4b64-9ad9-0a3e432b3835', { x: 103.15, y: 150.15 }],
    ['2ea7308c-5dba-4fd2-a566-55d31d3f38f2', { x: 131.75, y: 141.05 }],
    ['e4b47dad-6163-4406-9fff-e210d389fdab', { x: 119.3, y: 134.8 }],
    ['3b0c7a8d-cb7a-4d77-8fa3-4189ee581bd7', null],
    ['5676e648-0331-4e56-abf5-1c2a6622317d', { x: 121.2, y: 145.15 }],
    ['03379f96-fe9d-4374-86b6-2a2e34144ec7', { x: 123.75, y: 154.8 }],
    ['705e35f7-27b2-4526-b856-40b323641eef', { x: 125.35, y: 148.25 }],
    ['2f9644ea-b959-4b0d-9276-be02eb5acba4', null],
    ['95b7fd8c-1683-4c19-a59a-b246894597fc', { x: 130.65, y: 152.95 }],
    ['e163627c-5e18-4a4e-bf19-07ded89fb035', null],
    ['91413ae8-62b9-479b-afd5-58c602e417ce', { x: 136.25, y: 153.05 }],
    ['0e1fe136-f982-4032-8b35-a4652c1ca62c', null],
    ['6d699ed3-4425-4754-9e27-272291791fa6', { x: 143.15, y: 153.05 }],
    ['d64b0159-3df0-4f60-abd2-bc89f258a590', null],
    ['01c20327-ebbd-49f7-bb8f-d863101ce9d0', null],
    ['c3abf1b6-8882-4f40-ac57-ffc13618c864', null],
    ['23ec64eb-cd82-4857-8598-93a009cd1c0e', { x: 161.95, y: 140.25 }],
    ['3de496ad-2699-4e16-9155-95b4f6e83abb', { x: 164.7, y: 144.85 }],
    ['18d5f6d4-90cf-4d91-9304-510443bd43b1', { x: 161.2, y: 134.4 }],
  ]
  const prepared = await page.evaluate(
    async ({ root, before, cases }) => {
      const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
      const { applyBoardEdits } = await import(`/@fs${root}/src/shared/eda/kicad-pcb-edit.ts`)
      const model = parseKicadBoard(before)
      const tracks = cases.map(([uuid, viaPoint]) => {
        const { net, layer, start, end } = model.tracks.find((t) => t.uuid === uuid)
        return { net, layer, start, end, viaPoint }
      })
      return {
        text: applyBoardEdits(before, [
          { op: 'delete_board_items', uuids: cases.map((c) => c[0]) },
        ]),
        tracks,
      }
    },
    { root: rootDir, before: await readFile(boardPath, 'utf8'), cases },
  )
  await writeFile(boardPath, prepared.text)
  const drc = async (name) => {
    const out = join(runDir, name + '.json')
    execFileSync(kicadCli, ['pcb', 'drc', '--format', 'json', '-o', out, boardPath], {
      stdio: 'pipe',
    })
    return JSON.parse(await readFile(out, 'utf8'))
  }
  assert.equal(new Set(prepared.tracks.map((t) => t.net)).size, 20)
  assert.equal((await drc('before')).unconnected_items.length, 20)
  await page.locator('.file-tree-item.file').filter({ hasText: 'video.kicad_pcb' }).click()
  await board.waitFor()
  await board.getByTestId('board-rules').waitFor()
  const mode = board.getByRole('combobox', { name: '布线模式' })
  assert.equal(await mode.inputValue(), 'shove')
  const revision = async () => Number(await board.getAttribute('data-revision'))
  const tool = board.getByTestId('board-tool-hint')
  let pushed = 0
  const exercised = []
  const fitZoom = async (t) => {
    await board.focus()
    await page.keyboard.press('0')
    await sleep(100)
    const mid = await pcb((t.start.x + t.end.x) / 2, (t.start.y + t.end.y) / 2)
    const canvas = board.locator('.pcb-canvas')
    const bounds = await canvas.boundingBox()
    const cx = bounds.x + bounds.width / 2,
      cy = bounds.y + bounds.height / 2
    await page.mouse.move(mid.x, mid.y)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(cx, cy, { steps: 4 })
    await page.mouse.up({ button: 'middle' })
    await page.mouse.move(cx, cy)
    await waitFor(
      async () => {
        if ((await canvas.locator('svg.pcb-overlay').evaluate((svg) => svg.getScreenCTM().a)) >= 27)
          return true
        await page.mouse.wheel(0, -100)
        return false
      },
      'zoom both copper endpoints into view',
      5000,
    )
    await sleep(150)
  }
  const moveTo = async (p) => {
    const s = await pcb(p.x, p.y)
    await page.mouse.move(s.x, s.y)
    await sleep(90)
  }
  for (const t of prepared.tracks) {
    await fitZoom(t)
    await board.locator('select[title="布线层"]').selectOption(t.layer)
    await board.focus()
    await page.keyboard.press('x')
    await clickAt(t.start)
    await waitFor(
      async () => (await tool.innerText()).includes('布线 ' + t.net + ' · ' + t.layer + ' ·'),
      'route start ' + t.net,
      4000,
    )
    const before = await revision()
    if (t.viaPoint) {
      await moveTo(t.viaPoint)
      await clickAt(t.viaPoint)
    }
    await moveTo(t.end)
    const movers =
      (await board.getByTestId('route-shoved-track').count()) +
      (await board.getByTestId('route-shoved-via').count())
    await clickAt(t.end)
    await waitFor(async () => (await revision()) > before, 'finish ' + t.net, 6000)
    await page.keyboard.press('Escape')
    exercised.push({ net: t.net, displaced: movers })
    if (movers) pushed++
    console.log('routed', t.net, 'displaced', movers)
  }
  assert(pushed > 0, 'the board must contain genuine displacement')
  await writeFile(join(runDir, 'routes.json'), JSON.stringify(exercised, null, 2))
  pass('twenty distinct disconnected video nets reconnected with the mouse in shove mode')
  await board.getByRole('button', { name: '填充覆铜' }).click()
  await waitFor(
    async () => !(await board.getByRole('button', { name: '填充中…' }).count()),
    'refill complete',
    90000,
  )
  await board.focus()
  await page.keyboard.press('Meta+s')
  await waitFor(
    async () => (await board.locator('.sch-status').innerText()).includes('校验通过'),
    'saved',
    90000,
  )
  const result = await drc('after')
  assert.deepEqual(result.unconnected_items, [])
  assert.deepEqual(
    result.violations.filter((v) => v.type === 'clearance' || v.type === 'shorting_items'),
    [],
  )
  pass('saved video board has zero clearance errors, shorts and unconnected pins in KiCad DRC')
  // A fixed geometry fixture makes the distinction between walk and shove
  // visible, and lets the smoke verify a byte-identical cross-net undo.
  const sample = await page.evaluate(async (root) => {
    const { applyBoardEdits, blankBoard } = await import(
      `/@fs${root}/src/shared/eda/kicad-pcb-edit.ts`
    )
    const run = (net, a, b) => ({
      op: 'add_route',
      net,
      width: 0.25,
      runs: [{ layer: 'F.Cu', points: [a, b] }],
      vias: [],
    })
    return applyBoardEdits(blankBoard(), [
      { op: 'add_board_outline', x: 5, y: 5, width: 50, height: 42 },
      run('SIG', { x: 10, y: 25 }, { x: 15, y: 25 }),
      run('SIG', { x: 40, y: 25 }, { x: 45, y: 25 }),
      run('CLK', { x: 31, y: 20 }, { x: 31, y: 30 }),
    ])
  }, rootDir)
  const samplePath = join(project, 'walk-shove.kicad_pcb')
  await writeFile(samplePath, sample)
  await page.evaluate(async (f) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    useTabStore
      .getState()
      .openTab({ type: 'file-preview', filePath: f, title: 'walk-shove.kicad_pcb', icon: '⌁' })
  }, samplePath)
  await waitFor(
    async () => (await board.locator('.sch-status').innerText()).includes('3 段走线'),
    'fixed fixture open',
  )
  const sampleText = () =>
    page.evaluate(
      async (f) => (await window.cclinkStudio.eda.checkDocumentDisk(f)).text,
      samplePath,
    )
  // Some boards select their display name via the layer selector; use the real layer ID.
  for (const choice of ['walk', 'shove']) {
    await mode.selectOption(choice)
    await board.focus()
    await page.keyboard.press('0')
    await page.keyboard.press('x')
    await clickAt({ x: 15, y: 25 })
    await moveTo({ x: 40, y: 25 })
    assert.equal((await board.getByTestId('route-shoved-track').count()) > 0, choice === 'shove')
    const before = await revision()
    await clickAt({ x: 40, y: 25 })
    await waitFor(async () => (await revision()) > before, 'placed ' + choice)
    const after = await sampleText()
    assert.notEqual(after, sample)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+z')
    await waitFor(async () => (await sampleText()) === sample, 'restore original after ' + choice)
  }
  await clickAt({ x: 31, y: 25 })
  await page.keyboard.press('d')
  await moveTo({ x: 32, y: 25 })
  await board.getByTestId('track-drag-preview').first().waitFor()
  await clickAt({ x: 32, y: 25 })
  await waitFor(async () => (await sampleText()) !== sample, 'D drag applied')
  await page.keyboard.press('Meta+z')
  await waitFor(async () => (await sampleText()) === sample, 'undo D drag')
  pass(
    'walk leaves obstacle still, shove moves it, D drags a segment, and each gesture undoes byte-for-byte',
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
