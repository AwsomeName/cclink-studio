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
    let u21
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
            y: selected.at.y,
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
        u21 = target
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
    if (u21) {
      // Return to the actual demo. No earlier sample edit should affect
      // either the shove result or the KiCad comparison.
      const undo = async () => {
        const rev = await revision()
        await editor.focus()
        await page.keyboard.press('Meta+z')
        await waitFor(async () => (await revision()) === rev + 1, 'undo one edit')
      }
      for (let i = 0; i < samples.length; i++) await undo()
      const clean = () =>
        page.evaluate(
          async (path) => !(await window.cclinkStudio.eda.checkDocumentDisk(path)).dirty,
          boardPath,
        )
      assert(await clean(), 'exact original before pointer test')
      const drc = async () => {
        const result = await page.evaluate(
          (path) => window.cclinkStudio.eda.drcBoard(path),
          boardPath,
        )
        assert.equal(result.status, 'ok', result.message)
        assert.equal(result.revision, await revision())
        return {
          opens: result.unconnected
            .map((v) =>
              v.items
                .map((item) => item.uuid)
                .sort()
                .join(','),
            )
            .sort(),
          clearance: result.violations.filter((v) => v.type === 'clearance').length,
          shorts: result.violations.filter((v) => v.type === 'shorting_items').length,
        }
      }
      const baseline = process.env.KICAD_CLI ? await drc() : null
      await editor.locator('button[title*="搜索"]').first().click()
      const input = editor.getByPlaceholder('位号或值')
      await input.fill('U21')
      await input.press('Enter')
      await input.press('Escape')
      await waitFor(
        async () => (await editor.locator('.sch-inspector').innerText()).includes('U21'),
        'U21 selected',
      )
      const screen = () =>
        editor.locator('.pcb-canvas svg.pcb-overlay').evaluate((svg, fp) => {
          const c = svg.getScreenCTM(),
            p = svg.createSVGPoint()
          p.x = fp.x
          p.y = fp.y
          const s = p.matrixTransform(c)
          return { x: s.x, y: s.y, k: c.a }
        }, u21)
      for (let i = 0; i < 26; i++) {
        const { x, y, k } = await screen()
        if (k >= 80) break
        await page.mouse.move(x, y)
        await page.mouse.wheel(0, -210)
        await sleep(120)
      }
      const drag = async (mode) => {
        await editor.getByLabel('布线模式').selectOption(mode)
        const { x, y, k } = await screen()
        assert(k >= 80, 'enough zoom for a 0.1 mm drag')
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 0.1 * k, y, { steps: 4 })
        await waitFor(
          async () => (await editor.locator('svg.pcb-overlay polyline').count()) > 0,
          'U21 copper preview',
        )
        const started = Date.now()
        await page.mouse.up()
        return started
      }
      const rev = await revision()
      await drag('shove')
      await waitFor(
        async () =>
          (await page.locator('body').innerText()).includes('封装拖动无法保持走线间距或锁定连接'),
        'shove rejection',
      )
      assert.equal(await revision(), rev)
      assert(await clean(), 'shove did not alter the board')
      const started = await drag('highlight')
      await waitFor(
        async () =>
          (await revision()) === rev + 1 && (await editor.getByTestId('drop-conflict').count()) > 0,
        'highlight applied with conflict markers',
      )
      const pointerMs = Date.now() - started
      const conflicts = await editor.getByTestId('drop-conflict').count()
      console.log(
        'U21 real drag: shove refused, highlight ' + pointerMs + ' ms to ' + conflicts + ' markers',
      )
      assert(pointerMs < edit, 'U21 mouse drop to conflict markers took ' + pointerMs + ' ms')
      const at = await page.evaluate(
        async ({ root, path, uuid }) => {
          const { parseKicadBoard } = await import(`/@fs${root}/src/shared/eda/kicad-pcb.ts`)
          const snap = await window.cclinkStudio.eda.checkDocumentDisk(path)
          return parseKicadBoard(snap.text).footprints.find((f) => f.uuid === uuid).at
        },
        { root: rootDir, path: boardPath, uuid: u21.uuid },
      )
      assert(Math.abs(at.x - u21.x - 0.1) < 1e-6 && at.y === u21.y, 'mouse moved U21 0.1 mm')
      if (baseline) {
        const after = await drc()
        console.log('KiCad U21 before/after', JSON.stringify({ baseline, after }))
        assert.deepEqual(after.opens, baseline.opens)
        assert.equal(after.shorts, baseline.shorts)
        assert(after.clearance > baseline.clearance, 'KiCad sees the new clearance violations')
      }
      await undo()
      assert(await clean(), 'U21 pointer undo restores original bytes')
      await waitFor(
        async () => !(await editor.getByTestId('drop-conflict').count()),
        'U21 markers cleared',
      )
    }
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
