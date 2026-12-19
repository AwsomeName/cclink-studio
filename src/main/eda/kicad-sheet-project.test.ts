import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { applySchematicEdits } from '../../shared/eda/kicad-schematic-edit'
import { blankSchematic } from '../../shared/eda/kicad-schematic-create'
import { parseKicadSchematic } from '../../shared/eda/kicad-schematic'
import { parseNetlist } from '../../shared/eda/kicad-board-update'
import { placedPins } from '../../shared/eda/kicad-connectivity'
import { list, lists, parseSexpr, str } from '../../shared/eda/sexpr'
import { KicadSymbolLibraries } from './kicad-symbol-library'
import { loadSheetProject } from './kicad-sheet-project'
import { projectConnectivity } from './kicad-project-connectivity'

const cli = process.env.KICAD_CLI ?? ''
describe.skipIf(!cli || !existsSync(cli))('hierarchical bus member parity with KiCad', () => {
  const source = readFileSync(
    join(process.cwd(), 'scripts/fixtures/kicad-editing-regressions/alias.kicad_sch'),
    'utf8',
  )
  const scopes = readFileSync(
    join(process.cwd(), 'scripts/fixtures/kicad-editing-regressions/scopes.kicad_sch'),
    'utf8',
  )
  const variants = [
    scopes,
    scopes.replace('(global_label "X0" (shape input)', '(label "X0"'),
    source.replaceAll('"D', '"Z').replaceAll('"X', '"a'),
  ]
  for (const globals of [
    [],
    ['D0'],
    ['X0'],
    ['D0', 'X0'],
    ['X[0..3]'],
    ['D[0..3]', 'X[0..3]', 'D0', 'X0'],
  ]) {
    let text = source
    for (const name of globals)
      text = text.replace('(label "' + name + '"', '(global_label "' + name + '" (shape input)')
    variants.push(text)
  }
  it.each(variants)(
    'matches KiCad project pin groups and bus label scopes %#',
    async (text) => {
      const dir = mkdtempSync(join(tmpdir(), 'cclink-global-bus-'))
      try {
        const file = join(dir, 'alias.kicad_sch'),
          out = join(dir, 'alias.net')
        writeFileSync(file, text)
        const project = await loadSheetProject(file, async (f) => readFileSync(f, 'utf8'))
        const nets = projectConnectivity(project).get(project.pages[0].path)!
        const ours = nets.flatMap((n) => n.pins.map((pin) => pin + '=' + n.name)).sort()
        execFileSync(cli, ['sch', 'export', 'netlist', '-o', out, file], { stdio: 'pipe' })
        const theirs = [...parseNetlist(readFileSync(out, 'utf8')).pinNets]
          .map(([pin, name]) => pin.replace(':', '.') + '=' + name)
          .sort()
        expect(ours).toEqual(theirs)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    30000,
  )
  it('keeps D0 and SDA separate across two instances of a sheet using vector and group ports', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cclink-sheet-parity-'))
    try {
      const rootId = crypto.randomUUID()
      const sheets = [crypto.randomUUID(), crypto.randomUUID()]
      const libs = new KicadSymbolLibraries(async () => [
        join(dirname(dirname(cli)), 'SharedSupport/symbols'),
      ])
      const lib = (await libs.getSymbol(dir, 'Device:R')).text
      let root = blankSchematic(rootId),
        child = blankSchematic()
      const pages = sheets.map((id) => '/' + rootId + '/' + id)
      const build = (text: string, sub: boolean) => {
        text = applySchematicEdits(text, [
          {
            op: 'place_symbol',
            libId: 'Device:R',
            symbolText: lib,
            project: 'ram',
            reference: sub ? 'R2' : 'R1',
            instances: sub
              ? pages.map((path, i) => ({ path, reference: 'R' + (i + 2) }))
              : [{ path: '/' + rootId, reference: 'R1' }],
            at: { x: 50.8, y: 50.8 },
          },
        ])
        const model = parseKicadSchematic(text)
        const pins = placedPins(model, model.symbols[0])
        for (const [i, name] of ['D0', 'SDA'].entries()) {
          const p = pins[i].at,
            end = { x: p.x - 7.62, y: p.y }
          text = applySchematicEdits(text, [
            { op: 'add_wire', points: [p, end] },
            { op: 'add_label', text: name, at: end },
          ])
        }
        return text
      }
      root = build(root, false)
      child = build(child, true)
      const buses = ['D[0..7]', '{SDA SCL}']
      buses.forEach((name, i) => {
        const y = 25.4 + i * 2.54
        child = applySchematicEdits(child, [
          {
            op: 'add_wire',
            kind: 'bus',
            points: [
              { x: 25.4, y },
              { x: 38.1, y },
            ],
          },
          { op: 'add_label', kind: 'hierarchical_label', text: name, at: { x: 25.4, y } },
          { op: 'add_label', text: name, at: { x: 38.1, y } },
        ])
      })
      const labels = parseKicadSchematic(child).labels.filter(
        (l) => l.kind === 'hierarchical_label',
      )
      sheets.forEach((id, i) => {
        const x = 76.2 + i * 50.8
        root = applySchematicEdits(root, [
          {
            op: 'add_sheet',
            name: 'MEM' + i,
            file: 'mem.kicad_sch',
            uuid: id,
            project: 'ram',
            pages: [{ parent: '/' + rootId, page: 2 + i }],
            at: { x, y: 25.4 },
            size: { x: 25.4, y: 25.4 },
          },
          { op: 'import_sheet_pins', uuid: id, labels },
        ])
        for (const pin of parseKicadSchematic(root).sheets[i].pins) {
          const end = { x: pin.at.x - 12.7, y: pin.at.y }
          root = applySchematicEdits(root, [
            { op: 'add_wire', kind: 'bus', points: [pin.at, end] },
            { op: 'add_label', at: end, text: pin.name },
          ])
        }
      })
      const file = join(dir, 'ram.kicad_sch'),
        out = join(dir, 'test.net')
      writeFileSync(file, root)
      writeFileSync(join(dir, 'mem.kicad_sch'), child)
      const project = await loadSheetProject(file, async (f) => readFileSync(f, 'utf8'))
      const groups = projectConnectivity(project)
      const ours = [
        ...new Set(
          [...groups.values()].flatMap((nets) =>
            nets.filter((n) => n.pins.length).map((n) => n.pins.join(' ')),
          ),
        ),
      ].sort()
      execFileSync(cli, ['sch', 'export', 'netlist', '-o', out, file], { stdio: 'pipe' })
      const nets = lists(list(parseSexpr(readFileSync(out, 'utf8')), 'nets')!, 'net')
      const theirs = nets
        .map((n) =>
          lists(n, 'node')
            .map((p) => str(list(p, 'ref'), 1) + '.' + str(list(p, 'pin'), 1))
            .sort()
            .join(' '),
        )
        .filter(Boolean)
        .sort()
      expect(ours).toEqual(theirs)
      expect(ours).toEqual(['R1.1 R2.1 R3.1', 'R1.2 R2.2 R3.2'])
      const erc = join(dir, 'erc.json')
      execFileSync(cli, ['sch', 'erc', '--format', 'json', '--severity-error', '-o', erc, file], {
        stdio: 'pipe',
      })
      const errors = JSON.parse(readFileSync(erc, 'utf8')).sheets.flatMap(
        (s: { violations: unknown[] }) => s.violations,
      )
      expect(errors).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe.skipIf(!existsSync(cli))('project pin groups on KiCad hierarchical demos', () => {
  for (const name of ['pic_programmer', 'video']) {
    it(name, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'cclink-bus-demo-'))
      try {
        const file = join(dir, name + '.kicad_sch')
        const demo = join(process.cwd(), 'scripts/fixtures/kicad-demos', name)
        const { cpSync } = await import('node:fs')
        cpSync(demo, dir, { recursive: true })
        const project = await loadSheetProject(file, async (f) => readFileSync(f, 'utf8'))
        const groups = projectConnectivity(project)
        const ours = new Map<string, string>()
        for (const nets of groups.values())
          for (const n of nets) for (const pin of n.pins) ours.set(pin, n.pins.join(' '))
        const out = join(dir, 'test.net')
        execFileSync(cli, ['sch', 'export', 'netlist', '-o', out, file], { stdio: 'pipe' })
        const nets = lists(list(parseSexpr(readFileSync(out, 'utf8')), 'nets')!, 'net')
        const expectedPins = new Set<string>()
        const failures = []
        for (const net of nets) {
          const pins = lists(net, 'node')
            .map((p) => str(list(p, 'ref'), 1) + '.' + str(list(p, 'pin'), 1))
            .sort()
          for (const pin of pins) expectedPins.add(pin)
          if (pins.some((pin) => ours.get(pin) !== pins.join(' ')))
            failures.push({ name: str(list(net, 'name'), 1), pins, actual: ours.get(pins[0]) })
        }
        expect(failures.slice(0, 3)).toEqual([])
        expect([...ours.keys()].filter((pin) => !expectedPins.has(pin))).toEqual([])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})
