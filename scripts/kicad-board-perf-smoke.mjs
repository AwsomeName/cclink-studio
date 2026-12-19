#!/usr/bin/env node
// Real Electron performance acceptance for the board editor on large boards (ADR 0054).
// Usage: node scripts/kicad-board-perf-smoke.mjs [KiCad demos folder, default scripts/fixtures/kicad-demos]
// Opens KiCad's largest demo board (jetson-agx-thor-baseboard, ~85 MB) and a mid-size one
// (video, ~6 MB) in Studio and asserts budgets for: open → first picture, edits → redrawn
// picture (the first edit builds the main process's board tree; later edits re-read, send and
// redraw only what changed), wheel-zoom frame times, and that an idle open board is not re-read
// or redrawn.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { brotliDecompressSync } from 'node:zlib'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-kicad-board-perf-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39881'
const { rootDir, runDir, logFile, rendererOrigin } = createSmokeRuntime(import.meta.url)
const demos = resolve(
  process.argv.slice(2).find((arg) => !arg.startsWith('--')) ??
    process.env.KICAD_DEMOS ??
    // KiCad demo projects kept in the repository (see its README).
    new URL('./fixtures/kicad-demos', import.meta.url).pathname,
)

/**
 * Budgets in ms, measured on an Apple Silicon laptop in dev mode with roughly 2–3× headroom
 * (jetson: open ~4.7 s, first edit ~1.6–1.9 s, later edits ~0.4 s; video: ~0.6 / 0.2 / 0.1 s).
 */
const BOARDS = [
  {
    board: 'jetson-agx-thor-baseboard/jetson-agx-thor-baseboard.kicad_pcb',
    open: 12_000,
    firstEdit: 5_000,
    edit: 1_200,
    memoryHint: true,
  },
  { board: 'video/video.kicad_pcb', open: 2_000, firstEdit: 1_000, edit: 500, memoryHint: false },
]
const FRAME_BUDGET = 50
const IDLE_MS = 9_000

/** Files kept brotli-compressed in the repository (`name.br`) are expanded in the copy. */
async function expandCompressed(dir) {
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.br')) continue
    await writeFile(
      join(dir, name.slice(0, -3)),
      brotliDecompressSync(await readFile(join(dir, name))),
    )
    await rm(join(dir, name))
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function waitFor(predicate, label, timeout = 45_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await predicate()
    if (value) return value
    await sleep(100)
  }
  throw new Error(`Timeout: ${label}`)
}

