import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { findKicadCli } from '../cad/kicad-locator'
import { KicadCli, parseBoardLayers, stageProject, summarizeDrc } from './kicad-cli'

const dirs: string[] = []
async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kicad-cli-test-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const BOARD_HEADER = `(kicad_pcb (version 20240108)
  (layers
    (0 "F.Cu" signal "top_layer")
    (4 "In1.Cu" signal)
    (2 "B.Cu" signal)
    (5 "F.SilkS" user "F.Silkscreen")
    (25 "Edge.Cuts" user)
  )
  (footprint "R" (layers "F.Cu" "F.Mask"))
)`

describe('parseBoardLayers', () => {
  it('reads only the board layer table, with the designer names', () => {
    expect(parseBoardLayers(BOARD_HEADER)).toEqual([
      { name: 'F.Cu', label: 'top_layer' },
      { name: 'In1.Cu', label: 'In1.Cu' },
      { name: 'B.Cu', label: 'B.Cu' },
      { name: 'F.SilkS', label: 'F.Silkscreen' },
      { name: 'Edge.Cuts', label: 'Edge.Cuts' },
    ])
  })
})

describe('summarizeDrc', () => {
  it('counts errors, warnings and unconnected items', () => {
    const json = JSON.stringify({
      violations: [{ severity: 'error' }, { severity: 'warning' }, { severity: 'warning' }],
      unconnected_items: [{}, {}],
      schematic_parity: [{ severity: 'error' }],
    })
    expect(summarizeDrc(json)).toEqual({ errors: 2, warnings: 2, unconnected: 2 })
  })
})

describe('stageProject', () => {
  it('copies KiCad design files only, skipping links, hidden folders and earlier exports', async () => {
    const root = await scratch()
    const source = join(root, 'board')
    await mkdir(join(source, 'sheets'), { recursive: true })
    await mkdir(join(source, '.git'), { recursive: true })
    await mkdir(join(source, 'b-生产文件-20261206-1200'), { recursive: true })
    await writeFile(join(source, 'b.kicad_pcb'), BOARD_HEADER)
    await writeFile(join(source, 'b.kicad_pro'), '{}')
    await writeFile(join(source, 'sheets', 'power.kicad_sch'), '(kicad_sch)')
    await writeFile(join(source, 'fp-lib-table'), '(fp_lib_table)')
    await writeFile(join(source, 'notes.md'), 'x')
    await writeFile(join(source, '.git', 'x.kicad_sch'), '(kicad_sch)')
    await writeFile(join(source, 'b-生产文件-20261206-1200', 'old.kicad_pcb'), '')
    await writeFile(join(root, 'secret.kicad_sch'), '(kicad_sch)')
    await symlink(join(root, 'secret.kicad_sch'), join(source, 'linked.kicad_sch'))

    const target = join(root, 'stage')
    await stageProject(source, target, 'b.kicad_pcb')
    const listed = async (dir: string, prefix = ''): Promise<string[]> =>
      (
        await Promise.all(
          (await readdir(dir, { withFileTypes: true })).map((entry) =>
            entry.isDirectory()
              ? listed(join(dir, entry.name), `${prefix}${entry.name}/`)
              : [`${prefix}${entry.name}`],
          ),
        )
      ).flat()
    expect((await listed(target)).sort()).toEqual([
      'b.kicad_pcb',
      'b.kicad_pro',
      'fp-lib-table',
      'sheets/power.kicad_sch',
    ])
  })
})

