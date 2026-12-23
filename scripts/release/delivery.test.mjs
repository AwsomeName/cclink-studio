import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { delivery } from './delivery.mjs'
import { affectedChecks } from './affected.mjs'
import { newerDelivery } from './verify-mac.mjs'
import { withLock, mainLock, macLock, readRecord, latestPath } from './coordination.mjs'

function fixture(t, check = async () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'delivery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  const origin = join(root, 'origin.git')
  const common = join(source, '.git')
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: source,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  const write = (name, value = name) => writeFileSync(join(source, name), value + '\n')
  execFileSync('git', ['init', '-q', '-b', 'main', source])
  git('init', '--bare', '-q', '-b', 'main', origin)
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'developer@example.org')
  git('config', 'commit.gpgsign', 'false')
  git('remote', 'add', 'origin', origin)
  write('file.txt')
  git('add', 'file.txt')
  git('commit', '-qm', 'base')
  git('push', '-qu', 'origin', 'main')
  const base = git('rev-parse', 'HEAD')
  const repo = delivery(source, { check, trusted: (url) => url === origin })
  const remote = () => git('--git-dir=' + origin, 'rev-parse', 'main')
  return { repo, source, origin, common, git, write, base, remote }
}

test('three tasks on the same main publish scoped commits without touching staged or unrelated edits', async (t) => {
  const { repo, write, git, remote, base } = fixture(t)
  write('file.txt', 'draft')
  write('keep')
  git('add', 'keep')
  const files = ['first.txt', 'second.txt', 'space and [1].txt']
  files.forEach((file) => write(file))
  const tips = await Promise.all(files.map((file) => repo.submit('deliver ' + file, [file])))
  assert.equal(new Set(tips).size, 3)
  assert.equal(remote(), git('rev-parse', 'HEAD'))
  assert.deepEqual(git('diff', '--name-only', base, remote()).split('\n'), files)
  assert.equal(git('diff', '--cached', '--name-only'), 'keep')
  assert.equal(git('diff', '--name-only'), 'file.txt')
  for (const [i, tip] of tips.entries())
    assert.equal(git('show', '--format=', '--name-only', tip), files[i])
  assert.equal(repo.status().localOnly.length, 0)
})

test('unregistered local ancestor and unrelated staged paths cannot be published by recovery', async (t) => {
  const { repo, git, write, remote, base } = fixture(t)
  write('file.txt', 'not for release')
  git('commit', '-qam', 'private')
  write('next')
  await assert.rejects(repo.submit('other', ['next']), /未登记/)
  await assert.rejects(repo.resume(), /未登记/)
  assert.throws(repo.flush, /未登记/)
  assert.equal(remote(), base)
  assert.equal(repo.status().localOnly[0].registered, false)
})

test('stop before commit if checks fail, files change or an explicit scope is missing', async (t) => {
  let fail = true
  const { repo, write, git, base } = fixture(t, async () => {
    if (fail) throw Error('broken')
    write('file.txt', 'concurrent')
  })
  write('file.txt', 'approved')
  await assert.rejects(repo.submit('sample', ['file.txt']), /broken/)
  fail = false
  await assert.rejects(repo.submit('sample', ['file.txt']), /已变化/)
  for (const path of ['.', '.git/config', '../draft', '.env', 'outputs/example', '/tmp/file'])
    assert.throws(() => repo.snapshot([path]), /路径/)
  assert.throws(() => repo.snapshot(['file.txt', 'file.txt']), /文件路径/)
  git('add', 'file.txt')
  assert.throws(() => repo.snapshot(['file.txt']), /已暂存/)
  assert.equal(git('rev-parse', 'HEAD'), base)
})

test('failed push retains exact receipt, rejects tampering and resumes without a second commit', async (t) => {
  const { repo, write, git, origin, common, remote, base } = fixture(t)
  const hook = join(origin, 'hooks', 'pre-receive')
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  write('new')
  await assert.rejects(repo.submit('sample', ['new']), /push/)
  const sha = git('rev-parse', 'HEAD')
  assert.notEqual(sha, base)
  assert.equal(remote(), base)
  const receipt = join(common, 'studio-delivery', sha + '.json')
  const initial = readRecord(receipt)
  assert.deepEqual(initial.paths, ['new'])
  rmSync(hook)
  writeFileSync(receipt, JSON.stringify({ ...initial, paths: ['other'] }))
  await assert.rejects(repo.resume(), /范围/)
  assert.equal(remote(), base)
  writeFileSync(receipt, JSON.stringify(initial))
  assert.equal(await repo.resume(), sha)
  assert.equal(remote(), sha)
  assert.equal(readRecord(latestPath(common)).sha, sha)
  assert.equal(await repo.resume(), sha)
})

