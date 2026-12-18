import { afterEach, expect, it, vi } from 'vitest'
import { AssetUnavailable, downloadReleaseAsset } from './github-release-asset'

const input = {
  publisher: 'example/app',
  release: 'v1',
  repositoryId: 12,
  name: 'service.gz',
  bytes: 3,
}
const download = () => downloadReleaseAsset(input, 'private', new AbortController().signal)
function responses(location = 'https://release-assets.githubusercontent.com/one', size = 3) {
  const fetcher = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetcher)
  return fetcher
    .mockResolvedValueOnce(Response.json({ id: 12, full_name: 'Example/App' }))
    .mockResolvedValueOnce(
      Response.json({
        tag_name: 'v1',
        draft: false,
        assets: [{ id: 1, name: 'service.gz', size }],
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
}
afterEach(() => vi.unstubAllGlobals())
it('uses a token only on the API, never on the asset host', async () => {
  const calls = responses().mockResolvedValueOnce(new Response('abc'))
  expect((await download()).toString()).toBe('abc')
  expect(
    calls.mock.calls.map(([url, init]) => [
      new URL(String(url)).hostname,
      new Headers(init?.headers).get('Authorization'),
      init?.redirect,
    ]),
  ).toEqual([
    ...Array(3).fill(['api.github.com', 'Bearer private', 'manual']),
    ['release-assets.githubusercontent.com', null, 'manual'],
  ])
})
it.each([
  'https://example.net/',
  'http://release-assets.githubusercontent.com/a',
  'https://release-assets.githubusercontent.com.evil.invalid/path',
  'https://x:y@release-assets.githubusercontent.com/',
])('refuses unexpected destination %s', async (url) => {
  const calls = responses(url)
  await expect(download()).rejects.toBeInstanceOf(AssetUnavailable)
  expect(calls).toHaveBeenCalledTimes(3)
})
it('rejects a replaced repository before resolving the release', async () => {
  const calls = responses()
  await expect(
    downloadReleaseAsset({ ...input, repositoryId: 13 }, undefined, new AbortController().signal),
  ).rejects.toBeInstanceOf(AssetUnavailable)
  expect(calls).toHaveBeenCalledTimes(1)
})
it.each(['ab', 'abcd'])('rejects truncated and oversized streams', async (body) => {
  responses().mockResolvedValueOnce(new Response(body))
  await expect(download()).rejects.toBeInstanceOf(AssetUnavailable)
})

it('validates each range and assembles by offset, without forwarding credentials', async () => {
  const chunk = 2 * 1024 * 1024
  const bytes = 2 * chunk + 7
  const seen: number[] = []
  const calls = responses(undefined, bytes).mockImplementation(async (_, options) => {
    const headers = new Headers(options?.headers)
    expect(headers.has('authorization')).toBe(false)
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(headers.get('range')!)!
    const start = Number(a),
      end = Number(b)
    if (start === chunk) await new Promise((resolve) => setTimeout(resolve, 10))
    return new Response(new Uint8Array(end - start + 1).fill(1 + start / chunk), {
      status: 206,
      headers: { 'Content-Range': 'bytes ' + a + '-' + b + '/' + bytes },
    })
  })
  const data = await downloadReleaseAsset(
    { ...input, bytes, progress: (n) => seen.push(n) },
    'private',
    new AbortController().signal,
  )
  expect(calls).toHaveBeenCalledTimes(6)
  expect([data[0], data[chunk], data[bytes - 1]]).toEqual([1, 2, 3])
  expect(seen.at(-1)).toBe(bytes)
})
it('rejects a mismatched Content-Range', async () => {
  const bytes = 2 * 1024 * 1024 + 1
  responses(undefined, bytes).mockImplementation(
    async () =>
      new Response('x', { status: 206, headers: { 'Content-Range': 'bytes 1-1/' + bytes } }),
  )
  await expect(
    downloadReleaseAsset({ ...input, bytes }, undefined, new AbortController().signal),
  ).rejects.toBeInstanceOf(AssetUnavailable)
})
