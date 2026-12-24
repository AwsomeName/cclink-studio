/* eslint-disable @typescript-eslint/no-require-imports -- isolated Electron smoke only. */
const { once } = require('node:events')
const { randomUUID, createHash } = require('node:crypto')
const { readFileSync, writeFileSync, appendFileSync, lstatSync } = require('node:fs')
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
const pickerCases = ['anonymous', 'authorized', 'saved', 'denied', 'picker']
const hostCases = ['ok', 'invalid', 'occupied', 'unavailable', 'forbidden', 'missing', 'symlink']
const INVALID_PARENT = 75

/**
 * Result of one attempt, reduced from what our loopback server answered. The first 401 only
 * permits a prompt ('challenged'); it never decides the result once credentials were accepted.
 */
function nextOutcome(previous, { credential, status, entry }) {
  if (['network', 'forbidden', 'not-found', 'unknown'].includes(previous)) return previous
  // The fixture server checks authorization first, so a 5xx is always past authentication.
  if (status >= 500) return 'network'
  if (status === 401) {
    // curl may probe again without credentials after they have been accepted.
    if (previous === 'accepted') return credential ? 'unknown' : previous
    return credential || previous === 'rejected' ? 'rejected' : 'challenged'
  }
  if (status === 200) return 'accepted'
  // Dumb HTTP routinely looks for objects that are absent; only info/refs denies the repository.
  if (status === 404 && !entry) return previous
  if (entry && previous !== 'accepted') {
    if (status === 403) return 'forbidden'
    if (status === 404) return 'not-found'
  }
  return 'unknown'
}
function recorder(root) {
  const file = join(root, 'outcome')
  return (event) => writeFileSync(file, nextOutcome(readFileSync(file, 'utf8'), event))
}
/** With a marker, a bare challenge means it was never tried, so nothing was denied yet. */
function denials(marker) {
  return ['rejected', 'forbidden', 'not-found', ...(marker ? [] : ['challenged'])]
}
/** Failure kind for a non-zero exit. `left` is whether anything remains at the target. */
function classify({ code, outcome, marker, left }) {
  if (code === INVALID_PARENT) return 'invalid-parent'
  if (code === 73) return 'occupied'
  if (code !== 128) return 'unknown'
  if (outcome === 'network') return 'network'
  if (left || !denials(marker).includes(outcome)) return 'unknown'
  return ['forbidden', 'not-found'].includes(outcome) ? outcome : 'authentication'
}

function cloneCommand({ root, src, mode, marker }) {
  assert(/^https:\/\/127\.0\.0\.1:\d+\/fixture\.git$/.test(src))
  assert(/^\/private\/tmp\/host-native-[a-zA-Z0-9]+$/.test(root))
  assert([...hostCases, ...pickerCases].includes(mode))
  // Never inherit a real Git config. The authorized case has its own test-only helper.
  const config = mode === 'authorized' ? root + '/fixture.gitconfig' : '/dev/null'
  const options = marker ? '-c credential.username=fixture' : ''
  return [
    // The physical directory must be the expected parent. mkdir is relative to that same directory.
    `[ "$(/bin/pwd -P)" = ${root}/parent ] || exit ${INVALID_PARENT};`,
    `mkdir ${mode} || exit 73; cd ${mode} || exit 74;`,
    `/usr/bin/env -i PATH=/usr/bin:/bin HOME=${root} LC_ALL=C GIT_CONFIG_GLOBAL=${config}`,
    `GIT_CONFIG_NOSYSTEM=1 GIT_SSL_CAINFO=${root}/ca.pem GIT_ALLOW_PROTOCOL=https`,
    `GIT_TERMINAL_PROMPT=${marker ? 1 : 0} git ${options} -c http.followRedirects=false`,
    `-c core.hooksPath=/dev/null -c submodule.recurse=false clone -q -- ${src} .;`,
    // Only rmdir our own, still-identical empty directory on a confirmed final denial.
    `rc=$?; if [ "$rc" -eq 128 ]; then case "$(/bin/cat ${root}/outcome)" in`,
    `${denials(marker).join('|')}) [ . -ef ../${mode} ] && rmdir ../${mode} || exit 74;;`,
    'esac; fi; exit "$rc"',
  ].join(' ')
}
function savedMarker(machineId) {
  return createHash('sha256')
    .update('fixture-only:' + machineId)
    .digest('hex')
}

async function run({ root, origin, token, sessionId, src, mode, marker, challenged, signal }) {
  signal?.throwIfAborted()
  assert(/^https:\/\/127\.0\.0\.1:\d+\/fixture\.git$/.test(src))
  if (marker !== undefined) assert(/^[a-f0-9]{64}$/.test(marker))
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
    assert(info.id === id && info.state === 'running')
    // The Host may already have resolved a linked parent. Nothing has been written yet.
    if (info.cwd !== cwd) return { code: INVALID_PARENT, sent: false, screen: '', outcome: '' }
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
    const command = cloneCommand({ root, src, mode, marker })
    // Both belong to this attempt only: the prompt signal and the final server result.
    writeFileSync(join(root, 'challenge'), '')
    writeFileSync(join(root, 'outcome'), '')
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
            marker &&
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

    return { code, sent, screen, outcome: readFileSync(join(root, 'outcome'), 'utf8') }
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
    connected: () => readFileSync(join(root, 'account'), 'utf8') === 'connected',
    async run(c, input, signal) {
      signal.throwIfAborted()
      const mode = input.name
      assert(supports(c) && input.parent === parent && pickerCases.includes(mode))
      assert(input.url === 'https://github.com/fixture/' + mode + '.git')
      let marker
      if (input.auth === 'temporary') {
        const digest = createHash('sha256').update(input.token).digest('hex')
        assert(digest === config.hash || digest === config.invalidHash)
        marker = input.token
      } else if (input.auth === 'saved') {
        marker = savedMarker(c.id)
      } else {
        assert(input.auth === 'remote' && !('token' in input))
      }
      appendFileSync(join(root, 'attempts'), mode + ' ' + input.auth + '\n')
      const challenged = () => readFileSync(join(root, 'challenge'), 'utf8') === 'denied'
      const web = client(c.origin, c.token)
      const { sessionId } = await web('session/create', {
        request: { cwd: parent, initialModel: { harnessId: 'codex' } },
      })
      assert(sessionId.startsWith('draft-'))
      const { code, sent, screen, outcome } = await run({
        root,
        origin: c.origin,
        token: c.token,
        sessionId,
        src: config.src,
        mode,
        marker,
        challenged,
        signal,
      })
      if (marker) assert(!screen.includes(marker))
      if (code !== 0) {
        const left = !!lstatSync(join(parent, mode), { throwIfNoEntry: false })
        return { kind: classify({ code, outcome, marker, left }) }
      }
      assert.equal(sent, !!marker)
      const gitDir = join(parent, mode, '.git')
      assert(readFileSync(join(gitDir, 'config'), 'utf8').includes('url = ' + config.src + '\n'))
      const head = readFileSync(join(gitDir, 'refs/heads/pilot'), 'utf8').trim()
      assert.equal(head, config.head)
      return { kind: 'cloned', head }
    },
  }
}
module.exports.client = client
module.exports.run = run
module.exports.savedMarker = savedMarker
module.exports.nextOutcome = nextOutcome
module.exports.recorder = recorder
module.exports.classify = classify
module.exports.cloneCommand = cloneCommand
