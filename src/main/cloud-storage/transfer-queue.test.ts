import { it, expect, vi, afterEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { setup } from './transfer.test-support'
import { prefix } from './job'
import { CloudStorageService } from './service'
import { StorageStore } from './store'
afterEach(() => {
  vi.unstubAllGlobals()
})
it.each(['records', 'bytes'])(
  'pauses before sending when credential %s capacity runs out, preserving every byte',
  async (kind) => {
    const f = await setup()
    try {
      const store = JSON.parse(readFileSync(f.file, 'utf8'))
      const serialized = () => JSON.stringify(store, null, 2) + '\n'
      const count = kind === 'bytes' ? 16 : 255
      for (let i = 0; i < count; i++)
        store.records['extension:test:' + i] = {
          kind: 'generic',
          fields: { value: 'x' },
          updatedAt: new Date().toISOString(),
        }
      if (kind === 'bytes') {
        const n = Math.floor((1048576 - Buffer.byteLength(serialized()) - 16) / 16)
        for (let i = 0; i < count; i++)
          store.records['extension:test:' + i].fields.value = 'x'.repeat(n)
      }
      writeFileSync(f.file, serialized())
      await f.credentials.reload()
      const before = readFileSync(f.file)
      expect(await f.wait(await f.start(), 'paused')).toMatchObject({
        reason: 'credential_capacity',
      })
      expect(readFileSync(f.file)).toEqual(before)
      expect(f.server.put).not.toHaveBeenCalled()
    } finally {
      await f.close()
    }
  },
)
it('protects the original database with a single writer and rejects future versions', async () => {
  const f = await setup()
  try {
    expect(() => new StorageStore(f.directory)).toThrow()
    await f.service.stop()
    const path = join(f.directory, 'storage.sqlite')
    const db = new DatabaseSync(path)
    db.exec('PRAGMA user_version=99')
    db.close()
    const before = readFileSync(path)
    expect(() => new StorageStore(f.directory)).toThrow()
    expect(readFileSync(path)).toEqual(before)
  } finally {
    await f.close()
  }
})
it('reconciles orphan sessions and re-probes interrupted uploads with the same task id', async () => {
  const f = await setup()
  let reopened: CloudStorageService | undefined
  try {
    f.server.put.mockImplementationOnce(() => {
      throw Error('offline')
    })
    const id = await f.start()
    await f.wait(id, 'paused')
    await f.service.stop()
    const orphan = prefix + randomUUID()
    await f.credentials.setCredential({ id: orphan, kind: 'generic', fields: { uri: 'orphan' } })
    reopened = new CloudStorageService(f.directory, f.credentials, vi.fn())
    await vi.waitFor(() => expect(f.credentials.resolveCredential(orphan)).toBeNull())
    expect(reopened.queue.lookup(id).state).toBe('paused')
    expect(
      await f.send({ action: 'control', operation: 'resume', taskId: id }, reopened),
    ).toMatchObject({ ok: true, taskId: id })
    await f.wait(id, 'done', reopened)
    expect(f.server.put.mock.calls[1][0]).toBe('bytes */5')
    expect(f.credentials.resolveCredential(prefix + id)).toBeNull()
  } finally {
    await reopened?.stop()
    await f.close()
  }
})
it('deduplicates requests and clears sessions on disconnect or cancellation, refusing stale state', async () => {
  const f = await setup()
  try {
    const request = randomUUID()
    f.server.put.mockImplementation(() => {
      throw Error('offline')
    })
    const id = await f.start('update', 'external', request)
    const paused = await f.wait(id, 'paused')
    expect(await f.start('update', 'external', request)).toBe(id)
    await f.service.queue.control(paused, 'cancel')
    await expect(f.service.queue.control(paused, 'resume')).rejects.toThrow()
    expect(f.credentials.resolveCredential(prefix + id)).toBeNull()
    const second = await f.start()
    await f.wait(second, 'paused')
    await f.service.manage({ ...f.target(), action: 'disconnect' })
    expect(f.credentials.resolveCredential(prefix + second)).toBeNull()
    expect(f.service.queue.lookup(second).credentialRef).toBeUndefined()
    expect(await f.service.query({ action: 'transfers' })).toMatchObject({
      ok: false,
      code: 'not_connected',
    })
  } finally {
    await f.close()
  }
})
it.each([
  [403, 'userRateLimitExceeded', 'retry_wait'],
  [429, '', 'retry_wait'],
  [500, '', 'retry_wait'],
  [403, 'storageQuotaExceeded', 'blocked'],
  [403, 'uploadLimitExceeded', 'quota_paused'],
] as const)('classifies %i %s as %s', async (status, reason, state) => {
  const f = await setup()
  try {
    f.server.put.mockReturnValueOnce(
      Response.json(
        { error: { errors: [{ reason }] } },
        { status, headers: { 'Retry-After': '60' } },
      ),
    )
    const j = await f.wait(await f.start(), state)
    if (state === 'retry_wait') expect(j.retryAt).toBeGreaterThan(Date.now() + 50000)
    if (state === 'quota_paused') {
      const another = f.service.queue.lookup(await f.start())
      expect(another).toMatchObject({ state, retryAt: j.retryAt })
      expect(f.server.put).toHaveBeenCalledOnce()
      await f.service.queue.control(j, 'resume')
      expect(await f.wait(j.taskId, 'done')).toMatchObject({ verified: true })
      expect(f.service.queue.lookup(another.taskId)).toMatchObject({
        state: 'paused',
        reason: 'quota_recovered',
      })
      expect(f.service.queue.summary().quotaPaused).toBe(false)
      await f.wait(await f.start('copy'), 'done')
      expect(f.service.queue.lookup(another.taskId).state).toBe('paused')
    }
  } finally {
    await f.close()
  }
})
it('rechecks the source before resuming', async () => {
  const f = await setup()
  try {
    f.server.put.mockImplementationOnce(() => {
      throw Error('offline')
    })
    const id = await f.start()
    const j = await f.wait(id, 'paused')
    writeFileSync(f.path, 'other')
    await f.service.queue.control(j, 'resume')
    expect(await f.wait(id, 'blocked')).toMatchObject({ reason: 'source_changed' })
    expect(f.server.put).toHaveBeenCalledTimes(1)
  } finally {
    await f.close()
  }
})
it('rebuilds a rejected session with the original preallocated id and cleans both URIs', async () => {
  const f = await setup()
  try {
    f.server.put.mockReturnValueOnce(
      new Response(null, { status: 404, headers: { 'Retry-After': '1' } }),
    )
    const id = await f.start()
    const j = await f.wait(id, 'done')
    expect([...f.server.sessions.values()].map((s) => s.id)).toEqual([j.fileId, j.fileId])
    expect(f.credentials.resolveCredential(prefix + id)).toBeNull()
  } finally {
    await f.close()
  }
})
it('records a confirmed cloud commit after local cancellation and rejects delayed progress', async () => {
  const f = await setup()
  try {
    let finish!: (response: Response) => void
    f.server.commit.mockReturnValueOnce(
      new Promise<Response>((r) => {
        finish = r
      }),
    )
    const id = await f.start()
    await vi.waitFor(() => expect(f.server.files.size).toBe(1))
    const stopped = f.service.queue.control(f.service.queue.lookup(id), 'cancel')
    expect(f.service.queue.lookup(id).state).toBe('cancelled')
    finish(Response.json({}))
    expect(await stopped).toMatchObject({ state: 'cancelled', committed: true, verified: false })
    expect(f.credentials.resolveCredential(prefix + id)).toBeNull()
  } finally {
    await f.close()
  }
})
it('recovers a running checkpoint after process loss and auto-probes instead of accepting it as done', async () => {
  const f = await setup()
  let again: CloudStorageService | undefined
  try {
    f.server.put.mockImplementationOnce(() => {
      throw Error('offline')
    })
    const id = await f.start()
    const paused = await f.wait(id, 'paused')
    await f.service.stop()
    const db = new StorageStore(f.directory)
    try {
      db.write({ ...paused, state: 'running', reason: undefined }, paused.attempt)
    } finally {
      db.close()
    }
    again = new CloudStorageService(f.directory, f.credentials, vi.fn())
    expect((await f.wait(id, 'done', again)).attempt).toBeGreaterThan(paused.attempt)
    expect(f.server.put.mock.calls[1][0]).toBe('bytes */5')
    expect(f.server.files.size).toBe(1)
  } finally {
    await again?.stop()
    await f.close()
  }
})
it('reconciles an HTTP 409 by object ID and never repeats a write with uncertain outcome', async () => {
  const f = await setup()
  try {
    f.server.commit.mockReturnValueOnce(new Response(null, { status: 409 }))
    const first = await f.wait(await f.start(), 'done')
    expect(first.verified).toBe(true)
    f.server.put.mockReturnValueOnce(new Response(null, { status: 409 }))
    const next = await f.wait(await f.start('copy'), 'needs_verification')
    await expect(f.service.queue.control(next, 'retry')).rejects.toThrow()
    expect(f.server.put).toHaveBeenCalledTimes(2)
    expect(f.server.files.size).toBe(1)
  } finally {
    await f.close()
  }
})
it('blocks a prepared transfer after account revocation or a remote overwrite before handoff', async () => {
  const f = await setup()
  try {
    const make = () =>
      f.service.prepare(
        { action: 'upload', filePath: f.path, folderId: 'external', requestId: randomUUID() },
        f.scope,
        { rendererId: 1 },
        f.service.revision,
      )
    const pending = await make()
    await f.credentials.reload()
    await expect(pending.apply()).rejects.toThrow()
    expect(f.service.queue.list()).toHaveLength(0)
    const first = await f.wait(await f.start(), 'done')
    const update = await make()
    f.server.files.get(first.fileId!)!.version = '88'
    const blocked = await f.wait((await update.apply()).taskId, 'blocked')
    expect(blocked.reason).toBe('conflict')
    expect(f.server.put).toHaveBeenCalledTimes(1)
  } finally {
    await f.close()
  }
})

it('refuses to redirect a pending dialog to a newly bound project', async () => {
  const f = await setup()
  try {
    const input = {
      action: 'upload' as const,
      requestId: randomUUID(),
      filePath: f.path,
      expectedBinding: 'old-project',
      moveToTrash: true,
    }
    expect(await f.send(input)).toMatchObject({ ok: false, code: 'stale' })
    expect(f.server.request).not.toHaveBeenCalled()
    expect(f.service.queue.list()).toEqual([])
  } finally {
    await f.close()
  }
})
