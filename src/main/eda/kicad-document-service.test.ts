import { parseKicadBoard } from '../../shared/eda/kicad-pcb'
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
    files,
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
  const board = '/workspace/board/conflict.kicad_pcb'
  it('retains a good canvas and blocks automation on missing or half-written files', async () => {
    const { service, files, setDisk, writes } = setup()
    const initial = blankBoard()
    setDisk(initial)
    await service.open(board, access)
    vi.spyOn(files, 'readTextDocument').mockRejectedValueOnce(new Error('ENOENT'))
    const absent = await service.checkDisk(board, access)
    expect(absent).toMatchObject({ text: initial, externalChange: true, diskUnavailable: true })
    await expect(service.save(board, true, access, absent.revision)).rejects.toThrow('比较')
    setDisk('(kicad_pcb')
    const partial = await service.checkDisk(board, access)
    expect(partial).toMatchObject({ text: initial, externalChange: true })
    expect(() =>
      service.edit(
        board,
        [{ op: 'add_board_outline', x: 0, y: 0, width: 20, height: 10 }],
        'agent',
      ),
    ).toThrow('磁盘冲突')
    setDisk(initial)
    const restored = await service.checkDisk(board, access)
    expect(restored.diskUnavailable).toBeUndefined()
    expect((await service.reload(board, access, restored.revision)).externalChange).toBe(false)
    expect(writes).toHaveLength(0)

    setDisk('(kicad_pcb')
    expect(await service.checkDisk(board, access)).toMatchObject({
      text: initial,
      externalChange: true,
    })
  })

  it('never treats an overwrite as review and binds it to the compared disk version', async () => {
    const { service, setDisk, disk, writes } = setup()
    const initial = blankBoard()
    setDisk(initial)
    await service.open(board, access)
    const draft = service.edit(
      board,
      [{ op: 'add_board_outline', x: 0, y: 0, width: 20, height: 10 }],
      'agent',
    ).snapshot
    await expect(service.save(board, false, access, draft.revision)).rejects.toThrow('审阅')
    setDisk(initial + ' ')
    const conflict = await service.checkDisk(board, access)
    expect(conflict).toMatchObject({
      externalChange: true,
      dirty: true,
      review: { origin: 'agent' },
    })
    expect(conflict.diskChanges).toContain('磁盘')
    await expect(service.save(board, true, access, conflict.revision)).rejects.toThrow('审阅')
    expect(() => service.review(board, 'accept', draft.revision)).toThrow('重新审阅')
    const kept = service.review(board, 'accept', conflict.revision)
    expect(writes).toHaveLength(0)
    await expect(service.save(board, true, access, conflict.revision)).rejects.toThrow('最新版本')
    setDisk(initial + '  ')
    const refused = await service.save(board, true, access, kept.revision)
    expect(refused.status).toBe('conflict')
    expect(refused.snapshot.revision).toBeGreaterThan(kept.revision)
    expect(disk()).toBe(initial + '  ')
    expect(writes).toHaveLength(0)
    const saved = await service.save(board, true, access, refused.snapshot.revision)
    expect(saved.status).toBe('saved')
    expect(disk()).toBe(draft.text)
  })
  it('rejects loading a newer disk version and preserves draft after repeated changes', async () => {
    const { service, setDisk } = setup()
    const initial = blankBoard()
    setDisk(initial)
    await service.open(board, access)
    const draft = service.edit(
      board,
      [{ op: 'add_board_outline', x: 0, y: 0, width: 20, height: 10 }],
      'user',
    ).snapshot
    setDisk(initial + ' ')
    const conflict = await service.checkDisk(board, access)
    setDisk(initial + '  ')
    await expect(service.reload(board, access, conflict.revision)).rejects.toThrow('再次变化')
    expect(service.snapshot(board).text).toBe(draft.text)
    expect((await service.reload(board, access, service.snapshot(board).revision)).text).toBe(
      initial + '  ',
    )
  })

  it('drops a zone fill computed for a board that changed meanwhile', async () => {
    const BOARD = '/workspace/board/small.kicad_pcb'
    let release: () => void = () => undefined
    const files: KicadDocumentFileAccess = {
      withAccess: (_context, operation) => operation(),
      readTextDocument: async () => ({ ...snapshotOf(blankBoard()), path: BOARD }),
      saveTextDocument: async ({ content }) => ({ status: 'saved', snapshot: snapshotOf(content) }),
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
    expect((await service.save(BOARD, false, access)).status).toBe('saved')
    release()
    await expect(again).resolves.toMatchObject({ zones: 0 })
  })
})

