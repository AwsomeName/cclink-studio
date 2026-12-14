import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { it, expect } from 'vitest'
import { translateBoardEdits } from '../mcp/modules/eda'
import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
import { applyBoardEdits } from '../../shared/eda/kicad-pcb-edit'
import { measureLengths } from '../../shared/eda/kicad-length'
import { parseBoardRules } from '../../shared/eda/kicad-rules'

it.skipIf(!process.env.KICAD_CLI)(
  'matches KiCad DRC limits around routed USB and tuned DDR lengths, including via height and two pad-to-die distances',
  () => {
    const work = mkdtempSync(join(tmpdir(), 'cclink-kicad-tuning-'))
    try {
      cpSync(resolve('scripts/fixtures/kicad-tuning'), work, { recursive: true })
      const base = join(work, 'usb-ddr')
      const read = (ext: string) => readFileSync(base + ext, 'utf8')
      const dru = read('.kicad_dru'),
        pro = read('.kicad_pro')
      const rules = parseBoardRules(pro, dru)
      let text = read('.kicad_pcb')
      const initial = parseKicadBoard(text)
      const pair = translateBoardEdits(
        initial,
        [
          {
            op: 'route_diff_pair',
            net: 'USB_D+',
            start: [10, 10],
            layer: 'F.Cu',
            legs: [
              { end: [32, 10.5], via: true },
              { end: [55, 10], pad: true },
            ],
          },
        ],
        rules,
      )
      text = applyBoardEdits(text, pair)
      const tune = translateBoardEdits(
        parseKicadBoard(text),
        [{ op: 'tune_length', uuid: initial.tracks[0].uuid, x: 30, y: 26 }],
        rules,
      )
      text = applyBoardEdits(text, tune)
      writeFileSync(base + '.kicad_pcb', text)
      const lengths = measureLengths(parseKicadBoard(text), rules)
      expect(lengths.get('DQ0')?.total).toBeCloseTo(38.5, 4)
      const usb = lengths.get('USB_D+')!
      expect(usb.die).toBeCloseTo(0.6)
      expect(usb.via).toBeGreaterThan(1.5)
      const drc = (lo: number, hi: number) => {
        writeFileSync(
          base + '.kicad_dru',
          dru +
            `(rule "USB length" (condition "A.NetName == 'USB_D*'") (constraint length (min ${lo.toFixed(5)}mm) (max ${hi.toFixed(5)}mm)))\n`,
        )
        const report = join(work, 'drc.json')
        execFileSync(process.env.KICAD_CLI!, [
          'pcb',
          'drc',
          '--format',
          'json',
          '-o',
          report,
          base + '.kicad_pcb',
        ])
        return JSON.parse(readFileSync(report, 'utf8')) as {
          violations: Array<{ type: string; description: string }>
          unconnected_items: unknown[]
        }
      }
      const electrical = (items: ReturnType<typeof drc>['violations']) =>
        items.filter((v) => /length|clearance|diff_pair|shorting|skew/.test(v.type))
      const normal = drc(usb.total - 0.002, usb.total + 0.002)
      expect(normal.unconnected_items).toEqual([])
      expect(electrical(normal.violations)).toEqual([])
      for (const offset of [-0.05, 0.05])
        expect(
          electrical(drc(usb.total + offset - 0.002, usb.total + offset + 0.002).violations).filter(
            (v) => v.description.includes('USB length'),
          ),
        ).toHaveLength(2)
      const config = JSON.parse(pro)
      config.board.design_settings.rules.use_height_for_length_calcs = false
      const withoutHeight = JSON.stringify(config)
      writeFileSync(base + '.kicad_pro', withoutHeight)
      const flat = measureLengths(parseKicadBoard(text), parseBoardRules(withoutHeight, dru)).get(
        'USB_D+',
      )!
      expect(flat.via).toBe(0)
      expect(usb.total - flat.total).toBeCloseTo(1.58, 5)
      expect(electrical(drc(flat.total - 0.002, flat.total + 0.002).violations)).toEqual([])
      // A via may touch a track endpoint away from its centre. KiCad replaces
      // that in-via piece by the chord to the centre and still counts the barrel.
      const routed = parseKicadBoard(text)
      const tracks = routed.vias.map((v) => {
        const t = routed.tracks.find(
          (t) =>
            t.net === v.net && t.layer === 'B.Cu' && t.start.x === v.at.x && t.start.y === v.at.y,
        )!
        return { uuid: t.uuid, points: [{ x: t.start.x + 0.02, y: t.start.y }, t.end] }
      })
      const offset = applyBoardEdits(text, [{ op: 'reshape_copper', tracks, vias: [] }])
      writeFileSync(base + '.kicad_pcb', offset)
      writeFileSync(base + '.kicad_pro', pro)
      const adjusted = measureLengths(parseKicadBoard(offset), rules).get('USB_D+')!
      expect(adjusted.via).toBeCloseTo(usb.via)
      expect(electrical(drc(adjusted.total - 0.002, adjusted.total + 0.002).violations)).toEqual([])
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  },
)
