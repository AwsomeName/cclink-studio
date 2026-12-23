import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { McpDirectory } from './directory'
import { directoryListing, encodeSnapshot } from '../../shared/mcp-directory'

vi.mock('electron', () => ({ app: {} }))
let dir: string
let file: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'studio-directory-'))
  file = join(dir, 'index')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const server = {
  name: 'io.example/test',
  title: 'Code Search',
  repository: { url: 'https://github.com/example/test.git' },
  remotes: [
    {
      type: 'streamable-http',
      url: 'https://example.org/mcp',
      headers: [{ name: 'Authorization', isRequired: true, value: 'do-not-cache' }],
    },
  ],
}
const data = Buffer.from(
  encodeSnapshot({
    schema: 1,
    updated: '2026-01-01T00:00:00Z',
    servers: Array.from({ length: 65 }, (_, i) => ({ ...server, name: server.name + i })),
  }),
)
const local = { kind: 'local', query: 'code example', offset: 0 } as const

it('keeps ordinary lookups local, deduplicates refreshes, pages the cache and survives restart', async () => {
  const request = vi.fn(async () => data)
  const directory = new McpDirectory(file, request)
  expect((await directory.query(local)).total).toBe(0)
  expect(request).not.toHaveBeenCalled()
  await Promise.all([directory.query({ kind: 'refresh' }), directory.query({ kind: 'refresh' })])
  expect(request).toHaveBeenCalledTimes(1)
  expect((await directory.query(local)).items).toHaveLength(60)
  const restart = new McpDirectory(file, request)
  expect((await restart.query({ ...local, offset: 60 })).items).toHaveLength(5)
  expect((await restart.query({ ...local, category: '数据' })).total).toBe(0)
  expect((await restart.query({ kind: 'refresh' })).total).toBe(65)
  expect(request).toHaveBeenCalledTimes(1)
})
it('retains the last good snapshot after malformed, truncated or unavailable updates', async () => {
  await writeFile(file, data)
  await utimes(file, 1, 1)
  for (const next of [
    Buffer.from('{}'),
    Buffer.from('{"schema":1,"updated":"2026-01-02","servers":[{"name":"io.example/one"}]}'),
    undefined,
  ]) {
    const directory = new McpDirectory(file, async () => {
      if (!next) throw Error('offline')
      return next
    })
    expect((await directory.query({ kind: 'refresh' })).warning).toContain('保留')
    expect((await directory.query(local)).total).toBe(65)
    expect(await readFile(file)).toEqual(data)
  }
})
it('uses the GitHub MCP endpoint only on explicit request, encodes text and strips values', async () => {
  const request = vi.fn(async (_url: URL) =>
    Buffer.from(
      JSON.stringify({
        servers: [
          { server },
          {
            server: { name: 'io.test/deleted' },
            _meta: { 'io.modelcontextprotocol.registry/official': { status: 'deleted' } },
          },
        ],
        metadata: { nextCursor: 'a&b' },
      }),
    ),
  )
  const directory = new McpDirectory(file, request)
  const input = { kind: 'github', query: 'a & b', cursor: 'a&b' } as const
  const result = await directory.query(input)
  expect(result).toMatchObject({
    items: [
      {
        repo: 'example/test',
        source: 'github',
        options: [{ transport: 'http', required: ['Authorization'] }],
      },
    ],
    cursor: 'a&b',
  })
  expect(JSON.stringify(result)).not.toContain('do-not-cache')
  await directory.query(input)
  expect(request).toHaveBeenCalledTimes(1)
  const url = request.mock.calls[0][0]
  expect(url.origin + url.pathname).toBe('https://api.mcp.github.com/v0.1/servers')
  expect(url.searchParams.get('search')).toBe('a & b')
  expect(url.searchParams.get('cursor')).toBe('a&b')
})

it('accepts only static HTTPS addresses and pinned package specs, never custom launch instructions', () => {
  const pkg = {
    registryType: 'npm',
    identifier: '@example/test',
    version: '1.2.3',
    transport: { type: 'stdio' },
  }
  const entry = directoryListing(
    {
      ...server,
      remotes: [
        'http://example.org',
        'https://a:b@example.org',
        'https://{id}.example.org',
        'https://example.org/?key=abc',
        'https://127.0.0.1/',
      ].map((url) => ({ type: 'sse', url })),
      packages: [
        pkg,
        { ...pkg, identifier: '--flag' },
        { ...pkg, version: 'latest' },
        { ...pkg, registryBaseUrl: 'https://custom.example.org' },
        { ...pkg, runtimeArguments: [{ value: 'arbitrary' }] },
        { ...pkg, registryType: 'pypi', identifier: 'example' },
      ],
    },
    'official',
  )!
  expect(entry.options).toMatchObject([
    { command: 'npx', args: ['-y', '@example/test@1.2.3'] },
    { blocked: expect.any(String) },
    { command: 'uvx', args: ['example==1.2.3'] },
  ])
  expect(JSON.stringify(entry)).not.toContain('arbitrary')
})
