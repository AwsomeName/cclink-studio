import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { delivery, mainCiRuns } from './delivery.mjs'
import { affectedChecks } from './affected.mjs'
import { releaseStages } from '../oss-release.mjs'
import { scheduledVerification, runMacSteps } from './verify-mac.mjs'
import {
  withLock,
  mainLock,
  macLock,
  readRecord,
  withMacQueue,
  macQueue,
  macResultPath,
  publisherLock,
  saveRecord,
} from './coordination.mjs'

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

test('three tasks on main create scoped local commits without touching staged or unrelated edits', async (t) => {
  const { repo, write, git, remote, base } = fixture(t)
  write('file.txt', 'draft')
  write('keep')
  git('add', 'keep')
  const files = ['first.txt', 'second.txt', 'space and [1].txt']
  files.forEach((file) => write(file))
  const tips = await Promise.all(files.map((file) => repo.commitLocal('deliver ' + file, [file])))
  assert.equal(new Set(tips).size, 3)
  assert.equal(remote(), base)
  assert.equal(repo.status().localOnly.length, 3)
  assert.equal(await repo.syncMain(), git('rev-parse', 'HEAD'))
  assert.equal(remote(), git('rev-parse', 'HEAD'))
  assert.deepEqual(git('diff', '--name-only', base, remote()).split('\n'), files)
  assert.equal(git('diff', '--cached', '--name-only'), 'keep')
  assert.equal(git('diff', '--name-only'), 'file.txt')
  for (const [i, tip] of tips.entries())
    assert.equal(git('show', '--format=', '--name-only', tip), files[i])
  assert.equal(repo.status().localOnly.length, 0)
})

test('unregistered ancestors block a release sync but never block local development', async (t) => {
  const { repo, git, write, remote, base } = fixture(t)
  write('file.txt', 'not for release')
  git('commit', '-qam', 'private')
  write('next')
  await repo.commitLocal('other', ['next'])
  await assert.rejects(repo.syncMain(), /未登记/)
  assert.equal(remote(), base)
  assert.deepEqual(
    repo.status().localOnly.map((item) => item.registered),
    [false, true],
  )
})

test('local delivery requires explicit, unstaged task files', async (t) => {
  const { repo, write, git, base } = fixture(t)
  write('file.txt', 'approved')
  await assert.rejects(repo.commitLocal('sample', []), /文件路径/)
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
  await repo.commitLocal('sample', ['new'])
  await assert.rejects(repo.syncMain(), /push/)
  const sha = git('rev-parse', 'HEAD')
  assert.notEqual(sha, base)
  assert.equal(remote(), base)
  const receipt = join(common, 'studio-delivery', sha + '.json')
  const initial = readRecord(receipt)
  assert.deepEqual(initial.paths, ['new'])
  rmSync(hook)
  writeFileSync(receipt, JSON.stringify({ ...initial, paths: ['other'] }))
  await assert.rejects(repo.syncMain(), /范围/)
  assert.equal(remote(), base)
  writeFileSync(receipt, JSON.stringify(initial))
  assert.equal(await repo.syncMain(), sha)
  assert.equal(remote(), sha)
  assert.equal(await repo.syncMain(), sha)
})

test('confirmed release only retries the complete registered chain matching its candidate', async (t) => {
  const { repo, write, remote, git, base } = fixture(t)
  for (const name of ['task-a', 'task-b']) {
    write(name)
    await repo.commitLocal(name, [name])
  }
  const latest = git('rev-parse', 'HEAD')
  assert.equal(repo.status().localOnly.length, 2)
  assert.throws(() => repo.flush(base), /变化/)
  assert.equal(remote(), base)
  await repo.checkLocal(latest)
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
      waiting = repo.commitLocal('later', ['later'])
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(git('rev-parse', 'HEAD'), base)
      assert.equal(remote(), base)
      throw Error('simulated release failure')
    }),
    /simulated release failure/,
  )
  const tip = await waiting
  assert.equal(remote(), base)
  assert.equal(git('rev-parse', 'HEAD'), tip)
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
    await repo.commitLocal('ready', ['public'])
    await repo.syncMain()
    assert.equal(git('ls-tree', remote(), '--', 'held'), '')
    assert.equal(git('-C', dir, 'show', 'HEAD:held'), 'local')
  } finally {
    git('worktree', 'remove', dir)
  }
})

