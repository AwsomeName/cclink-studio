#!/usr/bin/env node
// Route a stripped pic_programmer copy in Electron with the pinned official native engine.
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-kicad-p6-acceptance-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39886'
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
const workspace = await mkdtemp(join(rootDir, '.cache', 'kicad-p6-smoke-'))
const project = join(workspace, 'pic_programmer')
await cp(join(rootDir, 'scripts/fixtures/kicad-demos/pic_programmer'), project, { recursive: true })
const boardPath = join(project, 'pic_programmer.kicad_pcb')

const widthBoard = join(project, 'width.kicad_pcb')
await cp(join(rootDir, 'scripts/fixtures/kicad-tuning/usb-ddr.kicad_pcb'), widthBoard)
await writeFile(
  join(project, 'width.kicad_dru'),
  `(version 1)\n(rule "DQ0 trace" (condition "A.NetName == 'DQ0'") (constraint track_width (min 0.25mm)))\n`,
)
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
  const archive = process.env.FREEROUTING_TEST_ARCHIVE ?? join(workspace, 'freerouting-cli.tar.gz')
  if (!process.env.FREEROUTING_TEST_ARCHIVE)
    execFileSync('curl', [
      '-fLsS',
      '--max-time',
      '360',
      '-o',
      archive,
      'https://github.com/freerouting/freerouting/releases/download/v2.6.0/freerouting-cli-2.6.0-macos-arm64.tar.gz',
    ])
  assert.equal(
    createHash('sha256')
      .update(await readFile(archive))
      .digest('hex'),
    '3ddca95100520dcb8390e88c6b35ea0609a33e58c4c1892cc78f37f7a645ff5e',
  )
  const engine = join(workspace, 'freerouting-cli')
  execFileSync('tar', ['-xzf', archive, '-C', workspace, 'freerouting-cli'])
  await chmod(engine, 0o700)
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
      CCLINK_STUDIO_TEST_FREEROUTING: engine,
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
  const original = await readFile(boardPath, 'utf8')
  const stripped = await page.evaluate(
    async ({ root, original }) => {
      const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
      const { applyBoardEdits } = await import(`/@fs${root}/src/shared/eda/kicad-pcb-edit.ts`)
      const board = parseKicadBoard(original)
      return applyBoardEdits(original, [
        { op: 'delete_board_items', uuids: [...board.tracks, ...board.vias].map((t) => t.uuid) },
      ])
    },
    { root: rootDir, original },
  )
  await writeFile(boardPath, stripped)
  const drc = async (name) => {
    const path = join(runDir, name + '.json')
    execFileSync(kicadCli, ['pcb', 'drc', '--format', 'json', '-o', path, boardPath], {
      stdio: 'pipe',
    })
    return JSON.parse(await readFile(path, 'utf8'))
  }
  const baseline = await drc('before')
  assert(baseline.unconnected_items.length > 0)
  const board = page.getByTestId('kicad-board-editor')
  const dialog = board.getByRole('dialog', { name: '自动布线' })
  const start = dialog.getByRole('button', { name: '开始自动布线' })
  await page.locator('.file-tree-item.file').filter({ hasText: 'width.kicad_pcb' }).click()
  await waitFor(
    async () => (await board.innerText()).includes('width.kicad_pcb'),
    'width board open',
  )
  await board.getByRole('button', { name: '自动布线…' }).click()
  await waitFor(() => start.isEnabled(), 'fixed engine ready on width board')
  await start.click()
  const summary = dialog.getByTestId('autoroute-drc')
  await summary.waitFor({ timeout: 120000 })
  await board.locator('.sch-review-bar').waitFor()
  const reviewed = await page.evaluate(
    async (path) => (await window.cclinkStudio.eda.checkDocumentDisk(path)).text,
    widthBoard,
  )
  assert.notEqual(reviewed, await readFile(widthBoard, 'utf8'))
  const comparison = join(runDir, 'width-board')
  await mkdir(comparison, { recursive: true })
  const copy = join(comparison, 'width.kicad_pcb')
  await writeFile(copy, reviewed)
  await cp(join(project, 'width.kicad_dru'), join(comparison, 'width.kicad_dru'))
  const out = join(runDir, 'width.json')
  execFileSync(kicadCli, ['pcb', 'drc', '--format', 'json', '--severity-error', '-o', out, copy], {
    stdio: 'pipe',
  })
  const independent = JSON.parse(await readFile(out, 'utf8'))
  assert.deepEqual(independent.unconnected_items, [])
  assert.deepEqual(
    independent.violations.map((v) => v.type),
    ['track_width'],
  )
  assert.match(await summary.innerText(), /1 错误.*未连接 0.*间距违规 0/)
  await summary.locator('summary').click()
  assert.match(await summary.innerText(), /track_width/)
  assert((await summary.innerText()).includes(independent.violations[0].description))
  pass('reviewing imported copper reports the actual KiCad track-width error and its rule')
  await board.locator('.sch-review-bar').getByRole('button', { name: '全部撤销' }).click()
  await dialog.getByRole('button', { name: '关闭自动布线面板' }).click()
  await page.locator('.file-tree-item.file').filter({ hasText: 'pic_programmer.kicad_pcb' }).click()
  await board.getByTestId('board-rules').waitFor()
  await board.getByRole('button', { name: '自动布线…' }).click()
  await waitFor(() => start.isEnabled(), 'fixed engine ready')
  const current = () =>
    page.evaluate(async (f) => (await window.cclinkStudio.eda.checkDocumentDisk(f)).text, boardPath)
  await start.click()
  await dialog.getByRole('button', { name: '取消布线' }).click()
  await waitFor(
    async () => (await dialog.getByTestId('autoroute-progress').innerText()).includes('已取消'),
    'cancel',
  )
  assert.equal(await current(), stripped)
  pass('cancel live engine with no document or disk change')
  const targets = dialog.getByLabel('布线目标', { exact: true })
  await dialog.getByLabel('B.Cu', { exact: true }).uncheck()
  for (const choice of ['nets', 'footprints']) {
    await dialog
      .getByRole('radio', { name: choice === 'nets' ? '选中的网络' : '选中的器件之间' })
      .check()
    if (choice === 'nets') await targets.selectOption('Net-(C5-Pad1)')
    else await targets.selectOption([{ label: 'R10' }, { label: 'C5' }])
    await start.click()
    await board.locator('.sch-review-bar').waitFor({ timeout: 120000 })
    await waitFor(
      async () => await dialog.getByTestId('autoroute-drc').isVisible(),
      'scoped KiCad DRC',
    )
    await board.getByRole('button', { name: '查看未布通' }).click()
    assert(await dialog.locator('.pcb-auto-nets button').first().isVisible())
    const state = await current()
    const tracks = await page.evaluate(
      async ({ state, root }) => {
        const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
        return parseKicadBoard(state).tracks.map((t) => [t.net, t.layer])
      },
      { state, root: rootDir },
    )
    assert(
      tracks.length && tracks.every(([net, l]) => net === 'Net-(C5-Pad1)' && l === 'F.Cu'),
      JSON.stringify(tracks),
    )
    await board.locator('.sch-review-bar').getByRole('button', { name: '全部撤销' }).click()
    await waitFor(async () => (await current()) === stripped, 'scoped undo')
  }
  await dialog.getByRole('radio', { name: '全部未布网络' }).check()
  await dialog.getByLabel('B.Cu', { exact: true }).check()
  pass('selected net and selected two footprints each route only their shared net on F.Cu')
  const route = async () => {
    await start.click()
    await board.locator('.sch-review-bar').waitFor({ timeout: 120000 })
    await waitFor(
      async () =>
        (await dialog.getByTestId('autoroute-progress').innerText()).includes('自动布线结束'),
      'engine, SES import and DRC',
      180000,
    )
    assert.match(await dialog.getByTestId('autoroute-drc').innerText(), /间距违规 0/)
    assert.match(await dialog.innerText(), /布通率 100.0%/)
    assert.equal(await readFile(boardPath, 'utf8'), stripped)
  }
  await route()
  const bar = board.locator('.sch-review-bar')
  await bar.getByRole('button', { name: '全部撤销' }).click()
  await waitFor(async () => (await current()) === stripped, 'exact review rollback')
  pass('revert every imported wire, via and refill together; original bytes restored')
  await route()
  const changed = await current()
  assert.notEqual(changed, stripped)
  const job = await page.evaluate(
    (path) => window.cclinkStudio.eda.autorouteStatus(path),
    boardPath,
  )
  await writeFile(join(runDir, 'routing-result.json'), JSON.stringify(job, null, 2))
  await page.screenshot({ path: join(runDir, 'routed.png') })
  await bar.getByRole('button', { name: '全部保留' }).click()
  assert.equal(await readFile(boardPath, 'utf8'), stripped)
  await dialog.getByRole('button', { name: '关闭自动布线面板' }).click()
  await board.locator('.pcb-canvas').click({ position: { x: 20, y: 20 } })
  await page.keyboard.press('Meta+s')
  await waitFor(async () => (await readFile(boardPath, 'utf8')) === changed, 'save accepted route')
  const final = await drc('after')
  assert.equal(final.unconnected_items.length, 0)
  assert.deepEqual(
    final.violations.filter((v) => v.type === 'clearance' || v.type === 'shorting_items'),
    [],
  )
  pass(
    `saved pic_programmer: ${baseline.unconnected_items.length} -> ${final.unconnected_items.length} open items; zero KiCad clearance errors`,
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
