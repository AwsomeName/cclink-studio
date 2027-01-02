import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { SMALL_SCHEMATIC } from '../../shared/eda/kicad-test-fixtures'
import { blankBoard } from '../../shared/eda/kicad-pcb-edit'
import { applySchematicEdits } from '../../shared/eda/kicad-schematic-edit'
import { partNumber, placement, readTable } from './jlc-assembly'
import { KicadCli } from './kicad-cli'

it('only accepts explicit part numbers and reports conflicting names and values', () => {
  for (const name of [
    'LCSC Part #',
    ' LCSC   PN ',
    'lcsc',
    'LCSC Part Number',
    '立创编号',
    '立创料号',
  ])
    expect(partNumber('R1', [{ name, value: 'C123' }])).toBe('C123')
  expect(
    partNumber('R1', [
      { name: 'MPN', value: 'C789' },
      { name: 'LCSC', value: '' },
    ]),
  ).toBe('')
  for (const value of ['c123', 'C12A', '12', 'C', 'C１２', 'C1.0'])
    expect(() => partNumber('R1', [{ name: 'LCSC', value }])).toThrow(/R1.*LCSC/)
  expect(() =>
    partNumber('R1', [
      { name: 'LCSC', value: 'C123' },
      { name: '立创编号', value: 'C456' },
    ]),
  ).toThrow(/C123.*C456/)
})
it('keeps quoted data, millimetres and the original side without rotation offsets', () => {
  expect(readTable('A,B\r\n"a,""b""\nc",22\r\n', ['A', 'B'])).toEqual([['a,"b"\nc', '22']])
  expect(() => readTable('A,X\r\n1,2', ['A', 'B'])).toThrow()
  const pos = ['U1', 'x', 'QFN', '-2.005000', '8.000000']
  expect(placement([...pos, '-90', 'bottom'])).toEqual([
    'U1',
    '-2.005000',
    '8.000000',
    'Bottom',
    '270.000',
  ])
  expect(placement([...pos, '359.9999', 'top']).at(-1)).toBe('0.000')
  expect(() => placement([...pos, 'NaN', 'top'])).toThrow()
  expect(() => placement([...pos, '0', 'else'])).toThrow()
})

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'circuit-'))
  dirs.push(dir)
  const board = join(dir, 'light.kicad_pcb'),
    sheet = join(dir, 'light.kicad_sch')
  await writeFile(
    board,
    blankBoard().trim().slice(0, -1) +
      '(footprint "Demo:R_0603" (layer "F.Cu")(at 12 4)(property "Reference" "R1")(property "Value" "10k")(attr smd)))',
  )
  const source = {
    bom: '10k,R1,Demo:R_0603',
    pos: 'R1,10k,R_0603,12,-4,0,top',
    drc: { violations: [] as { severity: string }[], unconnected_items: [] as object[] },
    number: '',
    dirty: false,
  }
  const cli = new KicadCli({
    tempRoot: tmpdir(),
    findClis: async () => ['/bin/kicad-cli'],
    assertSaved(path) {
      if (path === sheet && source.dirty) throw Error('请先保存')
    },
    run: async (_cli, args) => {
      const out = args[args.indexOf('-o') + 1]
      if (args[0] === 'version') return '10.0.8'
      if (args[1] === 'drc') await writeFile(out, JSON.stringify(source.drc))
      if (args[2] === 'gerbers') await writeFile(join(out, 'layer.gbr'), 'sample')
      if (args[2] === 'pos')
        await writeFile(out, 'Ref,Val,Package,PosX,PosY,Rot,Side\n' + source.pos)
      if (args[2] === 'bom')
        await writeFile(
          out,
          args[args.indexOf('--labels') + 1] +
            '\n' +
            source.bom +
            (source.number ? ',' + source.number : ''),
        )
      return ''
    },
  })
  return { board, sheet, cli, dir, source }
}
it('preflights without output, blocks missing drawings, DRC, mismatches and stale generations', async () => {
  const { cli, board, sheet, source, dir } = await fixture()
  await expect(cli.inspectAssembly(board)).rejects.toThrow('light.kicad_sch')
  await writeFile(sheet, SMALL_SCHEMATIC)
  const ok = await cli.inspectAssembly(board)
  expect(ok.errors).toEqual([])
  expect(ok.missing).toMatchObject([{ uuid: 'sym-r1', ref: 'R1', field: 'LCSC Part #' }])
  source.dirty = true
  await expect(cli.exportManufacturing(board, ok.version)).rejects.toThrow('请先保存')
  source.dirty = false
  source.drc.violations.push({ severity: 'error' })
  source.drc.unconnected_items.push({})
  await expect(cli.exportManufacturing(board, ok.version)).rejects.toThrow(/1 个错误、1 处未连接/)
  source.drc = { violations: [], unconnected_items: [] }
  source.pos = source.pos.replace('R1', 'R2')
  await expect(cli.exportManufacturing(board, ok.version)).rejects.toThrow(/R1.*坐标/)
  source.pos = source.pos.replace('R2', 'R1')
  await writeFile(
    sheet,
    applySchematicEdits(SMALL_SCHEMATIC, [
      { op: 'set_field', uuid: 'sym-r1', field: 'LCSC', value: 'C123' },
    ]),
  )
  source.number = 'C123'
  await expect(cli.exportManufacturing(board, ok.version)).rejects.toThrow('工程有变化')
  expect((await readdir(dir)).length).toBe(2)
  const check = await cli.inspectAssembly(board)
  expect(check.assigned).toEqual([{ ref: 'R1', number: 'C123' }])
})
it('exports a missing number as an empty cell, one placement per part and allows warnings', async () => {
  const { cli, board, sheet, source } = await fixture()
  await writeFile(sheet, SMALL_SCHEMATIC)
  source.drc.violations.push({ severity: 'warning' })
  const check = await cli.inspectAssembly(board)
  const result = await cli.exportManufacturing(board, check.version)
  expect(result.jlc?.warnings).toBe(1)
  expect(await readFile(result.bomPath!, 'utf8')).toBe(
    'Comment,Designator,Footprint,嘉立创元件编号\r\n10k,R1,R_0603,\r\n',
  )
  expect(await readFile(result.positionsPath, 'utf8')).toBe(
    'Designator,Mid X,Mid Y,Layer,Rotation\r\nR1,12,-4,Top,0.000\r\n',
  )
})

