import { createServer } from 'node:http'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { detectLocalClaudeForOwnLogin } from '../../agent/claude-code-detector'
import { LocalClaudeCodeBackend } from './local-claude-code-backend'

// Real SDK and Claude Code, isolated config and workspace, synthetic model responses only.
it.skipIf(process.env.STUDIO_SUGGESTION_TRANSPORT !== '1')(
  'receives a suggestion after a resumed SDK turn',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-suggestion-'))
    const workspace = join(root, 'workspace')
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const input = JSON.parse(body || '{}')
      if (req.url?.includes('count_tokens')) {
        res.end(JSON.stringify({ input_tokens: 50 }))
        return
      }
      const last = JSON.stringify(input.messages?.at(-1)?.content || '')
      const text =
        input.stream && !/SUGGESTION MODE/i.test(last)
          ? '已为登录页补充两个测试，接下来可以运行 pnpm test。'
          : '运行 pnpm test'
      const usage = { input_tokens: 60, output_tokens: 8 }
      const reply = {
        type: 'message',
        id: 'msg_' + Date.now(),
        role: 'assistant',
        model: input.model,
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage,
      }
      if (!input.stream) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(reply))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const data of [
        { type: 'message_start', message: { ...reply, content: [], stop_reason: null } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
        { type: 'message_stop' },
      ])
        res.write('event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n')
      res.end()
    })
    let backend: LocalClaudeCodeBackend | undefined
    try {
      await mkdir(workspace)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('Expected loopback')
      const cli =
        process.env.STUDIO_SUGGESTION_CLI === 'local' ? await detectLocalClaudeForOwnLogin() : null
      if (cli && !cli.path) throw Error('Local Claude CLI unavailable')
      backend = new LocalClaudeCodeBackend(
        { getPage: () => null },
        { getToolsVisibleTo: () => [] } as never,
        { composeMcpConfig: () => ({}) },
        undefined as never,
        {
          claudeCodePath: cli?.path ?? undefined,
          claudeConfigDir: join(root, 'config'),
          apiKey: 'fixture-only',
          apiBaseUrl: 'http://127.0.0.1:' + address.port,
          modelName: 'claude-sonnet-4-6',
          getWorkspacePath: () => workspace,
        },
      )
      const publish = vi.fn()
      const events: string[] = []
      backend.onEvent((type) => {
        if (type === 'complete' || type === 'error') events.push(type)
      })
      for (const runId of ['first', 'second']) {
        await backend.sendMessage(runId === 'first' ? '检查登录页。' : '补充两个测试。', {
          runId,
          conversationId: 'agent-12-abc',
          interactiveLocalMessage: true,
          disableBuiltinTools: true,
          allowedTools: [],
          promptSuggestion: { signal: new AbortController().signal, publish },
        })
        await vi.waitFor(() => expect(events.length).toBeGreaterThan(0), { timeout: 25000 })
        expect(events.shift()).toBe('complete')
        if (runId === 'first') await new Promise((resolve) => setTimeout(resolve, 500))
      }
      await vi.waitFor(() => expect(publish).toHaveBeenCalledWith('运行 pnpm test'), {
        timeout: 10000,
      })
    } finally {
      await backend?.destroy()
      server.closeAllConnections()
      server.close()
      await rm(root, { force: true, recursive: true, maxRetries: 3 })
    }
  },
  75000,
)
