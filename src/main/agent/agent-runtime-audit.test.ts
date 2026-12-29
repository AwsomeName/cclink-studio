import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OpenCodeBackend } from '../agent-core/backends/opencode-backend'
import { McpToolHost } from '../agent-core/tools/tool-host'
import { ownerCodexCommand } from '../agent-core/tools/owner-codex-command'
import { it, expect, vi } from 'vitest'
import { openClaudeConnection } from '../agent-core/backends/claude-connection'
it.each([
  [401, 'authentication_error'],
  [402, 'billing_error'],
  [403, 'permission_error'],
  [404, 'not_found_error'],
  [408, 'timeout_error'],
  [504, 'timeout_error'],
  [429, 'rate_limit_error'],
  [529, 'overloaded_error'],
  [502, 'api_error'],
] as const)(
  'keeps HTTP %i and maps it to %s without forwarding provider data',
  async (status, type) => {
    const localFetch = globalThis.fetch
    const connection = await openClaudeConnection(
      {
        registry: { acquire: () => ({ key: () => 'fixture', release: vi.fn() }) },
        label: 'fixture',
        selection: { provider: 'anthropic', model: 'fixed' },
      } as never,
      new AbortController().signal,
    )
    const upstream = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('private', { status }))
    try {
      const result = await localFetch(connection.url + '/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': connection.token },
        body: JSON.stringify({ model: 'override', messages: [] }),
      })
      expect(result.status).toBe(status)
      expect(await result.json()).toEqual({
        type: 'error',
        error: { type, message: '模型服务请求失败 HTTP ' + status },
      })
      expect(JSON.parse(String(upstream.mock.calls[0][1]?.body)).model).toBe('fixed')
    } finally {
      upstream.mockRestore()
      connection.close()
    }
  },
)

it('keeps the OpenCode session and redacts a failed ACP resume before delivery', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-opencode-resume-'))
  const executable = join(home, 'fake.mjs')
  const release = vi.fn()
  const host = new McpToolHost({
    needsConfirmation: () => false,
    requestConfirmation: async () => false,
  })
  host.registerModule(ownerCodexCommand)
  vi.spyOn(host, 'getPort').mockReturnValue(12345)
  const cancel = vi.spyOn(host, 'cancelToolSession')
  const backend = new OpenCodeBackend(
    {
      manager: {
        acquire: async () => ({
          home,
          executable,
          version: '2.6.4',
          model: 'test',
          effort: 'default',
          release,
        }),
        revoke: vi.fn(),
      },
    } as never,
    host,
  )
  try {
    await writeFile(
      executable,
      '#!' +
        process.execPath +
        '\n' +
        [
          "import {createInterface} from 'node:readline'",
          "import {appendFileSync} from 'node:fs'",
          'for await(const line of createInterface({input:process.stdin})) {',
          ' const {method,id,params} = JSON.parse(line)',
          " appendFileSync('../calls',method+'\\n')",
          " const result={protocolVersion:1,agentInfo:{name:'OpenCode',version:'2.6.4'},agentCapabilities:{mcpCapabilities:{http:true},sessionCapabilities:{resume:{}}},authMethods:[]}",
          " const error={code:-32002,message:'unknown session Bearer fixture '+params.mcpServers?.[0]?.url}",
          " console.error('Bearer fixture')",
          " console.log(JSON.stringify({jsonrpc:'2.0',id,...(method==='initialize'?{result}:{error})}))",
          '}',
        ].join('\n'),
      { mode: 0o700 },
    )
    backend.setSessionId('ses_keep')
    const events: unknown[] = []
    backend.onEvent((type, data) => events.push({ type, data }))
    await expect(
      backend.sendMessage('test', {
        conversationId: 'agent-default',
        runId: 'resume',
        permissionMode: 'auto',
        workspacePath: home,
        interactiveLocalMessage: true,
      }),
    ).rejects.toThrow(/^原 OpenCode 会话不存在或已过期，已保留历史，可切换算力位或新建会话继续$/)
    expect(await readFile(join(home, 'calls'), 'utf8')).toBe('initialize\nsession/resume\n')
    expect(JSON.stringify(events)).not.toMatch(/127\.0\.0\.1|fixture|Bearer/)
    expect(backend.getSessionId()).toBe('ses_keep')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledTimes(1)
  } finally {
    await backend.destroy()
    await rm(home, { recursive: true, force: true })
  }
})
