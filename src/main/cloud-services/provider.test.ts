import { afterEach, expect, it, vi } from 'vitest'
import { request, Cloudflare } from './provider'
const url = 'https://api.cloudflare.com/client/v4/accounts/' + 'a'.repeat(32) + '/test'
afterEach(() => {
  vi.unstubAllGlobals()
})
it('sends a bodyless DELETE', async () => {
  const send = vi.fn(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', send)
  await request(url, 'secret', undefined, { method: 'DELETE' })
  expect(send).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'DELETE' }))
})
it.each([7069, '7069', null])('keeps only numeric error codes and backoff for %s', async (code) => {
  vi.stubGlobal('fetch', async () =>
    Response.json(
      { errors: [{ code, message: 'secret body' }] },
      { status: 429, headers: { 'Retry-After': '23' } },
    ),
  )
  const err = await request(url, 'secret').catch((e) => e)
  expect(err).toMatchObject({
    code: 'http-429',
    codes: code === 7069 ? [7069] : [],
    retryAfterMs: 23000,
  })
  expect(JSON.stringify(err) + String(err)).not.toMatch(/secret|body/)
})

it('verifies AI Search alone without exporting instances as project resources', async () => {
  vi.stubGlobal('fetch', async (url: string) =>
    url.endsWith('ai-search/namespaces/default/instances?page=1&per_page=1')
      ? Response.json({ success: true, result: [{ id: 'example' }] })
      : new Response(null, { status: 403 }),
  )
  expect(await new Cloudflare('a'.repeat(32), 'secret').discover(true)).toMatchObject({
    resources: [],
    access: ['AISearch'],
  })
})
