import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { SMALL_SCHEMATIC } from '../../shared/eda/kicad-test-fixtures'
import { FileService } from '../fs/file-service'
import { KicadDocumentService } from './kicad-document-service'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, shell: {} }))

it.each([false, true])('refuses a replaced file at save readback (force=%s)', async (force) => {
  const dir = await mkdtemp(join(tmpdir(), 'eda-readback-'))
  try {
    const path = join(dir, 'test.kicad_sch')
    const access = { rendererId: 1 }
    const files = new FileService({ getActiveWorkspace: () => dir })
    const service = new KicadDocumentService(files, {
      checkSchematic: async () => ({ status: 'ok', version: '10.0.8' }),
      ercSchematic: async () => ({ status: 'missing' }),
    })
    const edit = (value: string) =>
      service.edit(path, [{ op: 'set_field', uuid: 'sym-r1', field: 'Value', value }], 'user')
        .snapshot
    await writeFile(path, SMALL_SCHEMATIC)
    await service.open(path, access)
    const local = edit('4.7k')
    const external = SMALL_SCHEMATIC.replace('"10k"', '"77k"')
    const read = files.readTextDocument.bind(files)
    // The real file service has renamed the temporary file. Replace the
    // destination immediately before its final read, without a timing race.
    vi.spyOn(files, 'readTextDocument').mockImplementationOnce(async (file) => {
      expect(await readFile(path, 'utf8')).toBe(local.text)
      await writeFile(path, external)
      return read(file)
    })
    expect(await service.save(path, force, access)).toMatchObject({
      status: 'conflict',
      snapshot: { dirty: true, externalChange: true, text: local.text, lastSave: null },
    })
    // Undo before the first disk check. A subsequent external write also
    // invalidates the cached stamp while the user is at the saved baseline.
    const baseline = service.undo(path)
    expect(baseline).toMatchObject({
      text: SMALL_SCHEMATIC,
      dirty: false,
      externalChange: true,
      canRedo: true,
    })
    expect(await service.poll(path, baseline.revision, access)).toBeNull()
    await writeFile(path, external + '\n')
    expect(await service.checkDisk(path, access)).toMatchObject({
      text: SMALL_SCHEMATIC,
      externalChange: true,
      canRedo: true,
      review: null,
    })
    expect(service.redo(path)).toMatchObject({
      text: local.text,
      dirty: true,
      externalChange: true,
    })
    expect(await readFile(path, 'utf8')).toBe(external + '\n')
    await writeFile(path, external)
    expect(await service.poll(path, local.revision, access)).toMatchObject({ externalChange: true })
    const next = edit('33k')
    expect((await service.save(path, false, access)).status).toBe('conflict')
    expect(await readFile(path, 'utf8')).toBe(external)
    expect(service.undo(path).text).toBe(local.text)
    expect(service.redo(path).text).toBe(next.text)
    expect((await service.reload(path, access)).text).toBe(external)
    expect(service.undo(path).text).toBe(next.text)
    expect(service.redo(path).text).toBe(external)
    expect(await readFile(path, 'utf8')).toBe(external)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
