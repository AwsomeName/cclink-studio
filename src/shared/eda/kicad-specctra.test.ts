import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyBoardEditsWithChange } from './kicad-pcb-edit'
import { parseKicadBoard } from './kicad-pcb'
import { parseBoardRules } from './kicad-rules'
import { exportDsn, importSes, type AutorouteOptions } from './kicad-specctra'
import { applyBackward } from './text-change'
const base = join(process.cwd(), 'scripts/fixtures/kicad-tuning/usb-ddr')
const file = readFileSync(base + '.kicad_pcb', 'utf8')
const rules = parseBoardRules(readFileSync(base + '.kicad_pro', 'utf8'), null)
const options: AutorouteOptions = {
  scope: 'nets',
  selection: ['DQ0'],
  layers: ['F.Cu'],
  keep: true,
}
const ses = (id: string, body: string) =>
  `(session board (routes (resolution um 10) (network_out (net ${id} ${body}))))`
const old = file
  .replace('(version 20260206)', '(version 20241229)')
  .replace('(general', '(net 0 "")(net 1 "DQ0")(net 2 "USB_D+")(net 3 "USB_D-")(general')
  .replaceAll('(net "DQ0")', '(net 1 "DQ0")')
  .replaceAll('(net "USB_D+")', '(net 2 "USB_D+")')
  .replaceAll('(net "USB_D-")', '(net 3 "USB_D-")')
it.each([file, old])(
  'protects the existing wire and imports a fresh SES portion with exact undo',
  (text) => {
    const board = parseKicadBoard(text),
      design = exportDsn(board, rules, options)
    const id = [...design.names].find(([, n]) => n === 'DQ0')![0]
    const response = ses(id, '(wire (path F.Cu 2000 100000 -230000 200000 -230000 460000 -230000))')
    const result = applyBoardEditsWithChange(text, importSes(response, design))
    const after = parseKicadBoard(result.text)
    expect(after.tracks).toHaveLength(2)
    expect(after.tracks[0].uuid).toBe(board.tracks[0].uuid)
    expect(after.tracks[1]).toMatchObject({
      net: 'DQ0',
      start: { x: 45, y: 23 },
      end: { x: 46, y: 23 },
    })
    expect(applyBackward(result.text, result.change)).toBe(text)
  },
)
it('restricts selected footprint pairs and protects locked copper when replacing routes', () => {
  const locked = file.replace('(segment (start', '(segment (locked yes) (start')
  const board = parseKicadBoard(locked),
    refs = board.footprints.filter((f) => f.reference.startsWith('DDR')).map((f) => f.uuid)
  const design = exportDsn(board, rules, {
    ...options,
    scope: 'footprints',
    selection: refs,
    keep: false,
  })
  expect([...design.selected]).toEqual(['DQ0'])
  expect(design.remove).toEqual([])
  expect(design.dsn).toContain('(type protect)')
  expect(design.dsn).toContain('(layer_rule B.Cu (active off)')
})
it('rejects unknown nets, forbidden layers, missing units and truncated points before any document change', () => {
  const design = exportDsn(parseKicadBoard(file), rules, options)
  const id = [...design.names].find(([, n]) => n === 'DQ0')![0]
  for (const text of [
    ses('unknown', ''),
    ses(id, '(wire (path B.Cu 2000 100 100 200 200))'),
    ses(id, '(wire (path F.Cu 2000 100 100 200))'),
    ses(id, '').replace('um 10', 'unknown 10'),
  ]) {
    expect(() => importSes(text, design)).toThrow()
  }
})

it('preserves mixed-case group membership when exporting replaceable routes', () => {
  const uuid = parseKicadBoard(file).tracks[0].uuid
  const grouped =
    file.trimEnd().slice(0, -1) +
    '(group "hold" (uuid "79d8d643-2249-4f27-a2dc-34b16a724963") (members "' +
    uuid.toUpperCase() +
    '")))'
  const design = exportDsn(parseKicadBoard(grouped), rules, { ...options, keep: false })
  expect(design.remove).not.toContain(uuid)
  expect(design.dsn).toContain('(type protect)')
})
