import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fixture } from '../docs/design/codexhost-git-clone-2026-12-24/clone-proof.mjs'
import native from './smoke-codexhost-clone-fixture.cjs'

for (const timing of ['before', 'during']) {
  test(`cancelling ${timing} terminal creation never attaches a socket`, async (t) => {
    const root = '/private/tmp/host-native-fixture'
    const controller = new AbortController()
    const calls = []
    if (timing === 'before') controller.abort()
    t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
      const { method, payload } = JSON.parse(body)
      calls.push(method)
      if (method === 'terminal/create') controller.abort()
      const value = { cwd: root + '/parent', id: payload.args.request?.id, state: 'running' }
      return { json: async () => ({ result: { ok: true, value } }) }
    })
    await assert.rejects(
      native.run({
        root,
        origin: 'http://127.0.0.1:1',
        sessionId: 'draft-fixture',
        token: 'fixture',
        src: 'https://127.0.0.1:1/fixture.git',
        mode: 'picker',
        marker: '0'.repeat(64),
        signal: controller.signal,
      }),
      { name: 'AbortError' },
    )
    assert.deepEqual(calls, timing === 'before' ? [] : ['terminal/create', 'terminal/close'])
  })
}

test('the final server result is separate from the first 401', () => {
  const reduce = (...events) =>
    events.reduce(
      (previous, [status, credential = false, entry = true]) =>
        native.nextOutcome(previous, { status, credential, entry }),
      '',
    )
  assert.equal(reduce([401]), 'challenged')
  assert.equal(reduce([401], [401, true], [401]), 'rejected')
  assert.equal(reduce([401], [200, true], [401]), 'accepted')
  assert.equal(reduce([401], [200, true], [503, true, false], [401]), 'network')
  assert.equal(reduce([401], [200, true], [401, true, false]), 'unknown')
  assert.equal(reduce([401], [200, true], [404, true, false]), 'accepted')
  assert.equal(reduce([401], [200, true], [403, true, false]), 'unknown')
  assert.equal(reduce([401], [403, true]), 'forbidden')
  assert.equal(reduce([404]), 'not-found')
})

test('only a confirmed denial without leftovers is definite', () => {
  const kind = (outcome, extra) =>
    native.classify({ code: 128, outcome, marker: 'x', left: false, ...extra })
  assert.equal(kind('rejected'), 'authentication')
  assert.equal(kind('challenged'), 'unknown')
  assert.equal(kind('challenged', { marker: undefined }), 'authentication')
  for (const outcome of ['rejected', 'forbidden', 'not-found']) {
    assert.equal(kind(outcome, { left: true }), 'unknown')
    assert.equal(kind(outcome, { code: 74 }), 'unknown')
  }
  for (const outcome of ['', 'accepted', 'unknown']) assert.equal(kind(outcome), 'unknown')
})

// Real Git and the exact terminal command, against the disposable loopback origin only.
test(
  'the clone command against real Git',
  { skip: process.platform !== 'darwin', timeout: 120000 },
  async (t) => {
    const root = await mkdtemp('/private/tmp/host-native-')
    const parent = join(root, 'parent')
    let f
    try {
      await mkdir(parent)
      f = await fixture(root)
      f.stats.record = native.recorder(root)
      await writeFile(
        join(root, 'helper'),
        '#!/bin/sh\nif [ "$1" = get ]; then echo username=fixture; echo password=fixture-read; fi\n',
        { mode: 0o700 },
      )
      await writeFile(
        join(root, 'fixture.gitconfig'),
        '[credential]\n  helper = ' + join(root, 'helper') + '\n',
      )
      const basic = 'Basic ' + Buffer.from('fixture:fixture-read').toString('base64')
      const src = 'https://127.0.0.1:' + f.port + '/fixture.git'
      // `anonymous` has no credential source; `authorized` uses the fixture helper.
      const attempt = async (serverMode, { mode = 'authorized', expected = basic } = {}) => {
        await rm(join(parent, mode), { recursive: true, force: true })
        await writeFile(join(root, 'outcome'), '')
        Object.assign(f.stats, { mode: serverMode, expected, accepted: 0, denied: 0, bytes: 0 })
        // Asynchronous: the origin runs in this process.
        const child = spawn('/bin/zsh', ['-fc', native.cloneCommand({ root, src, mode })], {
          cwd: parent,
          stdio: 'ignore',
        })
        const [code] = await once(child, 'close')
        const outcome = await readFile(join(root, 'outcome'), 'utf8')
        const left = (await readdir(parent)).includes(mode)
        return {
          code,
          left,
          kind: code === 0 ? 'cloned' : native.classify({ code, outcome, left }),
        }
      }

      await t.test('accepted credentials clone', async () => {
        assert.deepEqual(await attempt('ok'), { code: 0, left: true, kind: 'cloned' })
        assert(f.stats.denied > 0)
      })
      await t.test('401, accepted, then 503 is a network failure and is not cleaned', async () => {
        assert.deepEqual(await attempt('unavailable'), { code: 128, left: true, kind: 'network' })
        assert(f.stats.denied > 0 && f.stats.accepted > 0)
      })
      for (const [serverMode, kind] of [
        ['forbidden', 'forbidden'],
        ['missing', 'not-found'],
      ]) {
        await t.test(`${kind} is not an authentication failure`, async () => {
          assert.deepEqual(await attempt(serverMode), { code: 128, left: false, kind })
          assert(f.stats.denied > 0 && f.stats.accepted > 0)
        })
      }
      for (const [name, options] of [
        ['rejected credentials', { expected: 'never' }],
        ['a challenge without credentials', { mode: 'anonymous' }],
      ]) {
        await t.test(`${name} is an authentication failure`, async () => {
          const result = await attempt('denied', options)
          assert.deepEqual(result, { code: 128, left: false, kind: 'authentication' })
          assert.equal(f.stats.accepted, 0)
        })
      }
      await t.test('a linked parent is refused before anything is written', async () => {
        const moved = join(root, 'elsewhere')
        await rm(join(parent, 'authorized'), { recursive: true, force: true })
        await rename(parent, moved)
        await symlink(moved, parent)
        const result = await attempt('ok')
        assert.deepEqual(result, { code: 75, left: false, kind: 'invalid-parent' })
        assert.deepEqual(await readdir(moved), [])
        assert.equal(f.stats.accepted + f.stats.denied, 0)
      })
    } finally {
      f?.close()
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
  },
)