describe('KicadCli without KiCad', () => {
  it('still lists the board layers and reports KiCad as missing', async () => {
    const root = await scratch()
    const board = join(root, 'b.kicad_pcb')
    await writeFile(board, BOARD_HEADER)
    const cli = new KicadCli({ findCli: async () => null })
    const result = await cli.render(board)
    expect(result.missingKicad).toBe(true)
    expect(result.content).toBe('')
    expect(result.layers.map((layer) => layer.name)).toContain('Edge.Cuts')
    await expect(cli.exportManufacturing(board)).rejects.toThrow('KICAD_MISSING')
  })

  it('treats a kicad-cli that will not run like a missing one, with the reason', async () => {
    const root = await scratch()
    const board = join(root, 'b.kicad_pcb')
    await writeFile(board, BOARD_HEADER)
    const cli = new KicadCli({
      findCli: async () => '/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli',
      run: async () => {
        throw new Error('dyld: Library not loaded')
      },
    })
    const result = await cli.render(board)
    expect(result.missingKicad).toBe(true)
    expect(result.kicadProblem).toContain('Library not loaded')
  })

  it('refuses a layer the board does not have', async () => {
    const root = await scratch()
    const board = join(root, 'b.kicad_pcb')
    await writeFile(board, BOARD_HEADER)
    const cli = new KicadCli({ findCli: async () => '/bin/kicad-cli', run: async () => '10.0.8' })
    await expect(cli.render(board, { kicadLayer: 'In9.Cu' })).rejects.toThrow('没有 In9.Cu 层')
  })
})

// The KiCad demo shipped with the app: a real board with a schematic beside it.
const DEMO = '/Library/Application Support/kicad/demos/pic_programmer'
const realCli = await findKicadCli()
const realDemo = realCli && existsSync(join(DEMO, 'pic_programmer.kicad_pcb'))

describe.skipIf(!realDemo)('KicadCli with the real kicad-cli', () => {
  const hashes = async (dir: string): Promise<Record<string, string>> => {
    const out: Record<string, string> = {}
    for (const name of (await readdir(dir)).sort()) {
      if (!name.includes('.')) continue
      try {
        out[name] = createHash('sha256')
          .update(await readFile(join(dir, name)))
          .digest('hex')
      } catch {
        // folders
      }
    }
    return out
  }

  it('draws the board and schematic and exports manufacturing files without touching the source', async () => {
    const root = await scratch()
    const project = join(root, 'pic')
    await cp(DEMO, project, { recursive: true })
    const before = await hashes(project)
    const namesBefore = await readdir(project)
    const cli = new KicadCli({ now: () => new Date(2026, 11, 6, 15, 30) })

    const board = await cli.render(join(project, 'pic_programmer.kicad_pcb'))
    expect(board.missingKicad).toBe(false)
    expect(Buffer.from(board.content, 'base64').toString('utf8')).toContain('<svg')
    const silk = await cli.render(join(project, 'pic_programmer.kicad_pcb'), {
      kicadLayer: 'F.SilkS',
    })
    expect(silk.selectedLayer).toBe('F.SilkS')

    const schematic = await cli.render(join(project, 'pic_programmer.kicad_sch'), {
      kicadSheet: 1,
    })
    expect(schematic.sheets).toEqual(['主图', 'pic_sockets'])
    expect(schematic.selectedSheet).toBe(1)

    const exported = await cli.exportManufacturing(join(project, 'pic_programmer.kicad_pcb'))
    expect(exported.folder).toBe(join(project, 'pic_programmer-生产文件-20261206-1530'))
    const zipped = Object.keys(unzipSync(await readFile(exported.zipPath)))
    for (const extension of ['.gtl', '.gbl', '.gm1', '.gts', '.gbs', '.gto', '.drl']) {
      expect(zipped.some((name) => name.endsWith(extension))).toBe(true)
    }
    expect(await readFile(exported.bomPath!, 'utf8')).toContain('"Refs"')
    expect(await readFile(exported.positionsPath, 'utf8')).toContain('Ref,Val')
    expect(exported.drc.warnings).toBeGreaterThan(0)
    await expect(
      cli.exportManufacturing(join(project, 'pic_programmer.kicad_pcb')),
    ).rejects.toThrow('导出目录已存在')

    // Only the new export folder was added; no .kicad_prl or other file appeared or changed.
    const after = await hashes(project)
    expect(after).toEqual(before)
    expect((await readdir(project)).filter((name) => !namesBefore.includes(name))).toEqual([
      'pic_programmer-生产文件-20261206-1530',
    ])
  }, 120_000)
})
