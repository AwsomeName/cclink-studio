/* eslint-disable @typescript-eslint/no-require-imports -- isolated Electron smoke only. */
const { once } = require('node:events')
const { randomUUID, createHash } = require('node:crypto')
const { readFileSync, existsSync } = require('node:fs')
const { join, dirname } = require('node:path')
const assert = require('node:assert/strict')
const WebSocket = require('ws')
function client(origin, token) {
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
  const web = async (method, args) => {
    const response = await fetch(origin + '/api/' + method, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'client-request',
        rpcId: randomUUID(),
        method,
        payload: { args },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
    })
    const { result } = await response.json()
    assert(result?.ok, method + ' failed: ' + result?.error?.code)
    return result.value
  }

  return web
}
async function run({ root, origin, token, sessionId, src, mode, marker, challenged, signal }) {
  signal?.throwIfAborted()
  assert(/^https:\/\/127\.0\.0\.1:\d+\/fixture\.git$/.test(src))
  assert(/^[a-f0-9]{64}$/.test(marker))
  const cwd = join(root, 'parent')
  const web = client(origin, token)
  const id = randomUUID()
  const info = await web('terminal/create', {
    agentId: sessionId,
    request: { id, cols: 160, rows: 30 },
  })
  let socket
  try {
    // Cancellation during terminal/create still needs terminal/close, but no socket.
    signal?.throwIfAborted()
    assert(info.cwd === cwd && info.id === id && info.state === 'running')
    const streamId = randomUUID()
    socket = new WebSocket(origin.replace('http:', 'ws:') + '/api/remote.mux', {
      headers: { Authorization: 'Bearer ' + token },
      handshakeTimeout: 6000,
    })
    const abort = () => socket.terminate()
    signal?.addEventListener('abort', abort, { once: true })
    socket.once('close', () => signal?.removeEventListener('abort', abort))
    await once(socket, 'open')
    signal?.throwIfAborted()
    let sequence = 0,
      screen = '',
      sent = false,
      started = false
    const write = (data) =>
      socket.send(
        JSON.stringify({
          type: 'item',
          streamId,
          value: { type: 'write', sequence: ++sequence, data: data + '\r' },
        }),
      )
    assert(/^\/private\/tmp\/host-native-[a-zA-Z0-9]+$/.test(root))
    assert(['ok', 'invalid', 'occupied', 'picker'].includes(mode))
    const command =
      'mkdir ' +
      mode +
      ' || exit 73; exec /usr/bin/env -i PATH=/usr/bin:/bin HOME=' +
      root +
      ' LC_ALL=C GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_SSL_CAINFO=' +
      root +
      '/ca.pem GIT_ALLOW_PROTOCOL=https git -c credential.helper= -c credential.username=fixture -c http.followRedirects=false -c core.hooksPath=/dev/null -c submodule.recurse=false clone -q -- ' +
      src +
      ' ' +
      mode
    const done = new Promise((resolve, reject) => {
      socket.on('error', reject)
      socket.on('close', () => reject(Error('stream closed')))
      socket.on('message', (data) => {
        if (signal?.aborted) return
        const frame = JSON.parse(String(data))
        const item = frame.value
        if (frame.type === 'error') return reject(Error(frame.error.code))
        if (frame.type === 'end') return reject(Error('ended early'))
        if (!item) return
        if (item.type === 'snapshot') {
          if (!item.writable || started || item.info?.cwd !== cwd)
            return reject(Error('unexpected terminal state'))
          started = true
          write(command)
        }
        if (item.type === 'output') {
          screen += item.data
          // Test-only signal from our own loopback server. A prompt alone cannot authenticate Git.
          if (
            !sent &&
            screen
              .trimEnd()
              .endsWith("Password for 'https://fixture@127.0.0.1:" + new URL(src).port + "':") &&
            challenged()
          ) {
            sent = true
            write(marker)
          }
        }
        if (item.type === 'state' && item.info.state !== 'running') resolve(item.info.exitCode)
      })
    })
    socket.send(
      JSON.stringify({
        type: 'open',
        streamId,
        endpoint: 'terminal/attach',
        payload: { args: { agentId: sessionId, id } },
      }),
    )
    let timer
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('terminal timed out')), 25000)
    })
    const code = await Promise.race([done, expired]).finally(() => clearTimeout(timer))

    return { code, sent, screen }
  } finally {
    socket?.terminate()
    await web('terminal/close', { agentId: sessionId, id })
  }
}

// Test builds only. The test runner creates the source, parent, credential hash and challenge.
module.exports = (runtime) => {
  const root = dirname(process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH)
  assert(/^\/private\/tmp\/host-native-[a-zA-Z0-9]+$/.test(root))
  const config = JSON.parse(readFileSync(join(root, 'clone-test.json'), 'utf8'))
  const parent = join(root, 'parent')
  const supports = (c) => c.origin === config.origin && c.id === config.machineId
  runtime.codexHostRemoteProvider.options.firstClone = {
    supports,
    connected: () => false,
    async run(c, input, signal) {
      signal.throwIfAborted()
      assert(supports(c) && input.parent === parent && input.name === 'picker')
      assert(input.url === 'https://github.com/fixture/picker.git' && input.auth === 'temporary')
      assert(createHash('sha256').update(input.token).digest('hex') === config.hash)
      const web = client(c.origin, c.token)
      const { sessionId } = await web('session/create', {
        request: { cwd: parent, initialModel: { harnessId: 'codex' } },
      })
      assert(sessionId.startsWith('draft-'))
      const { code, sent, screen } = await run({
        root,
        origin: c.origin,
        token: c.token,
        sessionId,
        src: config.src,
        mode: 'picker',
        marker: input.token,
        challenged: () => existsSync(join(root, 'challenge')),
        signal,
      })
      assert.equal(code, 0)
      assert(sent && !screen.includes(input.token))
      const gitDir = join(parent, 'picker', '.git')
      assert(readFileSync(join(gitDir, 'config'), 'utf8').includes('url = ' + config.src + '\n'))
      const head = readFileSync(join(gitDir, 'refs/heads/pilot'), 'utf8').trim()
      assert.equal(head, config.head)
      return { kind: 'cloned', head }
    },
  }
}
module.exports.client = client
module.exports.run = run
