// Local-only two-process communication check. Real Host + Codex CLI, synthetic model, isolated Studio WebContentsView.
// No user profile, account, LAN discovery, real project or existing thread. Run from the repository root.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createServer as tlsServer } from 'node:tls'
import { setTimeout as wait } from 'node:timers/promises'
import { generate } from 'selfsigned'
import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { endSmokeProcesses } from './codexhost-smoke-processes.mjs'

const require = createRequire(import.meta.url)
const esbuild = createRequire(require.resolve('vite'))('esbuild')
const root = mkdtempSync('/private/tmp/studio-web-tab-')
const data = join(root, 'host'),
  cwd = join(root, 'project'),
  home = join(root, 'home'),
  codex = join(home, '.codex')
const cli = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin'
const env = {
  HOME: home,
  CODEX_HOME: codex,
  PATH: [cli, dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
  TMPDIR: root,
  LANG: 'en_US.UTF-8',
  SSH_CONNECTION: '127.0.0.1 1111 127.0.0.1 2222',
  NO_PROXY: '127.0.0.1,localhost',
}
let browser,
  peer,
  wire,
  client,
  threadId,
  turnId,
  phase,
  step = 0,
  serial = 0,
  modelVerified = false,
  parseWebTabCall
let dropped = false
let replayDenied = false
const endpoint = '/' + randomUUID()
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}
async function mcp(req, res) {
  const server = new McpServer({ name: 'studio-fixture', version: '1' })
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  res.once('close', () => void server.close())
  for (const name of ['browser_extract', 'browser_click']) {
    server.registerTool(
      name,
      { inputSchema: name === 'browser_click' ? { ref: z.string().uuid() } : {} },
      async (args, extra) => {
        const call = parseWebTabCall(extra._meta, { name, arguments: args })
        assert.equal(call.threadId, threadId)
        assert.equal(call.turnId, turnId)
        if (name === 'browser_click') {
          for (const mismatch of [{ threadId: randomUUID() }, { turnId: randomUUID() }]) {
            const response = await peer.call({ op: 'web', call: { ...call, ...mismatch } })
            assert.equal(response.ok, false)
          }
        }
        let result
        try {
          result = await peer.call({ op: 'web', call })
        } catch (error) {
          if (phase !== 'disconnect' || !peer.socket.destroyed) throw error
          dropped = true
          return { content: [{ type: 'text', text: 'disconnected' }], isError: true }
        }
        if (name === 'browser_click') {
          assert.equal((await peer.call({ op: 'web', call })).ok, false)
          replayDenied = true
        }
        return { content: [{ type: 'text', text: result.text }], isError: !result.ok }
      },
    )
  }
  await server.connect(transport)
  await transport.handleRequest(req, res)
}
// Only the model is scripted. It must learn the click reference and both page states from tool results.
async function respond(req, res) {
  if (req.url === endpoint) return mcp(req, res)
  if (req.url !== '/v1/responses') return res.writeHead(404).end()
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw)
  const last = JSON.stringify(body.input.at(-1).output || '')
  const seq = ++serial
  const index = step++
  let op,
    args = {}
  if (phase === 'attached') {
    if (index === 0) op = 'browser_extract'
    if (index === 1) {
      assert.match(last, /STAGE_A/)
      const ref = last.match(/ref=([a-f0-9-]{36})/)?.[1]
      assert.ok(ref)
      op = 'browser_click'
      args = { ref }
    }
    if (index === 2) {
      assert.match(last, /clicked/)
      op = 'browser_extract'
    }
    if (index === 3) {
      assert.match(last, /STAGE_B/)
      modelVerified = true
    }
  } else if (phase === 'disconnect') {
    if (index === 0) op = 'browser_extract'
  } else if (phase === 'revoked') {
    if (index === 0) op = 'browser_extract'
    else {
      assert.match(last, /not_granted/)
      modelVerified = true
    }
  }
  const item = op
    ? {
        type: 'function_call',
        namespace: 'mcp__lab',
        name: op,
        arguments: JSON.stringify(args),
        call_id: 'call_' + seq,
        id: 'fc_' + seq,
        status: 'completed',
      }
    : {
        type: 'message',
        role: 'assistant',
        id: 'msg_' + seq,
        content: [{ type: 'output_text', text: 'fixture complete', annotations: [] }],
        status: 'completed',
      }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const send = (type, x) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...x }) + '\n\n')
  send('response.created', { response: { id: 'resp_' + seq, status: 'in_progress', output: [] } })
  if (op)
    send('response.output_item.added', {
      output_index: 0,
      item: { ...item, status: 'in_progress', arguments: '' },
    })
  send('response.output_item.done', { output_index: 0, item })
  send('response.completed', {
    response: {
      id: 'resp_' + seq,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 80, output_tokens: 10, total_tokens: 90 },
    },
  })
  res.end()
}
let fault
const server = createServer(
  (req, res) =>
    void respond(req, res).catch((error) => {
      fault = error
      res.writeHead(500).end()
    }),
)

