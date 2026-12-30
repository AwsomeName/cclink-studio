import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpenCodeBackend } from '../agent-core/backends/opencode-backend'
import { ownerCodexCommand } from '../agent-core/tools/owner-codex-command'
import { McpToolHost } from '../agent-core/tools/tool-host'
import { CredentialService } from '../credentials/credential-service'
import { ModelConnections } from '../credentials/model-connections'
import { PlaintextCredentialStore } from '../credentials/plaintext-credential-store'
import { OpenCodeManager } from './opencode-manager'
vi.mock('electron', () => ({ app: {}, shell: {}, clipboard: {} }))

// 由 scripts/windows-packaged-smoke.mjs 指向已安装的 Studio。DeepSeek 的回答由本机模拟，不联网、不计费。
const resources = process.env.CCLINK_WINDOWS_RESOURCES ?? ''
const realFetch = globalThis.fetch
const originalResources = process.resourcesPath
afterEach(() => {
  vi.unstubAllGlobals()
  Object.defineProperty(process, 'resourcesPath', { value: originalResources, configurable: true })
})

describe.skipIf(process.platform !== 'win32' || !resources)('bundled Windows OpenCode', () => {
  it('needs only one saved DeepSeek key to answer, run a command and continue', async () => {
    Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true })
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-opencode-')))
    const requests: string[] = []
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      if (String(url) === 'https://api.deepseek.com/models')
        return Response.json({ data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }] })
      if (String(url) !== 'https://api.deepseek.com/chat/completions') return realFetch(url, init)
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-key')
      const body = JSON.parse(String(init?.body))
      requests.push(JSON.stringify(body.messages))
      const chunk = (delta: object, finish_reason: string | null) => ({
        id: 'chatcmpl-' + requests.length,
        object: 'chat.completion.chunk',
        created: 1,
        model: body.model,
        choices: [{ index: 0, delta, finish_reason }],
        usage: finish_reason
          ? { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 }
          : undefined,
      })
      const call = {
        index: 0,
        id: 'call_1',
        type: 'function',
        function: {
          name: 'studio_owner_command',
          arguments: JSON.stringify({ command: 'Write-Output ("中文结果" + (40 + 2))' }),
        },
      }
      const events =
        requests.length === 1
          ? [chunk({ role: 'assistant', tool_calls: [call] }, null), chunk({}, 'tool_calls')]
          : [chunk({ role: 'assistant', content: '完成' }, null), chunk({}, 'stop')]
      return new Response(
        events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('') +
          'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    })
    const credentials = new CredentialService(
      new PlaintextCredentialStore(join(root, 'credentials.json')),
      { userDataPath: root, copyText: () => {} },
    )
    await credentials.load()
    const connections = new ModelConnections(
      credentials,
      () => ({ provider: 'deepseek', apiFormat: 'anthropic', apiBaseUrl: '', modelName: '' }),
      () => undefined,
    )
    credentials.connections = connections
    const manager = new OpenCodeManager(join(root, 'opencode'), credentials)
    const ask = vi.fn(async () => false)
    const host = new McpToolHost({ needsConfirmation: () => false, requestConfirmation: ask })
    host.registerModule(ownerCodexCommand)
    await host.start()
    const backend = new OpenCodeBackend({ type: 'local-opencode', manager }, host)
    const send = (message: string, runId: string) =>
      backend.sendMessage(message, {
        conversationId: 'agent-default',
        runId,
        permissionMode: 'auto',
        workspacePath: root,
        interactiveLocalMessage: true,
      })
    try {
      await connections.action({
        action: 'add',
        provider: 'deepseek',
        label: '主账户',
        key: 'fixture-key',
        version: connections.status().version,
      })
      expect(await manager.action({ action: 'status' })).toMatchObject({
        configured: true,
        model: 'deepseek-flash',
        version: '2.6.4',
      })
      const started = Date.now()
      await send('计算', 'run-1')
      console.log('first answer ms', Date.now() - started)
      expect(requests).toHaveLength(2)
      expect(requests[1]).toContain('中文结果42')
      expect(ask).not.toHaveBeenCalled()
      const session = backend.getSessionId()
      expect(session).toMatch(/^ses_/)
      await send('继续', 'run-2')
      expect(backend.getSessionId()).toBe(session)
      expect(requests[2]).toContain('中文结果42')
    } finally {
      await backend.destroy()
      await host.stop()
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }, 150_000)
})
