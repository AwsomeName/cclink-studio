#!/usr/bin/env node
// Real Electron acceptance for the KiCad schematic editor (ADR 0054, MVP-1).
// Usage: node scripts/kicad-schematic-editor-smoke.mjs [KiCad demos folder, default scripts/fixtures/kicad-demos] [--agent]
// --agent also lets the real default Agent backend (your own login) edit the schematic through
// schematic_edit and checks the review highlights, then undoes them.
// The demos folder ships in the KiCad DMG; the script copies pic_programmer to a temporary
// workspace, never into the repository, and removes it afterwards.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-kicad-editor-acceptance-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39877'
const { rootDir, runDir, logFile, rendererOrigin } = createSmokeRuntime(import.meta.url)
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

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex')
async function waitFor(predicate, label, timeout = 45_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await predicate()
    if (value) return value
    await sleep(200)
  }
  throw new Error(`Timeout: ${label}`)
}

/** uuid of the placed symbol whose instance reference is `reference`. */
function symbolUuid(text, reference) {
  for (const block of text.split('\n\t(symbol\n').slice(1)) {
    const body = block.slice(0, block.indexOf('\n\t)\n'))
    if (body.includes(`(reference "${reference}")`)) return /\n\t\t\(uuid "([^"]+)"\)/.exec(body)[1]
  }
  throw new Error(`no symbol ${reference}`)
}