// Only the disposable fixture knows this Host. No credentials cross the test link.
async function control({ op }) {
  if (fault) throw fault
  if (op === 'new' && !threadId) {
    const created = await client.chat('thread/start', {
      cwd,
      modelProvider: 'lab',
      model: 'gpt-5.4',
      approvalPolicy: 'on-request',
      permissions: ':read-only',
      config: {
        mcp_servers: { lab: { url: 'http://127.0.0.1:' + server.address().port + endpoint } },
      },
    })
    assert.equal(created.modelProvider, 'lab')
    assert.equal(created.thread.cwd, cwd)
    return (threadId = created.thread.id)
  }
  assert.ok(threadId)
  if (op === 'snapshot') {
    const snap = await client.snapshot(threadId)
    assert.equal(snap.thread.id, threadId)
    const turn = snap.turnsPage.data.find((t) => t.id === turnId)
    if (snap.interactions.length) {
      const pending = snap.interactions[0]
      const { method, params } = pending.request
      assert.equal(method, 'mcpServer/elicitation/request')
      assert.equal(params.serverName, 'lab')
      assert.equal(params.threadId, threadId)
      assert.equal(params.turnId, turnId)
      assert.ok(['browser_click', 'browser_extract'].includes(params._meta.tool_name))
      await client.respond({
        epoch: snap.cursor.epoch,
        threadId,
        requestId: pending.requestId,
        result: { action: 'accept', content: {} },
      })
    }
    if (!turn || turn.status === 'inProgress') return null
    assert.equal(turn.status, 'completed')
    if (phase !== 'text') assert.equal(modelVerified, true)
    return turn.items.filter((i) => i.type === 'mcpToolCall').map((i) => [i.tool, i.status])
  }
  assert.equal(
    op,
    { text: 'attached', attached: 'revoked', revoked: 'disconnect' }[phase] ?? 'text',
  )
  phase = op
  step = 0
  modelVerified = false
  const result = await client.chat('turn/start', {
    threadId,
    clientUserMessageId: randomUUID(),
    input: [{ type: 'text', text: 'Fixture ' + op, text_elements: [] }],
  })
  return (turnId = result.turn.id)
}
async function build(name, contents) {
  await esbuild.build({
    stdin: { contents, resolveDir: process.cwd() },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['electron', 'playwright-core'],
    outfile: join(root, name + '.cjs'),
  })
}
async function startHost(origin) {
  writeFileSync(
    join(codex, 'config.toml'),
    `model="gpt-5.4"
model_provider="lab"
approval_policy="on-request"
sandbox_mode="read-only"
[model_providers.lab]
name="lab"
base_url="${origin}/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
[projects."${cwd}"]
trust_level="trusted"
`,
  )
  const reserve = createServer()
  const base = await listen(reserve)
  const port = new URL(base).port
  await new Promise((resolve) => reserve.close(resolve))
  const host = spawn('codexhost', ['web', '--data', data, '--host', '127.0.0.1', '--port', port], {
    env,
    cwd,
    stdio: 'ignore',
  })
  let launchError
  host.on('error', (error) => {
    launchError = error
  })
  for (let i = 0; i < 100; i++) {
    if (launchError) throw launchError
    await wait(150)
    try {
      const { token } = JSON.parse(readFileSync(join(data, 'web/auth.json'), 'utf8'))
      await fetch(base, { signal: AbortSignal.timeout(350) })
      return { origin: base, token }
    } catch {
      /* Waiting for the disposable Host. */
    }
  }
  throw Error('Isolated codexhost web failed to start')
}
async function run() {
  console.log('Temporary root', root)
  for (const d of [cwd, data, codex, join(root, 'node_modules')]) mkdirSync(d, { recursive: true })
  symlinkSync(
    dirname(require.resolve('playwright-core/package.json')),
    join(root, 'node_modules/playwright-core'),
    'dir',
  )
  const link = "export { Link } from './src/main/studio-pairing/lan'"
  const web =
    "export { parseWebTabCall, bindWebTabTurn } from './src/main/codexhost/codexhost-web-tab-call'"
  await build(
    'host-adapter',
    [link, web, "export { CodexHostClient } from './src/main/codexhost/codexhost-client'"].join(
      '\n',
    ),
  )
  await build(
    'fixture',
    [
      link,
      web,
      "export {configureAppCommandLine} from './src/main/runtime/app-lifecycle'",
      "export {startBrowserAutomation,stopBrowserAutomation} from './src/main/runtime/browser-automation'",
      "export {RuntimeCapabilityRegistry} from './src/main/runtime/capability-registry'",
      "export {BrowserManager} from './src/main/browser/browser-manager'",
      "export {BrowserTaskRuntime} from './src/main/browser/browser-task-runtime'",
      "export {BrowserDownloadStore} from './src/main/browser/browser-download-store'",
      "export {BrowserToolModule} from './src/main/mcp/modules/browser'",
      "export {McpToolHost} from './src/main/mcp/tool-host'",
      "export {browserProfilePartition} from './src/shared/browser-profile'",
    ].join('\n'),
  )
  const f = require(join(root, 'host-adapter.cjs'))
  parseWebTabCall = f.parseWebTabCall
  client = new f.CodexHostClient(await startHost(await listen(server)))
  const issuer = await generate([{ name: 'commonName', value: 'Studio test CA' }], {
    extensions: [
      { name: 'basicConstraints', cA: true },
      { name: 'keyUsage', keyCertSign: true },
    ],
    algorithm: 'sha256',
  })
  const identity = (value) =>
    generate([{ name: 'commonName', value }], {
      algorithm: 'sha256',
      ca: { key: issuer.private, cert: issuer.cert },
    })
  const [a, b] = await Promise.all([identity('localhost'), identity('studio-test')])
  // Generate fresh peers instead of discovering real Studio devices or reading stored pairing keys.
  writeFileSync(
    join(root, 'fixture-tls.json'),
    JSON.stringify({ key: b.private, cert: b.cert, ca: issuer.cert }),
    { mode: 0o600 },
  )
  wire = tlsServer(
    {
      key: a.private,
      cert: a.cert,
      ca: issuer.cert,
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.3',
    },
    (socket) => {
      if (peer || !socket.authorized) return socket.destroy()
      peer = new f.Link(socket)
      peer.authorize()
      peer.handle = (msg) =>
        control(msg).catch((e) => {
          fault = e
          throw e
        })
    },
  )
  await listen(wire)
  copyFileSync('scripts/codexhost-web-tab-window.cjs', join(root, 'window.cjs'))
  browser = spawn(require('electron'), [join(root, 'window.cjs')], {
    env: { ...env, LAB_PORT: String(wire.address().port) },
    cwd: root,
    stdio: 'inherit',
  })
  const timer = setTimeout(() => browser.kill('SIGKILL'), 65000)
  try {
    const [code] = await once(browser, 'close')
    if (fault) throw fault
    assert.equal(code, 0)
    assert.ok(peer && threadId && phase === 'disconnect' && replayDenied && dropped)
    console.log('PASS other thread, other turn and replay rejected. No late result delivered.')
  } finally {
    clearTimeout(timer)
  }
}

try {
  await run()
} finally {
  peer?.close()
  wire?.close()
  server.closeAllConnections()
  server.close()
  if (browser && browser.exitCode === null && !browser.signalCode) {
    browser.kill()
    await once(browser, 'close')
  }
  await endSmokeProcesses(root)
  rmSync(root, { recursive: true, force: true })
  assert.ok(!existsSync(root))
  console.log('Removed', root)
}
