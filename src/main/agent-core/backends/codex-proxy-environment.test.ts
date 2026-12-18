import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CodexAppServer,
  codexEnvironment,
  parseScutilProxy,
  withSystemProxy,
} from './codex-app-server'
import { McpToolHost } from '../tools/tool-host'
import { CodexThreadTools } from './codex-thread-tools'

afterEach(() => vi.unstubAllEnvs())

it.each([
  [undefined, undefined],
  ['', ''],
  ['internal.example,localhost', 'other.example, internal.example'],
  ['*', undefined],
])('keeps loopback direct with NO_PROXY=%s and no_proxy=%s', (upper, lower) => {
  vi.stubEnv('NO_PROXY', upper)
  vi.stubEnv('no_proxy', lower)
  const proxyKeys = [
    'HTTP_PROXY',
    'http_proxy',
    'HTTPS_PROXY',
    'https_proxy',
    'ALL_PROXY',
    'all_proxy',
  ]
  for (const key of proxyKeys) vi.stubEnv(key, 'http://proxy.example:7900')

  const env = codexEnvironment()
  const exclusions = env.NO_PROXY?.split(',')
  expect(exclusions).toEqual(expect.arrayContaining(['127.0.0.1', 'localhost', '::1']))
  for (const inherited of [upper, lower]) {
    for (const entry of inherited
      ?.split(',')
      .map((value) => value.trim())
      .filter(Boolean) ?? [])
      expect(exclusions).toContain(entry)
  }
  expect(env.no_proxy).toBe(env.NO_PROXY)
  expect(new Set(exclusions).size).toBe(exclusions?.length)
  for (const key of proxyKeys) expect(env[key]).toBe('http://proxy.example:7900')
  expect(process.env.NO_PROXY).toBe(upper)
  expect(process.env.no_proxy).toBe(lower)
})

