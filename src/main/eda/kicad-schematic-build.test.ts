/**
 * MVP-2 parity: a schematic built by Studio from a blank file, with parts from KiCad's own
 * libraries, wires, labels and power symbols, must load in KiCad with the same nets Studio
 * computes. Runs when KICAD_CLI points at a working kicad-cli (its bundled libraries are used).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeConnectivity, placedPins } from '../../shared/eda/kicad-connectivity'
import { parseKicadSchematic, type Point } from '../../shared/eda/kicad-schematic'
import { blankSchematic } from '../../shared/eda/kicad-schematic-create'
import { applySchematicEdits, type SchematicEditOp } from '../../shared/eda/kicad-schematic-edit'
import { list, lists, parseSexpr, str } from '../../shared/eda/sexpr'
import { KicadSymbolLibraries } from './kicad-symbol-library'

const cli = process.env.KICAD_CLI ?? ''
const symbols = cli ? join(dirname(dirname(cli)), 'SharedSupport/symbols') : ''
const enabled = cli !== '' && existsSync(cli) && existsSync(symbols)

describe.skipIf(!enabled)('Studio-built schematic loads in KiCad with the same nets', () => {
  const libraries = new KicadSymbolLibraries(async () => [symbols])

  it('finds parts in KiCad libraries, including derived symbols', async () => {
    const found = await libraries.search(tmpdir(), 'resistor')
    expect(found.some((entry) => entry.libId === 'Device:R')).toBe(true)
    const power = await libraries.search(tmpdir(), 'gnd')
    expect(power.find((entry) => entry.libId === 'power:GND')).toMatchObject({
      power: true,
      reference: '#PWR',
    })
    const derived = await libraries.getSymbol(tmpdir(), 'Device:Filter_EMI_C')
    expect(derived.text.startsWith('(symbol "Device:Filter_EMI_C"')).toBe(true)
    expect(derived.text).not.toContain('(extends')
    expect(derived.text).toContain('(symbol "Filter_EMI_C_0_1"')
  })

  it('places, wires and labels parts; KiCad agrees on every net', async () => {
    const project = mkdtempSync(join(tmpdir(), 'cclink-build-'))
    try {
      const path = join(project, 'build.kicad_sch')
      const place = async (libId: string, at: Point, extra: Partial<SchematicEditOp> = {}) =>
        ({
          op: 'place_symbol',
          libId,
          symbolText: (await libraries.getSymbol(project, libId)).text,
          at,
          ...extra,
        }) as SchematicEditOp
      let text = blankSchematic()
      text = applySchematicEdits(text, [
        await place('Device:R', { x: 101.6, y: 76.2 }),
        await place('Device:R', { x: 127, y: 76.2 }, { angle: 90 }),
        await place('Device:C', { x: 101.6, y: 101.6 }, { value: '100nF' }),
        await place('power:GND', { x: 101.6, y: 114.3 }),
        await place('power:+3V3', { x: 101.6, y: 63.5 }),
        await place('Device:Filter_EMI_C', { x: 152.4, y: 76.2 }),
      ])
      const pinAt = (reference: string, number: string): Point => {
        const schematic = parseKicadSchematic(text)
        const symbol = schematic.symbols.find((candidate) => candidate.reference === reference)!
        return placedPins(schematic, symbol).find((pin) => pin.number === number)!.at
      }
      // +3V3 → R1.1 ; R1.2 → C1.1 → R2.1 (T with junction) ; C1.2 → GND ; label on R2.2.
      const r1Top = pinAt('R1', '1')
      const r1Bottom = pinAt('R1', '2')
      const c1Top = pinAt('C1', '1')
      const r2Left = pinAt('R2', '1')
      const r2Right = pinAt('R2', '2')
      const mid = { x: r1Bottom.x, y: (r1Bottom.y + c1Top.y) / 2 }
      text = applySchematicEdits(text, [
        { op: 'add_wire', points: [pinAt('#PWR2', '1'), r1Top] },
        { op: 'add_wire', points: [r1Bottom, c1Top] },
        { op: 'add_wire', points: [mid, { x: r2Left.x, y: mid.y }, r2Left] },
        { op: 'add_wire', points: [pinAt('C1', '2'), pinAt('#PWR1', '1')] },
        { op: 'add_wire', points: [r2Right, { x: r2Right.x + 5.08, y: r2Right.y }] },
        { op: 'add_label', text: 'VOUT/SENSE', at: { x: r2Right.x + 5.08, y: r2Right.y } },
        { op: 'add_no_connect', at: pinAt('C2', '1') },
      ])
      writeFileSync(path, text)

      const schematic = parseKicadSchematic(text)
      expect(schematic.junctions.map((junction) => junction.at)).toEqual([mid])
      const ours = computeConnectivity(schematic)
      const ourNet = new Map<string, string>()
      ours.nets.forEach((net) =>
        net.pins.forEach((pin) => ourNet.set(`${pin.reference}.${pin.number}`, net.name)),
      )
      expect(ourNet.get('R2.2')).toBe('VOUT{slash}SENSE')
      expect(ourNet.get('R1.1')).toBe('+3V3')
      expect(ourNet.get('C1.2')).toBe('GND')
      expect(ourNet.get('R1.2')).toBe(ourNet.get('R2.1'))

      const out = join(project, 'build.net')
      execFileSync(cli, ['sch', 'export', 'netlist', '-o', out, path], { stdio: 'pipe' })
      const netlist = parseSexpr(readFileSync(out, 'utf8'))
      const components = lists(list(netlist, 'components')!, 'comp').map((comp) => [
        str(list(comp, 'ref'), 1),
        str(list(comp, 'value'), 1),
      ])
      expect(components).toEqual(
        expect.arrayContaining([
          ['R1', 'R'],
          ['R2', 'R'],
          ['C1', '100nF'],
          ['C2', 'Filter_EMI_C'],
        ]),
      )
      const theirs = new Map<string, string>()
      for (const net of lists(list(netlist, 'nets')!, 'net')) {
        for (const node of lists(net, 'node')) {
          theirs.set(
            `${str(list(node, 'ref'), 1)}.${str(list(node, 'pin'), 1)}`,
            str(list(net, 'name'), 1),
          )
        }
      }
      // Same grouping of pins into nets.
      const groups = (nets: Map<string, string>) => {
        const byNet = new Map<string, string[]>()
        for (const [pin, net] of nets) {
          if (pin.startsWith('#')) continue
          byNet.set(net, [...(byNet.get(net) ?? []), pin].sort())
        }
        return [...byNet.values()].map((pins) => pins.join(' ')).sort()
      }
      expect(groups(ourNet)).toEqual(groups(theirs))
      expect(theirs.get('R2.2')).toBe('/VOUT{slash}SENSE')

      // ERC: no unconnected pins among the wired parts.
      const report = join(project, 'erc.json')
      execFileSync(
        cli,
        ['sch', 'erc', '--format', 'json', '--severity-error', '-o', report, path],
        {
          stdio: 'pipe',
        },
      )
      const erc = JSON.parse(readFileSync(report, 'utf8')) as {
        sheets: Array<{
          violations: Array<{ type: string; items: Array<{ description: string }> }>
        }>
      }
      const unconnected = erc.sheets
        .flatMap((sheet) => sheet.violations)
        .filter((violation) => violation.type === 'pin_not_connected')
        .flatMap((violation) => violation.items.map((item) => item.description))
      expect(unconnected.filter((item) => /Symbol (R1|R2|C1) /.test(item))).toEqual([])
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  })
})
