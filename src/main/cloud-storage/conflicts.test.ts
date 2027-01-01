import { afterEach, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { setup } from './transfer.test-support'
afterEach(() => {
  vi.unstubAllGlobals()
})
it('updates one writable id, skips without verification and pins a timestamped copy', async () => {
  const f = await setup()
  try {
    const first = await f.wait(await f.start(), 'done')
    writeFileSync(f.path, 'replacement')
    const next = await f.wait(await f.start(), 'done')
    expect(next.fileId).toBe(first.fileId)
    expect(next.version).toBe('2')
    expect(f.server.request.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true)
    expect(await f.wait(await f.start('skip'), 'skipped')).toMatchObject({
      verified: false,
      committed: false,
    })
    const copy = await f.wait(await f.start('copy'), 'done')
    expect(copy.name).toMatch(/^film-.*\.mp4$/)
    expect(f.server.files.size).toBe(2)
    const duplicate = { ...f.server.files.get(first.fileId!)!, id: 'duplicate' }
    f.server.files.set('duplicate', duplicate)
    await expect(f.start()).rejects.toThrow('conflict')
    await expect(f.start('skip')).rejects.toThrow('conflict')
  } finally {
    await f.close()
  }
})
it('detects a second machine creating the same name at commit', async () => {
  const f = await setup()
  try {
    f.server.commit.mockImplementationOnce(() => {
      f.server.files.set('other', { ...[...f.server.files.values()][0], id: 'other' })
      return undefined
    })
    expect(await f.wait(await f.start(), 'needs_verification')).toMatchObject({
      reason: 'conflict',
    })
  } finally {
    await f.close()
  }
})

it('stops before the last update chunk if another client changed the version', async () => {
  const f = await setup()
  try {
    const first = await f.wait(await f.start(), 'done')
    writeFileSync(f.path, Buffer.alloc(16777217, 7))
    f.server.put.mockImplementationOnce(() => {
      f.server.files.get(first.fileId!)!.version = '99'
      return undefined
    })
    const next = await f.wait(await f.start(), 'blocked')
    expect(next).toMatchObject({ reason: 'conflict', verified: false, localTrash: 'retained' })
    expect(f.server.put).toHaveBeenCalledTimes(2)
    expect(f.server.files.get(first.fileId!)!.version).toBe('99')
  } finally {
    await f.close()
  }
})