test('confirmed release only retries the complete registered chain matching its candidate', async (t) => {
  const { repo, write, origin, remote, git, base } = fixture(t)
  const hook = join(origin, 'hooks', 'pre-receive')
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  for (const name of ['task-a', 'task-b']) {
    write(name)
    await assert.rejects(repo.submit(name, [name]), /push/)
  }
  rmSync(hook)
  const latest = git('rev-parse', 'HEAD')
  assert.equal(repo.status().localOnly.length, 2)
  assert.throws(() => repo.flush(base), /变化/)
  assert.equal(remote(), base)
  assert.equal(repo.flush(latest), latest)
  assert.equal(remote(), latest)
})

test('release lock keeps new deliveries out until released and is freed on failure', async (t) => {
  const { repo, common, base, write, remote, git } = fixture(t)
  let waiting
  await assert.rejects(
    withLock(mainLock(common), { kind: 'release' }, async () => {
      await assert.rejects(
        withLock(mainLock(common), { kind: 'release' }, () => assert.fail('duplicate release')),
        /已有正式发布/,
      )
      write('later')
      waiting = repo.submit('later', ['later'])
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(git('rev-parse', 'HEAD'), base)
      assert.equal(remote(), base)
      throw Error('simulated release failure')
    }),
    /simulated release failure/,
  )
  const tip = await waiting
  assert.equal(remote(), tip)
  assert.ok(!existsSync(mainLock(common)))
})

test('an excluded worktree keeps its own commits and changes out of main', async (t) => {
  const { repo, write, git, remote } = fixture(t)
  const dir = repo.isolate('held')
  try {
    writeFileSync(join(dir, 'held'), 'local')
    git('-C', dir, 'add', 'held')
    git('-C', dir, 'commit', '-qm', 'local only')
    write('public')
    await repo.submit('ready', ['public'])
    assert.equal(git('ls-tree', remote(), '--', 'held'), '')
    assert.equal(git('-C', dir, 'show', 'HEAD:held'), 'local')
  } finally {
    git('worktree', 'remove', dir)
  }
})

test('five pushes keep the running check and only the newest queued descendant', async (t) => {
  const { repo, common, git, write } = fixture(t)
  const ran = []
  const waiters = []
  const request = (sha) =>
    withLock(
      macLock(common),
      { sha },
      async () => {
        ran.push(sha)
      },
      {
        interval: 5,
        superseded: () => newerDelivery(common, sha, git),
      },
    )
  write('a')
  const first = await repo.submit('a', ['a'])
  let last
  await withLock(macLock(common), { sha: first }, async () => {
    ran.push(first)
    for (const file of ['b', 'c', 'd', 'e']) {
      write(file)
      last = await repo.submit(file, [file])
      waiters.push(request(last))
    }
    assert.deepEqual(ran, [first])
  })
  assert.deepEqual(await Promise.all(waiters), [
    'superseded',
    'superseded',
    'superseded',
    undefined,
  ])
  assert.deepEqual(ran, [first, last])
  assert.equal(
    newerDelivery(common, first, () => first),
    false,
  )
  assert.equal(
    newerDelivery(common, first, () => last),
    false,
  )
})

test('changed domains map to focused tests, one build and isolated desktop scenarios', () => {
  const steps = affectedChecks([
    'src/main/fs/file-clipboard.ts',
    'src/markdown.ts',
    'src/keybindings.ts',
    'src/codexhost.ts',
    'src/runtime-quota/index.ts',
  ])
  const plan = steps.flat().join(' ')
  for (const part of [
    'finder-paste',
    'smoke:workflow',
    'markdown-autosave',
    'mac-shortcuts',
    'remote-message-queue',
    '--offline',
    'runtime-quota/',
    'codexhost-connection-store.test',
  ])
    assert.ok(plan.includes(part), part)
  assert.equal(steps.filter((s) => s[1] === 'electron-vite').length, 1)
  assert.ok(!plan.includes('--real'))
  assert.deepEqual(affectedChecks(['scripts/release/verify-mac.mjs']), [
    ['verify:release'],
    ['verify:package-boundary'],
  ])
  assert.deepEqual(affectedChecks(['docs/development.md']), [])
  const cli = readFileSync('scripts/oss-release.mjs', 'utf8')
  assert.match(
    cli,
    /withLock\(releaseLockPath\(\)[\s\S]*await confirmRelease\(tag, false, options.yes\)[\s\S]*\.flush\(sourceSha\)[\s\S]*await verifyMac\(sourceSha, true\)/,
  )
})
