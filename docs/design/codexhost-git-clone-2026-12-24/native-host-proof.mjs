// Isolated compatibility test for the original Web client API. Never use a real credential.
// Fixed loopback source, fixed temporary directory, no caller-provided command or URL.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash } from 'node:crypto'

import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  realpath,
  lstat,
  rm,
  readdir,
  rename,
  symlink,
  unlink,
} from 'node:fs/promises'
import { join } from 'node:path'
import { openPicker, showPicker, verifyChild } from './studio-clone-check.mjs'
import native from '../../../scripts/smoke-codexhost-clone-fixture.cjs'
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
  const web = native.client(origin, token)
  const { sessionId } = await web('session/create', {
    request: { cwd, initialModel: { harnessId: 'codex' } },
  })
  assert(sessionId.startsWith('draft-'))
  if (process.argv.includes('--live-codex')) {
    const { checkAttachments } = await import('./native-attachment-check.mjs')
    await checkAttachments(root, cwd, origin, token, sessionId)
  }
  // The first 401 only allows answering the prompt. The attempt's result is recorded separately.
  f.stats.challenge = () => writeFile(join(root, 'challenge'), 'denied')
  f.stats.record = native.recorder(root)
  const contains = []
  async function test(mode) {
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
    if (mode === 'occupied') {
      await mkdir(dest)
      await writeFile(join(dest, 'existing.txt'), 'keep')
    }
    const moved = join(root, 'parent-real')
    if (mode === 'symlink') {
      await rename(cwd, moved)
      await symlink(moved, cwd)
    }
    const before = await readdir(cwd)
    let result
    try {
      result = await native.run({
        root,
        origin,
        token,
        sessionId,
        src,
        mode,
        marker,
        challenged: () => f.stats.denied === 1,
      })
    } finally {
      if (mode === 'symlink') {
        await unlink(cwd)
        await rename(moved, cwd)
      }
    }
    const { code, sent, screen, outcome } = result
    const left = (await readdir(cwd)).includes(mode)
    const kind = code === 0 ? 'cloned' : native.classify({ code, outcome, marker, left })
    console.log(
      mode,
      kind,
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
      assert.deepEqual(await readdir(dest), ['existing.txt'])
      assert.equal(await readFile(join(dest, 'existing.txt'), 'utf8'), 'keep')
    } else if (mode === 'invalid') {
      assert(code === 128 && sent && f.stats.denied >= 2 && !f.stats.accepted)
      assert.equal(kind, 'authentication')
      await assert.rejects(lstat(dest), { code: 'ENOENT' })
      console.log('No directory left after denied authentication')
    } else if (mode === 'symlink') {
      assert(kind === 'invalid-parent' && !sent && !f.stats.denied && !f.stats.accepted)
      assert.deepEqual(await readdir(cwd), before)
    } else if (mode === 'unavailable') {
      // The credentials were accepted after the 401, so this is not an authentication failure.
      assert(kind === 'network' && sent && f.stats.denied > 0 && f.stats.accepted > 0)
      assert(left)
    } else if (mode === 'forbidden' || mode === 'missing') {
      assert.equal(kind, mode === 'missing' ? 'not-found' : 'forbidden')
      assert(sent && f.stats.denied > 0 && f.stats.accepted > 0 && !left)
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
  }
  for (const mode of [
    'ok',
    'invalid',
    'occupied',
    'unavailable',
    'forbidden',
    'missing',
    'symlink',
  ])
    await test(mode)
  assert.equal((await web('terminal/list', { sessionId })).length, 0)
  if (process.argv.includes('--live-view')) {
    assert(process.argv.includes('--offline'))
    const { createDevelopmentSmoke } = await import('../../../scripts/smoke-view-driver.mjs')
    const picker = process.argv.includes('--picker')
    const studio = createDevelopmentSmoke(
      new URL('../../../scripts/codexhost-git-smoke.mjs', import.meta.url).href,
      { directory: root, ...(picker ? { scenario: 'codexhost-clone' } : {}) },
    )
    try {
      const machineId = randomUUID()
      const marker = randomBytes(32).toString('hex')
      const invalid = randomBytes(32).toString('hex')
      const saved = native.savedMarker(machineId)
      const basic = (value) => 'Basic ' + Buffer.from('fixture:' + value).toString('base64')
      if (picker) {
        for (const value of [marker, invalid, saved]) contains.push(value, basic(value).slice(6))
        // A fake account scoped to the disposable Host. No normal config or keychain access.
        await writeFile(
          join(root, 'helper'),
          '#!/bin/sh\nif [ "$1" = get ]; then echo username=fixture; echo password=fixture-read; fi\n',
          { mode: 0o700 },
        )
        await writeFile(
          join(root, 'fixture.gitconfig'),
          '[credential]\n  helper = ' + join(root, 'helper') + '\n',
        )
        await writeFile(join(root, 'account'), 'offline')
        await writeFile(
          join(root, 'clone-test.json'),
          JSON.stringify({
            machineId,
            origin,
            head: f.sha,
            hash: createHash('sha256').update(marker).digest('hex'),
            invalidHash: createHash('sha256').update(invalid).digest('hex'),
            src: 'https://127.0.0.1:' + f.port + '/fixture.git',
          }),
        )
      }
      const page = await openPicker(studio, join(root, 'user-data'), machineId, origin, token)
      if (!picker) await verifyChild(page, machineId, cwd, join(cwd, 'ok'), f.sha)
      else {
        const scenarios = [
          ['anonymous', true, null, ['remote']],
          ['authorized', true, 'fixture-read', ['remote']],
          ['saved', true, saved, ['remote', 'saved']],
          ['denied', true, marker, ['remote', 'saved', 'temporary', 'temporary']],
          ['picker', false, marker, ['remote', 'remote', 'temporary']],
        ]
        for (const [mode, connected, expected, attempts] of scenarios) {
          await writeFile(join(root, 'account'), connected ? 'connected' : 'offline')
          await writeFile(join(root, 'attempts'), '')
          Object.assign(f.stats, {
            anonymous: !expected,
            expected: expected && basic(expected),
            accepted: 0,
            denied: 0,
            authRequests: 0,
            bytes: 0,
            mode,
          })
          if (mode !== 'anonymous') await showPicker(page)
          await page.getByLabel('搜索项目名或粘贴路径').fill(cwd)
          await page.getByRole('button', { name: '从 Git 克隆', exact: true }).click()
          await page
            .getByLabel('仓库地址', { exact: true })
            .fill('https://github.com/fixture/' + mode + '.git')
          const submit = page.getByRole('button', { name: '克隆并打开', exact: true })
          await submit.click()
          const password = page.getByLabel('GitHub Token', { exact: true })
          if (expected === marker) {
            await password.waitFor()
            await assert.rejects(lstat(join(cwd, mode)), { code: 'ENOENT' })
            if (mode === 'picker') {
              await password.fill('temporary-demonstration')
              await password.press('Escape')
              await password.waitFor({ state: 'hidden' })
              await submit.click()
              await password.waitFor()
            }
            assert.equal(await password.inputValue(), '')
            if (mode === 'denied') {
              await password.fill(invalid)
              await page.getByRole('button', { name: '继续', exact: true }).click()
              await page
                .getByRole('dialog', { name: '临时 Git Token', exact: true })
                .filter({ hasText: '临时 Token 无法访问' })
                .waitFor()
              assert.equal(await password.inputValue(), '')
              await assert.rejects(lstat(join(cwd, mode)), { code: 'ENOENT' })
            }
            await password.fill(marker)
            await page.getByRole('button', { name: '继续', exact: true }).click()
          }
          await verifyChild(page, machineId, cwd, join(cwd, mode), f.sha, true)
          const actual = (await readFile(join(root, 'attempts'), 'utf8')).trim().split('\n')
          assert.deepEqual(
            actual,
            attempts.map((auth) => mode + ' ' + auth),
          )
          assert(f.stats.accepted > 0)
          if (!expected) assert(!f.stats.denied && !f.stats.authRequests)
          assert((await readFile(join(cwd, mode, 'sample.bin'))).equals(f.payload))
          console.log('PASS', mode, attempts.join(' -> '), 'HEAD and payload verified')
        }
      }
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