test('development CLI works without origin or GitHub and never dispatches checks', (t) => {
  const { repo, source, git, write, common } = fixture(t)
  git('remote', 'remove', 'origin')
  const gh = join(common, 'gh')
  writeFileSync(gh, '#!/bin/sh\ntouch "$0.called"\nexit 1\n', { mode: 0o755 })
  const cli = (...args) =>
    execFileSync(
      process.execPath,
      [join(process.cwd(), 'scripts/release/deliver.mjs'), '--', ...args],
      {
        cwd: source,
        encoding: 'utf8',
        stdio: 'pipe',
        env: { ...process.env, PATH: common + ':' + process.env.PATH },
      },
    )
  write('codexhost.ts')
  assert.match(cli('--plan', '--', 'codexhost.ts'), /releaseChecks/)
  assert.match(cli('-m', 'local', '--', 'codexhost.ts'), /已提交本地 main/)
  write('fix')
  assert.match(cli('--repair', '-m', 'local fix', '--', 'fix'), /未推送/)
  assert.doesNotMatch(cli('--status'), /Linux|Mac|CI|queue/)
  assert.throws(() => cli('--resume'), /开发只提交本地/)
  assert.equal(existsSync(gh + '.called'), false)
  assert.equal(repo.submit, undefined)
  assert.equal(repo.resume, undefined)
  assert.deepEqual(macQueue(common), [])
  assert.equal(git('rev-list', '--count', 'HEAD'), '3')
})

function advanceRemote({ git, origin, source }, name = 'upstream.txt') {
  const other = join(source, '..', 'other')
  git('clone', '--quiet', origin, other)
  writeFileSync(join(other, name), 'upstream\n')
  git('-C', other, 'add', name)
  git(
    '-C',
    other,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=developer@example.org',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'upstream',
  )
  git('-C', other, 'push', 'origin', 'main')
  return git('-C', other, 'rev-parse', 'HEAD')
}

test('release sync fetches and fast-forwards without disturbing unrelated edits or the index', async (t) => {
  const f = fixture(t, () => assert.fail('nothing to push'))
  const upstream = advanceRemote(f)
  f.write('staged')
  f.git('add', 'staged')
  f.write('file.txt', 'draft')
  assert.equal(await f.repo.syncMain(), upstream)
  assert.equal(f.git('rev-parse', 'HEAD'), upstream)
  assert.equal(f.git('diff', '--cached', '--name-only'), 'staged')
  assert.equal(f.git('diff', '--name-only'), 'file.txt')
  assert.equal(f.remote(), upstream)
})

test('fast-forward refuses overlapping edits, including ignored files', async (t) => {
  for (const name of ['file.txt', 'ignored']) {
    const f = fixture(t)
    const upstream = advanceRemote(f, name)
    f.write('.gitignore', 'ignored')
    f.write(name, 'draft')
    await assert.rejects(f.repo.syncMain(), /merge/)
    assert.equal(readFileSync(join(f.source, name), 'utf8'), 'draft\n')
    assert.equal(f.git('rev-parse', 'HEAD'), f.base)
    assert.equal(f.remote(), upstream)
  }
})

test('divergence preserves both tips and skips release checks', async (t) => {
  const f = fixture(t, () => assert.fail('diverged'))
  const upstream = advanceRemote(f)
  f.write('local')
  const tip = await f.repo.commitLocal('local', ['local'])
  await assert.rejects(f.repo.syncMain(), /分叉/)
  assert.equal(f.git('rev-parse', 'HEAD'), tip)
  assert.equal(f.remote(), upstream)
})

