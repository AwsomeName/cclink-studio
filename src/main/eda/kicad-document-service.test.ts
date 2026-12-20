import { readFileSync } from 'node:fs'
import { blankSchematic } from '../../shared/eda/kicad-schematic-create'
import { parseKicadSchematic } from '../../shared/eda/kicad-schematic'
import { applySchematicEdits } from '../../shared/eda/kicad-schematic-edit'
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { blankBoard } from '../../shared/eda/kicad-pcb-edit'
import { SMALL_SCHEMATIC } from '../../shared/eda/kicad-test-fixtures'
import type { FsTextDocumentSnapshot } from '../../shared/ipc/fs'
import type { KicadCheckResult } from '../kicad/kicad-cli'
import { KicadDocumentService, type KicadDocumentFileAccess } from './kicad-document-service'

const PATH = '/workspace/board/small.kicad_sch'

function snapshotOf(content: string): FsTextDocumentSnapshot {
  return {
    path: PATH,
    content,
    size: Buffer.byteLength(content),
    modifiedAt: 0,
    hash: createHash('sha256').update(content).digest('hex'),
  }
}

function setup(check: KicadCheckResult = { status: 'ok', version: '10.0.8' }) {
  let disk = SMALL_SCHEMATIC
  const writes: string[] = []
  const files: KicadDocumentFileAccess = {
    withAccess: (_context, operation) => operation(),
    readTextDocument: async () => snapshotOf(disk),
    saveTextDocument: async ({ content, expectedHash, force }) => {
      if (!force && expectedHash !== snapshotOf(disk).hash) {
        return { status: 'conflict', current: snapshotOf(disk) }
      }
      disk = content
      writes.push(content)
      return { status: 'saved', snapshot: snapshotOf(disk) }
    },
  }
  const kicad = {
    checkSchematic: vi.fn(async () => check),
    ercSchematic: vi.fn(async () => ({ status: 'missing' as const })),
  }
  const events: number[] = []
  const service = new KicadDocumentService(
    files,
    kicad,
    (event) => events.push(event.revision),
    () => 1000,
  )
  return {
    service,
    kicad,
    writes,
    events,
    setDisk: (text: string) => {
      disk = text
    },
    disk: () => disk,
  }
}

const access = { rendererId: 1 }
const setValue = (value: string) => [
  { op: 'set_field' as const, uuid: 'sym-r1', field: 'Value', value },
]

