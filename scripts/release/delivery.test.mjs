import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { monitor, observeCi } from './verification-job.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { delivery, mainCiRuns, taskSummary } from './delivery.mjs'
import { affectedChecks } from './affected.mjs'
import { releaseStages } from '../oss-release.mjs'
import { newerDelivery, scheduledVerification, runMacSteps } from './verify-mac.mjs'
import {
  withLock,
  mainLock,
  macLock,
  readRecord,
  latestPath,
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
    /await confirmRelease\(tag, false, options.yes\)[\s\S]*releaseStages\(commonDirectory\(\)[\s\S]*\.flush\(sourceSha\)[\s\S]*await verifyMac\(sourceSha, true, \{ release: true \}\)/,
  )
})

test('preflight shows committed, excluded, checking and failed work without staging it', async (t) => {
  let fail = true
  const { repo, write, git, common, base, source } = fixture(t, async (candidate) => {
    assert.ok(
      repo.status().tasks.some((task) => task.tree === candidate.tree && task.state === 'checking'),
    )
    if (fail) throw Error('smoke failed')
  })
  git('tag', 'v1.0.0', base)
  write('draft')
  write('file.txt', 'ready')
  await assert.rejects(repo.submit('work in progress', ['draft']), /smoke failed/)
  fail = false
  const sha = await repo.submit('ready', ['file.txt'])
  repo.noteCi({ headSha: sha, status: 'completed', conclusion: 'failure', url: 'ci-run' })
  const path = macResultPath(common, sha)
  mkdirSync(join(common, 'studio-delivery', 'mac'))
  saveRecord(path, { sha, state: 'failure', failures: ['workflow'] })
  mkdirSync(join(source, 'outputs'))
  write('outputs/local.patch')
  repo.noteSuperseded(sha)
  repo.noteSuperseded(base)
  assert.equal(readRecord(macResultPath(common, base)).state, 'superseded')
  const status = repo.status()
  assert.equal(status.since, 'v1.0.0')
  assert.deepEqual(status.commits, [
    {
      sha,
      batch: sha,
      message: 'ready',
      registered: true,
      mac: 'failure',
      failures: ['workflow'],
      ci: 'failure',
    },
  ])
  assert.deepEqual(status.patches, ['local.patch'])
  assert.equal(status.tasks[0].state, 'failed')
  assert.equal(status.tasks[0].message, 'work in progress')
  assert.ok(status.uncommitted.includes('?? draft'))
  assert.equal(git('diff', '--cached', '--stat'), '')
  assert.equal(status.ci.url, 'ci-run')
  await repo.submit('fix', ['draft'], { repair: true })
  assert.deepEqual(repo.status().tasks, [])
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
          await repo.submit('fix', ['fix'], { repair: true })
        },
        current: () => git('rev-parse', 'HEAD'),
        remote,
        commit: () => assert.fail('changed HEAD cannot be tagged'),
        monitor: () => assert.fail('no workflow should be started'),
      }),
    )
  await assert.rejects(release(), /漂移/)
  assert.notEqual(remote(), base)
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

test('continuous pushes finish the active delivery and coalesce only unstarted descendants', async (t) => {
  const common = queueFixture(t)
  let latest = 0
  const states = []
  const steps = []
  const pending = []
  const request = (sha) =>
    scheduledVerification(common, sha, {
      report: true,
      superseded: () => sha !== String(latest),
      passed: () => false,
      setStatus: (state) => states.push([sha, state]),
      interval: 5,
      execute: (run) =>
        runMacSteps(common, (step) =>
          run(step.name, () => {
            steps.push([sha, step.name])
            if (sha === '0') pending.push(request(String(++latest)))
          }),
        ),
    })
  await request('0')
  const outcomes = await Promise.all(pending)
  const suite = [
    'install',
    'verify',
    'local',
    'ui',
    'workflow',
    'restore',
    'update-recovery',
    'auth-window',
  ]
  assert.deepEqual(outcomes, [...Array(7).fill('superseded'), undefined])
  assert.deepEqual(
    steps,
    ['0', '8'].flatMap((sha) => suite.map((name) => [sha, name])),
  )
  assert.deepEqual(states, [
    ['0', 'pending'],
    ['0', 'success'],
    ['8', 'pending'],
    ['8', 'success'],
  ])
  assert.equal(readRecord(macResultPath(common, '0')).state, 'success')
  assert.equal(readRecord(macResultPath(common, '8')).state, 'success')
  assert.deepEqual(macQueue(common), [])
})