// Real app-server + ToolHost handshake, without a model turn or model quota use.
describe.skipIf(process.env.CCLINK_CODEX_REAL_SMOKE !== '1')('real Codex MCP routing', () => {
  it('reads the live thread when native inventory config reload fails', async () => {
    const home = await mkdtemp(join(tmpdir(), 'studio-codex-inventory-'))
    vi.stubEnv('CODEX_HOME', home)
    const host = new McpToolHost({
      getMode: () => 'auto',
      needsConfirmation: () => false,
      requestConfirmation: async () => false,
    })
    const tools = new CodexThreadTools()
    const server = new CodexAppServer(
      (event) => tools.observe(event),
      () => {},
    )
    try {
      const names = Array.from({ length: 140 }, (_, i) => 'probe_' + i)
      host.registerModule({
        name: 'probe',
        tools: names.map((name) => ({
          name,
          description: 'Local inventory fixture.',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true, destructiveHint: false },
        })),
        execute: async () => ({ ok: true }),
      })
      await host.start()
      const token = host.createToolSession({ conversationId: 'inventory' })
      const url = `http://127.0.0.1:${host.getPort()}/mcp?session=${token}`
      await server.start(home)
      const { thread } = await server.request<{ thread: { id: string } }>('thread/start', {
        cwd: home,
        ephemeral: true,
        sandbox: 'workspace-write',
        approvalPolicy: 'untrusted',
        config: {
          mcp_servers: {
            cclink_studio: { url, enabled: true, required: true, enabled_tools: names },
          },
        },
      })
      // Only break the disposable config, after the thread has established its connections.
      await writeFile(join(home, 'config.toml'), 'broken = [')
      await expect(
        server.request('mcpServerStatus/list', {
          threadId: thread.id,
          limit: 100,
          detail: 'toolsAndAuthOnly',
        }),
      ).rejects.toMatchObject({
        code: 'CODEX_RPC_-32603',
        stage: 'tools',
        message: expect.stringContaining('重新加载配置失败'),
      })
      const status = await tools.list(
        server,
        thread.id,
        new Set(),
        url,
        new Set(names),
        () => false,
      )
      expect(status.data).toMatchObject([{ name: 'cclink_studio', runtimeStatus: 'connected' }])
      expect(server.getDiagnostic().modelRequestSent).toBe(false)
    } finally {
      await server.stop()
      await host.stop()
      await rm(home, { recursive: true, force: true })
    }
  }, 30_000)

  it.each(['system', 'environment'] as const)(
    'initializes Studio tools with %s proxies without sending loopback through a proxy',
    async (mode) => {
      const cwd = await mkdtemp(join(tmpdir(), 'studio-codex-proxy-'))
      let proxyRequests = 0
      const proxy = createServer((_req, res) => {
        proxyRequests += 1
        res.writeHead(502)
        res.end()
      })
      const host = new McpToolHost({
        getMode: () => 'auto',
        needsConfirmation: () => false,
        requestConfirmation: async () => false,
      })
      host.registerModule({
        name: 'probe',
        tools: [
          {
            name: 'studio_proxy_probe',
            description: 'Local handshake regression fixture.',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: true, destructiveHint: false },
          },
        ],
        execute: async () => ({ ok: true }),
      })
      const server = new CodexAppServer(
        () => {},
        () => {},
      )
      let token: string | undefined
      try {
        await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
        const address = proxy.address()
        if (!address || typeof address === 'string') throw new Error('Missing proxy port')
        for (const key of [
          'HTTP_PROXY',
          'http_proxy',
          'HTTPS_PROXY',
          'https_proxy',
          'ALL_PROXY',
          'all_proxy',
        ])
          vi.stubEnv(key, mode === 'environment' ? `http://127.0.0.1:${address.port}` : undefined)
        vi.stubEnv('NO_PROXY', 'existing.example')
        vi.stubEnv('no_proxy', 'other.example')
        await host.start()
        await server.start(cwd)
        const loaded = await server.request<{
          config: { mcp_servers?: Record<string, Record<string, unknown>> }
        }>('config/read', { cwd, includeLayers: false })
        const disabled = Object.fromEntries(
          Object.entries(loaded.config.mcp_servers ?? {}).map(([name, value]) => [
            name,
            {
              ...(typeof value.url === 'string' ? { url: value.url } : { command: value.command }),
              enabled: false,
            },
          ]),
        )
        token = host.createToolSession({ conversationId: 'proxy-regression' })
        const response = await server.request<{ thread: { id: string } }>('thread/start', {
          cwd,
          ephemeral: true,
          approvalPolicy: 'untrusted',
          sandbox: 'read-only',
          config: {
            mcp_servers: {
              ...disabled,
              cclink_studio: {
                url: `http://127.0.0.1:${host.getPort()}/mcp?session=${token}`,
                enabled: true,
                required: true,
              },
            },
          },
        })
        const status = await server.request<{
          data: Array<{ name: string; tools: Record<string, unknown> }>
        }>('mcpServerStatus/list', {
          threadId: response.thread.id,
          limit: 100,
          detail: 'toolsAndAuthOnly',
        })
        expect(
          Object.keys(status.data.find((entry) => entry.name === 'cclink_studio')?.tools ?? {}),
        ).toContain('studio_proxy_probe')
        expect(proxyRequests).toBe(0)
      } finally {
        await server.stop()
        if (token) await host.cancelToolSession(token)
        await host.stop()
        proxy.closeAllConnections()
        await new Promise<void>((resolve) => proxy.close(() => resolve()))
        await rm(cwd, { recursive: true, force: true })
      }
    },
    60_000,
  )
})

describe('macOS system proxy fallback for Finder-launched Studio', () => {
  const scutil = `<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7898
  HTTPSProxy : 127.0.0.1
  ProxyAutoConfigEnable : 0
}`

  it('prefers the enabled HTTPS proxy, then HTTP, and ignores disabled entries', () => {
    expect(parseScutilProxy(scutil)).toBe('http://127.0.0.1:7898')
    expect(parseScutilProxy(scutil.replace('HTTPSEnable : 1', 'HTTPSEnable : 0'))).toBe(
      'http://127.0.0.1:7897',
    )
    expect(parseScutilProxy('<dictionary> {\n  HTTPEnable : 0\n}')).toBeNull()
    expect(parseScutilProxy(scutil.replace(/HTTPS?Port : \d+/g, 'HTTPSPort : 0'))).toBeNull()
  })

  it('applies the system proxy only when the environment carries none', async () => {
    const read = vi.fn(async () => scutil)
    const filled = await withSystemProxy({ NO_PROXY: 'localhost' }, read, 'darwin')
    expect(filled).toMatchObject({
      HTTPS_PROXY: 'http://127.0.0.1:7898',
      HTTP_PROXY: 'http://127.0.0.1:7898',
      NO_PROXY: 'localhost',
    })
    const own = { https_proxy: 'http://mine:1' }
    expect(await withSystemProxy(own, read, 'darwin')).toBe(own)
    expect(await withSystemProxy({}, read, 'linux')).toEqual({})
    expect(await withSystemProxy({}, async () => Promise.reject(new Error('x')), 'darwin')).toEqual(
      {},
    )
    expect(read).toHaveBeenCalledTimes(1)
  })
})
