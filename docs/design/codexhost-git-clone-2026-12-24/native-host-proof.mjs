// Isolated compatibility test for the original Web client API. Never use a real credential.
// Fixed loopback source, fixed temporary directory, no caller-provided command or URL.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, lstat, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { openPicker, verifyChild } from './studio-clone-check.mjs'
import WebSocket from 'ws'
import { fixture, git } from './clone-proof.mjs'
import { startSmokeHost, endSmokeProcesses } from '../../../scripts/codexhost-smoke-processes.mjs'

assert.equal(process.platform, 'darwin')
assert(process.argv.includes('--local-host-test'))
const root = await realpath(await mkdtemp('/private/tmp/host-native-'))
console.log('Test directory', root)
const cwd = join(root, 'parent')
let f
try {
  await mkdir(cwd)
  f = await fixture(root)
  const { origin, token } = await startSmokeHost(root, {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      USER: process.env.USER,
      HOME: process.env.HOME,
      TMPDIR: root,
      LANG: 'en_US.UTF-8',
      ZDOTDIR: root,
      HISTFILE: '/dev/null',
    },
  })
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
  const { sessionId } = await web('session/create', {
    request: { cwd, initialModel: { harnessId: 'codex' } },
  })
  assert(sessionId.startsWith('draft-'))
  if (process.argv.includes('--live-codex')) {
    const { checkAttachments } = await import('./native-attachment-check.mjs')
    await checkAttachments(root, cwd, origin, token, sessionId)
  }
  const contains = []
  async function test(mode) {
    const id = randomUUID()
    const marker = randomBytes(32).toString('hex')
    const basic = Buffer.from('fixture:' + marker).toString('base64')
    contains.push(marker, basic)
    const src = 'https://127.0.0.1:' + f.port + '/fixture.git'
    const dest = join(cwd, mode)
    Object.assign(f.stats, {
      expected: mode === 'invalid' ? 'never' : 'Basic ' + basic,
      accepted: 0,
      denied: 0,
      bytes: 0,
      mode,
    })
    if (mode === 'occupied') await mkdir(dest)
    const info = await web('terminal/create', {
      agentId: sessionId,
      request: { id, cols: 160, rows: 30 },
    })
    let socket
    try {
      assert(info.cwd === cwd && info.id === id && info.state === 'running')
      const streamId = randomUUID()
      socket = new WebSocket(origin.replace('http:', 'ws:') + '/api/remote.mux', {
        headers: { Authorization: 'Bearer ' + token },
        handshakeTimeout: 6000,
      })
      await once(socket, 'open')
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
      assert(['ok', 'invalid', 'occupied'].includes(mode))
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
                .endsWith("Password for 'https://fixture@127.0.0.1:" + f.port + "':") &&
              f.stats.denied === 1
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
      console.log(
        mode,
        'exit',
        code,
        'prompt answered',
        sent,
        '401',
        f.stats.denied,
        'accepted',
        f.stats.accepted,
        'bytes',
        f.stats.bytes,
        'echo',
        contains.some((s) => screen.includes(s)),
      )
      assert(!contains.some((s) => screen.includes(s)))
      if (mode === 'occupied') {
        assert(code === 73 && !sent && !f.stats.denied && !f.stats.accepted)
        assert.deepEqual(await readdir(dest), [])
      } else if (mode === 'invalid') {
        assert(code === 128 && sent && f.stats.denied >= 2 && !f.stats.accepted)
        console.log('Directory left after failed Git operation', await readdir(dest))
      } else {
        assert(code === 0 && sent && f.stats.accepted > 0 && f.stats.bytes >= f.payload.length)
        assert.equal(git(dest, 'rev-parse', 'HEAD'), f.sha)
        assert.equal(git(dest, 'remote', 'get-url', 'origin'), src)
        assert.equal(git(dest, 'branch', '--show-current'), 'pilot')
        assert.equal(git(dest, 'status', '--porcelain'), '')
        git(dest, 'fsck', '--full', '--no-progress')
        assert((await readFile(join(dest, 'sample.bin'))).equals(f.payload))
        console.log('Verified HEAD, origin, branch, fsck, payload', f.sha)
      }
    } finally {
      socket?.terminate()
      await web('terminal/close', { agentId: sessionId, id })
    }
  }
  for (const mode of ['ok', 'invalid', 'occupied']) await test(mode)
  assert.equal((await web('terminal/list', { sessionId })).length, 0)
  if (process.argv.includes('--live-view')) {
    assert(process.argv.includes('--offline'))
    const { createDevelopmentSmoke } = await import('../../../scripts/smoke-view-driver.mjs')
    const studio = createDevelopmentSmoke(
      new URL('../../../scripts/codexhost-git-smoke.mjs', import.meta.url).href,
      { directory: root },
    )
    try {
      const machineId = randomUUID()
      const page = await openPicker(studio, join(root, 'user-data'), machineId, origin, token)
      await verifyChild(page, machineId, cwd, join(cwd, 'ok'), f.sha)
      console.log('Studio opened only child and verified HEAD and branch')
    } finally {
      await studio.stop()
    }
  }
  let scanned = 0
  for (const base of [cwd, join(root, 'host')]) {
    for (const name of await readdir(base, { recursive: true })) {
      if (base !== cwd && !/\.(log|jsonl)$/.test(name)) continue
      const file = join(base, name)
      if (!(await lstat(file)).isFile()) continue
      const data = await readFile(file)
      assert(!contains.some((s) => data.includes(s)))
      scanned++
    }
  }
  console.log('Checked project files and isolated logs', scanned)
} finally {
  f?.close()
  await endSmokeProcesses(root)
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
  await assert.rejects(lstat(root), { code: 'ENOENT' })
  console.log('Test directory removed')
}
