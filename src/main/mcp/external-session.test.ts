import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { CredentialService } from '../credentials/credential-service'
import { PlaintextCredentialStore } from '../credentials/plaintext-credential-store'
import { McpToolHost } from '../agent-core/tools/tool-host'
import { McpClientManager } from './client-manager'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'studio-mcp-run-'))
  const config = join(root, 'mcp-servers.json')
  const credentials = new CredentialService(
    new PlaintextCredentialStore(join(root, 'credentials', 'credentials.json')),
    {
      userDataPath: root,
      copyText: () => undefined,
      openPath: async () => '',
      now: () => new Date(),
    },
  )
  let active = root
  const manager = new McpClientManager(credentials, config, { activeProject: () => active })
  const confirm = vi.fn(async () => true)
  const host = new McpToolHost(
    { requestConfirmation: confirm, needsConfirmation: () => true },
    manager,
  )
  const port = await host.start().catch(async (e) => {
    await rm(root, { recursive: true, force: true })
    throw e
  })
  await manager.loadFromConfig()
  const turn = async (
    agentBackend: 'codex' | 'claude-code' = 'codex',
    native = true,
    permissionMode: 'strict' | 'full' = 'full',
  ) => {
    const token = host.createToolSession({
      nativeMcp: native ? true : undefined,
      agentBackend,
      permissionMode,
      trustedWorkspace: { kind: 'local', rootPath: active, workspaceKey: active },
      conversationId: 'chat',
      agentRunId: 'run',
    })
    await host.prepareExternalTools(token)
    const send = async (method: string, params?: unknown) => {
      const r = await fetch('http://127.0.0.1:' + port + '/mcp?session=' + token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      return (await r.json()).result
    }
    const tools = (await send('tools/list')).tools as { name: string }[]
    expect(tools.map((t) => t.name)).toEqual(host.getToolSessionTools(token).map((t) => t.name))
    return {
      tools,
      token,
      call: (name = tools[0].name) => send('tools/call', { name, arguments: { query: 'sample' } }),
    }
  }
  return {
    manager,
    config,
    turn,
    root,
    host,
    confirm,
    switchTo: (path: string) => {
      active = path
    },
    close: async () => {
      await host.stop()
      await rm(root, { recursive: true, force: true })
    },
  }
}

const init = {
  protocolVersion: '2025-03-26',
  capabilities: { tools: {} },
  serverInfo: { name: 'docs', version: '1' },
}
const list = {
  tools: [
    {
      name: 'search_docs',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
    },
  ],
}
it('keeps old switches inert, discovers a real stdio server only in its project and revokes live tools', async () => {
  const f = await fixture()
  const log = join(f.root, 'calls')
  const script = `
  const log=s=>require('node:fs').appendFileSync('calls',s)
  log('start;')
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {method,id,params}=JSON.parse(line)
    if(id===undefined)return
    let result
    if(method==='initialize')result=${JSON.stringify(init)}
    else if(method==='tools/list')result=${JSON.stringify(list)}
    else if(method==='tools/call'){
      log(params.name+';')
      result={content:[{type:'text',text:params.arguments.query+' '+process.env.TEST_CREDENTIAL}]}
    }
    console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
  })`
  const server = {
    name: 'docs',
    transport: 'stdio' as const,
    command: process.execPath,
    args: ['-e', script],
    enabled: true,
  }
  try {
    await writeFile(
      f.config,
      JSON.stringify({ schemaVersion: 2, servers: [{ ...server, serverId: 'legacy' }] }),
    )
    await f.manager.loadFromConfig()
    expect((await f.turn()).tools).toEqual([])
    await f.manager.removeServer('docs')
    await f.manager.addServer(
      { ...server, credentials: { env: { TEST_CREDENTIAL: 'hidden-canary' } } },
      f.root,
    )
    await f.manager.copyServer('docs', 'copy')
    await f.manager.loadFromConfig()
    expect(f.manager.getAllServers(f.root).map((s) => s.enabled)).toEqual([true, false])
    expect((await f.turn('claude-code', false)).tools).toEqual([])
    f.switchTo(f.root + '-other')
    expect((await f.turn()).tools).toEqual([])
    await expect(readFile(log)).rejects.toMatchObject({ code: 'ENOENT' })
    f.switchTo(f.root)
    const a = await f.turn('codex', true, 'strict')
    expect(a.tools).toHaveLength(1)
    f.confirm.mockResolvedValueOnce(false)
    expect((await a.call()).isError).toBe(true)
    expect(await readFile(log, 'utf8')).toBe('start;')
    expect((await a.call()).content[0].text).toBe('sample [已隐藏]')
    expect(f.confirm).toHaveBeenCalledTimes(2)
    f.host.releaseToolSession(a.token)
    const b = await f.turn('claude-code')
    expect((await b.call()).content[0].text).toBe('sample [已隐藏]')
    expect(f.confirm).toHaveBeenCalledTimes(2)
    await f.manager.updateServer('docs', { enabled: false }, f.root)
    expect((await b.call()).isError).toBe(true)
    expect((await f.turn()).tools).toEqual([])
    expect(await readFile(log, 'utf8')).toBe('start;search_docs;start;search_docs;')
  } finally {
    await f.close()
  }
}, 20000)

it.each(['http', 'sse'] as const)(
  'calls a real %s server, then blocks a stale call after removal',
  async (transport) => {
    const f = await fixture()
    let events: ServerResponse | undefined
    let calls = 0
    const server = createServer(async (req, res) => {
      if (req.headers.authorization !== 'Bearer header-canary') return res.writeHead(401).end()
      if (req.method === 'GET') {
        if (transport === 'http') return res.writeHead(405).end()
        events = res
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write('event: endpoint\ndata: /messages\n\n')
        return
      }
      let body = ''
      for await (const chunk of req) body += chunk
      const { id, method } = JSON.parse(body)
      if (id === undefined) return res.writeHead(202).end()
      if (method === 'tools/call') calls++
      const result =
        method === 'initialize'
          ? init
          : method === 'tools/list'
            ? list
            : { content: [{ type: 'text', text: 'live ' + transport }] }
      const payload = JSON.stringify({ id, jsonrpc: '2.0', result })
      if (events) {
        events.write('event: message\ndata: ' + payload + '\n\n')
        res.writeHead(202).end()
      } else res.writeHead(200, { 'Content-Type': 'application/json' }).end(payload)
    })
    try {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') throw Error()
      const url = 'http://127.0.0.1:' + address.port + '/mcp'
      await f.manager.addServer(
        {
          name: 'docs',
          transport,
          url,
          enabled: true,
          credentials: { headers: { Authorization: 'Bearer header-canary' } },
        },
        f.root,
      )
      const t = await f.turn()
      expect(t.tools).toHaveLength(1)
      expect((await t.call()).content[0].text).toBe('live ' + transport)
      expect(calls).toBe(1)
      await expect(f.manager.updateServer('docs', { url: url + '2' }, f.root)).rejects.toThrow(
        '凭证',
      )
      await f.manager.removeServer('docs')
      expect((await t.call()).isError).toBe(true)
      expect(calls).toBe(1)
    } finally {
      events?.end()
      server.closeAllConnections()
      server.close()
      await f.close()
    }
  },
  20000,
)
