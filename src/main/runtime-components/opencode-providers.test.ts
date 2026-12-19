import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import type { PromptRequest, PromptResponse } from '@agentclientprotocol/sdk'
import { openCodeSession } from '../agent-core/backends/opencode-acp'
import { openResponsesEndpoint } from '../agent-core/backends/opencode-openai'
import { releases, verifyBinary } from './opencode-install'

const executable = process.env.STUDIO_OPENCODE_BINARY
// Local MCP and model fixtures. Exercise the pinned executable, not a synthetic ACP client.
it.skipIf(!executable || !releases.length).each(['deepseek', 'opencode-go'] as const)(
  'routes a real %s ACP prompt through only the selected connection',
  async (provider) => {
    await verifyBinary(executable!, releases[0])
    const home = await mkdtemp(join(tmpdir(), 'studio-provider-'))
    const model = provider === 'deepseek' ? 'deepseek-flash' : 'deepseek-v4-pro'
    const mcp = createServer(async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405).end()
        return
      }
      let s = ''
      for await (const chunk of req) s += chunk
      const { method, id, params } = JSON.parse(s)
      if (id == null) {
        res.writeHead(202).end()
        return
      }
      const result =
        method === 'initialize'
          ? {
              protocolVersion: params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'studio', version: '1' },
            }
          : method === 'tools/list'
            ? {
                tools: [
                  {
                    name: 'probe',
                    description: 'tool fixture',
                    inputSchema: { type: 'object', properties: {} },
                  },
                ],
              }
            : {}
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
    const signal = AbortSignal.timeout(145000)
    const routes: string[] = []
    const api =
      provider === 'deepseek'
        ? 'https://api.deepseek.com/chat/completions'
        : 'https://opencode.ai/inference/go/openai/v1/chat/completions'
    const quota = 'https://opencode.ai/inference/go/v1/usage'
    vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
      routes.push(url)
      if (new Headers(opts.headers).get('authorization') !== 'Bearer fixture')
        throw Error('wrong key')
      const w = { status: 'ok', percent: 10, resetsAt: '2099-01-01T00:00:00Z' }
      if (url === quota) return Response.json({ usage: { rolling: w, weekly: w, monthly: w } })
      if (url !== api) throw Error('unexpected host')
      const body = JSON.parse(String(opts.body))
      if (
        body.model !== model ||
        !body.stream ||
        !body.tools.every((t: { function: { name: string } }) => t.function.name === 'studio_probe')
      )
        throw Error('unexpected request')
      const chunk = { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model }
      const events = [
        {
          ...chunk,
          choices: [
            { index: 0, delta: { role: 'assistant', content: 'STUDIO-OK' }, finish_reason: null },
          ],
        },
        {
          ...chunk,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
        },
      ]
      return new Response(
        events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    })
    let session: Awaited<ReturnType<typeof openCodeSession>> | undefined
    let proxy: Awaited<ReturnType<typeof openResponsesEndpoint>> | undefined
    const usage: unknown[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        mcp.once('error', reject)
        mcp.listen(0, '127.0.0.1', resolve)
      })
      const address = mcp.address()
      if (!address || typeof address === 'string') throw Error('missing test address')
      const lease = {
        executable: executable!,
        version: releases[0].version,
        provider,
        model,
        effort: 'default' as const,
        home,
        key: () => 'fixture',
        sessionTag: 'test',
        release: () => {},
      }
      proxy = await openResponsesEndpoint(lease, new Set(['studio_probe']), signal, (e) =>
        usage.push(e),
      )
      let text = ''
      session = await openCodeSession(lease, signal, {
        ...proxy,
        mcp: 'http://127.0.0.1:' + address.port + '/mcp',
        previous: null,
        update: ({ update: u }) => {
          if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text')
            text += u.content.text
        },
      })
      await session.connection.agent.request<PromptResponse, PromptRequest>('session/prompt', {
        sessionId: session.sessionId,
        prompt: [{ type: 'text', text: 'fixture' }],
      })
      expect(proxy.failure()).toBeUndefined()
      expect(routes).toEqual(provider === 'deepseek' ? [api] : [quota, api])
      expect(text).toContain('STUDIO-OK')
      expect(usage).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
      await session?.close()
      proxy?.close()
      mcp.close()
      mcp.closeAllConnections()
      await rm(home, { recursive: true, force: true })
    }
  },
  200000,
)
