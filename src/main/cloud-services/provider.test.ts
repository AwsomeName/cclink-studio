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
it.each([401, 403, 404, 429])(
  'keeps ambiguous HTTP %i and malformed responses separate from explicit scope refusal',
  async (status) => {
    const send = vi.fn(async (url: string, init: RequestInit) => {
      expect(init.method).toBe('GET')
      if (url.endsWith('/workers/scripts')) return Response.json({ success: true, result: [] })
      if (url.endsWith('/access/organizations'))
        return Response.json({
          success: true,
          result: { auth_domain: 'team.cloudflareaccess.com' },
        })
      if (url.includes('/access/apps'))
        return new Response('private', {
          status: 403,
          headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' },
        })
      if (url.includes('/d1/')) return Response.json({ success: true, result: 'private' })
      return new Response('private', { status })
    })
    vi.stubGlobal('fetch', send)
    const client = new Cloudflare('a'.repeat(32), 'secret')
    const result = await client.discover(true)
    expect(send).toHaveBeenCalledTimes(6)
    expect(result).toMatchObject({
      access: ['Worker'],
      checks: {
        AISearch: 'unknown',
        Worker: 'readable',
        Pages: 'unknown',
        D1: 'unknown',
        accessOrg: 'readable',
        accessApps: 'denied',
      },
    })
    expect(JSON.stringify(result)).not.toMatch(/secret|private/)
    send.mockClear()
    expect(await client.discover()).not.toHaveProperty('checks')
    expect(send).toHaveBeenCalledTimes(4)
  },
)