it('does not offer a multi-unit package for bulk editing', async () => {
  const { cli, board, sheet } = await fixture()
  await writeFile(sheet, SMALL_SCHEMATIC.replace('R_1_1', 'R_2_1'))
  const report = await cli.inspectAssembly(board)
  expect(report.errors).toEqual([])
  expect(report.missing[0].reason).toContain('多单元')
})

it('never passes an unrecognised, duplicated or case-conflicting reference by intersection', async () => {
  const { cli, board, sheet, source } = await fixture()
  await writeFile(sheet, SMALL_SCHEMATIC)
  source.pos += '\n' + source.pos.replace('R1', 'r1')
  await expect(cli.inspectAssembly(board)).rejects.toThrow('大小写')
})

it('keeps explicit non-BOM symbols out of both output tables', async () => {
  const { cli, board, sheet } = await fixture()
  await writeFile(sheet, SMALL_SCHEMATIC.replaceAll('(in_bom yes)', '(in_bom no)'))
  const check = await cli.inspectAssembly(board)
  expect(check.excluded).toContain('R1')
  expect(check.missing).toHaveLength(0)
  expect(check.count).toBe(0)
  expect(check.errors[0]).toContain('没有要安装的元件')
})

async function withSecondPart(flags = '', symbol: string | null = '') {
  const f = await fixture()
  const pcb = (await readFile(f.board, 'utf8')).trim().slice(0, -1)
  await writeFile(
    f.board,
    pcb +
      '(gr_rect (start 13 5)(end 19 9)(layer "Edge.Cuts"))' +
      '(footprint "Demo:R_0603" (layer "F.Cu")(at 20 10)(property "Reference" "R2")' +
      '(property "Value" "10k")(attr smd ' +
      flags +
      ')))',
  )
  await writeFile(
    f.sheet,
    symbol === null
      ? SMALL_SCHEMATIC
      : SMALL_SCHEMATIC.trim().slice(0, -1) +
          '(symbol(lib_id "Device:R")(at 20 10 0)(unit 1)(uuid "sym-r2")' +
          '(property "Reference" "R2")(property "Value" "10k")' +
          symbol +
          '))',
  )
  return f
}

