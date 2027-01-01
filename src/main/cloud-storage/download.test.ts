import { randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'
import {
  existsSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  renameSync,
  readdirSync,
} from 'node:fs'
import { it, expect, vi, afterEach } from 'vitest'
import { setup, md5 } from './transfer.test-support'
import { part } from './download-target'
import { margin } from './disk-budget'
import { CloudStorageService } from './service'
import { validRange } from './download'
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const block = 4 * 1024 * 1024
async function sample(size = 23) {
  const f = await setup()
  const data = Buffer.alloc(size, 5)
  const file = {
    id: 'remote',
    name: 'model.bin',
    mimeType: 'application/octet-stream',
    version: '12',
    parents: ['external'],
    capabilities: { canDownload: true },
    size: String(size),
    md5Checksum: md5(data),
    sha256Checksum: createHash('sha256').update(data).digest('hex'),
  }
  f.server.data.set(file.id, data)
  f.server.files.set(file.id, file)
  const destination = join(f.root, 'weights')
  const output = join(destination, file.name)
  const submit = () =>
    f.send({ action: 'download', requestId: randomUUID(), fileId: file.id, destination: 'weights' })
  async function start() {
    const result = await submit()
    if (!result.ok || !result.taskId) throw Error(JSON.stringify(result))
    return result.taskId
  }
  async function pause() {
    f.server.media.mockImplementationOnce(
      () =>
        new Response(new Uint8Array(data.subarray(0, block)), {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-' + (size - 1) + '/' + size },
        }),
    )
    const id = await start()
    const job = await f.wait(id, 'paused')
    expect(job.offset).toBe(block)
    return job
  }
  return { ...f, data, file, output, destination, submit, start, pause }
}
it('downloads only requested content, checks SHA-256 and MD5 and reuses verified identical local content', async () => {
  const f = await sample()
  try {
    const first = await f.wait(await f.start(), 'done')
    expect(first).toMatchObject({ verified: true, committed: true, localPath: f.output })
    expect(readFileSync(f.output)).toEqual(f.data)
    expect(readdirSync(f.destination)).toEqual(['model.bin'])
    expect((await f.wait(await f.start(), 'done')).message).toContain('复用')
    expect(f.server.media).toHaveBeenCalledTimes(1)
  } finally {
    await f.close()
  }
})
it('rejects insufficient or unknown space without body requests, files or directories', async () => {
  const f = await sample()
  try {
    const budget = f.service.queue.budget
    vi.spyOn(budget as unknown as { capacity: () => Promise<bigint | undefined> }, 'capacity')
      .mockResolvedValueOnce(margin)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(margin + 100n)
      .mockResolvedValue(margin)
    expect(await f.submit()).toMatchObject({
      code: 'no_space',
      space: { required: String(margin + 23n), shortfall: '23' },
    })
    expect(await f.submit()).toMatchObject({ code: 'capacity_unknown' })
    expect(await f.wait(await f.start(), 'paused')).toMatchObject({ reason: 'no_space' })
    expect(f.server.media).not.toHaveBeenCalled()
    expect(existsSync(f.destination)).toBe(false)
  } finally {
    await f.close()
  }
})
it.each([206, 200, 416])(
  'reopens a verified prefix after restart, handles %i without stitching a full response',
  async (status) => {
    const f = await sample(block + 10)
    let again: CloudStorageService | undefined
    try {
      const j = await f.pause()
      await f.service.stop()
      if (status !== 206)
        f.server.media.mockReturnValueOnce(new Response(new Uint8Array(f.data), { status }))
      again = new CloudStorageService(f.directory, f.credentials, vi.fn())
      await new Promise((r) => setTimeout(r, 10))
      await again.queue.control(again.queue.lookup(j.taskId), 'resume')
      await f.wait(j.taskId, 'done', again)
      expect(f.server.media.mock.calls.map((c) => c[1])).toEqual(
        status === 206 ? [0, block] : [0, block, 0],
      )
      expect(readFileSync(f.output).equals(f.data)).toBe(true)
      expect(existsSync(part(j))).toBe(false)
    } finally {
      await again?.stop()
      await f.close()
    }
  },
)
it.each(['wrong range', 'bad digest', 'changed version', 'race', 'missing digest'])(
  'never publishes unverified data: %s',
  async (mode) => {
    const f = await sample()
    try {
      if (mode === 'bad digest') f.file.md5Checksum = '0'.repeat(32)
      if (mode === 'missing digest')
        f.server.files.set(f.file.id, {
          ...f.file,
          md5Checksum: undefined,
          sha256Checksum: undefined,
        })
      f.server.media.mockImplementationOnce(() => {
        if (mode === 'race') writeFileSync(f.output, 'protected')
        if (mode === 'wrong range')
          return new Response('data', {
            status: 206,
            headers: { 'Content-Range': 'bytes 1-22/23' },
          })
        if (mode === 'changed version') f.file.version = '13'
        return undefined
      })
      const j = await f.wait(
        await f.start(),
        mode === 'missing digest' ? 'needs_verification' : 'blocked',
      )
      expect(j.verified).toBe(false)
      if (mode === 'race') expect(readFileSync(f.output, 'utf8')).toBe('protected')
      else expect(existsSync(f.output)).toBe(false)
      await f.service.queue.control(j, 'cancel')
      expect(existsSync(part(j))).toBe(false)
    } finally {
      await f.close()
    }
  },
)
it('blocks link substitution and reports the residue without touching the replacement', async () => {
  const f = await sample(block + 3)
  try {
    const j = await f.pause()
    renameSync(part(j), part(j) + '.old')
    symlinkSync(f.path, part(j))
    const cancelled = await f.service.queue.control(j, 'cancel')
    expect(cancelled.residue).toBe(part(j))
    expect(readFileSync(f.path, 'utf8')).toBe('movie')
    expect(existsSync(part(j))).toBe(true)
  } finally {
    await f.close()
  }
})
it('refuses path names, online documents, version drift and changed prefix bytes', async () => {
  const f = await sample(block + 8)
  try {
    for (const patch of [
      { name: '../secret' },
      { mimeType: 'application/vnd.google-apps.document' },
      { capabilities: { canDownload: false } },
    ]) {
      f.server.files.set(f.file.id, { ...f.file, ...patch })
      expect(await f.submit()).toMatchObject({ ok: false })
    }
    f.server.files.set(f.file.id, f.file)
    const j = await f.pause()
    writeFileSync(part(j), Buffer.alloc(block))
    await f.service.queue.control(j, 'resume')
    expect(await f.wait(j.taskId, 'blocked')).toMatchObject({ reason: 'volume_changed' })
    expect(f.server.media).toHaveBeenCalledTimes(1)
  } finally {
    await f.close()
  }
})
it('uses exact offsets over 4 GiB, refusing compressed or partial responses', () => {
  const j = { offset: 5000000000, size: 5000000010 }
  const headers = { 'Content-Range': 'bytes 5000000000-5000000009/5000000010' }
  expect(validRange(new Response(null, { status: 206, headers }), j)).toBe(true)
  expect(
    validRange(
      new Response(null, { status: 206, headers: { ...headers, 'Content-Encoding': 'gzip' } }),
      j,
    ),
  ).toBe(false)
})
it('invalidates a receipt when its local copy changes and never claims another project', async () => {
  const f = await sample()
  try {
    const taskId = await f.start()
    await f.wait(taskId, 'done')
    const read = () => f.service.query({ action: 'transfers', taskId }, undefined, f.scope)
    expect(await read()).toMatchObject({ transfers: [{ localVerified: true }] })
    writeFileSync(f.output, 'new')
    expect(await read()).toMatchObject({ transfers: [{ localVerified: false }] })
  } finally {
    await f.close()
  }
})
it('pauses before sending a new Range on disk loss and rejects a replaced directory', async () => {
  const f = await sample(block + 4)
  try {
    const first = await f.pause()
    const capacity = vi
      .spyOn(
        f.service.queue.budget as unknown as { capacity: () => Promise<bigint | undefined> },
        'capacity',
      )
      .mockResolvedValueOnce(undefined)
    await f.service.queue.control(first, 'resume')
    const retry = await f.wait(first.taskId, 'paused')
    expect(retry.reason).toBe('capacity_unknown')
    capacity.mockRestore()
    renameSync(f.destination, f.destination + '-removed')
    symlinkSync(f.destination + '-removed', f.destination)
    await f.service.queue.control(retry, 'resume')
    expect(await f.wait(first.taskId, 'blocked')).toMatchObject({ reason: 'volume_changed' })
    expect(f.server.media).toHaveBeenCalledTimes(1)
  } finally {
    await f.close()
  }
})
it('does not remove a foreign file on exclusive-create collision', async () => {
  const f = await sample()
  try {
    const plan = await f.service.prepare(
      { action: 'download', fileId: f.file.id, requestId: randomUUID() },
      f.scope,
      { rendererId: 1 },
      f.service.revision,
    )
    const scratch = part(plan.job)
    writeFileSync(scratch, 'unrelated')
    const j = await plan.apply()
    const stopped = await f.wait(j.taskId, 'blocked')
    await f.service.queue.control(stopped, 'cancel')
    expect(readFileSync(scratch, 'utf8')).toBe('unrelated')
    expect(f.server.media).not.toHaveBeenCalled()
  } finally {
    await f.close()
  }
})
it('rechecks remote version on a 416 and refuses stale content', async () => {
  const f = await sample(block + 5)
  try {
    const j = await f.pause()
    f.server.media.mockImplementationOnce(() => {
      f.file.version = '99'
      return new Response(null, { status: 416 })
    })
    await f.service.queue.control(j, 'resume')
    expect(await f.wait(j.taskId, 'blocked')).toMatchObject({ reason: 'conflict' })
    expect(f.server.media).toHaveBeenCalledTimes(2)
    expect(existsSync(f.output)).toBe(false)
  } finally {
    await f.close()
  }
})

it('restarts a corrupt full download without publishing or looping on the same prefix', async () => {
  const f = await sample()
  try {
    f.server.media.mockReturnValueOnce(new Response(new Uint8Array(f.data.length)))
    const j = await f.wait(await f.start(), 'blocked')
    expect(j).toMatchObject({ reason: 'checksum', offset: 0, verified: false })
    expect(existsSync(f.output)).toBe(false)
    await f.service.queue.control(j, 'retry')
    await f.wait(j.taskId, 'done')
    expect(f.server.media.mock.calls.map((c) => c[1])).toEqual([0, 0])
    expect(readFileSync(f.output)).toEqual(f.data)
    expect(existsSync(part(j))).toBe(false)
  } finally {
    await f.close()
  }
})

it('does not reserve the existing prefix twice when the server ignores Range', async () => {
  const f = await sample(block + 8)
  try {
    const j = await f.pause()
    vi.spyOn(
      f.service.queue.budget as unknown as { capacity: () => Promise<bigint> },
      'capacity',
    ).mockImplementation(async () => margin + BigInt(j.size - readFileSync(part(j)).length))
    f.server.media.mockReturnValueOnce(new Response(new Uint8Array(f.data)))
    await f.service.queue.control(j, 'resume')
    await f.wait(j.taskId, 'done')
    expect(readFileSync(f.output).equals(f.data)).toBe(true)
  } finally {
    await f.close()
  }
})