test('a legacy receipt cannot bypass the release session checks', async (t) => {
  const checked = []
  const f = fixture(t, async (candidate) => checked.push(candidate.paths))
  f.write('old')
  const tip = await f.repo.commitLocal('old', ['old'])
  const receipt = join(f.common, 'studio-delivery', tip + '.json')
  saveRecord(receipt, { ...readRecord(receipt), state: 'ready' })
  assert.throws(() => f.repo.flush(tip), /专项检查/)
  await f.repo.syncMain()
  assert.deepEqual(checked, [['old']])
  assert.equal(f.remote(), tip)
})

test('release sync rejects a different push URL before fetching or publishing', async (t) => {
  const f = fixture(t)
  const upstream = advanceRemote(f)
  f.git('remote', 'set-url', '--push', 'origin', f.source)
  await assert.rejects(f.repo.syncMain(), /不是预期/)
  assert.equal(f.git('rev-parse', 'origin/main'), f.base)
  assert.equal(f.remote(), upstream)
})

test('release sync stops on remote drift during checks', async (t) => {
  let upstream
  const f = fixture(t, async () => {
    upstream = advanceRemote(f)
  })
  f.write('one')
  const tip = await f.repo.commitLocal('first', ['one'])
  await assert.rejects(f.repo.syncMain(), /远端 main 已变化/)
  assert.equal(f.remote(), upstream)
  assert.equal(f.git('rev-parse', 'HEAD'), tip)
})

test('sync refuses to include a new development commit during release checks', async (t) => {
  const f = fixture(t, async () => {
    f.write('later')
    await f.repo.commitLocal('later', ['later'])
  })
  f.write('one')
  await f.repo.commitLocal('first', ['one'])
  await assert.rejects(f.repo.syncMain(), /专项检查期间/)
  assert.equal(f.remote(), f.base)
  assert.equal(f.repo.status().localOnly.length, 2)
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
    /await confirmRelease\(tag, false, options.yes\)[\s\S]*releaseStages\(commonDirectory\(\)[\s\S]*\.flush\(sourceSha\)[\s\S]*await verifyMac\(sourceSha, true, \{ release: true \}\)/,
  )
})

test('local inventory excludes CI and desktop state even when a Mac failure is recorded', async (t) => {
  const { repo, write, git, common, base, source } = fixture(t)
  git('tag', 'v1.0.0', base)
  write('draft')
  write('file.txt', 'ready')
  const sha = await repo.commitLocal('ready', ['file.txt'])
  mkdirSync(join(common, 'studio-delivery', 'mac'))
  saveRecord(macResultPath(common, sha), { sha, state: 'failure', failures: ['workflow'] })
  mkdirSync(join(source, 'outputs'))
  write('outputs/local.patch')
  const status = repo.status()
  assert.equal(status.since, 'v1.0.0')
  assert.deepEqual(status.commits, [{ sha, message: 'ready', registered: true }])
  assert.deepEqual(status.patches, ['local.patch'])
  assert.ok(status.uncommitted.includes('?? draft'))
  assert.equal(git('diff', '--cached', '--stat'), '')
})

test('release permits repairs during verification and refuses a changed tip before creating a version', async (t) => {
  const { repo, common, base, write, remote, git } = fixture(t)
  const release = () =>
    withLock(publisherLock(common), { kind: 'release' }, () =>
      releaseStages(common, {
        prepare: () => {
          assert.equal(readRecord(mainLock(common)).kind, 'release')
          return repo.flush(base)
        },
        verify: async () => {
          assert.ok(!existsSync(mainLock(common)))
          await assert.rejects(release(), /已有正式发布/)
          write('fix')
          await repo.commitLocal('fix', ['fix'])
        },
        current: () => git('rev-parse', 'HEAD'),
        remote,
        commit: () => assert.fail('changed HEAD cannot be tagged'),
        monitor: () => assert.fail('no workflow should be started'),
      }),
    )
  await assert.rejects(release(), /漂移/)
  assert.equal(remote(), base)
  assert.equal(git('tag', '--list'), '')
  assert.ok(!existsSync(mainLock(common)) && !existsSync(publisherLock(common)))
})

