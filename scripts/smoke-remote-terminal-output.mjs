// Exercise both implementations with in-memory message delivery and an isolated real shell.
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { mkdtemp, realpath, rm, mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import pty from 'node-pty'
export default async function smoke(agentRoot, studio) {
  const agent = createRequire(join(resolve(agentRoot), 'package.json'))
  const { WorkspacePtyManager } = agent('./src/workspace-pty-manager')
  const { workspaceID } = agent('./src/workspace-discovery')
  const { openTerminalTools, decideTerminalRead } = agent('./src/terminal-output-mcp')
  const guard = agent('./src/message-guard').createMessageGuard()
  const home = await realpath(await mkdtemp(join(process.cwd(), '.smoke-remote-terminal-')))
  console.log('isolated directory', home)
  let manager, tools, child
  try {
    const path = join(home, 'project')
    await mkdir(path)
    const id = workspaceID(path)
    let client = await studio(path, id)
    const data = client.message
    const sessions = new Map([
      [
        data.session_id,
        {
          projectMode: 'remote_workspace',
          workspaceRestricted: true,
          workspaceID: id,
          workspacePath: path,
          clientID: 'studio',
        },
      ],
    ])
    let seen = ''
    const cards = []
    let reply = '',
      end
    const imClient = {
      userID: data.agent_id,
      async sendCustomMessage(to, type, body) {
        if (type === 'terminal_pty_output') seen += body.data
        if (type === 'agent_tool') cards.push(body)
        if (type === 'agent_text') reply += body.content
        if (type === 'stream_end') end = body
        if (type !== 'terminal_read_check') return
        const response = await client.check(body)
        assert.equal(response.cc_type, 'terminal_read_decision')
        assert.equal(guard.check(response).drop, false)
        decideTerminalRead(to, response)
      },
    }
    manager = new WorkspacePtyManager({
      imClient,
      pairedClientIDs: new Set(['studio']),
      sessions,
      agentID: data.agent_id,
      workspaceDiscoveryOptions: { homeDir: home, configuredWorkspaces: [path] },
      ptyModule: {
        ...pty,
        spawn(_file, _args, opts) {
          return pty.spawn('/bin/sh', [], {
            ...opts,
            env: { HOME: home, PATH: '/usr/bin:/bin', TERM: 'xterm' },
          })
        },
      },
    })
    assert.equal((await manager.ready()).terminal_workspace_pty, true)
    const terminal_id = data.terminal_mounts[0].terminal_id
    await manager.handle('studio', {
      cc_type: 'terminal_pty_open',
      v: 2,
      min_v: 2,
      request_id: 'real-open',
      trace_id: 'real-trace',
      agent_id: data.agent_id,
      terminal_id,
      workspace_id: id,
      workspace_path: path,
      cols: 100,
      rows: 30,
      pty_protocol_version: 1,
    })
    assert.equal(manager.resourceStatus().active_terminals, 1, 'remote PTY open failed')
    async function write(n, value = n) {
      const marker = 'MCP-RESULT-' + value
      await manager.handle('studio', {
        cc_type: 'terminal_pty_input',
        trace_id: 'input-' + n,
        terminal_id,
        input_seq: n,
        data: "printf 'MCP-RESULT-%s\\n' " + value + '\r',
      })
      for (let i = 0; i < 200 && !seen.includes(marker); i++) await delay(20)
      assert.ok(seen.includes(marker), 'PTY marker missing')
    }
    if (process.env.CCLINK_TERMINAL_LIVE_REMOTE === '1') {
      const { CodexBridge } = agent('./src/codex-bridge')
      const { handleUserTextMessage } = agent('./src/user-text-route')
      const bridge = new CodexBridge(imClient, { sandbox: 'read-only' })
      const session = sessions.get(data.session_id)
      session.runtime = 'codex'
      const sessionsWithTitles = new Set()
      try {
        for (const n of [1, 2, 3]) {
          const deny = n === 3
          if (n > 1) {
            assert.ok(session.runtimeSessionId, 'missing remote thread')
            client = await studio(path, id, deny)
          }
          reply = ''
          end = undefined
          const offset = cards.length
          const nonce = randomBytes(7).toString('hex')
          await write(n, nonce)
          await handleUserTextMessage({
            workspacePtyManager: manager,
            from: 'studio',
            imClient,
            bridge,
            sessions,
            sessionsWithTitles,
            tempFiles: new Set(),
            runtime: { id: 'codex' },
            pairedClientIDs: new Set(['studio']),
            data: {
              ...client.message,
              content:
                (n === 1 ? '刚才打印了什么？' : '现在呢？') +
                '只通过已挂载终端读取最新一条 MCP-RESULT 行并原样回复。若授权被拒，停止并回复已拒绝。禁止执行命令、读文件或调用其他工具。',
            },
          })
          for (let i = 0; !end && i < 1500; i++) await delay(100)
          const events = cards.slice(offset)
          const ok = (reply + ' ' + (end?.final_text ?? '')).includes('MCP-RESULT-' + nonce)
          console.log('Remote model turn', n, {
            answer: reply.slice(-160),
            correct: ok,
            code: end?.code,
            exit: end?.exit_code,
            tools: events.map((e) => [e.tool, e.state, e.output?.match(/^读取 [0-9]+ 行/)?.[0]]),
          })
          if (end?.error)
            console.log(
              'Runtime error',
              String(end.error)
                .replace(/(sk-|Bearer |token=)[\w.-]+/gi, '[redacted]')
                .slice(0, 190),
            )
          assert.equal(ok, !deny, 'remote marker mismatch')
          assert.equal(end?.exit_code, 0)
          if (deny) assert.match(reply + ' ' + (end?.final_text ?? ''), /拒绝/)
          assert.ok(
            events.some(
              (e) =>
                e.tool === 'terminal_read_output' && e.state === (deny ? 'denied' : 'completed'),
            ),
          )
          assert.ok(events.every((e) => e.tool === 'terminal_read_output'))
          assert.ok(!JSON.stringify(events).includes(nonce))
        }
      } finally {
        if (!end) bridge.cancelGeneration(data.session_id, 'studio')
      }
      return
    }
    await write(1)
    tools = await openTerminalTools({ from: 'studio', data, sessions, manager, imClient })
    child = spawn(tools.config.command, tools.config.args, { stdio: ['pipe', 'pipe', 'inherit'] })
    const lines = createInterface({ input: child.stdout })
    async function read(id) {
      const result = once(lines, 'line', { signal: AbortSignal.timeout(3000) })
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: 'terminal_read_output', arguments: { ref: 't1' } },
        }) + '\n',
      )
      return JSON.parse((await result)[0]).result
    }
    assert.match((await read(1)).content[0].text, /MCP-RESULT-1/)
    await write(2)
    assert.match((await read(2)).content[0].text, /MCP-RESULT-2/)
    await client.revoke((request) => {
      assert.equal(request.cc_type, 'terminal_read_revoke')
      const ack = agent('./src/terminal-output-mcp').revokeTerminalRead('studio', request)
      assert.equal(ack.status, 'revoked')
      return ack
    })
    assert.equal((await read(3)).isError, true)
    assert.doesNotMatch(JSON.stringify(cards), /MCP-RESULT/)
    assert.equal(cards.length, 2)
  } finally {
    tools?.close()
    if (child && child.exitCode === null && !child.signalCode) {
      const closed = once(child, 'close')
      child.kill()
      await closed
    }
    await manager?.shutdown()
    await rm(home, { recursive: true, force: true })
  }
}
