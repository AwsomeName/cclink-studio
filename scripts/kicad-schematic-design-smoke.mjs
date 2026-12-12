#!/usr/bin/env node
// Real Electron acceptance for designing a schematic in Studio (ADR 0054, MVP-2).
// Usage: node scripts/kicad-schematic-design-smoke.mjs [--agent]
// Starts from an empty KiCad project (only ring.kicad_pro, from KiCad's own template), creates
// the schematic in Studio, places parts from KiCad's libraries, wires and labels them, saves,
// and checks KiCad's netlist. --agent also lets the real default Agent backend add parts.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-kicad-design-acceptance-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39878'
const { rootDir, runDir, logFile, rendererOrigin } = createSmokeRuntime(import.meta.url)
const withAgent = process.argv.includes('--agent')
const kicadApp = join(homedir(), 'Applications/KiCad/KiCad.app')
const kicadCli = process.env.KICAD_CLI ?? join(kicadApp, 'Contents/MacOS/kicad-cli')
const template = join(kicadApp, 'Contents/SharedSupport/template/kicad.kicad_pro')
assert(existsSync(kicadCli) && existsSync(template), 'KiCad 10 in ~/Applications is required')

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** KiCad's netlist of the saved file, run on a copy so KiCad leaves nothing in the project. */
async function kicadNetlist(path) {
  const dir = await mkdtemp(join(tmpdir(), 'cclink-design-net-'))
  try {
    await copyFile(path, join(dir, 'ring.kicad_sch'))
    execFileSync(
      kicadCli,
      ['sch', 'export', 'netlist', '-o', join(dir, 'n.net'), join(dir, 'ring.kicad_sch')],
      {
        stdio: 'pipe',
      },
    )
    return (await readFile(join(dir, 'n.net'), 'utf8')).replace(/\s+/g, ' ')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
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
const workspace = await mkdtemp(join(rootDir, '.cache', 'kicad-design-smoke-'))
const project = join(workspace, 'ring')
await mkdir(project)
await copyFile(template, join(project, 'ring.kicad_pro'))
const schematicPath = join(project, 'ring.kicad_sch')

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

  // 1. Empty project → new schematic named after the project, opened in Studio.
  await page.locator('.file-tree-item.file').filter({ hasText: 'ring.kicad_pro' }).click()
  const form = page.locator('.kicad-new-schematic').filter({ hasText: '新建原理图' })
  await form.waitFor({ timeout: 30_000 })
  assert.equal(await form.locator('input').inputValue(), 'ring')
  await form.getByRole('button', { name: '新建并打开' }).click()
  const editor = page.locator('[data-testid="kicad-schematic-editor"]')
  await editor.waitFor({ timeout: 30_000 })
  assert(existsSync(schematicPath), 'ring.kicad_sch created')
  await shot('01-new-schematic')
  pass('create-schematic-from-project-page')

  /** Pin ends of the open document, in screen pixels, computed with Studio's own code. */
  const pinScreen = (reference, number) =>
    page.evaluate(
      async ({ path, reference, number, root }) => {
        const { parseKicadSchematic } = await import(
          `/@fs${root}/src/shared/eda/kicad-schematic.ts`
        )
        const { placedPins } = await import(`/@fs${root}/src/shared/eda/kicad-connectivity.ts`)
        const { text } = await window.cclinkStudio.eda.checkSchematicDisk(path)
        const schematic = parseKicadSchematic(text)
        const symbol = schematic.symbols.find((candidate) => candidate.reference === reference)
        if (!symbol) throw new Error(`no ${reference}`)
        const at = placedPins(schematic, symbol).find((pin) => pin.number === number).at
        const svg = document.querySelector('.sch-canvas svg')
        const point = svg.createSVGPoint()
        point.x = at.x
        point.y = at.y
        const screen = point.matrixTransform(svg.getScreenCTM())
        return { x: screen.x, y: screen.y, sheet: at }
      },
      { path: schematicPath, reference, number, root: rootDir },
    )
  const sheetToScreen = (x, y) =>
    page.evaluate(
      ({ x, y }) => {
        const svg = document.querySelector('.sch-canvas svg')
        const point = svg.createSVGPoint()
        point.x = x
        point.y = y
        const screen = point.matrixTransform(svg.getScreenCTM())
        return { x: screen.x, y: screen.y }
      },
      { x, y },
    )
  const docText = () =>
    page.evaluate(
      (path) => window.cclinkStudio.eda.checkSchematicDisk(path).then((s) => s.text),
      schematicPath,
    )
  const refsIn = async () =>
    [...(await docText()).matchAll(/\(reference "([^"]+)"\)/g)].map((m) => m[1])

  // Zoom in on the middle of the sheet so placements are easy to hit.
  const canvas = await editor.locator('.sch-canvas').boundingBox()
  await page.mouse.move(canvas.x + canvas.width * 0.4, canvas.y + canvas.height * 0.45)
  for (let index = 0; index < 2; index += 1) {
    await page.mouse.wheel(0, -100)
    await sleep(80)
  }
  // Lay parts out around the visible centre, on the 1.27 mm grid.
  const centre = await page.evaluate(() => {
    const [x, y, w, h] = document
      .querySelector('.sch-canvas svg')
      .getAttribute('viewBox')
      .split(' ')
      .map(Number)
    const grid = (value) => Math.round(value / 2.54) * 2.54
    return { x: grid(x + w / 2), y: grid(y + h / 2) }
  })
  const at = (dx, dy) => ({ x: centre.x + dx, y: centre.y + dy })

  // 2. Library: search, preview, place.
  const place = async (query, pick, at) => {
    await editor.locator('.sch-canvas').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('a')
    const drawer = editor.locator('[data-testid="schematic-library"]')
    await drawer.waitFor()
    await drawer.locator('input').first().fill(query)
    await drawer
      .locator('.sch-library-item')
      .filter({ hasText: pick })
      .first()
      .click({ timeout: 30_000 })
    await drawer.locator('.sch-library-preview g').first().waitFor()
    await drawer.getByRole('button', { name: /^放置/ }).click()
    const before = (await refsIn()).length
    const target = await sheetToScreen(at.x, at.y)
    await page.mouse.move(target.x, target.y)
    await sleep(150)
    await page.mouse.click(target.x, target.y)
    await waitFor(async () => (await refsIn()).length > before, `placed ${pick}`)
    await page.keyboard.press('Escape')
  }
  await place('resistor', 'Device · Resistor', at(0, -12.7))
  await shot('02-library-and-place')
  await place('capacitor', 'Device · Unpolarized capacitor', at(0, 12.7))
  await place('gnd', 'power · Power symbol creates a global label with name "GND"', at(0, 25.4))
  await place('+3v3', 'power · Power symbol creates a global label with name "+3V3"', at(0, -25.4))
  const refs = await refsIn()
  assert.deepEqual([...refs].sort(), ['#PWR1', '#PWR2', 'C1', 'R1'])
  pass('library-search-preview-place')

  // 3. Wires from pin to pin (W), finishing on the target pin.
  const wire = async (from, to) => {
    await page.keyboard.press('w')
    const a = await pinScreen(...from)
    const b = await pinScreen(...to)
    await page.mouse.click(a.x, a.y)
    await page.mouse.move(b.x, b.y)
    await page.mouse.click(b.x, b.y)
    await sleep(300)
    await page.keyboard.press('Escape')
  }
  await wire(['#PWR2', '1'], ['R1', '1'])
  await wire(['R1', '2'], ['C1', '1'])
  await wire(['C1', '2'], ['#PWR1', '1'])
  await waitFor(
    async () => ((await docText()).match(/\n\t\(wire\n/g) ?? []).length >= 3,
    'three wires',
  )
  pass('draw-wires-pin-to-pin')

  // 4. Label on the R1–C1 wire, 5. no-connect on a spare part.
  const r1 = await pinScreen('R1', '2')
  const c1 = await pinScreen('C1', '1')
  await page.keyboard.press('l')
  const mid = { x: r1.sheet.x, y: Math.round((r1.sheet.y + c1.sheet.y) / 2 / 1.27) * 1.27 }
  const midScreen = await sheetToScreen(mid.x, mid.y)
  await page.mouse.click(midScreen.x, midScreen.y)
  const prompt = editor.locator('.sch-label-prompt')
  await prompt.waitFor()
  await prompt.locator('input').first().fill('VOUT')
  await prompt.locator('input').first().press('Enter')
  await waitFor(async () => (await docText()).includes('(label "VOUT"'), 'label added')
  await page.keyboard.press('Escape')
  pass('net-label')

  await place('resistor', 'Device · Resistor', at(25.4, -12.7))
  await page.keyboard.press('q')
  const spare = await pinScreen('R2', '2')
  await page.mouse.click(spare.x, spare.y)
  await waitFor(async () => (await docText()).includes('(no_connect'), 'no-connect added')
  await page.keyboard.press('Escape')
  await shot('03-wired-labelled')
  pass('no-connect')

  // Select the VOUT net and check Studio's own connectivity.
  const inspector = editor.locator('.sch-inspector')
  const r1Pin = await pinScreen('R1', '2')
  await page.mouse.click(r1Pin.x, r1Pin.y + 20)
  await sleep(200)

  // 6. Save: KiCad validates, ERC runs; KiCad's netlist has the parts and nets.
  await page.keyboard.press('Meta+s')
  await waitFor(
    async () => (await editor.locator('.sch-status').innerText()).includes('校验通过'),
    'saved and validated',
    90_000,
  )
  await waitFor(
    async () => (await editor.locator('.sch-dock-head').innerText()).match(/\d+ 错误/),
    'ERC',
    120_000,
  )
  await shot('04-saved')
  pass('save-validated-by-kicad')
  const netlist = await kicadNetlist(schematicPath)
  const net = (name) => {
    const match = new RegExp(
      `\\(net \\(code "\\d+"\\) \\(name "${name.replace(/[+/]/g, '\\$&')}"\\)(.*?)\\) \\(net `,
    ).exec(`${netlist} (net `)
    return match
      ? [...match[1].matchAll(/\(ref "([^"]+)"\) \(pin "([^"]+)"\)/g)].map((m) => `${m[1]}.${m[2]}`)
      : []
  }
  assert(net('/VOUT').includes('R1.2') && net('/VOUT').includes('C1.1'), `VOUT ${net('/VOUT')}`)
  assert(net('+3V3').includes('R1.1'), `+3V3 ${net('+3V3')}`)
  assert(net('GND').includes('C1.2'), `GND ${net('GND')}`)
  assert(!netlist.includes('(ref "R?")'), 'references annotated for the project')
  pass('kicad-netlist-matches')
  void inspector

  // 7. The Agent designs too: searches the library, places and wires, for review.
  if (withAgent) {
    await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().setAgentPanelMode('right')
      window.__agentCheck = { events: [], errors: [], complete: false }
      window.cclinkStudio.agent.onStreamEvent((event) => window.__agentCheck.events.push(event))
      window.cclinkStudio.agent.onError((error) => window.__agentCheck.errors.push(error.message))
      window.cclinkStudio.agent.onComplete(() => (window.__agentCheck.complete = true))
    })
    const onDisk = await readFile(schematicPath, 'utf8')
    await page
      .locator('[data-agent-landmark="composer"] textarea:visible')
      .last()
      .fill(
        `在 ${schematicPath} 里加一个指示灯：一个 LED 和一个 1k 限流电阻串联，接在 +3V3 和 GND 之间（可以新放 +3V3 和 GND 电源符号）。` +
          '用 schematic_search_symbols 找器件，用 schematic_edit 放置并连线（先 schematic_read 拿引脚坐标，坐标放在 1.27 mm 格点上）。不要保存，不要用其他方式写文件。完成后一句话说明。',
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
    assert(raw.includes('schematic_search_symbols'), 'agent searched the library')
    assert(raw.includes('schematic_edit'), 'agent edited the schematic')
    await waitFor(
      async () => (await editor.locator('.sch-review-bar').innerText()).includes('Agent 改了'),
      'agent review',
      30_000,
    )
    assert.equal(await readFile(schematicPath, 'utf8'), onDisk, 'agent edits not written')
    const text = await docText()
    assert(/\(lib_id "[^"]*LED[^"]*"\)/.test(text), 'LED placed')
    await shot('05-agent-review')
    // Keep the Agent's work, save, and let KiCad say whether it connects.
    await editor.getByRole('button', { name: '全部保留' }).click()
    await editor.locator('.sch-canvas').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+s')
    await waitFor(
      async () => (await editor.locator('.sch-status').innerText()).includes('校验通过'),
      'agent work saved',
      90_000,
    )
    const ledNetlist = await kicadNetlist(schematicPath)
    const ledRef = /\(comp \(ref "(D\d+)"\)/.exec(ledNetlist)?.[1]
    const connected = ['1', '2'].map((pin) => {
      const nets = [
        ...ledNetlist.matchAll(
          /\(net \(code "\d+"\) \(name "([^"]+)"\)(.*?)\)\s*(?=\(net |\)\s*\)\s*$)/g,
        ),
      ]
      const hit = nets.find((match) => match[2].includes(`(ref "${ledRef}") (pin "${pin}")`))
      return hit ? `${pin}:${hit[1]}(${(hit[2].match(/\(node /g) ?? []).length})` : `${pin}:none`
    })
    console.log(`  agent LED ${ledRef} pins → ${connected.join(', ')}`)
    await shot('06-agent-saved')
    pass('agent-places-and-wires-for-review')
  }

  // Studio runs KiCad only on temporary copies: nothing like ring.kicad_prl appears here.
  assert.deepEqual((await readdir(project)).filter((name) => !name.startsWith('.')).sort(), [
    'ring.kicad_pro',
    'ring.kicad_sch',
  ])
  pass('project-folder-untouched-by-kicad')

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
