import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isRegisteredSite } from '../../shared/registered-application'
import { customRequestSchema } from '../../shared/ipc/personal-app-contract'
import { isLocalSiteContents, LocalSites, type LocalSiteTarget } from './local-site'

const handlers = vi.hoisted(() => new Map<string, (req: Request) => Promise<Response>>())
vi.mock('electron', () => ({
  session: {
    fromPartition: () => ({
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      webRequest: { onBeforeRequest: vi.fn() },
      clearStorageData: vi.fn(async () => {}),
      protocol: {
        handle: (name: string, handler: (req: Request) => Promise<Response>) =>
          handlers.set(name, handler),
        unhandle: (name: string) => handlers.delete(name),
      },
    }),
  },
}))
describe('local application page', () => {
  const sites = new LocalSites()
  const target: LocalSiteTarget = {
    pid: 100,
    port: 12345,
    root: '/demo',
    verify: vi.fn(async () => {}),
    valid: () => true,
  }
  afterEach(() => {
    sites.dispose()
    handlers.clear()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })
  it('does not accept renderer-provided service URLs or revisionless confirmation', () => {
    const input = {
      action: 'applicationConnect',
      workspacePath: '/demo',
      instance: 'a37cdc56-9a86-4b01-a1cb-bff4c65b120f',
    }
    expect(customRequestSchema.safeParse(input).success).toBe(false)
    const approved = { ...input, revision: 'a'.repeat(64) }
    expect(customRequestSchema.safeParse(approved).success).toBe(true)
    expect(customRequestSchema.safeParse({ ...approved, url: 'https://example.org' }).success).toBe(
      false,
    )
  })
  it('fails closed across workspaces and on reuse or restored history', async () => {
    const url = sites.grant(target)
    expect(isRegisteredSite(url)).toBe(true)
    expect(isRegisteredSite(url.replace('.invalid/', '.invalid.example.org/'))).toBe(false)
    for (const root of ['/another', '/demo']) {
      const lease = sites.take(url, root)!
      expect((await handlers.get('https')!(new Request(url))).status).toBe(503)
      lease.dispose()
    }
    expect(target.verify).not.toHaveBeenCalled()
  })
  it('keeps the screenshot restriction on a management view while its URL is blank', () => {
    const lease = sites.take(sites.grant(target), target.root)!
    const wc = { getURL: () => 'about:blank', setWindowOpenHandler: vi.fn(), on: vi.fn() } as never
    expect(isLocalSiteContents(wc)).toBe(false)
    lease.attach(wc)
    expect(isLocalSiteContents(wc)).toBe(true)
    lease.dispose()
    expect(isLocalSiteContents(wc)).toBe(true)
  })
  it('clears only the attached management tab when its process stops', async () => {
    for (const disposed of [false, true]) {
      const stop = new AbortController()
      const url = sites.grant({
        ...target,
        stopped: stop.signal,
        valid: () => !stop.signal.aborted,
      })
      const lease = sites.take(url, target.root)!
      const loadURL = vi.fn(async () => {})
      lease.attach({
        loadURL,
        isDestroyed: () => false,
        setWindowOpenHandler: vi.fn(),
        on: vi.fn(),
      } as never)
      if (disposed) lease.dispose()
      stop.abort()
      if (disposed) expect(loadURL).not.toHaveBeenCalled()
      else {
        expect(loadURL).toHaveBeenCalledExactlyOnceWith(url)
        expect((await handlers.get('https')!(new Request(url))).status).toBe(503)
        lease.dispose()
      }
    }
  })
  it('rejects other origins, expired grants and changed workspace generations', async () => {
    vi.useFakeTimers()
    const expired = sites.grant(target)
    vi.advanceTimersByTime(31000)
    for (const url of [expired, sites.grant({ ...target, valid: () => false })]) {
      const lease = sites.take(url, target.root)!
      expect((await handlers.get('https')!(new Request(url))).status).toBe(503)
      lease.dispose()
    }
    const live = sites.take(sites.grant(target), target.root)!
    expect((await handlers.get('https')!(new Request('https://example.org/'))).status).toBe(503)
    expect(target.verify).not.toHaveBeenCalled()
    live.dispose()
  })
})
it.skipIf(process.platform !== 'darwin')(
  'keeps HttpOnly cookies per opted-in view and refuses a different peer',
  async () => {
    const { createServer } = await import('node:http')
    const server = createServer((q, r) => {
      if (q.url === '/login') r.setHeader('Set-Cookie', 'sid=test; Path=/; HttpOnly')
      if (q.url === '/go') {
        r.writeHead(302, { Location: 'http://' + q.headers.host + '/home?a=1' })
        return r.end()
      }
      if (q.url === '/away') {
        r.writeHead(302, { Location: '//example.org/x' })
        return r.end()
      }
      if (q.url === '/csrf') return r.end(q.headers['x-csrf-token'] || 'none')
      r.end(q.headers.cookie || 'guest')
    }).listen(0, '127.0.0.1')
    const sites = new LocalSites()
    try {
      await once(server, 'listening')
      const port = (server.address() as { port: number }).port
      for (const cookies of [true, undefined, true] as const) {
        const url = sites.grant({
          root: '/fixture',
          pid: process.pid,
          port,
          cookies,
          valid: () => true,
          verify: async () => {},
        })
        const lease = sites.take(url, '/fixture')!
        const call = (path: string) =>
          handlers.get('https')!(new Request(url + path)).then((r) => r.text())
        expect(await call('login')).toBe('guest')
        expect(await call('')).toBe(cookies ? 'sid=test' : 'guest')
        const get = handlers.get('https')!
        const csrf = await get(new Request(url + 'csrf', { headers: { 'x-csrf-token': 't' } }))
        expect(await csrf.text()).toBe(cookies ? 't' : 'none')
        const go = await get(new Request(url + 'go'))
        expect(go.headers.get('location')).toBe(cookies ? url + 'home?a=1' : null)
        expect((await get(new Request(url + 'away'))).headers.get('location')).toBeNull()
        lease.dispose()
      }
      const wrong = sites.grant({
        root: '/fixture',
        pid: process.ppid,
        port,
        cookies: true,
        valid: () => true,
        verify: async () => {},
      })
      const lease = sites.take(wrong, '/fixture')!
      expect((await handlers.get('https')!(new Request(wrong))).status).toBe(503)
      lease.dispose()
    } finally {
      sites.dispose()
      server.close()
    }
  },
)
