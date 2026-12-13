import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeConnectivity } from './kicad-connectivity'
import { libToSchematic } from './kicad-geometry'
import { parseKicadSchematic } from './kicad-schematic'
import { applySchematicEdits, orientationOf } from './kicad-schematic-edit'
import { symbolTransform } from './kicad-geometry'
import { list, lists, parseSexpr, str } from './sexpr'
import { SMALL_SCHEMATIC } from './kicad-test-fixtures'

/** Byte ranges where two texts differ, as [prefix length, suffix length]. */
function changedSpan(a: string, b: string): string {
  let start = 0
  while (start < a.length && a[start] === b[start]) start += 1
  let end = 0
  while (end < a.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
  return b.slice(start, b.length - end)
}

describe('KiCad schematic model', () => {
  it('reads symbols, wires, labels and places pins on the wire ends', () => {
    const schematic = parseKicadSchematic(SMALL_SCHEMATIC)
    expect(
      schematic.symbols.map((symbol) => [symbol.reference, symbol.value, symbol.footprint]),
    ).toEqual([['R1', '10k', 'Resistor_SMD:R_0402_1005Metric']])
    const lib = schematic.libSymbols.get('Device:R')!
    const pins = lib.drawings.flatMap((drawing) => drawing.pins)
    expect(pins.map((pin) => libToSchematic(schematic.symbols[0], pin.at))).toEqual([
      { x: 50.8, y: 46.99 },
      { x: 50.8, y: 54.61 },
    ])
    const connectivity = computeConnectivity(schematic)
    const pinNets = ['1', '2'].map(
      (number) => connectivity.nets[connectivity.pinNet.get(`sym-r1:${number}`)!].name,
    )
    expect(pinNets).toEqual(['VOUT', 'VMID'])
  })

  it('round-trips every transform through the file angle and mirror', () => {
    for (const mirror of [null, 'x', 'y'] as const) {
      for (const angle of [0, 90, 180, 270]) {
        const transform = symbolTransform(angle, mirror)
        expect(
          symbolTransform(orientationOf(transform).angle, orientationOf(transform).mirror),
        ).toEqual(transform)
      }
    }
  })
})

describe('KiCad schematic edits', () => {
  it('rewrites only the value atom when a field changes', () => {
    const next = applySchematicEdits(SMALL_SCHEMATIC, [
      { op: 'set_field', uuid: 'sym-r1', field: 'Value', value: '4.7k' },
    ])
    expect(changedSpan(SMALL_SCHEMATIC, next)).toBe('4.7')
    expect(parseKicadSchematic(next).symbols[0].value).toBe('4.7k')
  })

  it('updates the instance reference together with the Reference field', () => {
    const next = applySchematicEdits(SMALL_SCHEMATIC, [
      { op: 'set_field', uuid: 'sym-r1', field: 'Reference', value: 'R7' },
    ])
    expect(next.match(/"R7"/g)).toHaveLength(2)
    expect(parseKicadSchematic(next).symbols[0].reference).toBe('R7')
  })

  it('adds a missing field as a hidden property', () => {
    const next = applySchematicEdits(SMALL_SCHEMATIC, [
      { op: 'set_field', uuid: 'sym-r1', field: 'LCSC', value: 'C25744' },
    ])
    const field = parseKicadSchematic(next).symbols[0].fields.find(
      (candidate) => candidate.name === 'LCSC',
    )
    expect(field).toMatchObject({ value: 'C25744', effects: { hidden: true } })
  })

  it('moves a symbol with its fields', () => {
    const next = applySchematicEdits(SMALL_SCHEMATIC, [
      { op: 'move', uuids: ['sym-r1'], dx: 2.54, dy: -1.27 },
    ])
    const symbol = parseKicadSchematic(next).symbols[0]
    expect(symbol.at).toEqual({ x: 53.34, y: 49.53 })
    expect(symbol.fields.map((field) => field.at)).toEqual([
      { x: 55.88, y: 48.26 },
      { x: 55.88, y: 50.8 },
      { x: 53.34, y: 49.53 },
    ])
  })

  it('returns to the original bytes after four quarter turns', () => {
    const turns = Array.from({ length: 4 }, () => ({ op: 'rotate' as const, uuid: 'sym-r1' }))
    expect(applySchematicEdits(SMALL_SCHEMATIC, turns)).toBe(SMALL_SCHEMATIC)
  })

  it('rotates fields with the symbol and adds then removes a mirror line', () => {
    const rotated = parseKicadSchematic(
      applySchematicEdits(SMALL_SCHEMATIC, [{ op: 'rotate', uuid: 'sym-r1' }]),
    ).symbols[0]
    expect(rotated.angle).toBe(90)
    // Reference sat 2.54 right of the anchor; a quarter turn counter-clockwise puts it above.
    expect(rotated.fields[0].at).toEqual({ x: 49.53, y: 48.26 })
    const mirrored = applySchematicEdits(SMALL_SCHEMATIC, [
      { op: 'mirror', uuid: 'sym-r1', axis: 'y' },
    ])
    expect(mirrored).toContain('(at 50.8 50.8 0)\n\t\t(mirror y)\n\t\t(unit 1)')
    expect(applySchematicEdits(mirrored, [{ op: 'mirror', uuid: 'sym-r1', axis: 'y' }])).toBe(
      SMALL_SCHEMATIC,
    )
  })

  it('deletes a wire with its line and sets DNP', () => {
    const next = applySchematicEdits(SMALL_SCHEMATIC, [
      { op: 'delete', uuids: ['wire-top'] },
      { op: 'set_attributes', uuid: 'sym-r1', dnp: true },
    ])
    const schematic = parseKicadSchematic(next)
    expect(schematic.wires.map((wire) => wire.uuid)).toEqual(['wire-bottom'])
    expect(schematic.symbols[0].dnp).toBe(true)
    expect(next).toContain('\t(lib_symbols')
    expect(next).not.toContain('\n\n')
  })

  it('rejects an invalid reference', () => {
    expect(() =>
      applySchematicEdits(SMALL_SCHEMATIC, [
        { op: 'set_field', uuid: 'sym-r1', field: 'Reference', value: 'R 1"' },
      ]),
    ).toThrow('位号不合法')
  })
})

const demos = process.env.KICAD_DEMOS ?? ''
const cli = process.env.KICAD_CLI ?? ''
const withKicad =
  demos !== '' && cli !== '' && existsSync(join(demos, 'pic_programmer')) && existsSync(cli)

describe.skipIf(!withKicad)('KiCad loads Studio-edited files (pic_programmer)', () => {
  it('keeps the file loadable and the nets consistent after edits', () => {
    const work = mkdtempSync(join(tmpdir(), 'cclink-edit-'))
    try {
      cpSync(join(demos, 'pic_programmer'), work, { recursive: true })
      const path = join(work, 'pic_programmer.kicad_sch')
      const original = readFileSync(path, 'utf8')
      const schematic = parseKicadSchematic(original)
      const byRef = (reference: string) =>
        schematic.symbols.find((symbol) => symbol.reference === reference)!
      const edited = applySchematicEdits(original, [
        { op: 'set_field', uuid: byRef('R1').uuid, field: 'Value', value: '4.7k' },
        { op: 'rotate', uuid: byRef('C1').uuid },
        { op: 'mirror', uuid: byRef('D3').uuid, axis: 'x' },
        { op: 'move', uuids: [byRef('R2').uuid], dx: 25.4, dy: 0 },
        { op: 'set_attributes', uuid: byRef('R3').uuid, dnp: true },
      ])
      writeFileSync(path, edited)
      const out = join(work, 'out.net')
      execFileSync(cli, ['sch', 'export', 'netlist', '-o', out, path], { stdio: 'pipe' })
      const netlist = parseSexpr(readFileSync(out, 'utf8'))
      const components = lists(list(netlist, 'components')!, 'comp')
      const r1 = components.find((comp) => str(list(comp, 'ref'), 1) === 'R1')!
      expect(str(list(r1, 'value'), 1)).toBe('4.7k')

      // Same pin grouping as KiCad after moving and reorienting parts.
      const ours = computeConnectivity(parseKicadSchematic(edited))
      const ourNet = new Map<string, number>()
      ours.nets.forEach((net, index) =>
        net.pins.forEach((pin) => ourNet.set(`${pin.reference}.${pin.number}`, index)),
      )
      for (const net of lists(list(netlist, 'nets')!, 'net')) {
        const pins = lists(net, 'node').map(
          (node) => `${str(list(node, 'ref'), 1)}.${str(list(node, 'pin'), 1)}`,
        )
        // Pins on the sub-sheet (pic_sockets) are not part of this file.
        const local = pins.filter((pin) => ourNet.has(pin))
        expect(new Set(local.map((pin) => ourNet.get(pin))).size).toBeLessThanOrEqual(1)
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})