describe('KicadDocumentService', () => {
  it('keeps board and schematic operations apart', async () => {
    const { service } = setup()
    await service.open(PATH, access)
    expect(() => service.edit(PATH, [{ op: 'flip_footprint', uuid: 'sym-r1' }], 'user')).toThrow(
      '原理图不接受电路板操作',
    )
  })

  it('keeps edits in memory until save, then writes once after KiCad accepts the text', async () => {
    const { service, writes, kicad } = setup()
    await service.open(PATH, access)
    const edited = service.edit(PATH, setValue('4.7k'), 'user').snapshot
    expect(edited).toMatchObject({ dirty: true, canUndo: true })
    expect(writes).toHaveLength(0)

    const saved = await service.save(PATH, false, access)
    expect(saved.status).toBe('saved')
    expect(kicad.checkSchematic).toHaveBeenCalledWith(PATH, expect.stringContaining('"4.7k"'))
    expect(writes).toHaveLength(1)
    expect(saved.snapshot).toMatchObject({
      dirty: false,
      lastSave: { at: 1000, validation: 'kicad', kicadVersion: '10.0.8' },
    })
  })

  it('writes nothing when KiCad cannot read the edited file', async () => {
    const { service, writes } = setup({
      status: 'failed',
      version: '10.0.8',
      message: 'Failed to load schematic',
    })
    await service.open(PATH, access)
    service.edit(PATH, setValue('4.7k'), 'user')
    const result = await service.save(PATH, false, access)
    expect(result).toMatchObject({ status: 'invalid', snapshot: { dirty: true } })
    expect(writes).toHaveLength(0)
  })

  it('saves unchecked when KiCad is not installed', async () => {
    const { service, writes } = setup({ status: 'missing' })
    await service.open(PATH, access)
    service.edit(PATH, setValue('4.7k'), 'user')
    const result = await service.save(PATH, false, access)
    expect(result).toMatchObject({
      status: 'saved',
      snapshot: { lastSave: { validation: 'unchecked' } },
    })
    expect(writes).toHaveLength(1)
  })

  it('reports a conflict instead of overwriting a file changed elsewhere', async () => {
    const { service, writes, setDisk } = setup()
    await service.open(PATH, access)
    service.edit(PATH, setValue('4.7k'), 'user')
    setDisk(SMALL_SCHEMATIC.replace('"10k"', '"22k"'))
    const result = await service.save(PATH, false, access)
    expect(result.status).toBe('conflict')
    expect(result.snapshot.externalChange).toBe(true)
    expect(writes).toHaveLength(0)
    const forced = await service.save(PATH, true, access)
    expect(forced.status).toBe('saved')
  })

  it('marks Agent edits for review and reverts them as one undoable step', async () => {
    const { service } = setup()
    await service.open(PATH, access)
    service.edit(PATH, setValue('4.7k'), 'agent')
    service.edit(PATH, [{ op: 'set_attributes', uuid: 'sym-r1', dnp: true }], 'agent')
    const pending = service.snapshot(PATH)
    expect(pending.review).toEqual({ origin: 'agent', baselineText: SMALL_SCHEMATIC })
    const reverted = service.review(PATH, 'revert')
    expect(reverted).toMatchObject({ review: null, dirty: false, text: SMALL_SCHEMATIC })
    const undone = service.undo(PATH)
    expect(undone.text).toContain('"4.7k"')
  })

  it('walks undo and redo through edits, reloads and changes on disk exactly', async () => {
    const { service, setDisk } = setup()
    await service.open(PATH, access)
    const texts = [service.snapshot(PATH).text]
    for (const value of ['1k', '2.2k', '47k']) {
      texts.push(service.edit(PATH, setValue(value), 'user').snapshot.text)
    }
    texts.push(
      service.edit(PATH, [{ op: 'set_attributes', uuid: 'sym-r1', dnp: true }], 'user').snapshot
        .text,
    )
    for (let index = texts.length - 2; index >= 0; index -= 1) {
      expect(service.undo(PATH).text).toBe(texts[index])
    }
    for (let index = 1; index < texts.length; index += 1) {
      expect(service.redo(PATH).text).toBe(texts[index])
    }
    // Reload from disk is one undoable step too.
    setDisk(SMALL_SCHEMATIC.replace('"10k"', '"68k"'))
    const reloaded = await service.reload(PATH, access)
    expect(reloaded.text).toContain('"68k"')
    expect(service.undo(PATH).text).toBe(texts.at(-1))
  })

  it('will not revert Agent changes wholesale after the user also edited', async () => {
    const { service } = setup()
    await service.open(PATH, access)
    service.edit(PATH, setValue('4.7k'), 'agent')
    service.edit(PATH, [{ op: 'set_attributes', uuid: 'sym-r1', dnp: true }], 'user')
    expect(() => service.review(PATH, 'revert')).toThrow('REVIEW_MIXED')
    expect(service.snapshot(PATH).text).toContain('"4.7k"')
    const kept = service.review(PATH, 'accept')
    expect(kept.review).toBeNull()
  })

  it('closes documents the Agent left idle, keeps ones with pending work', async () => {
    const { service } = setup()
    await service.attach(PATH, access)
    service.releaseIdle(PATH)
    expect(service.isOpen(PATH)).toBe(false)
    await service.attach(PATH, access)
    service.edit(PATH, setValue('4.7k'), 'agent')
    service.releaseIdle(PATH)
    expect(service.isOpen(PATH)).toBe(true)
  })

  it('picks up a file the Agent wrote directly and marks it for review', async () => {
    const { service, setDisk } = setup()
    await service.open(PATH, access)
    const changed = SMALL_SCHEMATIC.replace('"10k"', '"22k"')
    setDisk(changed)
    const refreshed = await service.checkDisk(PATH, access)
    expect(refreshed).toMatchObject({
      text: changed,
      dirty: false,
      review: { origin: 'external', baselineText: SMALL_SCHEMATIC },
    })
  })

  it('keeps unsaved edits when the file changes on disk, and only flags it', async () => {
    const { service, setDisk } = setup()
    await service.open(PATH, access)
    service.edit(PATH, setValue('4.7k'), 'user')
    setDisk(SMALL_SCHEMATIC.replace('"10k"', '"22k"'))
    const refreshed = await service.checkDisk(PATH, access)
    expect(refreshed).toMatchObject({ externalChange: true, dirty: true })
    expect(refreshed.text).toContain('"4.7k"')
  })

  it('rejects edits made against an older revision', async () => {
    const { service } = setup()
    const opened = await service.open(PATH, access)
    service.edit(PATH, setValue('4.7k'), 'user', opened.revision)
    expect(() => service.edit(PATH, setValue('1k'), 'user', opened.revision)).toThrow(
      'STALE_REVISION',
    )
  })

  it('keeps a closed document with unsaved edits, drops it when clean or discarded', async () => {
    const { service } = setup()
    await service.open(PATH, access)
    service.edit(PATH, setValue('4.7k'), 'user')
    service.close(PATH, false)
    expect(service.isOpen(PATH)).toBe(true)
    const reopened = await service.open(PATH, access)
    expect(reopened.text).toContain('"4.7k"')
    service.close(PATH, true)
    expect(service.isOpen(PATH)).toBe(false)
  })

  it('refuses files that are not KiCad designs or cannot be parsed', async () => {
    const { service, setDisk } = setup()
    await expect(service.open('/workspace/board/notes.md', access)).rejects.toThrow('.kicad_pcb')
    // A board path holding schematic text is not a board.
    await expect(service.open('/workspace/board/small.kicad_pcb', access)).rejects.toThrow(
      'kicad_pcb',
    )
    setDisk('(kicad_pcb (version 1))')
    await expect(service.open(PATH, access)).rejects.toThrow('kicad_sch')
  })
})

