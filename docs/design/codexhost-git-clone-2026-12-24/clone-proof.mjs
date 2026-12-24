// Lab only. Run from the Studio root with Node 22.22 --experimental-transform-types.
// No account, caller-supplied URL, destination, or credential. Only a disposable loopback origin.
import assert from 'node:assert/strict'
import { execFileSync, fork, spawn } from 'node:child_process'
import { randomUUID, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile, readdir, rm, realpath, lstat } from 'node:fs/promises'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

// Loaded on use, so `fixture` can be shared with plain Node tests without the TypeScript flag.
const relayChannel = async () =>
  (await import('../../../src/main/codexhost/relay-v2-channel.ts')).RelayChannel

function isolated(home) {
  return {
    HOME: home,
    PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',
    LANG: 'C',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'https',
  }
}
export function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    env: isolated(cwd),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

// Simulated receiver, deliberately outside the Studio and CodexHost applications.
// A fresh process has exactly one grant. No API for looking up the secret.
async function receiver() {
  const [setup] = await once(process, 'message')
  const { port, session, id, tx, rx, packet, ttl } = setup
  assert(Number.isInteger(port) && port > 0 && port < 65536)
  const src = 'https://127.0.0.1:' + port + '/fixture.git'
  const RelayChannel = await relayChannel()
  const channel = new RelayChannel(rx, tx, false)
  const decoded = channel.decode(packet)
  const value = decoded.body
  assert.equal(decoded.kind, 17)
  assert.equal(decoded.id, 1)
  const header = Buffer.from(JSON.stringify({ src, session, id, ttl }) + '\n')
  assert(value.subarray(0, header.length).equals(header))
  const key = value.subarray(header.length)
  assert.equal(key.length, 64)
  const cwd = process.cwd(),
    dest = join(cwd, 'orbit')
  let state = 'ready',
    child
  function finish(result) {
    clearTimeout(deadline)
    value.fill(0)
    state = 'closed'
    process.send({ result, erased: value.every((x) => x === 0) })
  }
  const deadline = setTimeout(() => finish('expired'), ttl)
  async function clone() {
    // Claim synchronously, before the first await. The tool never selects a URL or path.
    state = 'running'
    clearTimeout(deadline)
    try {
      await mkdir(dest)
    } catch {
      finish('occupied')
      return
    }
    const env = {
      ...isolated(cwd),
      GIT_SSL_CAINFO: join(cwd, '..', 'ca.pem'),
      GIT_ASKPASS: join(cwd, '..', 'askpass'),
    }
    const args = [
      '-c',
      'credential.helper=',
      '-c',
      'credential.username=fixture',
      '-c',
      'http.followRedirects=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'submodule.recurse=false',
      'clone',
      '-q',
      '--',
      src,
      dest,
    ]
    assert(!Buffer.from(JSON.stringify({ args, env })).includes(key))
    child = spawn('git', args, {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
    })
    const done = once(child, 'close')
    const errors = []
    child.stderr.on('data', (b) => errors.push(b))
    child.stdio[3].on('error', (e) => {
      if (!['EPIPE', 'ECONNRESET'].includes(e.code)) throw e
    })
    child.stdio[3].end(Buffer.concat([key, Buffer.from('\n')]))
    const timer = setTimeout(() => cancel(), 20000)
    const [code] = await done
    clearTimeout(timer)
    const stderr = Buffer.concat(errors)
    assert(!stderr.includes(key))
    assert(!stderr.includes(Buffer.from('fixture:' + key.toString()).toString('base64')))
    const stopped = state === 'cancelling'
    if (stopped) {
      for (let n = 0; n < 40; n++) {
        try {
          process.kill(-child.pid, 0)
        } catch (e) {
          if (e.code === 'ESRCH') break
          throw e
        }
        await sleep(50)
      }
      assert.throws(() => process.kill(-child.pid, 0), { code: 'ESRCH' })
    }
    if (code !== 0 || stopped) {
      // Only a lab directory exclusively created by this process.
      await rm(dest, { recursive: true, force: true })
      finish(stopped ? 'cancelled' : 'git-failed')
    } else finish('ok')
  }
  function cancel() {
    if (state === 'ready') finish('cancelled')
    else if (state === 'running' && child) {
      state = 'cancelling'
      process.kill(-child.pid, 'SIGTERM')
    }
  }
  process.on('message', (m) => {
    if (m === 'stop') {
      clearTimeout(deadline)
      value.fill(0)
      process.disconnect()
      return
    }
    if (m === 'cancel') {
      cancel()
      return
    }
    if (
      state !== 'ready' ||
      m.session !== session ||
      m.input.id !== id ||
      Object.keys(m.input).length !== 1
    ) {
      process.send({ rejected: true })
      return
    }
    void clone()
  })
  process.send({ ready: true })
}