test('release locks both writes, rejects remote drift and unlocks before monitoring', async (t) => {
  const { common, base } = fixture(t)
  const stages = {
    prepare: () => base,
    verify: () => assert.ok(!existsSync(mainLock(common))),
    current: () => base,
    remote: () => base,
    commit: () => {
      assert.equal(readRecord(mainLock(common)).kind, 'release')
      return 'immutable-tag'
    },
    monitor: (tag) => {
      assert.equal(tag, 'immutable-tag')
      assert.ok(!existsSync(mainLock(common)))
    },
  }
  await releaseStages(common, stages)
  await assert.rejects(releaseStages(common, { ...stages, remote: () => 'other' }), /漂移/)
  await assert.rejects(
    releaseStages(common, {
      ...stages,
      verify: () => {
        throw Error('not green')
      },
    }),
    /not green/,
  )
  assert.ok(!existsSync(mainLock(common)))
})

function queueFixture(t) {
  const common = mkdtempSync(join(tmpdir(), 'studio-queue-test-'))
  t.after(() => rmSync(common, { recursive: true, force: true }))
  return common
}

test('repair wins at a step boundary, then focused tasks FIFO, continuing all original checks', async (t) => {
  const common = queueFixture(t)
  const order = []
  const pending = []
  const queue = (kind, name) =>
    withMacQueue(
      common,
      { kind },
      (run) =>
        run(name, () => {
          assert.equal(readRecord(macLock(common)).step, name)
          order.push(name)
        }),
      { interval: 5 },
    )
  await withMacQueue(
    common,
    { kind: 'verify' },
    (run) =>
      runMacSteps(common, (step) =>
        run(step.name, async () => {
          order.push(step.name)
          if (step.name === 'verify') {
            pending.push(
              queue('verify', 'later'),
              queue('affected', 'first'),
              queue('affected', 'second'),
              queue('repair', 'fix'),
            )
            assert.equal(readRecord(macLock(common)).step, 'verify')
          }
        }),
      ),
    { interval: 5 },
  )
  await Promise.all(pending)
  assert.deepEqual(order, [
    'install',
    'verify',
    'fix',
    'first',
    'second',
    'local',
    'ui',
    'workflow',
    'restore',
    'update-recovery',
    'auth-window',
    'later',
  ])
  assert.deepEqual(macQueue(common), [])
  assert.ok(!existsSync(macLock(common)))
})

test('focused arrivals during a yield cannot keep extending the same break', async (t) => {
  const common = queueFixture(t)
  const order = []
  const waiting = []
  const focused = (name, enqueueNext) =>
    withMacQueue(
      common,
      { kind: 'repair' },
      (run) =>
        run(name, () => {
          order.push(name)
          enqueueNext?.()
        }),
      { interval: 5 },
    )
  await withMacQueue(
    common,
    { kind: 'verify' },
    async (run) => {
      await run('verify', () => {
        order.push('verify')
        waiting.push(focused('first', () => waiting.push(focused('late'))))
      })
      await run('local', () => order.push('local'))
      await run('ui', () => order.push('ui'))
    },
    { interval: 5 },
  )
  await Promise.all(waiting)
  assert.deepEqual(order, ['verify', 'first', 'local', 'late', 'ui'])
  assert.deepEqual(macQueue(common), [])
})

