import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: {} }))
import { FileService } from './file-service'
import type { KicadCli } from '../kicad/kicad-cli'

let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-kicad-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function fakeKicad(): KicadCli & {
  render: ReturnType<typeof vi.fn>
  exportManufacturing: ReturnType<typeof vi.fn>
} {
  return {
    render: vi.fn(async () => ({
      documentKind: 'pcb',
      content: 'PHN2Zy8+',
      missingKicad: false,
      kicadProblem: null,
      kicadVersion: '10.0.8',
      layers: [],
      selectedLayer: null,
      sheets: [],
      selectedSheet: 0,
    })),
    exportManufacturing: vi.fn(async () => ({ folder: 'x' })),
  } as never
}

describe('KiCad preview filesystem boundary', () => {
  it('renders boards and schematics through kicad-cli and lists a project’s documents', async () => {
    const workspace = join(root, 'workspace')
    await mkdir(workspace)
    for (const name of ['amp.kicad_pro', 'amp.kicad_pcb', 'amp.kicad_sch', 'power.kicad_sch']) {
      await writeFile(join(workspace, name), '(x)')
    }
    const kicad = fakeKicad()
    const service = new FileService({ getActiveWorkspace: () => workspace, kicad })

    const board = await service.renderFile(join(workspace, 'amp.kicad_pcb'), { kicadLayer: 'F.Cu' })
    expect(board).toMatchObject({ kind: 'kicad-drawing', fileName: 'amp.kicad_pcb' })
    expect(kicad.render).toHaveBeenCalledWith(join(workspace, 'amp.kicad_pcb'), {
      kicadLayer: 'F.Cu',
    })

    const project = await service.renderFile(join(workspace, 'amp.kicad_pro'))
    expect(project.kind).toBe('kicad-project')
    if (project.kind !== 'kicad-project') throw new Error('expected project')
    expect(project.documents.map((entry) => [entry.name, entry.documentKind])).toEqual([
      ['amp.kicad_pcb', 'pcb'],
      ['amp.kicad_sch', 'schematic'],
      ['power.kicad_sch', 'schematic'],
    ])
  })

  it('refuses files outside the workspace and exports only boards', async () => {
    const workspace = join(root, 'workspace')
    await mkdir(workspace)
    await writeFile(join(root, 'secret.kicad_pcb'), '(x)')
    await writeFile(join(workspace, 'amp.kicad_sch'), '(x)')
    await writeFile(join(workspace, 'amp.kicad_pcb'), '(x)')
    const kicad = fakeKicad()
    const service = new FileService({ getActiveWorkspace: () => workspace, kicad })

    await expect(service.renderFile(join(root, 'secret.kicad_pcb'))).rejects.toThrow(
      'OUTSIDE_WORKSPACE',
    )
    await expect(service.inspectKicadAssembly(join(root, 'secret.kicad_pcb'))).rejects.toThrow(
      'OUTSIDE_WORKSPACE',
    )
    await expect(service.exportKicadManufacturing(join(root, 'secret.kicad_pcb'))).rejects.toThrow(
      'OUTSIDE_WORKSPACE',
    )
    await expect(
      service.exportKicadManufacturing(join(workspace, 'amp.kicad_sch')),
    ).rejects.toThrow('.kicad_pcb')
    expect(kicad.render).not.toHaveBeenCalled()
    await service.exportKicadManufacturing(join(workspace, 'amp.kicad_pcb'))
    expect(kicad.exportManufacturing).toHaveBeenCalledWith(join(workspace, 'amp.kicad_pcb'))
  })
})

it('limits circuit discovery to one layer, without resolving links or hidden entries', async () => {
  const { symlink } = await import('node:fs/promises')
  const workspace = join(root, 'project')
  const child = join(workspace, 'hardware')
  await mkdir(child, { recursive: true })
  await writeFile(join(child, 'nested.kicad_pcb'), 'nested')
  await writeFile(join(workspace, '.hidden'), 'hidden')
  await symlink(child, join(workspace, 'link'), 'junction')
  const service = new FileService({ getActiveWorkspace: () => workspace })
  expect(await service.readDir(workspace, { namesOnly: true })).toEqual([
    { name: 'hardware', path: child, type: 'directory' },
  ])
})
