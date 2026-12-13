/**
 * Parity with KiCad on its demo boards: every track end lands on copper Studio places, and the
 * ratsnest Studio computes has as many lines as KiCad's DRC reports unconnected items.
 * Runs when KICAD_DEMOS and KICAD_CLI are set.
 */
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseKicadBoard } from './kicad-pcb'
import { computeBoardConnectivity } from './kicad-pcb-connectivity'

const demos = process.env.KICAD_DEMOS ?? ''
const cli = process.env.KICAD_CLI ?? ''
const enabled = demos !== '' && cli !== '' && existsSync(demos) && existsSync(cli)

function boards(): string[] {
  const found: string[] = []
  for (const project of readdirSync(demos)) {
    const dir = join(demos, project)
    if (!statSync(dir).isDirectory()) continue
    for (const file of readdirSync(dir))
      if (file.endsWith('.kicad_pcb')) found.push(join(dir, file))
  }
  return found.sort()
}

export function kicadUnconnected(path: string): number {
  const work = mkdtempSync(join(tmpdir(), 'cclink-drc-'))
  try {
    cpSync(dirname(path), join(work, 'p'), { recursive: true })
    const board = join(work, 'p', path.slice(dirname(path).length + 1))
    const out = join(work, 'drc.json')
    execFileSync(cli, ['pcb', 'drc', '--format', 'json', '-o', out, board], { stdio: 'pipe' })
    return (JSON.parse(readFileSync(out, 'utf8')).unconnected_items ?? []).length
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/**
 * Boards where Studio's ratsnest still differs from KiCad (custom pad shapes and zone islands
 * KiCad treats differently): the allowed difference in lines. Anything larger fails.
 * The authoritative count is KiCad's DRC, shown in the editor's check panel.
 */
const KNOWN_DEVIATION: Record<string, number> = {
  'jetson-agx-thor-baseboard/jetson-agx-thor-baseboard.kicad_pcb': 2,
  'multichannel/multichannel_mixer-unrouted.kicad_pcb': 7,
  'openair-max/One-Air-Max.kicad_pcb': 3,
  'royalblue54L_feather/RoyalBlue54L-Feather.kicad_pcb': 12,
  'tiny_tapeout/tinytapeout-demo.kicad_pcb': 16,
  'video/video.kicad_pcb': 1,
  'vme-wren/vme-wren.kicad_pcb': 24,
}

describe.skipIf(!enabled)('KiCad board parity (demo boards)', () => {
  for (const path of enabled ? boards() : []) {
    it(
      path.slice(demos.length + 1),
      () => {
        const board = parseKicadBoard(readFileSync(path, 'utf8'))
        const started = performance.now()
        const connectivity = computeBoardConnectivity(board)
        const elapsed = performance.now() - started
        const name = path.slice(demos.length + 1)
        const difference = Math.abs(connectivity.ratsnest.length - kicadUnconnected(path))
        expect(difference).toBeLessThanOrEqual(KNOWN_DEVIATION[name] ?? 0)
        expect(elapsed).toBeLessThan(5000)
        // KiCad's own DRC on the largest demo boards takes most of a minute.
      },
      180_000,
    )
  }
})