test('a newer push cannot hide a running delivery failure or skip later smoke groups', async (t) => {
  const common = queueFixture(t)
  const steps = []
  const states = []
  await assert.rejects(
    scheduledVerification(common, 'broken', {
      report: true,
      superseded: () => steps.includes('verify'),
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
      release: true,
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

test('overlapping delivery and release for a SHA share success or failure, separate retry still works', async (t) => {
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
    /printDeliveryStatus\(repo.status\(\{ refreshCi: true \}\)\)/,
  )
})

test('retry summaries preserve prior failure counts and both active sessions', () => {
  const task = { message: 'fix', paths: ['a'], state: 'failed', startedAt: '1' }
  const attempts = [
    task,
    { ...task, startedAt: '2' },
    { ...task, paths: ['b'] },
    { ...task, state: 'checking', startedAt: '3' },
    { ...task, state: 'committing', startedAt: '4' },
  ]
  const summary = taskSummary(attempts)
  assert.equal(summary.length, 3)
  assert.deepEqual(
    summary.map((t) => t.state),
    ['committing', 'checking', 'failed'],
  )
  assert.equal(summary[0].previousFailures, 2)
  assert.deepEqual(summary[2].paths, ['b'])
  assert.deepEqual(taskSummary(attempts), summary)
})

test('superseding a release after a green UI group reports only actual earlier failures', async (t) => {
  const common = queueFixture(t)
  for (const fail of [true, false]) {
    let newer = false
    const sha = fail ? 'prior-failure' : 'no-failure'
    const states = []
    const outcome = await scheduledVerification(common, sha, {
      report: true,
      release: true,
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

test('independent delivery processes batch one push and hand off one verification without waiting for it', async (t) => {
  const { source, origin, repo, git, common, remote, write, base } = fixture(t)
  const names = ['a.txt', 'b.txt', 'c.txt']
  names.forEach((name) => write(name))
  writeFileSync(join(origin, 'hooks', 'post-receive'), '#!/bin/sh\necho push >> pushes\n', {
    mode: 0o755,
  })
  const moduleUrl = new URL('./delivery.mjs', import.meta.url).href
  const run = async (file) => {
    const script = `
      import { delivery } from ${JSON.stringify(moduleUrl)}
      import { appendFileSync, writeFileSync, existsSync } from 'node:fs'
      import { setTimeout as delay } from 'node:timers/promises'
      const file = process.argv[1]
      const repo = delivery(process.cwd(), {
        trusted: url => url === process.argv[2],
        check: async () => {
          writeFileSync('.git/' + file, '')
          for(let i = 0; i < 500; i++){
            if (['a.txt','b.txt','c.txt'].every(name => existsSync('.git/' + name))) return
            await delay(20)
          }
          throw Error('missing concurrent task')
        },
        batchMs: 100,
        schedule: (sha, path) => {
          appendFileSync('.git/dispatched', sha+'\\n')
          writeFileSync(path, JSON.stringify({sha, state:'running',pid:process.ppid}))
        }
      })
      console.log('member', await repo.submit(file, [file]))
    `
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', script, file, origin],
      { cwd: source },
    )
    return stdout.match(/member ([0-9a-f]{40})/)[1]
  }
  const tips = await Promise.all(names.map(run))
  const tip = remote()
  assert.equal(git('rev-list', '--count', base + '..' + tip), '3')
  assert.equal(readFileSync(join(origin, 'pushes'), 'utf8'), 'push\n')
  assert.equal(readFileSync(join(common, 'dispatched'), 'utf8'), tip + '\n')
  for (const [i, member] of tips.entries()) {
    assert.equal(git('show', '--format=', '--name-only', member), names[i])
    assert.equal(repo.progress(member).sha, tip)
    assert.equal(repo.progress(member).verification.state, 'running')
  }
  assert.equal(repo.status().localOnly.length, 0)
  assert.equal(repo.status().commits.filter((entry) => entry.batch === tip).length, 3)
})

test('background failure or interruption remains visible and resumes without committing or duplicating active checks', async (t) => {
  const { source, origin, git, write, remote } = fixture(t)
  let calls = 0
  let record
  const repo = delivery(source, {
    trusted: (url) => url === origin,
    schedule: (sha, path) => {
      record = path
      if (++calls === 1) throw Error('startup failed')
      saveRecord(path, { sha, state: 'running', pid: process.pid })
    },
  })
  write('a')
  await assert.rejects(repo.submit('task', ['a']), /startup failed/)
  const tip = remote()
  assert.equal(git('rev-parse', 'HEAD'), tip)
  assert.equal(await repo.resume(), tip)
  assert.equal(await repo.resume(), tip)
  assert.equal(calls, 2)
  saveRecord(record, { sha: tip, state: 'running', pid: -1 })
  assert.equal(repo.status().verification.state, 'interrupted')
  await repo.resume()
  assert.equal(calls, 3)
  assert.equal(git('rev-parse', 'HEAD'), tip)
  await monitor(tip, record, repo, {
    mac: async () => {
      throw Error('broken')
    },
    ci: async () => 'success',
  })
  assert.equal(repo.progress(tip).verification.state, 'failure')
  assert.equal(repo.progress(tip).verification.mac, 'failure')
  await monitor(tip, record, repo, { mac: async () => 'superseded', ci: async () => 'success' })
  assert.equal(repo.progress(tip).verification.state, 'superseded')
  assert.equal(repo.status().mac.state, 'superseded')
  await monitor(tip, record, repo, { mac: async () => {}, ci: async () => 'failure' })
  assert.equal(repo.progress(tip).verification.state, 'failure')
})

test('observer retries discovery, follows only the exact batch run and never promotes missing CI', async () => {
  const seen = []
  let count = 0
  const repo = { noteCi: (run) => seen.push(run.status) }
  const sleep = async () => {}
  const runs = () => {
    count++
    if (count === 1) throw Error('offline')
    if (count === 2) return [{ headSha: 'other', status: 'completed', conclusion: 'success' }]
    return [{ headSha: 'tip', status: count === 3 ? 'queued' : 'completed', conclusion: 'success' }]
  }
  assert.equal(await observeCi('tip', repo, { runs, sleep }), 'success')
  assert.deepEqual(seen, ['queued', 'completed'])
  assert.equal(await observeCi('tip', repo, { runs: () => [], sleep }), 'unknown')
})

test('an admitted headless check frees the desktop for focused smoke but excludes a second suite', async (t) => {
  const common = queueFixture(t)
  const events = []
  let later
  await scheduledVerification(common, 'first', {
    report: false,
    passed: () => false,
    superseded: () => false,
    interval: 5,
    execute: async (run) => {
      await run('verify', async () => {
        assert.equal(existsSync(macLock(common)), false)
        assert.equal(macQueue(common)[0].headless, 'verify')
        later = withMacQueue(
          common,
          { kind: 'verify' },
          (slot) => slot('prepare', () => events.push('later')),
          { interval: 5 },
        )
        await withMacQueue(
          common,
          { kind: 'repair' },
          (slot) =>
            slot('focused', () => {
              assert.equal(readRecord(macLock(common)).step, 'focused')
              events.push('focused')
            }),
          { interval: 5 },
        )
        events.push('verified')
      })
      await run('local', () => {
        assert.equal(readRecord(macLock(common)).step, 'local')
        events.push('local')
      })
    },
  })
  await later
  assert.deepEqual(events, ['focused', 'verified', 'local', 'later'])
  assert.deepEqual(macQueue(common), [])
  await assert.rejects(
    withMacQueue(common, { kind: 'verify' }, (slot) =>
      slot('verify', () => {}, { desktop: false }),
    ),
    /未经调度/,
  )
})

test('detached observer confirms handoff and persists failed preflight and CI after the caller exits', async (t) => {
  const { repo, source, common, git, write } = fixture(t)
  write('ready')
  const sha = await repo.submit('task', ['ready'])
  // All Git operations after this point are local reads. The only gh on
  // this child PATH is the fixture and it never authorizes a Mac run.
  git('remote', 'set-url', 'origin', 'https://github.com/AwsomeName/cclink-studio.git')
  const bin = join(common, 'bin')
  mkdirSync(bin)
  const jobs = join(common, 'studio-delivery', 'jobs')
  mkdirSync(jobs)
  const path = join(jobs, sha + '.json')
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh
if [ "$1" = run ]; then
  echo '[{"headSha":"${sha}","status":"completed","conclusion":"failure","url":"test-ci"}]'
elif [ "$2" = user ]; then
  echo not-an-owner
else
  echo '[]'
fi
`,
    { mode: 0o755 },
  )
  const moduleUrl = new URL('./verification-job.mjs', import.meta.url).href
  const code = `import {schedule} from ${JSON.stringify(moduleUrl)}
    await schedule(process.argv[1],process.argv[2])`
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, sha, path], {
    cwd: source,
    env: { PATH: bin + ':' + process.env.PATH, HOME: source, GIT_CONFIG_NOSYSTEM: '1' },
  })
  for (let n = 0; n < 200 && readRecord(path)?.state === 'running'; n++)
    await new Promise((resolve) => setTimeout(resolve, 50))
  const job = readRecord(path)
  assert.equal(job.sha, sha)
  assert.equal(job.state, 'failure')
  assert.equal(job.mac, 'failure')
  assert.match(job.macError, /仅仓库所有者|Apple Silicon/)
  assert.equal(job.ci, 'failure')
  assert.equal(repo.progress(sha).ci.url, 'test-ci')
})
