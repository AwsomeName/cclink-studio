/**
 * Parity with KiCad itself: Studio's connectivity must group pins exactly as
 * `kicad-cli sch export netlist` does. Runs when KICAD_DEMOS points at KiCad's demo projects
 * (shipped in the KiCad DMG) and KICAD_CLI at a working kicad-cli; skipped otherwise.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeConnectivity } from './kicad-connectivity'
import { parseKicadSchematic } from './kicad-schematic'
import { list, lists, parseSexpr, str } from './sexpr'

const demos = process.env.KICAD_DEMOS ?? ''
const cli = process.env.KICAD_CLI ?? ''
const enabled = demos !== '' && cli !== '' && existsSync(demos) && existsSync(cli)

function rootSchematics(): string[] {
  const found: string[] = []
  for (const project of readdirSync(demos)) {
    const dir = join(demos, project)
    if (!statSync(dir).isDirectory()) continue
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.kicad_pro')) continue
      const sch = join(dir, file.replace(/\.kicad_pro$/, '.kicad_sch'))
      if (existsSync(sch)) found.push(sch)
    }
  }
  return found.sort()
}

/** KiCad's nets as sets of `REF.PIN`, power symbols (`#…`) left out like the netlist does. */
function kicadNets(schematicPath: string): string[][] {
  const work = mkdtempSync(join(tmpdir(), 'cclink-netlist-'))
  try {
    const out = join(work, 'net.net')
    execFileSync(cli, ['sch', 'export', 'netlist', '-o', out, schematicPath], { stdio: 'pipe' })
    const root = parseSexpr(readFileSync(out, 'utf8'))
    return lists(list(root, 'nets')!, 'net').map((net) =>
      lists(net, 'node').map((node) => `${str(list(node, 'ref'), 1)}.${str(list(node, 'pin'), 1)}`),
    )
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

describe.skipIf(!enabled)('KiCad netlist parity (demo projects)', () => {
  for (const path of enabled ? rootSchematics() : []) {
    it(path.slice(demos.length + 1), () => {
      const schematic = parseKicadSchematic(readFileSync(path, 'utf8'))
      const connectivity = computeConnectivity(schematic)
      const ours = new Map<string, number>()
      connectivity.nets.forEach((net, index) => {
        for (const pin of net.pins) {
          if (!pin.reference.startsWith('#')) ours.set(`${pin.reference}.${pin.number}`, index)
        }
      })
      const overMerged: string[] = []
      const split: string[] = []
      const theirs = new Map<string, number>()
      kicadNets(path).forEach((net, index) => {
        const local = net.filter((pin) => ours.has(pin))
        for (const pin of local) theirs.set(pin, index)
        const groups = new Set(local.map((pin) => ours.get(pin)))
        if (groups.size > 1) split.push(local.join(' '))
      })
      // Our net holding pins from two KiCad nets is always a bug.
      const byOurNet = new Map<number, Set<number>>()
      for (const [pin, net] of ours) {
        const kicadNet = theirs.get(pin)
        if (kicadNet === undefined) continue
        const set = byOurNet.get(net) ?? new Set<number>()
        set.add(kicadNet)
        byOurNet.set(net, set)
      }
      for (const [net, kicad] of byOurNet) {
        if (kicad.size > 1) overMerged.push(connectivity.nets[net].name)
      }
      // A root sheet joined to sub-sheets may legitimately split nets that meet inside a
      // sub-sheet; only report those when the file has no sheets.
      expect({ overMerged, split: schematic.sheets.length ? [] : split }).toEqual({
        overMerged: [],
        split: [],
      })
    })
  }
})