export async function fixture(root) {
  const repo = join(root, 'origin'),
    env = isolated(root)
  // A separate inherited pipe, never command-line text or a token environment variable.
  await writeFile(
    join(root, 'askpass'),
    '#!/bin/sh\ncase "$1" in Password*) exec /bin/cat <&3 ;; *) exit 1 ;; esac\n',
    { mode: 0o700 },
  )
  await mkdir(repo)
  git(repo, 'init', '-q', '-b', 'pilot')
  await writeFile(join(repo, 'README.md'), 'isolated clone proof\n')
  const payload = randomBytes(16 * 1024 * 1024)
  await writeFile(join(repo, 'sample.bin'), payload)
  git(repo, 'add', 'README.md', 'sample.bin')
  git(
    repo,
    '-c',
    'user.name=Lab',
    '-c',
    'user.email=lab@example.invalid',
    'commit',
    '-qm',
    'fixture',
  )
  git(repo, 'update-server-info')
  const sha = git(repo, 'rev-parse', 'HEAD')
  await writeFile(
    join(root, 'tls.cnf'),
    '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=cert\n[dn]\nCN=127.0.0.1\n[cert]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n',
  )
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-config',
      'tls.cnf',
      '-keyout',
      'key.pem',
      '-out',
      'ca.pem',
    ],
    { cwd: root, env, stdio: 'ignore' },
  )
  const tls = {
    key: await readFile(join(root, 'key.pem')),
    cert: await readFile(join(root, 'ca.pem')),
  }
  const stats = { accepted: 0, denied: 0, bytes: 0, redirected: 0 }
  const sink = createServer(tls, (_req, res) => {
    stats.redirected++
    res.writeHead(400).end()
  })
  const server = createServer(tls, async (req, res) => {
    if (req.headers.authorization) stats.authRequests = (stats.authRequests ?? 0) + 1
    const url = new URL(req.url, 'https://127.0.0.1')
    const entry = url.pathname === '/fixture.git/info/refs'
    // Reported before answering, so the result is known by the time Git exits.
    const record = (status) =>
      stats.record?.({ credential: !!req.headers.authorization, status, entry })
    const refuse = (status) => {
      record(status)
      res.writeHead(status).end()
    }
    if (
      !stats.anonymous &&
      (!req.headers.authorization || req.headers.authorization !== stats.expected)
    ) {
      stats.denied++
      record(401)
      await stats.challenge?.()
      res.writeHead(401, { 'www-authenticate': 'Basic realm="lab"' }).end()
      return
    }
    stats.accepted++
    if (stats.mode === 'redirect') {
      record(302)
      res
        .writeHead(302, { location: 'https://127.0.0.1:' + sink.address().port + '/elsewhere' })
        .end()
      return
    }
    if (stats.mode === 'forbidden') return refuse(403)
    if (stats.mode === 'missing') return refuse(404)
    // Refs are served, then the download itself fails after authentication.
    if (stats.mode === 'unavailable' && url.pathname.startsWith('/fixture.git/objects/'))
      return refuse(503)
    if (
      req.method !== 'GET' ||
      !/^\/fixture\.git\/(HEAD|info\/refs|objects\/(info\/packs|[a-f0-9]{2}\/[a-f0-9]{38}))$/.test(
        url.pathname,
      )
    ) {
      refuse(404)
      return
    }
    try {
      const data = await readFile(join(repo, '.git', url.pathname.slice('/fixture.git/'.length)))
      if (stats.mode === 'cancel' && data.length > 1024 * 1024) {
        res.write(data.subarray(0, 4096))
        stats.cancel()
        return
      }
      stats.bytes += data.length
      record(200)
      res.end(data)
    } catch {
      refuse(404)
    }
  })
  for (const s of [sink, server]) {
    s.listen(0, '127.0.0.1')
    await once(s, 'listening')
  }
  return {
    sha,
    payload,
    stats,
    port: server.address().port,
    close() {
      for (const s of [sink, server]) {
        s.closeAllConnections()
        s.close()
      }
    },
  }
}

