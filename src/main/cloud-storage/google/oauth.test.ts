import { createHash } from 'node:crypto'
import { afterEach, it, expect, vi } from 'vitest'
import { authorize } from './oauth'
import { client, tokens } from '../fixture.test-support'
const open = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ shell: { openExternal: open } }))
const original = globalThis.fetch
afterEach(() => {
  vi.unstubAllGlobals()
  open.mockReset()
})
it('uses external consent, PKCE S256 and a one-use loopback callback, rejects wrong state and replay', async () => {
  let callback = ''
  let challenge = ''
  open.mockImplementation(async (value: string) => {
    const url = new URL(value)
    expect(url.origin).toBe('https://accounts.google.com')
    const p = url.searchParams
    challenge = p.get('code_challenge')!
    expect(p.get('code_challenge_method')).toBe('S256')
    expect(p.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
    callback = p.get('redirect_uri') + '?code=once&state='
    expect((await original(callback + 'wrong')).status).toBe(400)
    callback += p.get('state')
    await original(callback)
  })
  const send = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('https://oauth2.googleapis.com/token')
    const body = init.body as URLSearchParams
    expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(
      challenge,
    )
    return Response.json(tokens)
  })
  vi.stubGlobal('fetch', send)
  await expect(authorize(client, new AbortController().signal, 2000)).resolves.toMatchObject({
    refresh: tokens.refresh_token,
  })
  await expect(original(callback)).rejects.toThrow()
  expect(send).toHaveBeenCalledOnce()
})
it.each(['cancel', 'timeout', 'open', 'denied', 'missing', 'scope'])(
  'closes listener after %s',
  async (reason) => {
    const controller = new AbortController()
    let callback = ''
    open.mockImplementation(async (value: string) => {
      const p = new URL(value).searchParams
      callback = p.get('redirect_uri') + '?state=' + p.get('state')
      if (reason === 'cancel') controller.abort()
      if (reason === 'open') throw Error('secret')
      if (['missing', 'scope', 'denied'].includes(reason))
        await original(callback + (reason === 'denied' ? '&error=denied' : '&code=a'))
    })
    vi.stubGlobal('fetch', async () =>
      Response.json({
        ...tokens,
        ...(reason === 'missing' ? { refresh_token: undefined } : { scope: 'drive.file' }),
      }),
    )
    await expect(
      authorize(client, controller.signal, reason === 'timeout' ? 100 : 2000),
    ).rejects.toMatchObject({
      code:
        reason === 'cancel'
          ? 'cancelled'
          : reason === 'timeout' || reason === 'scope'
            ? reason
            : 'auth',
    })
    expect(callback).toContain('127.0.0.1')
    await expect(original(callback + '&code=late')).rejects.toThrow()
  },
)
