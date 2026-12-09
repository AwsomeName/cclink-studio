import { expect, it, vi } from 'vitest'
import { CodexHostMedia, PREVIEW_CHUNK } from './codexhost-media'

it('streams only requested verified ranges, with bounded reads and revocation', async () => {
  const registry = new CodexHostMedia()
  const size = PREVIEW_CHUNK + 10
  const read = vi.fn(async ({ length }: { offset: number; length: number }) =>
    Buffer.alloc(length, 7),
  )
  const { id, url } = registry.open('machine', 12, size, 'audio/wav', read)
  const request = (range: string) =>
    registry.respond(new Request(url, { headers: { Range: range } }))
  const response = request('bytes=1-')
  expect(response.status).toBe(206)
  expect(response.headers.get('Content-Range')).toBe(`bytes 1-${size - 1}/${size}`)
  expect(read).not.toHaveBeenCalled()
  expect((await response.arrayBuffer()).byteLength).toBe(size - 1)
  expect(read.mock.calls.flat()).toEqual([
    { offset: 1, length: PREVIEW_CHUNK },
    { offset: PREVIEW_CHUNK + 1, length: 9 },
  ])
  expect((await request('bytes=-3').arrayBuffer()).byteLength).toBe(3)
  for (const range of ['bytes=3-1', 'bytes=-0', 'bytes=10000000-', 'bytes=0-2,5-6'])
    expect(request(range).status).toBe(416)
  expect(registry.respond(new Request(url + '/file')).status).toBe(404)
  const pending = request('bytes=0-3')
  registry.close(11, id)
  expect(request('bytes=0-0').status).toBe(206)
  registry.close(12, id)
  expect(request('bytes=0-0').status).toBe(404)
  await expect(pending.arrayBuffer()).rejects.toThrow()
})