async function pendingPort() {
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
  return { service, disk, parent, child, childPath }
}

it('keeps a sheet port and its parent pin together through review, undo and a closed child tab', async () => {
  const { service, parent, child, childPath } = await pendingPort()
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

it.each(['edit', 'external', 'reload', 'discard'])(
  'invalidates linked redo on child %s',
  async (action) => {
    const { service, disk, child, childPath, parent } = await pendingPort()
    service.edit(PATH, [{ op: 'add_label', at: { x: 4, y: 5 }, text: 'Later' }], 'user')
    service.undo(PATH)
    const original = service.undo(PATH)
    expect(original.canRedo).toBe(true)
    if (action === 'edit') {
      service.edit(childPath, [{ op: 'add_label', at: { x: 10, y: 10 }, text: 'Branch' }], 'user')
      expect(service.undo(childPath).canRedo).toBe(true)
    } else if (action === 'discard') service.close(childPath, true)
    else {
      disk.set(childPath, child + '\n')
      if (action === 'external')
        await service.poll(childPath, service.snapshot(childPath).revision, access)
      else await service.reload(childPath, access)
    }
    const current = service.snapshot(PATH)
    expect(current.revision).toBeGreaterThan(original.revision)
    expect(current.canRedo).toBe(false)
    expect(service.redo(PATH).text).toBe(parent)
  },
)

it('restores the pending group and reverts both pages from either page', async () => {
  const { service, parent, child, childPath } = await pendingPort()
  service.undo(PATH)
  expect(service.redo(childPath).review?.origin).toBe('agent')
  expect(service.snapshot(PATH).review?.baselineText).toBe(parent)
  expect(service.review(PATH, 'revert').text).toBe(parent)
  expect(service.snapshot(childPath)).toMatchObject({ text: child, review: null })
})

it.each(['agent', 'autorouter'] as const)(
  'restores only pending %s reviews across redo',
  async (origin) => {
    const path = '/workspace/board/review.kicad_pcb'
    const board = readFileSync(
      'scripts/fixtures/kicad-editing-regressions/arc-across.kicad_pcb',
      'utf8',
    )
    const { service, setDisk, writes } = setup()
    setDisk(board)
    await service.open(path, access)
    const changed = service.edit(
      path,
      [{ op: 'move_footprint', uuids: [parseKicadBoard(board).footprints[2].uuid], dx: -1, dy: 0 }],
      origin,
    ).snapshot
    expect(service.undo(path)).toMatchObject({ text: board, review: null })
    expect(service.redo(path)).toMatchObject({
      text: changed.text,
      review: { origin, baselineText: board },
    })
    expect(service.review(path, 'revert').text).toBe(board)
    expect(writes).toEqual([])
  },
)

it('does not revive an accepted review or silently revert mixed edits after redo', async () => {
  const { service } = setup()
  await service.open(PATH, access)
  service.edit(PATH, setValue('17k'), 'agent')
  service.edit(PATH, setValue('33k'), 'user')
  service.undo(PATH)
  service.undo(PATH)
  service.redo(PATH)
  service.redo(PATH)
  expect(() => service.review(PATH, 'revert')).toThrow(/REVIEW_MIXED/)
  service.review(PATH, 'accept')
  service.undo(PATH)
  service.undo(PATH)
  expect(service.redo(PATH).review).toBeNull()
  expect(service.redo(PATH).review).toBeNull()
})

for (const force of [false, true]) {
  for (const stage of ['validate', 'write', 'readback']) {
    it.each(['edit', 'undo', 'external'])(
      'keeps the expected buffer on ' + stage + ' (force=' + force + ') during %s',
      async (action) => {
        let disk = SMALL_SCHEMATIC,
          writes = 0,
          expected = ''
        const external = SMALL_SCHEMATIC.replace('"10k"', '"777k"')
        function inject(when: string) {
          if (when !== stage) return
          if (action === 'edit')
            expected = service.edit(PATH, setValue('27k'), 'user').snapshot.text
          else if (action === 'undo') expected = service.undo(PATH).text
          else disk = external
        }
        const service = new KicadDocumentService(
          {
            withAccess: (_, fn) => fn(),
            readTextDocument: async () => snapshotOf(disk),
            saveTextDocument: async ({ content, expectedHash, force }) => {
              inject('write')
              if (!force && snapshotOf(disk).hash !== expectedHash)
                return { status: 'conflict', current: snapshotOf(disk) }
              disk = content
              writes++
              inject('readback')
              return { status: 'saved', snapshot: snapshotOf(disk) }
            },
          },
          {
            checkSchematic: async () => {
              inject('validate')
              return { status: 'ok', version: '10' }
            },
            ercSchematic: async () => ({ status: 'missing' }),
          },
        )
        await service.open(PATH, access)
        const local = service.edit(PATH, setValue('33k'), 'user').snapshot.text
        expected = local
        const stale = stage === 'validate' && action !== 'external'
        const conflict = action === 'external' && (!force || stage === 'readback')
        const request = service.save(PATH, force, access)
        if (stale) await expect(request).rejects.toThrow(/文档已变化/)
        else expect((await request).status).toBe(conflict ? 'conflict' : 'saved')
        expect(writes).toBe(stale || (conflict && stage !== 'readback') ? 0 : 1)
        expect(disk).toBe(conflict ? external : stale ? SMALL_SCHEMATIC : local)
        expect(service.snapshot(PATH)).toMatchObject({
          text: expected,
          dirty: conflict || expected !== disk,
          externalChange: conflict,
        })
      },
    )
  }
}

it('reports conflict if polling discovers the external replacement during validation', async () => {
  const { service, kicad, setDisk, writes, disk } = setup()
  await service.open(PATH, access)
  const local = service.edit(PATH, setValue('4.7k'), 'user').snapshot.text
  const external = SMALL_SCHEMATIC.replace('"10k"', '"22k"')
  kicad.checkSchematic.mockImplementationOnce(async () => {
    setDisk(external)
    await service.checkDisk(PATH, access)
    return { status: 'ok', version: '10.0.8' }
  })
  await expect(service.save(PATH, false, access)).resolves.toMatchObject({
    status: 'conflict',
    snapshot: { externalChange: true, text: local },
  })
  expect(writes).toHaveLength(0)
  expect(disk()).toBe(external)
  service.undo(PATH)
  await service.checkDisk(PATH, access)
  expect(service.redo(PATH).text).toBe(local)
})

describe('new circuit project', () => {
  const fixture = () => {
    const { service, files } = setup()
    const disk = new Map<string, string>()
    files.statFile = async (path) => {
      if (!disk.has(path)) throw Object.assign(Error('missing'), { code: 'ENOENT' })
      return { size: disk.get(path)!.length, modifiedAt: 1 }
    }
    files.writeNewFile = async (path, text) => {
      if (disk.has(path)) throw Error('exists')
      disk.set(path, text)
    }
    files.readTextDocument = async (path) => ({ ...snapshotOf(disk.get(path)!), path })
    return { service, files, disk }
  }
  it('checks all three names before creating anything and never overwrites', async () => {
    const { service, disk } = fixture()
    disk.set('/workspace/A.kicad_pcb', 'mine')
    await expect(service.createProject('/workspace/A.kicad_pro', access)).rejects.toThrow(/已存在/)
    expect([...disk.values()]).toEqual(['mine'])
    await service.createProject('/workspace/B.kicad_pro', access)
    expect(disk.size).toBe(4)
    expect(JSON.parse(disk.get('/workspace/B.kicad_pro')!).meta.filename).toBe('B.kicad_pro')
    expect(parseKicadSchematic(disk.get('/workspace/B.kicad_sch')!).symbols).toEqual([])
    expect(parseKicadBoard(disk.get('/workspace/B.kicad_pcb')!).footprints).toEqual([])
  })
  it('identifies missing files on partial failure', async () => {
    const { service, disk, files } = fixture()
    const write = files.writeNewFile!
    files.writeNewFile = async (path, text) => {
      if (path.endsWith('.kicad_sch')) throw Error('disk full')
      await write(path, text)
    }
    await expect(service.createProject('/workspace/A.kicad_pro', access)).rejects.toThrow(
      /已创建 A.kicad_pro.*缺少.*A.kicad_sch.*A.kicad_pcb.*disk full/,
    )
    expect(disk.size).toBe(1)
  })
})