describe('KicadDocumentService disk polling', () => {
  it('skips reading an unchanged file and answers a poll only when the revision moved', async () => {
    let disk = SMALL_SCHEMATIC
    let modifiedAt = 1
    let reads = 0
    const files: KicadDocumentFileAccess = {
      withAccess: (_context, operation) => operation(),
      readTextDocument: async () => {
        reads += 1
        return snapshotOf(disk)
      },
      saveTextDocument: async () => ({ status: 'saved', snapshot: snapshotOf(disk) }),
      statFile: async () => ({ size: Buffer.byteLength(disk), modifiedAt }),
    }
    const service = new KicadDocumentService(
      files,
      {
        checkSchematic: vi.fn(async () => ({ status: 'ok' as const, version: '10.0.8' })),
        ercSchematic: vi.fn(async () => ({ status: 'missing' as const })),
      },
      () => undefined,
      () => 1000,
    )
    const opened = await service.open(PATH, access)
    const readsAfterOpen = reads

    // Same size and time: no read, nothing to send.
    expect(await service.poll(PATH, opened.revision, access)).toBeNull()
    expect(await service.poll(PATH, opened.revision, access)).toBeNull()
    expect(reads).toBe(readsAfterOpen)

    // Another program writes the file: read once, and the view gets the new revision.
    disk = SMALL_SCHEMATIC.replace('"10k"', '"22k"')
    modifiedAt = 2
    const changed = await service.poll(PATH, opened.revision, access)
    expect(reads).toBe(readsAfterOpen + 1)
    expect(changed?.revision).toBeGreaterThan(opened.revision)
    expect(changed?.text).toContain('"22k"')
    expect(await service.poll(PATH, changed!.revision, access)).toBeNull()
    expect(reads).toBe(readsAfterOpen + 1)
  })
})

describe('KicadDocumentService on boards', () => {
  it('drops a zone fill computed for a board that changed meanwhile', async () => {
    const BOARD = '/workspace/board/small.kicad_pcb'
    let release: () => void = () => undefined
    const files: KicadDocumentFileAccess = {
      withAccess: (_context, operation) => operation(),
      readTextDocument: async () => ({ ...snapshotOf(blankBoard()), path: BOARD }),
      saveTextDocument: async () => ({ status: 'saved', snapshot: snapshotOf(blankBoard()) }),
    }
    const service = new KicadDocumentService(
      files,
      {
        checkSchematic: vi.fn(async () => ({ status: 'missing' as const })),
        ercSchematic: vi.fn(async () => ({ status: 'missing' as const })),
        refillZones: vi.fn(
          (_path: string, text: string) =>
            new Promise<{ status: 'ok'; text: string }>((done) => {
              release = () => done({ status: 'ok', text })
            }),
        ),
      },
      () => undefined,
      () => 1000,
    )
    await service.open(BOARD, access)
    const filling = service.fillZones(BOARD, 'user')
    service.edit(BOARD, [{ op: 'add_board_outline', x: 0, y: 0, width: 10, height: 10 }], 'user')
    release()
    await expect(filling).rejects.toThrow('STALE_REVISION')

    // Saving meanwhile does not change the text: that fill still applies.
    const again = service.fillZones(BOARD, 'user')
    await service.save(BOARD, true, access)
    release()
    await expect(again).resolves.toMatchObject({ zones: 0 })
  })
})