test('a failed Mac check still runs later smoke groups for the same release', async (t) => {
  const common = queueFixture(t)
  const steps = []
  const states = []
  await assert.rejects(
    scheduledVerification(common, 'broken', {
      report: true,
      superseded: () => false,
      passed: () => false,
      setStatus: (state) => states.push(state),
      execute: (run) =>
        runMacSteps(common, (step) =>
          run(step.name, () => {
            steps.push(step.name)
            if (step.name === 'verify') throw Error('fixture failure')
          }),
        ),
    }),
    /Mac 检查失败 verify/,
  )
  assert.equal(steps.at(-1), 'auth-window')
  assert.deepEqual(states, ['pending', 'failure'])
  assert.deepEqual(readRecord(macResultPath(common, 'broken')).failures, ['verify'])
})

test('a release candidate still stops between groups on source drift', async (t) => {
  const common = queueFixture(t)
  const states = []
  const steps = []
  let newer = false
  const verify = (sha) =>
    scheduledVerification(common, sha, {
      report: true,
      superseded: () => sha === 'old' && newer,
      passed: () => false,
      setStatus: (state) => states.push([sha, state]),
      interval: 5,
      execute: (run) =>
        runMacSteps(common, (step) =>
          run(step.name, () => {
            steps.push(step.name)
            if (step.name === 'verify') newer = true
          }),
        ),
    })
  assert.equal(await verify('old'), 'superseded')
  assert.equal(readRecord(macResultPath(common, 'old')).state, 'superseded')
  await verify('new')
  assert.deepEqual(steps, [
    'install',
    'verify',
    'install',
    'verify',
    'local',
    'ui',
    'workflow',
    'restore',
    'update-recovery',
    'auth-window',
  ])
  assert.deepEqual(states, [
    ['old', 'pending'],
    ['old', 'error'],
    ['new', 'pending'],
    ['new', 'success'],
  ])
  assert.deepEqual(macQueue(common), [])
})

test('overlapping release checks for a SHA share success or failure, separate retry still works', async (t) => {
  const common = queueFixture(t)
  for (const fail of [false, true]) {
    const sha = fail ? 'broken' : 'green'
    let attempts = 0
    let state
    const request = () =>
      scheduledVerification(common, sha, {
        report: true,
        interval: 5,
        superseded: () => false,
        passed: () => state === 'success',
        setStatus: (s) => {
          state = s
        },
        execute: (run) =>
          run('workflow', () => {
            attempts++
            if (fail && attempts === 1) throw Error('fixture failure')
          }),
      })
    const results = await Promise.allSettled([request(), request()])
    assert.deepEqual(
      results.map((r) => r.status),
      fail ? ['rejected', 'rejected'] : ['fulfilled', 'fulfilled'],
    )
    assert.equal(attempts, 1)
    if (fail) {
      assert.equal(state, 'failure')
      await request()
      assert.equal(attempts, 2)
    }
    assert.equal(state, 'success')
    assert.deepEqual(macQueue(common), [])
  }
})

test('status, menu, IPC and browser changes cover cross-domain regressions once', () => {
  for (const file of [
    'StatusBar.tsx',
    'components/status-bar/RunningWork.tsx',
    'context-menu-trigger.ts',
    'project-strip.css',
  ]) {
    const steps = affectedChecks(['src/' + file])
    for (const name of [
      'verify:context-actions',
      'smoke:workflow',
      'context-actions.test',
      'status-bar/',
      'typecheck',
    ])
      assert.ok(steps.flat().includes(name), name)
  }
  for (const file of [
    'preload/browser-api.ts',
    'main/ipc/ipc-event-flow-inventory.ts',
    'main/browser/browser-manager.ts',
    'shared/ipc/browser.ts',
    'shared/git/git-contract.ts',
  ])
    assert.ok(
      affectedChecks(['src/' + file])
        .flat()
        .includes('ipc-contract.test'),
    )
  const steps = affectedChecks(['src/StatusBar.tsx', 'scripts/workflow-smoke.mjs'])
  assert.equal(steps.flat().filter((s) => s === 'smoke:workflow').length, 1)
  assert.ok(steps.flat().includes('scripts/finder-paste-smoke.mjs'))
})

