import { createServer } from 'node:http'
import { once } from 'node:events'
import { describe, expect, it } from 'vitest'
import { companyWorkspaceIpcContracts as ipc } from '../../shared/company-workspace/company-workspace-contract'
import { probeLocalDashboard } from './company-dashboards'

const scope = { workspaceRef: { kind: 'local', path: '/test' }, month: '2026-12' }
const fields = {
  name: '服务',
  primaryUrl: 'http://localhost:3000',
  primaryLabel: '主站',
  pinned: true,
}
describe('company dashboard boundaries', () => {
  it.each([
    'javascript:alert(1)',
    'file:///tmp/test',
    'https://alice@example.org',
    'http://alice:pwd@127.0.0.1',
    'https://',
    '/test',
  ])('rejects invalid primary and fallback %s', (url) => {
    for (const key of ['primaryUrl', 'fallbackUrl'])
      expect(() =>
        ipc.createDashboard.parseArgs([{ ...scope, fields: { ...fields, [key]: url } }]),
      ).toThrow()
  })
  it.each(['pwd\n', '\rcd', 'a\tb', 'a\x00', 'x\u2028x', 'x'.repeat(513)])(
    'rejects unsafe command %#',
    (startHint) => {
      expect(() =>
        ipc.createDashboard.parseArgs([{ ...scope, fields: { ...fields, startHint } }]),
      ).toThrow()
    },
  )
  it('accepts only an id and scope for a probe', () => {
    const target = { ...scope, id: crypto.randomUUID() }
    expect(ipc.probeDashboard.parseArgs([target])).toEqual([target])
    expect(() => ipc.probeDashboard.parseArgs([{ ...target, url: fields.primaryUrl }])).toThrow()
  })
  it.each([
    'http://127.0.0.1.example.org',
    'http://localhost.example.org',
    'https://[::2]',
    'http://192.168.1.1',
    'http://0.0.0.0',
  ])('skips non-loopback %s', async (url) => {
    expect(await probeLocalDashboard(url)).toBe('unchecked')
  })
  it('uses credential-free HEAD, accepts errors, refuses redirects and times out', async () => {
    const paths: string[] = []
    const server = createServer((req, res) => {
      paths.push(req.url!)
      expect(req.method).toBe('HEAD')
      expect(req.headers.cookie).toBeUndefined()
      expect(req.headers.authorization).toBeUndefined()
      if (req.url === '/hang') return
      res.writeHead(req.url === '/login' ? 302 : 503, {
        Location: '/redirect',
        'Set-Cookie': 't=1',
      })
      res.end()
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error()
    const root = 'http://127.0.0.1:' + address.port
    try {
      expect(await probeLocalDashboard(root + '/login')).toBe('reachable')
      expect(await probeLocalDashboard(root.replace('127.0.0.1', 'localhost') + '/error')).toBe(
        'reachable',
      )
      expect(await probeLocalDashboard(root + '/hang')).toBe('offline')
      expect(paths).toEqual(['/login', '/error', '/hang'])
    } finally {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    }
    expect(await probeLocalDashboard(root)).toBe('offline')
  })
})

it('原网址看板仍按旧字段读取，保留备用地址、账号和手动启动提示', async () => {
  const { readDashboard } = await import('./company-dashboards')
  const old = {
    ...fields,
    id: crypto.randomUUID(),
    fallbackUrl: 'https://example.org',
    fallbackLabel: '只读',
    webAccountId: 'account',
    startHint: 'node server.js',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  }
  expect(readDashboard({ ...old, pinned: 1 })).toEqual(old)
  expect(readDashboard({ ...old, pinned: 0 })).toEqual({ ...old, pinned: false })
})
