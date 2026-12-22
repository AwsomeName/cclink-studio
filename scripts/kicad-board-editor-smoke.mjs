#!/usr/bin/env node
// Real Electron acceptance for the board editor (ADR 0054, MVP-3).
// Usage: node scripts/kicad-board-editor-smoke.mjs [KiCad demos folder, default scripts/fixtures/kicad-demos] [--agent]
// Copies KiCad's pic_programmer demo without its board into a temporary workspace, creates the
// board in Studio, updates it from the schematic, places parts, saves, and has KiCad check
// schematic parity. --agent also lets the real default Agent move parts for review.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39879'
const studio = createDevelopmentSmoke(import.meta.url, {
  requires: process.argv.includes('--agent') ? 'agent' : undefined,
})
const { rootDir, runDir } = studio
const withAgent = process.argv.includes('--agent')
const demos = resolve(
  process.argv.slice(2).find((arg) => !arg.startsWith('--')) ??
    process.env.KICAD_DEMOS ??
    // KiCad demo projects kept in the repository (see its README).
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

const workspace = await mkdtemp(join(studio.home, 'kicad-board-smoke-'))
const project = join(workspace, 'pic_programmer')
await cp(join(demos, 'pic_programmer'), project, { recursive: true })
await rm(join(project, 'pic_programmer.kicad_pcb'))
await rm(join(project, 'pic_programmer.kicad_prl'), { force: true })
const boardPath = join(project, 'pic_programmer.kicad_pcb')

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
      permissionMode: 'auto',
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
  const shot = (name) => page.screenshot({ path: join(runDir, `${name}.png`) })

  const editor = page.locator('[data-testid="kicad-board-editor"]')
  const docText = () =>
    page.evaluate(
      (path) => window.cclinkStudio.eda.checkDocumentDisk(path).then((s) => s.text),
      boardPath,
    )
  /** Footprints of the open board, parsed with Studio's own code. */
  const footprints = () =>
    page.evaluate(
      async ({ path, root }) => {
        const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
        const { text } = await window.cclinkStudio.eda.checkDocumentDisk(path)
        return parseKicadBoard(text).footprints.map((fp) => ({
          uuid: fp.uuid,
          reference: fp.reference,
          layer: fp.layer,
          at: fp.at,
          angle: fp.angle,
        }))
      },
      { path: boardPath, root: rootDir },
    )
  const toScreen = (x, y) =>
    page.evaluate(
      ({ x, y }) => {
        const svg = document.querySelector('.pcb-canvas svg')
        const point = svg.createSVGPoint()
        point.x = x
        point.y = y
        const screen = point.matrixTransform(svg.getScreenCTM())
        return { x: screen.x, y: screen.y }
      },
      { x, y },
    )

  // 1. Project page → new board named after the project, opened in Studio.
  await page.locator('.file-tree-item.file').filter({ hasText: 'pic_programmer.kicad_pro' }).click()
  const boardForm = page.locator('.kicad-new-schematic').filter({ hasText: '新建电路板' })
  await boardForm.waitFor({ timeout: 30_000 })
  assert.equal(await boardForm.locator('input').inputValue(), 'pic_programmer')
  await boardForm.getByRole('button', { name: '新建并打开' }).click()
  await editor.waitFor({ timeout: 30_000 })
  assert(existsSync(boardPath), 'board created')
  pass('create-board-from-project-page')

  // 2. Outline.
  await editor.getByRole('button', { name: /板框/ }).click()
  const outline = editor.locator('form.sch-banner')
  await outline.locator('input').nth(0).fill('160')
  await outline.locator('input').nth(1).fill('100')
  await outline.getByRole('button', { name: '添加板框' }).click()
  await waitFor(
    async () => ((await docText()).match(/\(layer "Edge\.Cuts"\)/g) ?? []).length === 4,
    'outline',
  )
  pass('board-outline')

  // 3. Update from schematic: footprints from KiCad's and the project's libraries, with nets.
  await editor.getByRole('button', { name: /从原理图更新/ }).click()
  const summary = editor.locator('[data-testid="board-update-summary"]')
  await summary.waitFor({ timeout: 120_000 })
  const summaryText = await summary.innerText()
  console.log(`  ${summaryText.split('\n')[0]}`)
  const placed = await footprints()
  assert(placed.length > 50, `footprints added: ${placed.length}`)
  assert(placed.some((fp) => fp.reference === 'R1') && placed.some((fp) => fp.reference === 'U1'))
  await waitFor(
    async () => /\d+ 条飞线/.test(await editor.locator('.sch-status').innerText()),
    'ratsnest',
  )
  await editor.locator('.sch-canvas').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('0')
  await sleep(400)
  await shot('01-updated-from-schematic')
  pass('update-from-schematic')

  // 4. Place: drag R1 into the outline, rotate it, flip C1 to the back.
  const r1 = placed.find((fp) => fp.reference === 'R1')
  const from = await toScreen(r1.at.x, r1.at.y)
  const to = await toScreen(130, 100)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 8 })
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
  await waitFor(async () => {
    const moved = (await footprints()).find((fp) => fp.reference === 'R1')
    return Math.abs(moved.at.x - 130) < 1 && Math.abs(moved.at.y - 100) < 1
  }, 'R1 moved into the board')
  await page.keyboard.press('r')
  await waitFor(
    async () => (await footprints()).find((fp) => fp.reference === 'R1').angle !== r1.angle,
    'R1 rotated',
  )
  const c1 = (await footprints()).find((fp) => fp.reference === 'C1')
  const c1Screen = await toScreen(c1.at.x, c1.at.y)
  await page.mouse.click(c1Screen.x, c1Screen.y)
  await waitFor(
    async () => (await editor.locator('.sch-inspector h4').innerText()).includes('C1'),
    'C1 selected',
  )
  await page.keyboard.press('f')
  await waitFor(
    async () => (await footprints()).find((fp) => fp.reference === 'C1').layer === 'B.Cu',
    'C1 flipped',
  )
  await shot('02-placed')
  pass('drag-rotate-flip')

  // 5. Save: KiCad validates; DRC runs with schematic parity, and agrees there is none.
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
  const head = await editor.locator('.sch-dock-head').innerText()
  console.log(`  ${head.split('\n')[0]}`)
  assert(/ 0 与原理图不一致/.test(head), `parity: ${head}`)
  await shot('03-saved-drc')
  pass('save-and-drc-parity')

  // Independent KiCad check on a copy: parity clean, same unconnected count as Studio's ratsnest.
  const copy = await mkdtemp(join(tmpdir(), 'cclink-board-check-'))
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
        join(copy, 'p', 'pic_programmer.kicad_pcb'),
      ],
      { stdio: 'pipe' },
    )
    const drc = JSON.parse(await readFile(report, 'utf8'))
    assert.equal((drc.schematic_parity ?? []).length, 0, 'KiCad finds no schematic parity issues')
    const overlaps = (drc.violations ?? []).filter((item) => item.type === 'courtyards_overlap')
    assert.equal(overlaps.length, 0, `new footprints laid out without overlap (${overlaps.length})`)
    const ours = Number(/(\d+) 条飞线/.exec(await editor.locator('.sch-status').innerText())[1])
    console.log(
      `  KiCad unconnected ${(drc.unconnected_items ?? []).length}, Studio ratsnest ${ours}`,
    )
    assert.equal(ours, (drc.unconnected_items ?? []).length)
  } finally {
    await rm(copy, { recursive: true, force: true })
  }
  pass('kicad-agrees-parity-and-ratsnest')

  if (!withAgent) {
    // A valid external change should appear in the same tab. Keep it under
    // review, add a local edit, then replace the file a second time.
    const baseline = await readFile(boardPath, 'utf8')
    await writeFile(boardPath, baseline + '\n')
    await waitFor(async () => (await docText()) === baseline + '\n', 'external refresh')
    const instance = (await footprints()).find((fp) => fp.reference === 'R1')
    const draft = await page.evaluate(
      async ({ path, uuid }) => {
        const eda = window.cclinkStudio.eda
        const { revision } = await eda.checkDocumentDisk(path)
        const result = await eda.editDocument({
          path,
          revision,
          ops: [{ op: 'move_footprint', uuids: [uuid], dx: 1, dy: 0 }],
        })
        return result.text
      },
      { path: boardPath, uuid: instance.uuid },
    )
    const external = baseline + '\n\n'
    await writeFile(boardPath, external)
    assert.equal(await docText(), draft)
    const compare = editor.getByRole('button', { name: '比较版本' })
    await compare.click()
    const overwrite = editor.getByRole('button', { name: '用草稿覆盖' })
    assert(await overwrite.isDisabled(), 'review blocks overwrite')
    await editor.locator('.sch-banner').getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await docText(), draft)
    await editor.getByRole('button', { name: '全部保留' }).click()
    await compare.click()
    await waitFor(() => overwrite.isEnabled(), 'explicit review permits comparison')
    assert.equal(await readFile(boardPath, 'utf8'), external)
    pass('refresh-and-protect-mixed-review-on-disk-change')
  }

  // 6. The Agent places parts too, for review.
  if (withAgent) {
    await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().setAgentPanelMode('right')
      window.__agentCheck = { events: [], errors: [], complete: false }
      window.cclinkStudio.agent.onStreamEvent((event) => window.__agentCheck.events.push(event))
      window.cclinkStudio.agent.onError((error) => window.__agentCheck.errors.push(error.message))
      window.cclinkStudio.agent.onComplete(() => (window.__agentCheck.complete = true))
    })
    const onDisk = await readFile(boardPath, 'utf8')
    await page
      .locator('[data-agent-landmark="composer"] textarea:visible')
      .last()
      .fill(
        `用 board_read 看一下 ${boardPath}，然后用 board_edit 把 U1、U2、U3 三个芯片摆进板框内左上区域、彼此不重叠（位置放在 0.1 mm 格点上）。不要保存，不要用其他方式写文件。完成后一句话说明。`,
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
    const raw = JSON.stringify(agent.events)
    assert(raw.includes('board_read') && raw.includes('board_edit'), 'agent used board tools')
    await waitFor(
      async () => (await editor.locator('.sch-review-bar').innerText()).includes('Agent 改了'),
      'agent review',
      30_000,
    )
    assert.equal(await readFile(boardPath, 'utf8'), onDisk, 'agent edits not written')
    const after = await footprints()
    const inside = ['U1', 'U2', 'U3'].map((ref) => after.find((fp) => fp.reference === ref).at)
    console.log(`  agent placed U1/U2/U3 at ${inside.map((at) => `(${at.x}, ${at.y})`).join(' ')}`)
    await shot('04-agent-review')
    pass('agent-places-for-review')
  }

  assert.deepEqual(errors, [])
  await writeFile(
    join(runDir, 'acceptance.json'),
    JSON.stringify({ project, checks, errors }, null, 2),
  )
  console.log(`PASS ${checks.length} checks; evidence: ${runDir}`)
} catch (error) {
  console.error(error)
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => undefined)
  process.exitCode = 1
} finally {
  await studio.stop()
  await rm(workspace, { recursive: true, force: true })
}