test('live summaries only query main push CI and retain the exact delivery filter', () => {
  for (const sha of [undefined, 'a'.repeat(40)]) {
    const runs = mainCiRuns(sha, (file, args) => {
      assert.equal(file, 'gh')
      assert.deepEqual(args.slice(0, 10), [
        'run',
        'list',
        '--repo',
        'AwsomeName/cclink-studio',
        '--workflow',
        'ci.yml',
        '--event',
        'push',
        '--branch',
        'main',
      ])
      assert.deepEqual(args.slice(10, 12), sha ? ['--commit', sha] : ['--limit', '100'])
      return '[{"conclusion":"cancelled"}]'
    })
    assert.equal(runs[0].conclusion, 'cancelled')
  }
  assert.match(
    readFileSync('scripts/oss-release.mjs', 'utf8'),
    /printDeliveryStatus\(repo.releaseStatus\(\)\)/,
  )
})

test('superseding a release after a green UI group reports only actual earlier failures', async (t) => {
  const common = queueFixture(t)
  for (const fail of [true, false]) {
    let newer = false
    const sha = fail ? 'prior-failure' : 'no-failure'
    const states = []
    const outcome = await scheduledVerification(common, sha, {
      report: true,
      superseded: () => newer,
      passed: () => false,
      setStatus: (state) => states.push(state),
      execute: (run) =>
        runMacSteps(common, (step) =>
          run(step.name, () => {
            if (step.name === 'verify' && fail) throw Error('fixture timeout')
            if (step.name === 'ui') newer = true
          }),
        ),
    })
    assert.equal(outcome, 'superseded')
    const result = readRecord(macResultPath(common, sha))
    assert.equal(result.supersededAt, 'ui')
    assert.deepEqual(result.failures, fail ? ['verify'] : [])
    assert.deepEqual(states, ['pending', 'error'])
  }
})

test('local main commits need neither a remote nor a free Mac, release checks their combined scope once', async (t) => {
  const checked = []
  const { repo, git, write, remote, base, common, origin } = fixture(t, async (candidate) =>
    checked.push(candidate),
  )
  const offline = origin + '-offline'
  const { renameSync } = await import('node:fs')
  renameSync(origin, offline)
  let tip
  try {
    await withLock(macLock(common), { kind: 'verify' }, async () => {
      for (const name of ['codexhost.ts', 'status-bar.ts']) {
        write(name)
        tip = await repo.commitLocal(name, [name])
      }
    })
    assert.equal(checked.length, 0)
    assert.equal(git('rev-parse', 'HEAD'), tip)
    assert.equal(repo.status().localOnly.length, 2)
    assert.deepEqual(macQueue(common), [])
  } finally {
    renameSync(offline, origin)
  }
  assert.equal(remote(), base)
  assert.throws(() => repo.flush(tip), /专项检查/)
  await repo.checkLocal(tip)
  assert.equal(checked.length, 1)
  assert.equal(checked[0].base, tip)
  assert.deepEqual(checked[0].paths, ['codexhost.ts', 'status-bar.ts'])
  assert.ok(checked[0].checks.flat().includes('smoke:workflow'))
  assert.ok(checked[0].checks.flat().includes('scripts/remote-message-queue-smoke.mjs'))
  assert.equal(repo.flush(tip), tip)
  assert.equal(remote(), tip)
})

test('failed or stale release checks cannot publish local work', async (t) => {
  let fail = true
  const { repo, remote, base, write } = fixture(t, async () => {
    if (fail) throw Error('failed check')
  })
  write('one')
  const first = await repo.commitLocal('first', ['one'])
  await assert.rejects(repo.checkLocal(first), /failed check/)
  assert.throws(() => repo.flush(first), /专项检查/)
  fail = false
  await repo.checkLocal(first)
  write('two')
  const next = await repo.commitLocal('second', ['two'])
  assert.throws(() => repo.flush(next), /专项检查/)
  assert.equal(remote(), base)
})