it('keeps a sheet port and its parent pin together through review, undo and a closed child tab', async () => {
  const childPath = '/workspace/board/nested.kicad_sch'
  const uuid = crypto.randomUUID()
  const root = blankSchematic()
  const rootPath = '/' + parseKicadSchematic(root).uuid
  const parent = applySchematicEdits(root, [
    {
      op: 'add_sheet',
      uuid,
      project: 'small',
      pages: [{ parent: rootPath, page: 2 }],
      file: 'nested.kicad_sch',
      name: 'Nested',
      at: { x: 10, y: 10 },
      size: { x: 20, y: 20 },
    },
  ])
  const child = blankSchematic(undefined, false)
  const disk = new Map([
    [PATH, parent],
    [childPath, child],
  ])
  const files: KicadDocumentFileAccess = {
    withAccess: (_access, fn) => fn(),
    readTextDocument: async (path) => ({ ...snapshotOf(disk.get(path)!), path }),
    saveTextDocument: async ({ filePath, content }) => {
      disk.set(filePath, content)
      return { status: 'saved', snapshot: { ...snapshotOf(content), path: filePath } }
    },
  }
  const service = new KicadDocumentService(files, {
    checkSchematic: async () => ({ status: 'ok', version: '10' }),
    ercSchematic: async () => ({ status: 'missing' }),
  })
  await service.open(PATH, access)
  const snap = await service.open(childPath, access)
  await service.editRequest(
    childPath,
    [{ op: 'add_label', kind: 'hierarchical_label', at: { x: 20, y: 20 }, text: 'CLK' }],
    'agent',
    snap.revision,
    access,
    { root: PATH, instance: rootPath + '/' + uuid },
  )
  expect(service.snapshot(PATH).text).toContain('(pin "CLK"')
  expect(service.review(childPath, 'revert').text).toBe(child)
  expect(service.snapshot(PATH).text).toBe(parent)
  service.undo(PATH)
  expect(service.snapshot(childPath).text).toContain('(hierarchical_label "CLK"')
  await service.save(childPath, false, access)
  service.close(childPath, false)
  service.undo(PATH)
  expect(service.snapshot(childPath).text).toBe(child)
  expect(service.snapshot(PATH).text).toBe(parent)
})

it('rejects an invalid reload before touching history or cached board offsets', async () => {
  const { service, setDisk } = setup()
  const path = '/workspace/board/tee.kicad_pcb'
  const source = readFileSync('scripts/fixtures/kicad-editing-regressions/tee.kicad_pcb', 'utf8')
  setDisk(source)
  const initial = await service.open(path, access)
  const fp = service.board(path).footprints[1]
  const offset = fp.node.start
  setDisk(
    source
      .replace('(at 10 23)', '(at 10000 23)')
      .replace('(segment', '('.repeat(260) + 'x' + ')'.repeat(260) + ' (segment (locked yes)'),
  )
  await expect(service.reload(path, access)).rejects.toThrow('嵌套')
  expect(service.board(path).footprints[1].node.start).toBe(offset)
  const move = { op: 'move_footprint' as const, uuids: [fp.uuid], dx: 1, dy: 0 }
  const edited = service.edit(path, [move], 'user', initial.revision).snapshot
  expect(edited.text).toContain('(at 46 23)')
  expect(service.undo(path)).toMatchObject({ text: source, canUndo: false })
  expect(service.redo(path).text).toBe(edited.text)
})

it.each([false, true])(
  'invalidates an in-flight save when reload wins (force=%s)',
  async (force) => {
    const { service, kicad, setDisk, writes, disk } = setup()
    await service.open(PATH, access)
    const local = service.edit(PATH, setValue('4.7k'), 'user').snapshot
    const external = SMALL_SCHEMATIC.replace('"10k"', '"22k"')
    setDisk(external)
    await service.checkDisk(PATH, access)
    let finish!: () => void
    kicad.checkSchematic.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ status: 'ok', version: '10.0.8' })
        }),
    )
    const saving = service.save(PATH, force, access)
    const loaded = await service.reload(PATH, access)
    finish()
    await expect(saving).rejects.toThrow('文档已变化')
    expect(writes).toHaveLength(0)
    expect(disk()).toBe(external)
    expect(service.snapshot(PATH)).toEqual(loaded)
    expect(service.undo(PATH).text).toBe(local.text)
    expect(service.redo(PATH).text).toBe(external)
  },
)

it('does not pair reloaded bytes with the timestamp of a later external edit', async () => {
  let disk = SMALL_SCHEMATIC,
    stamp = 1
  let next: string | undefined
  const files: KicadDocumentFileAccess = {
    withAccess: (_, fn) => fn(),
    statFile: async () => ({ size: disk.length, modifiedAt: stamp }),
    readTextDocument: async () => {
      const snap = snapshotOf(disk)
      if (next) {
        disk = next
        stamp++
        next = undefined
      }
      return snap
    },
    saveTextDocument: async () => {
      throw Error('unexpected save')
    },
  }
  const service = new KicadDocumentService(files, setup().kicad, () => {}, Date.now)
  await service.open(PATH, access)
  disk = SMALL_SCHEMATIC.replace('"10k"', '"21k"')
  stamp++
  next = SMALL_SCHEMATIC.replace('"10k"', '"22k"')
  const loaded = await service.reload(PATH, access)
  expect(loaded.text).toContain('"21k"')
  expect((await service.poll(PATH, loaded.revision, access))?.text).toContain('"22k"')
})
