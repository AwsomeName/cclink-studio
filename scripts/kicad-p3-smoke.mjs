#!/usr/bin/env node
// Real Studio schematic editing with KiCad checking the saved project.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-kicad-p3-acceptance-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39883'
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
const workspace = await mkdtemp(join(rootDir, '.cache', 'kicad-p3-smoke-'))
const project = workspace
const schematicPath = join(project, 'root.kicad_sch')
await writeFile(
  schematicPath,
  '(kicad_sch (version 20250114) (generator "eeschema") (uuid "aff22ba8-564e-4da3-a162-3aed48db8e45") (paper "A4") (lib_symbols) (sheet_instances (path "/" (page "1"))))\n',
)
const alias = await readFile(
  join(rootDir, 'scripts/fixtures/kicad-editing-regressions/alias.kicad_sch'),
  'utf8',
)
const globalize = (s, name) =>
  s.replace('(label "' + name + '"', '(global_label "' + name + '" (shape input)')
const scopes = await readFile(
  join(rootDir, 'scripts/fixtures/kicad-editing-regressions/scopes.kicad_sch'),
  'utf8',
)
const variants = [
  ['alias', alias, ['/D0', '/D0']],
  ['scopes', scopes, ['D0', 'X0', 'D0', 'X0']],
  [
    'primary',
    scopes.replace('(global_label "X0" (shape input)', '(label "X0"'),
    ['D0', '/D0', 'D0', '/D0'],
  ],
  ['case', alias.replaceAll('"D', '"Z').replaceAll('"X', '"a'), ['/Z0', '/Z0']],
  ['globals', globalize(globalize(alias, 'D0'), 'X0'), ['D0', 'X0']],
  ['mixed', globalize(alias, 'D0'), ['D0', '/D0']],
  ['secondary', globalize(alias, 'X0'), ['X0', 'X0']],
  ['same', globalize(alias.replace('(label "X0"', '(label "D0"'), 'D0'), ['D0', 'D0']],
  [
    'swapped',
    alias.replace(/\(label "([DX])0"/g, (_, n) => (n === 'D' ? '(label "X0"' : '(label "D0"')),
    ['/D0', '/D0'],
  ],
  [
    'reversed',
    alias.replaceAll('"D0"', '"Z0"').replaceAll('"D[0..3]"', '"Z[0..3]"'),
    ['/X0', '/X0'],
  ],
]
for (const [name, source] of variants) await writeFile(join(project, name + '.kicad_sch'), source)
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

  await page.locator('.file-tree-item.file').filter({ hasText: 'alias.kicad_sch' }).click()
  const editor = page.getByTestId('kicad-schematic-editor')
  const svg = editor.locator('.sch-canvas > svg')
  await svg.waitFor()
  const screen = (x, y) =>
    svg.evaluate(
      (el, [x, y]) => {
        const p = new DOMPoint(x, y).matrixTransform(el.getScreenCTM())
        return { x: p.x, y: p.y }
      },
      [x, y],
    )
  const click = async (x, y) => {
    const p = await screen(x, y)
    await page.mouse.click(p.x, p.y)
  }
  const untilText = (pattern) =>
    waitFor(
      async () =>
        pattern.test(
          await page.evaluate(
            async (file) => (await window.cclinkStudio.eda.checkDocumentDisk(file)).text,
            schematicPath,
          ),
        ),
      String(pattern),
    )
  for (const [name, , expected] of variants) {
    const file = name + '.kicad_sch'
    if (name !== 'alias')
      await page.locator('.file-tree-item.file').filter({ hasText: file }).click()
    await waitFor(async () => (await editor.innerText()).includes(file), file + ' open')
    const out = join(runDir, name + '.net')
    execFileSync(kicadCli, ['sch', 'export', 'netlist', '-o', out, join(project, file)], {
      stdio: 'pipe',
    })
    const pins = await page.evaluate(
      async ({ root, text }) => {
        const { parseNetlist } = await import(`/@fs${root}/src/shared/eda/kicad-board-update.ts`)
        return [...parseNetlist(text).pinNets].sort()
      },
      { root: rootDir, text: await readFile(out, 'utf8') },
    )
    assert.deepEqual(
      pins.map(([, net]) => net),
      expected,
    )
    if (name === 'globals') {
      const erc = join(runDir, name + '-erc.json')
      execFileSync(
        kicadCli,
        ['sch', 'erc', '--format', 'json', '--severity-error', '-o', erc, join(project, file)],
        { stdio: 'pipe' },
      )
      assert.deepEqual(
        JSON.parse(await readFile(erc, 'utf8')).sheets.flatMap((s) => s.violations),
        [],
      )
    }
    for (const [i, [pin]] of pins.entries()) {
      await click(pin.startsWith('R2:') ? 72.39 : 46.99, pin.endsWith(':1') ? 46.99 : 54.61)
      const net = expected[i]
      const members = pins.filter(([, n]) => n === net).map(([pin]) => pin.replace(':', '.'))
      const inspector = editor.locator('.sch-inspector')
      await waitFor(
        async () =>
          (await inspector.innerText()).includes('网络 ' + net.replace(/^\//, '')) &&
          (await inspector.locator('.sch-field .mono').allTextContents()).sort().join() ===
            members.join(),
        name + ' pin ' + (i + 1),
      )
    }
    pass(name + ' single sheet: all pin highlights and names match KiCad ' + expected.join(', '))
  }
  await page.locator('.file-tree-item.file').filter({ hasText: 'root.kicad_sch' }).click()
  await editor.getByRole('button', { name: '总线 B', exact: true }).click()
  await click(50.8, 50.8)
  await click(101.6, 50.8)
  await page.keyboard.press('Enter')
  await untilText(/\(bus\s/)
  await page.keyboard.press('z')
  await click(76.2, 50.8)
  await untilText(/\(bus_entry\s/)
  await page.keyboard.press('h')
  await click(101.6, 50.8)
  await editor.locator('.sch-label-prompt input').first().fill('D[0..7]')
  await editor.locator('.sch-label-prompt button').click()
  await untilText(/\(hierarchical_label "D\[0\.\.7\]"/)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+s')
  await waitFor(
    async () => (await editor.locator('.sch-status').innerText()).includes('校验通过'),
    'KiCad accepted schematic',
  )
  pass(
    'B draws a bus, Z places an entry and H writes a hierarchical vector label; KiCad accepts the saved file',
  )
  await editor.focus()
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Meta+z')
    await sleep(240)
  }
  await untilText(/^(?![\s\S]*\(bus\s)/)
  const addSheet = async (kind, name, x, y) => {
    await editor.focus()
    await page.keyboard.press('s')
    const start = await screen(x, y),
      end = await screen(x + 30.48, y + 20.32)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 5 })
    await page.mouse.up()
    const form = editor.locator('.sch-sheet-form')
    await form.locator('[name=name]').fill(name)
    await form.locator('select').selectOption(kind)
    await form.locator('[name=file]').fill('memory.kicad_sch')
    await form.getByRole('button', { name: '添加子图' }).click()
    await form.waitFor({ state: 'hidden', timeout: 10000 })
    await untilText(new RegExp(name))
  }
  const enterSheet = async (x, y, name) => {
    const p = await screen(x, y)
    await page.mouse.dblclick(p.x, p.y)
    await waitFor(
      async () => (await editor.locator('.sch-hierarchy nav').innerText()).includes(name),
      'breadcrumb ' + name,
    )
  }
  const back = async () => {
    await editor.getByRole('button', { name: '上一层' }).click()
    await waitFor(
      async () =>
        !(await editor.locator('.sch-hierarchy nav').innerText()).includes('memory.kicad_sch'),
      'back to root',
    )
  }
  const save = async (file) => {
    await editor.focus()
    await page.keyboard.press('Meta+s')
    await waitFor(
      async () =>
        !(await page.evaluate(
          async (file) => (await window.cclinkStudio.eda.checkDocumentDisk(file)).dirty,
          file,
        )),
      'saved ' + file,
    )
  }
  const placeR = async (x, y) => {
    await editor.focus()
    await page.keyboard.press('a')
    const drawer = editor.getByTestId('schematic-library')
    await drawer.locator('input').first().fill('resistor')
    await drawer
      .locator('.sch-library-item')
      .filter({ hasText: 'Device · Resistor' })
      .first()
      .click()
    await drawer.locator('.sch-library-preview g').first().waitFor()
    await drawer.getByRole('button', { name: /^放置/ }).click()
    await click(x, y)
    await waitFor(
      async () =>
        (await editor.locator('.sch-status').innerText()).includes('未保存') ||
        (await editor.locator('.sch-dirty').count()) > 0,
      'placed resistor',
    )
    await page.keyboard.press('Escape')
  }
  const label = async (key, text, x, y) => {
    await editor.focus()
    await page.keyboard.press(key)
    await click(x, y)
    const input = editor.locator('.sch-label-prompt input').first()
    await input.fill(text)
    await input.press('Enter')
    await input.waitFor({ state: 'hidden' })
    await page.keyboard.press('Escape')
  }
  // The following coordinates are in the sheet, snapped through the editor itself.
  // Two separate bus ports carry D0 and SDA in both copies of memory.kicad_sch.
  const line = async (key, x, y, xx, yy) => {
    await editor.focus()
    await page.keyboard.press(key)
    await click(x, y)
    await click(xx, yy)
    await page.keyboard.press('Enter')
    await sleep(240)
    await page.keyboard.press('Escape')
  }
  const wireResistor = async () => {
    await line('w', 63.5, 72.39, 50.8, 72.39)
    await label('l', 'D0', 50.8, 72.39)
    await line('w', 63.5, 80.01, 50.8, 80.01)
    await label('l', 'SDA', 50.8, 80.01)
  }
  await placeR(63.5, 76.2)
  await untilText(/\(reference "R1"\)/)
  await wireResistor()
  await addSheet('create', 'Memory A', 127, 50.8)
  await enterSheet(133.35, 60.96, 'Memory A')
  const childFile = join(project, 'memory.kicad_sch')
  await placeR(63.5, 76.2)
  await wireResistor()
  for (const [name, y] of [
    ['D[0..7]', 50.8],
    ['{SDA SCL}', 60.96],
  ]) {
    await line('b', 76.2, y, 101.6, y)
    await label('h', name, 76.2, y)
    await label('l', name, 101.6, y)
  }
  await save(childFile)
  assert.match(await readFile(childFile, 'utf8'), /\(reference "R2"\)/)
  await back()
  await click(133.35, 60.96)
  await editor.getByRole('button', { name: '导入层级标签' }).click()
  await untilText(/\(pin "\{SDA SCL\}"/)
  const connectPort = async (y, name) => {
    await line('b', 127, y, 116.84, y)
    await label('l', name, 116.84, y)
  }
  await connectPort(53.34, 'D[0..7]')
  await connectPort(55.88, '{SDA SCL}')
  await addSheet('reference', 'Memory B', 127, 88.9)
  await enterSheet(133.35, 99.06, 'Memory B')
  await save(childFile)
  assert.match(await readFile(childFile, 'utf8'), /\(reference "R3"\)/)
  await back()
  await connectPort(91.44, 'D[0..7]')
  await connectPort(93.98, '{SDA SCL}')
  const rename = async (ref, name, file) => {
    await click(63.5, 76.2)
    const input = editor.locator('.sch-field').filter({ hasText: '位号' }).locator('input').first()
    assert.equal(await input.inputValue(), ref)
    await input.fill(name)
    await input.press('Enter')
    await waitFor(
      async () =>
        (
          await page.evaluate(
            async (f) => (await window.cclinkStudio.eda.checkDocumentDisk(f)).text,
            file,
          )
        ).includes('(reference "' + name + '")'),
      'instance renamed',
    )
  }
  await rename('R1', 'R19', schematicPath)
  await enterSheet(133.35, 99.06, 'Memory B')
  await rename('R3', 'R17', childFile)
  await back()
  const fileRefs = async (file) =>
    page.evaluate(
      async (f) =>
        [
          ...(await window.cclinkStudio.eda.checkDocumentDisk(f)).text.matchAll(
            /\(reference "([^"]+)"\)/g,
          ),
        ].map((m) => m[1]),
      file,
    )
  assert.deepEqual(await fileRefs(childFile), ['R2', 'R17'])
  await editor.getByRole('button', { name: '全工程重新编号' }).click()
  await waitFor(
    async () =>
      (await fileRefs(schematicPath)).includes('R1') && (await fileRefs(childFile)).includes('R3'),
    'whole project annotated',
  )
  await editor.focus()
  await page.keyboard.press('Meta+z')
  await waitFor(
    async () =>
      (await fileRefs(schematicPath)).includes('R19') &&
      (await fileRefs(childFile)).includes('R17'),
    'project undo',
  )
  await page.keyboard.press('Meta+Shift+z')
  await waitFor(
    async () =>
      (await fileRefs(schematicPath)).includes('R1') && (await fileRefs(childFile)).includes('R3'),
    'project redo',
  )
  await enterSheet(133.35, 99.06, 'Memory B')
  await save(childFile)
  await waitFor(
    async () => /0 错误/.test(await editor.locator('.sch-dock-head').innerText()),
    'ERC checks the active child in the unsaved parent hierarchy',
  )
  await back()

  await save(schematicPath)
  pass(
    'S creates and references a sheet, double click and breadcrumbs navigate both instances; imported pins and R1/R2/R3 are saved',
  )
  const netFile = join(workspace, 'root.net')
  execFileSync(kicadCli, ['sch', 'export', 'netlist', '-o', netFile, schematicPath], {
    stdio: 'pipe',
  })
  const kicadGroups = await page.evaluate(
    async ({ text, root }) => {
      const { parseNetlist } = await import(`/@fs${root}/src/shared/eda/kicad-board-update.ts`)
      const groups = new Map()
      for (const [pin, net] of parseNetlist(text).pinNets)
        groups.set(net, [...(groups.get(net) ?? []), pin])
      return [...groups.values()].map((p) => p.sort().join(' ')).sort()
    },
    { text: await readFile(netFile, 'utf8'), root: rootDir },
  )
  const nets = await page.evaluate(
    async (file) => (await window.cclinkStudio.eda.schematicPages(file))[0].nets,
    schematicPath,
  )
  const ours = [...new Set(nets.filter((n) => n.pins.length).map((n) => n.pins.join(' ')))].sort()
  for (const path of [schematicPath, childFile, netFile])
    await cp(path, join(runDir, path.split('/').pop()))
  console.log({ ours, kicadGroups })
  assert.deepEqual(ours, ['R1.1 R2.1 R3.1', 'R1.2 R2.2 R3.2'])
  await click(55.88, 72.39)
  await waitFor(
    async () => (await editor.getByTestId('sch-project-net').textContent()).includes('R3.1'),
    'selected net shows pins on both instances',
  )
  assert.deepEqual(
    kicadGroups.map((group) => group.replaceAll(':', '.')),
    ours,
  )
  const ercFile = join(workspace, 'root-erc.json')
  execFileSync(
    kicadCli,
    ['sch', 'erc', '--format', 'json', '--severity-error', '-o', ercFile, schematicPath],
    { stdio: 'pipe' },
  )
  const errorsOnSheets = JSON.parse(await readFile(ercFile, 'utf8')).sheets.flatMap(
    (s) => s.violations,
  )
  assert.deepEqual(
    errorsOnSheets.map((v) => [v.type, v.description]),
    [],
  )
  pass('KiCad netlist agrees on every pin across both instances; zero ERC errors')
  // A common outside edit is a new port on a child's sheet that its parent
  // doesn't import yet. Keep the accepted fixture above, then exercise repair.
  const prior = await readFile(childFile, 'utf8')
  const portText =
    '(hierarchical_label "READY" (shape input) (at 38.1 38.1 0) (effects (font (size 1.27 1.27))) (uuid "dbed4639-92dc-4070-90e3-4b28aee8dc36"))'
  const insert = prior.lastIndexOf(')')
  await writeFile(childFile, prior.slice(0, insert) + portText + '\n' + prior.slice(insert))
  await enterSheet(133.35, 99.06, 'Memory B')
  await waitFor(
    async () =>
      (
        await page.evaluate(
          async (f) => (await window.cclinkStudio.eda.checkDocumentDisk(f)).text,
          childFile,
        )
      ).includes('"READY"'),
    'external child port',
  )
  await back()
  await click(133.35, 99.06)
  await editor.getByText('框上缺少引脚', { exact: false }).first().waitFor()
  await editor.getByRole('button', { name: '导入层级标签' }).click()
  await untilText(/\(pin "READY"/)
  pass(
    'inspector flags an unpaired child port and explicit import repairs its selected parent frame',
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
