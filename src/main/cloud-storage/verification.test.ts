import { readFileSync, writeFileSync, renameSync, symlinkSync } from 'node:fs'
import { it, expect, vi, afterEach } from 'vitest'
import { shell } from 'electron'
import { setup } from './transfer.test-support'
import { CloudStorageService } from './service'
import { StorageStore } from './store'

vi.mock('electron', () => ({ shell: { trashItem: vi.fn(async () => {}) } }))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
type Fixture = Awaited<ReturnType<typeof setup>>
async function move(f: Fixture) {
  const result = await f.send({
    action: 'upload',
    requestId: crypto.randomUUID(),
    folderId: 'external',
    filePath: f.path,
    moveToTrash: true,
  })
  if (!result.ok || !result.taskId) throw Error(JSON.stringify(result))
  return result.taskId
}
it.each([
  'md5',
  'missing',
  'changed',
  'lastChange',
  'lastVersion',
  'duplicate',
  'link',
  'dirty',
  'offline',
  'cancel',
  'disconnect',
] as const)('preserves local before trash on %s', async (scenario) => {
  const f = await setup()
  const trash = vi.spyOn(f.files, 'trashPath')
  try {
    let release!: () => void
    const waiting = new Promise<void>((r) => {
      release = r
    })
    f.server.commit.mockImplementationOnce(() => {
      const item = [...f.server.files.values()][0]
      if (scenario === 'md5') item.md5Checksum = '0'.repeat(32)
      if (scenario === 'missing') delete item.md5Checksum
      if (scenario === 'changed') writeFileSync(f.path, 'other')
      if (scenario === 'link') {
        renameSync(f.path, f.path + '.bak')
        symlinkSync(f.path + '.bak', f.path)
      }
      return undefined
    })
    if (scenario === 'lastChange')
      f.saved.mockImplementationOnce(async () => {
        renameSync(f.path, f.path + '.old')
        writeFileSync(f.path, 'movie')
        return true
      })
    if (scenario === 'duplicate')
      f.saved.mockImplementationOnce(async () => {
        const item = [...f.server.files.values()][0]
        f.server.files.set('duplicate', { ...item, id: 'duplicate' })
        return true
      })
    if (scenario === 'lastVersion')
      f.saved.mockImplementationOnce(async () => {
        const item = [...f.server.files.values()][0]
        item.version = '999'
        return true
      })
    if (scenario === 'dirty') f.saved.mockResolvedValue(false)
    if (scenario === 'offline')
      f.server.put.mockImplementationOnce(() => {
        throw Error('offline')
      })
    if (scenario === 'cancel' || scenario === 'disconnect')
      f.saved.mockImplementationOnce(async () => {
        await waiting
        return true
      })
    const id = await move(f)
    if (scenario === 'cancel' || scenario === 'disconnect') {
      await vi.waitFor(() => expect(f.saved).toHaveBeenCalledOnce())
      const stop =
        scenario === 'cancel'
          ? f.send({ action: 'control', operation: 'cancel', taskId: id })
          : f.service.manage({ ...f.target(), action: 'disconnect' })
      await new Promise((r) => setImmediate(r))
      release()
      expect(await stop).toMatchObject({ ok: true })
    } else await f.wait(id, scenario === 'offline' ? 'paused' : 'needs_verification')
    await f.service.stop()
    expect(trash).not.toHaveBeenCalled()
    expect(shell.trashItem).not.toHaveBeenCalled()
    expect(readFileSync(f.path, 'utf8')).toBe(scenario === 'changed' ? 'other' : 'movie')
  } finally {
    await f.close()
  }
})
it('reverifies a retained original after OS rejection without another upload', async () => {
  const f = await setup()
  try {
    vi.mocked(shell.trashItem).mockRejectedValueOnce(Error('failed'))
    const id = await move(f)
    expect(await f.wait(id, 'needs_verification')).toMatchObject({
      reason: 'trash_failed',
      localTrash: 'retained',
    })
    expect(await f.send({ action: 'control', operation: 'resume', taskId: id })).toMatchObject({
      ok: true,
    })
    await f.wait(id, 'done')
    expect(f.server.put).toHaveBeenCalledOnce()
  } finally {
    await f.close()
  }
})
it.each([true, false])('never replays trash_pending with original present=%s', async (present) => {
  const f = await setup()
  let again: CloudStorageService | undefined
  try {
    vi.mocked(shell.trashItem).mockImplementationOnce(async () => {
      expect(f.service.queue.list()[0].state).toBe('trash_pending')
      if (!present) renameSync(f.path, f.path + '.trash')
    })
    const id = await move(f)
    const done = await f.wait(id, 'done')
    expect(done).toMatchObject({
      localTrash: 'moved',
      verified: true,
      observedFreeBytes: expect.any(String),
    })
    await f.service.stop()
    const db = new StorageStore(f.directory)
    try {
      db.write({ ...done, state: 'trash_pending', localTrash: 'pending' }, done.attempt)
    } finally {
      db.close()
    }
    again = new CloudStorageService(f.directory, f.credentials, vi.fn(), f.files, f.saved)
    expect(await f.wait(id, 'needs_verification', again)).toMatchObject({
      reason: 'trash_uncertain',
      localTrash: present ? 'retained' : 'unknown',
    })
    expect(
      await f.send({ action: 'control', operation: 'resume', taskId: id }, again),
    ).toMatchObject({ ok: false })
    expect(shell.trashItem).toHaveBeenCalledOnce()
  } finally {
    await again?.stop()
    await f.close()
  }
})
it('checks version and capability, PATCHes only trashed once and reads back', async () => {
  const f = await setup()
  try {
    const { fileId, version } = await f.wait(await f.start(), 'done')
    const trash = (v = version!) =>
      f.service.trash({ action: 'trash', fileId: fileId!, version: v }, f.service.revision, f.scope)
    expect(await trash('999')).toMatchObject({ ok: false, code: 'conflict' })
    const item = f.server.files.get(fileId!)!
    item.capabilities!.canTrash = false
    expect(await trash()).toMatchObject({ ok: false, code: 'forbidden' })
    item.capabilities!.canTrash = true
    for (let i = 0; i < 2; i++)
      expect(await trash()).toMatchObject({ ok: true, files: [{ trashed: true }] })
    expect(f.server.request.mock.calls.filter(([, o]) => o?.method === 'PATCH')).toHaveLength(1)
    expect(f.server.request.mock.calls.some(([, o]) => o?.method === 'DELETE')).toBe(false)
    expect(f.service.queue.list()[0].verified).toBe(false)
    expect(shell.trashItem).not.toHaveBeenCalled()
  } finally {
    await f.close()
  }
})

it.runIf(process.platform === 'darwin')(
  'retains a single file with a real resource fork',
  async () => {
    const f = await setup()
    try {
      writeFileSync(f.path + '/..namedfork/rsrc', 'resource')
      const job = await f.wait(await move(f), 'done')
      expect(job).toMatchObject({ verified: true, localTrash: 'retained', reason: 'metadata' })
      expect(shell.trashItem).not.toHaveBeenCalled()
      expect(readFileSync(f.path + '/..namedfork/rsrc', 'utf8')).toBe('resource')
    } finally {
      await f.close()
    }
  },
)