async function measure({ board, open, firstEdit, edit, memoryHint }) {
  await mkdir(join(rootDir, '.cache'), { recursive: true })
  const workspace = await mkdtemp(join(rootDir, '.cache', 'kicad-perf-'))
  const [folder, fileName] = board.split('/')
  const project = join(workspace, folder)
  await cp(join(demos, folder), project, { recursive: true })
  await expandCompressed(project)
  const boardPath = join(project, fileName)
  const userData = join(runDir, `user-data-${folder}`)
  let child
  let browser
  const errors = []
  try {
    await mkdir(userData, { recursive: true })
    await writeFile(
      join(userData, 'workspace-state.json'),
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
      join(userData, 'settings.json'),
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
        CCLINK_STUDIO_TEST_USER_DATA_PATH: userData,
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
    const page = await waitFor(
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
    await page.evaluate(async (path) => {
      await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({ kind: 'local', path })
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().setAgentPanelMode('hidden')
      useUIStore.getState().showPanel('files')
    }, project)

    const editor = page.locator('[data-testid="kicad-board-editor"]')
    const canvas = editor.locator('[data-testid="board-canvas"]')
    const draws = async () => Number((await canvas.getAttribute('data-draws')) ?? 0)
    const revision = async () => Number(await editor.getAttribute('data-revision'))

    // 1. Open → first full picture.
    const openStarted = Date.now()
    await page.locator('.file-tree-item.file').filter({ hasText: fileName }).click()
    await waitFor(async () => (await editor.count()) > 0 && (await draws()) > 0, 'drawn', 120_000)
    const openMs = Date.now() - openStarted
    const drawMs = Number(await canvas.getAttribute('data-draw-ms'))

    // Very large files say how much memory Studio keeps for them; others say nothing.
    const hint = editor.locator('[data-testid="board-memory-hint"]')
    const hintText = (await hint.count()) ? await hint.textContent() : null
    assert.equal(hintText !== null, memoryHint, `${fileName}: memory hint shown=${hintText}`)
    // 2. Idle: the open board is not re-read or redrawn while nothing changes.
    await sleep(1_500)
    const idleDraws = await draws()
    const idleRevision = await revision()
    const longest = await page.evaluate(
      (ms) =>
        new Promise((done) => {
          let last = performance.now()
          let worst = 0
          const tick = () => {
            const now = performance.now()
            worst = Math.max(worst, now - last)
            last = now
            if (now - start < ms) requestAnimationFrame(tick)
            else done(worst)
          }
          const start = performance.now()
          requestAnimationFrame(tick)
        }),
      IDLE_MS,
    )
    assert.equal(await draws(), idleDraws, 'idle board was redrawn')
    assert.equal(await revision(), idleRevision, 'idle board changed revision')

    // Keep all three original samples. Also exercise U21's high fanout and
    // midspan joint under the same warm edit and regional redraw budgets.
    const editTimes = []
    const samples = folder === 'jetson-agx-thor-baseboard' ? [0, 1, 2, 'U21'] : [0, 1, 2]
    for (const round of samples) {
      const target = await page.evaluate(
        async ({ path, root, round }) => {
          const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
          const snap = await window.cclinkStudio.eda.checkDocumentDisk(path)
          const movable = parseKicadBoard(snap.text).footprints.filter((item) => !item.locked)
          const selected =
            round === 'U21'
              ? movable.find((f) => f.reference === 'U21')
              : movable[Math.floor(((round + 1) / 4) * movable.length)]
          if (!selected) throw new Error('Missing movable footprint ' + round)
          return {
            uuid: selected.uuid,
            reference: selected.reference,
            x: selected.at.x,
            revision: snap.revision,
          }
        },
        { path: boardPath, root: rootDir, round },
      )
      await sleep(1_000)
      const drawsBefore = await draws()
      const editStarted = Date.now()
      await page.evaluate(
        ({ path, target }) =>
          window.cclinkStudio.eda
            .editDocument({
              path,
              revision: target.revision,
              ops: [
                {
                  op: 'move_footprint',
                  uuids: [target.uuid],
                  dx: target.reference === 'U21' ? 0.1 : 1,
                  dy: 0,
                },
              ],
              // As the editor asks: a patch, not tens of megabytes of text.
              patch: true,
            })
            .then(() => undefined),
        { path: boardPath, target },
      )
      await waitFor(async () => (await revision()) > target.revision, 'edit applied', 60_000)
      await waitFor(async () => (await draws()) > drawsBefore, 'edit drawn', 60_000)
      editTimes.push(Date.now() - editStarted)
      console.log(target.reference + ' edit ' + editTimes.at(-1) + ' ms')
      if (round === 'U21') {
        const x = await page.evaluate(
          async ({ path, root, uuid }) => {
            const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
            const snap = await window.cclinkStudio.eda.checkDocumentDisk(path)
            return parseKicadBoard(snap.text).footprints.find((f) => f.uuid === uuid).at.x
          },
          { path: boardPath, root: rootDir, uuid: target.uuid },
        )
        assert(Math.abs(x - target.x - 0.1) < 1e-6, 'U21 moved with its copper')
      }
      assert.equal(
        await canvas.getAttribute('data-draw-kind'),
        'region',
        `${fileName}: an edit redrew the whole view`,
      )
    }
    const editMs = Math.max(...editTimes.slice(1))

    // 4. Wheel zoom stays interactive: frame time per wheel step.
    const frames = await page.evaluate(async () => {
      const surface = document.querySelector('.pcb-canvas')
      const box = surface.getBoundingClientRect()
      const times = []
      for (let index = 0; index < 12; index += 1) {
        const started = performance.now()
        surface.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: index < 6 ? -60 : 60,
            clientX: box.left + box.width / 2,
            clientY: box.top + box.height / 2,
            bubbles: true,
            cancelable: true,
          }),
        )
        await new Promise((done) => requestAnimationFrame(() => done()))
        times.push(performance.now() - started)
      }
      return times.sort((a, b) => a - b)
    })
    const frameMedian = frames[Math.floor(frames.length / 2)]

    const report = {
      board: fileName,
      openMs,
      fullDrawMs: drawMs,
      idleLongestFrameMs: Math.round(longest),
      firstEditMs: editTimes[0],
      editMs,
      zoomFrameMedianMs: Math.round(frameMedian),
      memoryHint: hintText,
    }
    console.log(JSON.stringify(report))
    assert(openMs < open, `${fileName}: open took ${openMs} ms (budget ${open})`)
    assert(
      editTimes[0] < firstEdit,
      `${fileName}: first edit took ${editTimes[0]} ms (budget ${firstEdit})`,
    )
    assert(editMs < edit, `${fileName}: edit took ${editMs} ms (budget ${edit})`)
    assert(frameMedian < FRAME_BUDGET, `${fileName}: zoom frame ${frameMedian} ms`)
    assert(longest < 1_000, `${fileName}: idle board blocked a frame for ${longest} ms`)
    assert.deepEqual(errors, [])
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
}

assert(
  existsSync(join(demos, BOARDS[0].board)) || existsSync(join(demos, `${BOARDS[0].board}.br`)),
  `KiCad demos not found at ${demos}`,
)
try {
  for (const entry of BOARDS) await measure(entry)
  console.log('KiCad board performance smoke passed')
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await rm(runDir, { recursive: true, force: true })
}