it.each([
  ['exclude_from_pos_files exclude_from_bom', '(in_bom yes)(in_pos_files yes)', 'bom'],
  ['exclude_from_pos_files', '', 'bom'],
  ['exclude_from_bom', '', 'pos'],
  ['', '(in_pos_files no)', 'bom'],
  ['exclude_from_bom', null, 'pos'],
  ['exclude_from_pos_files', null, 'neither'],
  ['dnp', '(dnp yes)', 'neither'],
] as const)(
  'omits explicit exclusions from both tables (%s, %s, %s)',
  async (flags, symbol, present) => {
    const { cli, board, source } = await withSecondPart(flags, symbol)
    if (present === 'bom') source.bom += '\n10k,R2,Demo:R_0603'
    if (present === 'pos') source.pos += '\nR2,10k,R_0603,20,-10,0,top'
    const check = await cli.inspectAssembly(board)
    expect(check.errors).toEqual([])
    expect(check.excluded).toEqual(['R2'])
    expect(check.missing.map((p) => p.ref)).toEqual(['R1'])
    expect(check.placementWarnings).toEqual([])
    const result = await cli.exportManufacturing(board, check.version)
    expect(result.jlc?.excluded).toEqual(['R2'])
    expect((await readFile(result.bomPath!, 'utf8')).trim().split('\r\n').slice(1)).toEqual([
      '10k,R1,R_0603,',
    ])
    expect((await readFile(result.positionsPath, 'utf8')).trim().split('\r\n').slice(1)).toEqual([
      'R1,12,-4,Top,0.000',
    ])
  },
)

it.each([
  ['dnp exclude_from_bom', '(dnp no)'],
  ['exclude_from_pos_files', '(dnp yes)'],
])('blocks DNP disagreement even on excluded parts (%s)', async (flags, symbol) => {
  const { cli, board } = await withSecondPart(flags, symbol)
  const check = await cli.inspectAssembly(board)
  await expect(cli.exportManufacturing(board, check.version)).rejects.toThrow(/R2.*DNP/)
})

it.each(['清单', '坐标'])('blocks a missing %s row without an exclusion', async (missing) => {
  const { cli, board, source } = await withSecondPart()
  if (missing === '清单') source.pos += '\nR2,10k,R_0603,20,-10,0,top'
  else source.bom += '\n10k,R2,Demo:R_0603'
  const check = await cli.inspectAssembly(board)
  expect(check.errors).toEqual([expect.stringContaining('R2 不在' + missing)])
  await expect(cli.exportManufacturing(board, check.version)).rejects.toThrow('R2 不在' + missing)
})

it('warns on both overhanging axes without dropping or moving the parts', async () => {
  const { cli, board, source } = await withSecondPart()
  source.bom += '\n10k,R2,Demo:R_0603'
  source.pos += '\nR2,10k,R_0603,20,-10,0,top'
  const check = await cli.inspectAssembly(board)
  expect(check.errors).toEqual([])
  expect(check.placementWarnings).toEqual([
    expect.stringMatching(/R1.*R2.*横向/),
    expect.stringMatching(/R2.*R1.*纵向/),
  ])
  const result = await cli.exportManufacturing(board, check.version)
  expect(result.jlc?.placementWarnings).toEqual(check.placementWarnings)
  expect(await readFile(result.positionsPath, 'utf8')).toContain(
    'R1,12,-4,Top,0.000\r\nR2,20,-10,Top,0.000',
  )
})