// Workspaces must live under the home folder; .cache is git-ignored.
await mkdir(join(rootDir, '.cache'), { recursive: true })
const workspace = await mkdtemp(join(rootDir, '.cache', 'kicad-editor-smoke-'))
const project = join(workspace, 'pic_programmer')
await cp(join(demos, 'pic_programmer'), project, { recursive: true })
await rm(join(project, 'pic_programmer.kicad_prl'), { force: true })
const schematicPath = join(project, 'pic_programmer.kicad_sch')
const original = await readFile(schematicPath, 'utf8')
const untouched = ['pic_sockets.kicad_sch', 'pic_programmer.kicad_pcb', 'pic_programmer.kicad_pro']
const untouchedHashes = Object.fromEntries(
  await Promise.all(
    untouched.map(async (name) => [name, sha(await readFile(join(project, name)))]),
  ),
)
const R1 = symbolUuid(original, 'R1')
const R2 = symbolUuid(original, 'R2')
const C1 = symbolUuid(original, 'C1')
const firstWire = /\n\t\(wire\n[\s\S]*?\(uuid "([^"]+)"\)/.exec(original)[1]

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
      permissionMode: 'auto-except-destructive',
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
        .find((p) => p.url().startsWith(`${rendererOrigin}/`)),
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
  const opened = await page.evaluate(async (path) => {
    await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    return openWorkspaceRef({ kind: 'local', path })
  }, project)
  assert(opened, 'workspace opened')
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('hidden')
    useUIStore.getState().showPanel('files')
  })
  const shot = (name) => page.screenshot({ path: join(runDir, `${name}.png`) })

  // 0. Project page: documents open inside Studio, KiCad shown only as the background engine.
  await page.locator('.file-tree-item.file').filter({ hasText: 'pic_programmer.kicad_pro' }).click()
  const projectPage = page.locator('.altium-project-documents')
  await projectPage.waitFor({ timeout: 30_000 })
  await waitFor(
    async () => (await projectPage.innerText()).includes('原理图 · 可编辑'),
    'project documents',
  )
  assert(!(await page.getByText('用 KiCad 打开').count()), 'no "open in KiCad" entry')
  await waitFor(
    async () => (await projectPage.innerText()).includes('就绪'),
    'engine card ready',
    60_000,
  )
  await shot('00-project')
  pass('project-page')

  // 1. Open from the file tree: Studio draws it, no KiCad window.
  await page.locator('.file-tree-item.file').filter({ hasText: 'pic_programmer.kicad_sch' }).click()
  const editor = page.locator('[data-testid="kicad-schematic-editor"]')
  await editor.waitFor({ timeout: 30_000 })
  await waitFor(async () => (await editor.locator('svg g[data-uuid]').count()) > 200, 'drawn items')
  await sleep(500)
  await shot('01-open')
  pass('opens-in-studio-editor')

  // 2. Compare with KiCad's own plot.
  await editor.getByRole('button', { name: /对照 KiCad 出图/ }).click()
  await waitFor(
    async () => (await editor.locator('svg image').count()) === 1,
    'kicad overlay',
    90_000,
  )
  await sleep(800)
  await shot('02-compare-kicad')
  await editor.getByRole('button', { name: /对照 KiCad 出图/ }).click()
  pass('kicad-overlay')

  const clickItem = async (uuid) => {
    const box = await editor.locator(`svg g[data-uuid="${uuid}"]`).first().boundingBox()
    assert(box, `item ${uuid} on screen`)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    return box
  }
  // Wheel zooms around the pointer; 0 fits the sheet again.
  {
    const zoomLabel = () => editor.locator('.sch-zoom').innerText()
    const before = parseInt(await zoomLabel(), 10)
    const box = await editor.locator('.sch-canvas').boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, -100)
    await waitFor(async () => parseInt(await zoomLabel(), 10) > before, 'wheel zoom')
    await page.keyboard.press('0')
    await waitFor(async () => parseInt(await zoomLabel(), 10) === before, 'fit')
    pass('wheel-zoom-and-fit')
  }
  const zoomTo = async (uuid) => {
    // Zoom in around the part so clicks are unambiguous.
    const box = await editor.locator(`svg g[data-uuid="${uuid}"]`).first().boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let index = 0; index < 6; index += 1) {
      await page.mouse.wheel(0, -120)
      await sleep(60)
    }
    await sleep(300)
  }

  // 3. Select a resistor: properties and pin → net; select a wire: whole net highlighted.
  await zoomTo(R1)
  await clickItem(R1)
  const inspector = editor.locator('.sch-inspector')
  await waitFor(
    async () => (await inspector.locator('h4').innerText()).includes('R1'),
    'R1 inspector',
  )
  assert((await inspector.locator('.sch-pins tr').count()) >= 2)
  await shot('03-select-r1')
  pass('select-symbol-shows-fields-and-nets')
  await clickItem(firstWire)
  await waitFor(
    async () => (await inspector.locator('h4').innerText()).includes('网络'),
    'net inspector',
  )
  pass('select-wire-highlights-net')

  // Search.
  await page.keyboard.press('Meta+f')
  await editor.locator('.sch-search input').fill('R12')
  await page.keyboard.press('Enter')
  await waitFor(
    async () => (await inspector.locator('h4').innerText()).includes('R12'),
    'search R12',
  )
  await page.keyboard.press('Escape')
  pass('search-locates-reference')

  // 4. Edit value, drag a part, rotate and undo.
  await page.keyboard.press('0')
  await zoomTo(R1)
  await clickItem(R1)
  await waitFor(
    async () => (await inspector.locator('h4 span').first().innerText()) === 'R1',
    'R1 again',
  )
  const valueInput = inspector
    .locator('.sch-field')
    .filter({ has: page.locator('label', { hasText: /^值/ }) })
    .locator('input')
  await valueInput.fill('4.7k')
  await valueInput.press('Enter')
  await waitFor(async () => (await editor.locator('.sch-dirty').count()) === 1, 'dirty marker')
  pass('edit-value')

  // ⌘-drag is KiCad's Move: the part moves, its wires stay (the default drag makes them follow,
  // see kicad-p1-smoke.mjs). Kept here so the saved file differs only in the touched lines.
  const r2Before = await editor.locator(`svg g[data-uuid="${R2}"]`).first().boundingBox()
  await page.mouse.move(r2Before.x + r2Before.width / 2, r2Before.y + r2Before.height / 2)
  await page.keyboard.down('Meta')
  await page.mouse.down()
  await page.mouse.move(r2Before.x + r2Before.width / 2 + 40, r2Before.y + r2Before.height / 2, {
    steps: 8,
  })
  await page.mouse.move(r2Before.x + r2Before.width / 2 + 80, r2Before.y + r2Before.height / 2, {
    steps: 8,
  })
  await page.mouse.up()
  await page.keyboard.up('Meta')
  await waitFor(async () => {
    const box = await editor.locator(`svg g[data-uuid="${R2}"]`).first().boundingBox()
    return box && box.x > r2Before.x + 20
  }, 'R2 moved')
  pass('cmd-drag-moves-symbol-only')

  await page.keyboard.press('0')
  await zoomTo(C1)
  await clickItem(C1)
  await waitFor(
    async () => (await inspector.locator('h4 span').first().innerText()) === 'C1',
    'C1 selected',
  )
  const textBeforeRotate = await page.evaluate(
    (path) => window.cclinkStudio.eda.checkDocumentDisk(path).then((s) => s.text),
    schematicPath,
  )
  await page.keyboard.press('r')
  await waitFor(
    () =>
      page
        .evaluate(
          (path) => window.cclinkStudio.eda.checkDocumentDisk(path).then((s) => s.text),
          schematicPath,
        )
        .then((text) => text !== textBeforeRotate),
    'rotated',
  )
  await page.keyboard.press('Meta+z')
  await waitFor(
    () =>
      page
        .evaluate(
          (path) => window.cclinkStudio.eda.checkDocumentDisk(path).then((s) => s.text),
          schematicPath,
        )
        .then((text) => text === textBeforeRotate),
    'undo rotate',
  )
  await shot('04-edited')
  pass('rotate-and-undo')

  // 5. Save: KiCad validates in the background, then ERC runs.
  assert.equal(await readFile(schematicPath, 'utf8'), original, 'nothing written before save')
  await page.keyboard.press('Meta+s')
  await waitFor(
    async () => (await editor.locator('.sch-status').innerText()).includes('校验通过'),
    'saved and validated',
    90_000,
  )
  await waitFor(
    async () => (await editor.locator('.sch-dock-head').innerText()).match(/\d+ 错误/),
    'ERC results',
    120_000,
  )
  await shot('05-saved-erc')
  pass('save-validated-by-kicad')
  pass('erc-after-save')

  // 6. The file KiCad reads back has the edit; only the touched lines changed.
  const saved = await readFile(schematicPath, 'utf8')
  assert(saved.includes('(property "Value" "4.7k"'), 'value written')
  const before = original.split('\n')
  const after = saved.split('\n')
  assert.equal(after.length, before.length, 'same line count')
  const changedLines = after.filter((line, index) => line !== before[index]).length
  assert(changedLines > 0 && changedLines <= 12, `changed lines ${changedLines}`)
  // KiCad creates a .kicad_prl beside the input even for a netlist export.
  // Run the independent check outside the project under observation.
  const netlistDir = join(workspace, 'netlist-check')
  await cp(project, netlistDir, { recursive: true })
  execFileSync(
    kicadCli,
    [
      'sch',
      'export',
      'netlist',
      '-o',
      join(netlistDir, 'out.net'),
      join(netlistDir, 'pic_programmer.kicad_sch'),
    ],
    { stdio: 'pipe' },
  )
  const netlist = await readFile(join(netlistDir, 'out.net'), 'utf8')
  await rm(netlistDir, { recursive: true, force: true })
  assert(
    /\(comp \(ref "R1"\)\s*\(value "4.7k"\)/.test(
      netlist.replace(/\s+/g, ' ').replace(/\( /g, '('),
    ) || netlist.includes('"4.7k"'),
  )
  pass(`kicad-reads-saved-file (${changedLines} lines changed)`)

  // 9. ERC row jumps to the location.
  const ercRow = editor.locator('.sch-dock-body .sch-row').first()
  if (await ercRow.count()) {
    await ercRow.click()
    pass('erc-row-click')
  }

  // 11a. Another program writes the file while nothing is unsaved: picked up, marked for review.
  await writeFile(
    schematicPath,
    saved.replace('(property "Value" "4.7k"', '(property "Value" "5.6k"'),
  )
  await waitFor(
    async () => (await editor.locator('.sch-review-bar').count()) === 1,
    'external change review',
    30_000,
  )
  await shot('06-external-change-review')
  await editor.getByRole('button', { name: '全部保留' }).click()
  pass('external-change-picked-up')

  // 11b. Unsaved edits here + external write: flagged, not overwritten.
  await clickItem(R1)
  const valueAgain = inspector
    .locator('.sch-field')
    .filter({ has: page.locator('label', { hasText: /^值/ }) })
    .locator('input')
  await valueAgain.fill('10k')
  await valueAgain.press('Enter')
  await waitFor(async () => (await editor.locator('.sch-dirty').count()) === 1, 'dirty again')
  const externalText = (await readFile(schematicPath, 'utf8')).replace('"5.6k"', '"6.8k"')
  await writeFile(schematicPath, externalText)
  await waitFor(
    async () => (await editor.locator('.sch-banner').count()) >= 1,
    'conflict banner',
    30_000,
  )
  assert.equal(await readFile(schematicPath, 'utf8'), externalText, 'external version kept on disk')
  await shot('07-external-conflict')
  pass('external-change-with-unsaved-edits-flagged')

  // 8. The Agent edits through schematic_edit: highlighted for review, nothing written.
  if (withAgent) {
    await page
      .locator('.sch-banner')
      .getByRole('button', { name: /载入磁盘上的版本/ })
      .first()
      .click()
    await waitFor(async () => (await editor.locator('.sch-dirty').count()) === 0, 'reloaded')
    const onDisk = await readFile(schematicPath, 'utf8')
    await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().setAgentPanelMode('right')
      window.__agentCheck = { events: [], errors: [], complete: false }
      window.cclinkStudio.agent.onStreamEvent((event) => window.__agentCheck.events.push(event))
      window.cclinkStudio.agent.onError((error) => window.__agentCheck.errors.push(error.message))
      window.cclinkStudio.agent.onComplete(() => (window.__agentCheck.complete = true))
    })
    await page
      .locator('[data-agent-landmark="composer"] textarea:visible')
      .last()
      .fill(
        `请用原理图工具修改 ${schematicPath}：把 C3 的值改成 100nF，把 R3 标为不贴（DNP）。` +
          '只用 schematic_edit，不要保存，不要用其他方式写文件。改完用一句话告诉我改了什么。',
      )
    await page.locator('[data-agent-action="send"]:visible').last().click()
    const deadline = Date.now() + 300_000
    while (Date.now() < deadline) {
      const state = await page.evaluate(() => window.__agentCheck)
      if (state.complete || state.errors.length) break
      const card = page.locator('.tool-confirmation-card').last()
      if (await card.isVisible().catch(() => false)) {
        await shot('08-agent-confirmation')
        await card.getByRole('button', { name: '允许', exact: true }).click()
      }
      await sleep(1000)
    }
    const agent = await page.evaluate(() => window.__agentCheck)
    await writeFile(join(runDir, 'agent-events.json'), JSON.stringify(agent, null, 2))
    assert(agent.complete, `agent run finished (${agent.errors.join('; ')})`)
    assert(JSON.stringify(agent.events).includes('schematic_edit'), 'agent used schematic_edit')
    await waitFor(
      async () => (await editor.locator('.sch-review-bar').innerText()).includes('Agent 改了'),
      'agent review bar',
      30_000,
    )
    await shot('08-agent-review')
    assert.equal(await readFile(schematicPath, 'utf8'), onDisk, 'agent edits are not written')
    const text = await page.evaluate(
      (path) => window.cclinkStudio.eda.checkDocumentDisk(path).then((s) => s.text),
      schematicPath,
    )
    assert(text.includes('"100nF"'), 'C3 changed in the open document')
    await editor.getByRole('button', { name: '全部撤销' }).click()
    await waitFor(
      async () => (await editor.locator('.sch-dirty').count()) === 0,
      'agent edits reverted',
    )
    pass('agent-edit-reviewed-and-reverted')
  }

  // No stray files from KiCad runs, other design files untouched.
  const files = await readdir(project)
  assert(!files.some((name) => name.endsWith('.kicad_prl')), 'no prl')
  for (const name of untouched)
    assert.equal(sha(await readFile(join(project, name))), untouchedHashes[name], name)
  pass('other-design-files-unchanged')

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