async function trial(root, f, mode, ai) {
  const cwd = join(root, mode)
  await mkdir(cwd)
  const id = randomUUID(),
    tx = randomBytes(32),
    rx = randomBytes(32)
  const ttl = mode === 'expired' ? 80 : 120000
  const src = 'https://127.0.0.1:' + f.port + '/fixture.git'
  const token = randomBytes(32).toString('hex')
  const basic = Buffer.from('fixture:' + token).toString('base64')
  const contains = (b) => b.includes(token) || b.includes(basic)
  assert(contains(Buffer.from(token)) && contains(Buffer.from(basic)))
  Object.assign(f.stats, {
    mode,
    accepted: 0,
    denied: 0,
    bytes: 0,
    expected: mode === 'invalid' ? 'never' : 'Basic ' + basic,
  })
  const session = ai ? await ai.prepare({ id, cwd, contains }) : randomUUID()
  const RelayChannel = await relayChannel()
  const packet = new RelayChannel(tx, rx, false).encode(
    17,
    1,
    Buffer.from(JSON.stringify({ src, session, id, ttl }) + '\n' + token),
  )
  assert(!contains(packet))
  const child = fork(fileURLToPath(import.meta.url), ['receiver'], {
    cwd,
    env: isolated(cwd),
    serialization: 'advanced',
    execArgv: ['--experimental-transform-types', '--no-warnings'],
  })
  const exit = once(child, 'exit')
  const replies = []
  child.on('message', (m) => {
    assert(!contains(Buffer.from(JSON.stringify(m))))
    replies.push(m)
  })
  const take = async () => {
    for (let n = 0; n < 1600; n++) {
      if (replies.length) return replies.shift()
      assert.equal(child.exitCode, null)
      await sleep(20)
    }
    throw Error('receiver timeout')
  }
  const invoke = (input = { id }, owner = session) => child.send({ session: owner, input })
  const target = join(cwd, 'orbit')
  try {
    // Fixture keys stand in for an established session. This is not a live Relay handshake.
    child.send({ id, session, port: f.port, ttl, packet, tx, rx })
    assert((await take()).ready)
    if (mode === 'occupied') {
      await mkdir(target)
      await writeFile(join(target, 'keep'), 'original')
    }
    if (mode === 'ok') {
      invoke({ id, url: src })
      assert((await take()).rejected)
      invoke({ id, path: 'other' })
      assert((await take()).rejected)
      invoke({ id: randomUUID() })
      assert((await take()).rejected)
      invoke({ id }, randomUUID())
      assert((await take()).rejected)
      assert.equal(f.stats.accepted + f.stats.denied, 0)
    }
    f.stats.cancel = () => child.send('cancel')
    if (mode === 'ai') {
      const actual = await ai.receive()
      assert.deepEqual(actual, { id })
      invoke(actual)
    } else if (mode !== 'expired') invoke()
    if (mode === 'ok') {
      invoke()
      assert((await take()).rejected)
    }
    const { result, erased } = await take()
    console.log(
      mode,
      result,
      'authenticated',
      f.stats.accepted,
      '401',
      f.stats.denied,
      'originBytes',
      f.stats.bytes,
      'frameBytes',
      packet.length,
      'cleared',
      erased,
    )
    const expected = {
      ok: 'ok',
      invalid: 'git-failed',
      redirect: 'git-failed',
      expired: 'expired',
      occupied: 'occupied',
      cancel: 'cancelled',
      ai: 'ok',
    }
    assert.equal(result, expected[mode])
    assert(erased)
    invoke()
    assert((await take()).rejected)
    if (result === 'ok') {
      assert(f.stats.accepted > 0 && f.stats.denied > 0 && f.stats.bytes >= f.payload.length)
      assert.equal(git(target, 'remote', 'get-url', 'origin'), src)
      assert.equal(git(target, 'rev-parse', 'HEAD'), f.sha)
      assert.equal(git(target, 'branch', '--show-current'), 'pilot')
      assert.equal(git(target, 'status', '--porcelain'), '')
      git(target, 'fsck', '--full', '--no-progress')
      assert((await readFile(join(target, 'sample.bin'))).equals(f.payload))
      console.log('verified origin, pilot, payload, fsck, HEAD', f.sha)
      if (ai) await ai.confirm(target, f.sha)
    } else if (mode === 'occupied')
      assert.equal(await readFile(join(target, 'keep'), 'utf8'), 'original')
    else await assert.rejects(lstat(target), { code: 'ENOENT' })
    if (mode === 'invalid') assert(f.stats.denied >= 2 && f.stats.accepted === 0)
    if (mode === 'redirect') assert(f.stats.accepted > 0 && f.stats.redirected === 0)
    if (mode === 'expired' || mode === 'occupied')
      assert.equal(f.stats.accepted + f.stats.denied, 0)
    for (const name of await readdir(cwd, { recursive: true })) {
      const path = join(cwd, name)
      if ((await lstat(path)).isFile()) assert(!contains(await readFile(path)))
    }
  } finally {
    if (child.connected) child.send('stop')
    const [code] = await exit
    assert.equal(code, 0)
  }
}

export async function proof(ai) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-credential-fixture-')))
  console.log('Temporary fixture', root)
  let f
  try {
    f = await fixture(root)
    for (const name of ai ? ['ai'] : ['ok', 'invalid', 'redirect', 'expired', 'occupied', 'cancel'])
      await trial(root, f, name, ai)
  } finally {
    f?.close()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
    await assert.rejects(lstat(root), { code: 'ENOENT' })
    console.log('Temporary fixture removed')
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'receiver' && process.send) await receiver()
  else await proof()
}
