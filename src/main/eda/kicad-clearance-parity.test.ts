/**
 * P2 parity: Studio's live clearance check against KiCad's DRC. Short probe tracks are placed
 * on KiCad's pic_programmer demo board, near other nets' tracks, pads, vias, holes and the board
 * edge; for each probe Studio's verdict (breaks a clearance / shorts / too close to the edge or a
 * hole) must match whether KiCad's DRC reports that probe. Probes whose verdict flips when they
 * are 0.01 mm wider or narrower are left out (KiCad itself approximates arcs to 5 µm).
 *
 * Two kinds of probe are not compared, because KiCad treats an isolated probe differently from a
 * routed track: a probe overlapping another net's copper (KiCad re-assigns an isolated track that
 * touches a pad to that pad's net, so it reports nothing), and clashes with copper zones (Studio
 * expects zones to be refilled around new copper; KiCad keeps the zone's own clearance).
 * Runs when KICAD_CLI is set.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ClearanceIndex, type NewCopper } from '../../shared/eda/kicad-clearance'
import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
import { applyBoardEdits } from '../../shared/eda/kicad-pcb-edit'
import { footprintToBoard } from '../../shared/eda/kicad-pcb-geometry'
import { parseBoardRules } from '../../shared/eda/kicad-rules'
import type { Point } from '../../shared/eda/kicad-schematic'

const cli = process.env.KICAD_CLI ?? ''
const enabled = cli !== '' && existsSync(cli)
const FIXTURES = join(__dirname, '../../../scripts/fixtures/kicad-demos')
const COPPER_TYPES = new Set([
  'clearance',
  'shorting_items',
  'tracks_crossing',
  'copper_edge_clearance',
  'hole_clearance',
  'items_not_allowed',
])

describe.skipIf(!enabled)('live clearance vs KiCad DRC', () => {
  it.each(['pic_programmer', 'video'])(
    'agrees with KiCad on every probe track (%s)',
    (name) => {
      const dir = mkdtempSync(join(tmpdir(), 'cclink-clearance-'))
      try {
        cpSync(join(FIXTURES, name), dir, { recursive: true })
        const boardPath = join(dir, `${name}.kicad_pcb`)
        const text = readFileSync(boardPath, 'utf8')
        const rules = parseBoardRules(readFileSync(join(dir, `${name}.kicad_pro`), 'utf8'), null)
        const board = parseKicadBoard(text)
        const index = new ClearanceIndex(board, rules)

        let seed = 11
        const random = (): number => {
          seed = (seed * 1103515245 + 12345) % 2147483648
          return seed / 2147483648
        }
        const nets = board.nets.filter(Boolean)
        const tracks = board.tracks.filter(
          (track) =>
            !track.mid && Math.hypot(track.end.x - track.start.x, track.end.y - track.start.y) > 3,
        )
        const pads = board.footprints.flatMap((footprint) =>
          footprint.pads.map((pad) => ({ center: footprintToBoard(footprint, pad.at), pad })),
        )
        const edges = board.graphics.filter((g) => g.layer === 'Edge.Cuts' && g.kind === 'line')

        type Probe = { a: Point; b: Point; layer: string; net: string; width: number }
        const probes: Probe[] = []
        const near = (target: Point, gap: number, angle: number): [Point, Point] => {
          const nx = Math.cos(angle)
          const ny = Math.sin(angle)
          const start = { x: target.x + nx * gap, y: target.y + ny * gap }
          return [start, { x: start.x + nx * 1.5, y: start.y + ny * 1.5 }]
        }
        for (let n = 0; n < 400; n += 1) {
          const width = 0.2
          const layer = random() < 0.5 ? 'F.Cu' : 'B.Cu'
          const net = nets[Math.floor(random() * nets.length)]
          const kind = random()
          let a: Point
          let b: Point
          if (kind < 0.45 && tracks.length) {
            // Parallel to a track at about the required gap (either side of it).
            const track = tracks[Math.floor(random() * tracks.length)]
            const dx = track.end.x - track.start.x
            const dy = track.end.y - track.start.y
            const length = Math.hypot(dx, dy)
            const [ux, uy] = [dx / length, dy / length]
            const mid = {
              x: (track.start.x + track.end.x) / 2,
              y: (track.start.y + track.end.y) / 2,
            }
            const offset = track.width / 2 + width / 2 + 0.05 + random() * 0.4
            const side = random() < 0.5 ? 1 : -1
            const centre = { x: mid.x - uy * offset * side, y: mid.y + ux * offset * side }
            a = { x: centre.x - ux * 0.75, y: centre.y - uy * 0.75 }
            b = { x: centre.x + ux * 0.75, y: centre.y + uy * 0.75 }
            probes.push({ a, b, layer: track.layer, net, width })
            continue
          }
          if (kind < 0.85 && pads.length) {
            const { center, pad } = pads[Math.floor(random() * pads.length)]
            ;[a, b] = near(
              center,
              Math.max(pad.size.x, pad.size.y) / 2 + random() * 0.6,
              random() * Math.PI * 2,
            )
          } else if (edges.length) {
            const edge = edges[Math.floor(random() * edges.length)]
            const t = random()
            const point = {
              x: edge.points[0].x + (edge.points[1].x - edge.points[0].x) * t,
              y: edge.points[0].y + (edge.points[1].y - edge.points[0].y) * t,
            }
            ;[a, b] = near(point, random() * 0.6, random() * Math.PI * 2)
          } else continue
          probes.push({ a, b, layer, net, width })
        }

        // Keep probes apart from each other, and drop the ones on a knife edge.
        const kept: Array<Probe & { studio: boolean }> = []
        const violationsOf = (probe: Probe, radius: number) =>
          index.check({
            type: 'track',
            net: probe.net,
            layers: [probe.layer],
            a: probe.a,
            b: probe.b,
            radius,
          } satisfies NewCopper)
        const verdict = (probe: Probe, radius: number): boolean =>
          violationsOf(probe, radius).length > 0
        for (const probe of probes) {
          if (
            kept.some(
              (other) =>
                Math.min(
                  Math.hypot(other.a.x - probe.a.x, other.a.y - probe.a.y),
                  Math.hypot(other.b.x - probe.b.x, other.b.y - probe.b.y),
                  Math.hypot(other.a.x - probe.b.x, other.a.y - probe.b.y),
                  Math.hypot(other.b.x - probe.a.x, other.b.y - probe.a.y),
                ) < 3.5,
            )
          )
            continue
          const wide = verdict(probe, probe.width / 2 + 0.01)
          const narrow = verdict(probe, probe.width / 2 - 0.01)
          if (wide !== narrow) continue
          // Overlapping other copper: KiCad re-nets isolated probes (see above).
          if (violationsOf(probe, probe.width / 2).some((v) => v.kind === 'short')) continue
          kept.push({ ...probe, studio: verdict(probe, probe.width / 2) })
        }
        expect(kept.length).toBeGreaterThan(40)
        expect(kept.filter((probe) => probe.studio).length).toBeGreaterThan(10)
        expect(kept.filter((probe) => !probe.studio).length).toBeGreaterThan(15)

        let withProbes = text
        for (const probe of kept) {
          withProbes = applyBoardEdits(withProbes, [
            {
              op: 'add_route',
              net: probe.net,
              width: probe.width,
              runs: [{ layer: probe.layer, points: [probe.a, probe.b] }],
              vias: [],
            },
          ])
        }
        writeFileSync(boardPath, withProbes)
        const probeTracks = parseKicadBoard(withProbes).tracks.slice(board.tracks.length)
        const report = join(dir, 'drc.json')
        execFileSync(cli, ['pcb', 'drc', '--format', 'json', '-o', report, boardPath], {
          stdio: 'pipe',
        })
        const drc = JSON.parse(readFileSync(report, 'utf8')) as {
          violations: Array<{
            type: string
            description: string
            items: Array<{ uuid: string; description: string }>
          }>
        }
        const flagged = new Map<string, string>()
        for (const violation of drc.violations) {
          if (!COPPER_TYPES.has(violation.type)) continue
          if (violation.items.some((item) => item.description.startsWith('Zone ['))) continue
          for (const item of violation.items)
            flagged.set(
              item.uuid,
              `${violation.type}: ${violation.description} / ${violation.items.map((i) => i.description).join(' | ')}`,
            )
        }
        const mismatches = kept
          .map((probe, at) => ({ probe, kicad: flagged.get(probeTracks[at].uuid) ?? null }))
          .filter(({ probe, kicad }) => probe.studio !== (kicad !== null))
          .map(({ probe, kicad }) => ({
            studio: probe.studio
              ? index.check({
                  type: 'track',
                  net: probe.net,
                  layers: [probe.layer],
                  a: probe.a,
                  b: probe.b,
                  radius: probe.width / 2,
                })
              : [],
            kicad,
            probe,
          }))
        if (mismatches.length)
          console.log(
            JSON.stringify(
              mismatches.slice(0, 6).map((m) => {
                const pad = pads.find((p) => m.studio[0] && p.pad.uuid === m.studio[0].uuid)
                return {
                  ...m,
                  pad: pad && {
                    center: pad.center,
                    shape: pad.pad.shape,
                    size: pad.pad.size,
                    angle: pad.pad.angle,
                    layers: pad.pad.layers,
                    type: pad.pad.type,
                  },
                }
              }),
              null,
              1,
            ),
          )
        console.log(
          `probes ${kept.length}, flagged by Studio ${kept.filter((p) => p.studio).length}, mismatches ${mismatches.length}`,
        )
        expect(mismatches).toEqual([])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    180_000,
  )
})
