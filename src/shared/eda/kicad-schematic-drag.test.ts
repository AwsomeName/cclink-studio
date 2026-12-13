import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeConnectivity } from './kicad-connectivity'
import { parseKicadSchematic, type KicadSchematic } from './kicad-schematic'
import { applySchematicEdits } from './kicad-schematic-edit'
import { planDrag } from './kicad-schematic-drag'
import { parseNetlist } from './kicad-board-update'

const FIXTURE = join(__dirname, '../../../scripts/fixtures/kicad-demos/pic_programmer')
const cli = process.env.KICAD_CLI ?? ''

/** Which pins are joined, independent of net names: sorted groups of `uuid:pin`. */
function pinGroups(schematic: KicadSchematic): string[] {
  const connectivity = computeConnectivity(schematic)
  const groups = new Map<number, string[]>()
  for (const [pin, net] of connectivity.pinNet) groups.set(net, [...(groups.get(net) ?? []), pin])
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => group.sort().join(' '))
    .sort()
}

function netlistGroups(text: string): string[] {
  const groups = new Map<string, string[]>()
  for (const [pin, net] of parseNetlist(text).pinNets)
    groups.set(net, [...(groups.get(net) ?? []), pin])
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => group.sort().join(' '))
    .sort()
}

const sheet = readFileSync(join(FIXTURE, 'pic_programmer.kicad_sch'), 'utf8')

/**
 * Parts with wires on their pins, and pins sitting directly on power symbols' pins, dragged 1
 * and 2 grid steps right and down (D1 is left out: moved that far its pin lands on another
 * net's wire, which connects in KiCad too).
 */
function dragged(): { text: string; refs: string[] } {
  const schematic = parseKicadSchematic(sheet)
  const refs = ['R1', 'C2', 'Q1', 'L1']
  const uuids = refs.flatMap((ref) =>
    schematic.symbols.filter((symbol) => symbol.reference === ref).map((symbol) => symbol.uuid),
  )
  expect(uuids.length).toBe(refs.length)
  return { text: applySchematicEdits(sheet, [{ op: 'drag', uuids, dx: 2.54, dy: 5.08 }]), refs }
}

describe('schematic drag (KiCad G)', () => {
  it('keeps every connection while parts move, with orthogonal wires', () => {
    const { text } = dragged()
    const after = parseKicadSchematic(text)
    expect(pinGroups(after)).toEqual(pinGroups(parseKicadSchematic(sheet)))
    for (const wire of after.wires) {
      const [a, b] = [wire.points[0], wire.points[wire.points.length - 1]]
      const wasDiagonal = parseKicadSchematic(sheet).wires.some(
        (old) =>
          old.uuid === wire.uuid &&
          old.points[0].x !== old.points[1].x &&
          old.points[0].y !== old.points[1].y,
      )
      if (!wasDiagonal) expect(a.x === b.x || a.y === b.y).toBe(true)
    }
  })

  it('moves only the parts with Move (KiCad M): connections break', () => {
    const schematic = parseKicadSchematic(sheet)
    const r1 = schematic.symbols.find((symbol) => symbol.reference === 'R1')!
    const moved = applySchematicEdits(sheet, [{ op: 'move', uuids: [r1.uuid], dx: 2.54, dy: 5.08 }])
    expect(pinGroups(parseKicadSchematic(moved))).not.toEqual(pinGroups(schematic))
  })

  it('bends a horizontal wire instead of tilting it', () => {
    const schematic = parseKicadSchematic(sheet)
    const r1 = schematic.symbols.find((symbol) => symbol.reference === 'R1')!
    const plan = planDrag(schematic, [r1.uuid], 0, 5.08)
    expect(plan.stretched.length).toBeGreaterThan(0)
    for (const change of plan.stretched) {
      const segments = [change.points, ...(change.added ? [change.added] : [])]
      for (const [a, b] of segments) expect(a.x === b.x || a.y === b.y).toBe(true)
    }
  })

  it.skipIf(!cli || !existsSync(cli))(
    'gives the same KiCad netlist after dragging',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'cclink-drag-'))
      try {
        cpSync(FIXTURE, dir, { recursive: true })
        const netlist = (): string => {
          execFileSync(
            cli,
            [
              'sch',
              'export',
              'netlist',
              '-o',
              join(dir, 'out.net'),
              join(dir, 'pic_programmer.kicad_sch'),
            ],
            { stdio: 'pipe' },
          )
          return readFileSync(join(dir, 'out.net'), 'utf8')
        }
        const before = netlistGroups(netlist())
        writeFileSync(join(dir, 'pic_programmer.kicad_sch'), dragged().text)
        expect(netlistGroups(netlist())).toEqual(before)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    120_000,
  )
})
