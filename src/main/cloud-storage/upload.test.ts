import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setup, md5 } from './transfer.test-support'
import { chunkSize } from './upload'
import { sessionUri, send } from './google/transfer-http'
import { prefix } from './job'
afterEach(() => {
  vi.unstubAllGlobals()
})
it.each([0, chunkSize, chunkSize + 1])(
  'uploads %i bytes, registers before URI and checkpoints before data',
  async (size) => {
    const f = await setup()
    try {
      const content = Buffer.alloc(size, 4)
      writeFileSync(f.path, content)
      const set = f.credentials.setCredential.bind(f.credentials)
      const events: string[] = []
      vi.spyOn(f.credentials, 'setCredential').mockImplementation((input) => {
        const j = f.service.queue.lookup(input.id.slice(prefix.length))
        events.push(j.fileId && !j.credentialRef ? 'registered' : 'invalid')
        return set(input)
      })
      const id = await f.start()
      f.server.put.mockImplementation(() => {
        const ref = prefix + id
        events.push(
          f.service.queue.lookup(id).credentialRef === ref &&
            f.credentials.resolveCredential(ref)?.uri
            ? 'bound'
            : 'invalid',
        )
        return undefined
      })
      const j = await f.wait(id, 'done')
      expect(j).toMatchObject({ verified: true, offset: size, md5: md5(content) })
      expect(events).toEqual(['registered', 'bound', ...(size > chunkSize ? ['bound'] : [])])
      expect(f.credentials.resolveCredential(prefix + id)).toBeNull()
      expect(readFileSync(join(f.directory, 'storage.sqlite')).includes('sentinel-session')).toBe(
        false,
      )
      expect(JSON.stringify(await f.service.query({ action: 'transfers' }))).not.toContain(
        'sentinel-session',
      )
      expect(readFileSync(f.path).equals(content)).toBe(true)
    } finally {
      await f.close()
    }
  },
)
it('reads back a lost final commit without a second create', async () => {
  const f = await setup()
  try {
    f.server.commit.mockImplementationOnce(() => {
      throw Error('dropped')
    })
    await f.wait(await f.start(), 'done')
    expect(f.server.sessions.size).toBe(1)
  } finally {
    await f.close()
  }
})
it('will not certify corrupt bytes', async () => {
  const f = await setup()
  try {
    f.server.commit.mockImplementationOnce(() => {
      ;[...f.server.files.values()][0].md5Checksum = '0'.repeat(32)
      return undefined
    })
    expect(await f.wait(await f.start(), 'needs_verification')).toMatchObject({
      verified: false,
      reason: 'checksum',
    })
  } finally {
    await f.close()
  }
})
it('allows only Google upload locations, treats absent Range as zero, trusts the server offset', async () => {
  const url = 'https://www.googleapis.com/upload/drive/v3/files?upload_id=test'
  for (const unsafe of [
    url.replace('https', 'http'),
    url + '&access_token=sentinel-access',
    url + '&upload_id=second',
    url.replace('com', 'com.evil.test'),
    url.replace('/upload', '/other'),
    url.replace('www', 'foo@www'),
  ])
    expect(() => sessionUri(unsafe)).toThrow()
  for (const [value, offset] of [
    ['', 0],
    ['bytes=0-1', 2],
    ['bytes=0-6', 7],
  ] as const) {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(null, { status: 308, headers: value ? { Range: value } : {} }),
        ),
    )
    expect(await send('token', new AbortController().signal, url, 8, 4)).toBe(offset)
  }
})
