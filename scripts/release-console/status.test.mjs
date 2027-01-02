import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { activeRun } from './runs.mjs'
import { controller } from './server.mjs'
import { releaseContents } from './facts.mjs'
import { statusController, writeStatus, runContents } from './status.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'studio-status-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, '.cache/release-console')
  const read = () => JSON.parse(readFileSync(join(root, 'outputs/release-status.json'), 'utf8'))
  const git = {
    version: '1.2.3',
    next: '1.2.4',
    branch: 'main',
    locks: [],
    tags: new Set(),
    head: 'source',
    tree: 'tree',
    trees: new Set(['tree']),
    commits: new Set(['base']),
  }
  const cloud = {
    tags: new Set(),
    remote: 'base',
    latestSha: 'base',
    contents: [{ sha: '123456789', time: 1, title: 'release change' }],
  }
  const options = {
    root,
    dir,
    local: async () => ({ ...git, at: Date.now() + 1 }),
    remote: async (_, run) => ({ ...cloud, at: Date.now() + 1, runId: run?.runId }),
    host: {
      otherRelease: async () => null,
      start: async () => ({ threadId: 'fake' }),
      read: async (threadId) => ({
        threadId,
        status: 'running',
        progress: [{ id: 'm', text: 'secret note' }],
      }),
    },
    commands: async () => [],
  }
  return { root, dir, options, read, git, cloud, ...statusController(root, options) }
}

test('刷新只原子写清单中的单文件，脱敏并拒绝空发布、错误版本及已有 Tag', async (t) => {
  const f = fixture(t)
  const manifest = JSON.parse(readFileSync('.cclink-studio/capabilities/release/capability.json'))
  assert.deepEqual(
    manifest.data.map((d) => [d.path, d.access]),
    [['outputs/release-status.json', 'read']],
  )
  f.git.branch = 'fix/feature'
  f.cloud.contents[0].title = '处理 /tmp/example/key C:\\Users\\user\\key token=FAKE'
  f.cloud.task = 'secret note'
  await f.refresh()
  assert.deepEqual(readdirSync(join(f.root, 'outputs')), ['release-status.json'])
  assert.doesNotMatch(JSON.stringify(f.read()), /FAKE|example|Users|secret note/)
  assert.match(f.read().blocked.join(), /main/)
  assert.ok(f.read().steps.every((v) => !v))
  f.git.branch = 'main'
  f.cloud.tags.add('v1.2.5')
  await assert.rejects(f.refresh('start', '1.2.5'), /Tag/)
  await assert.rejects(f.refresh('start', '1.2.03'), /版本/)
  f.cloud.contents = []
  await assert.rejects(f.refresh('start', '1.2.4'), /没有新的/)
  assert.equal(activeRun(f.dir), undefined)
  rmSync(join(f.root, 'outputs'), { recursive: true })
  symlinkSync(f.dir, join(f.root, 'outputs'))
  assert.throws(() => writeStatus(f.root, {}), /目录无效/)
})

test('首次状态写入失败回收占用，采集失败不保留就绪或泄露异常正文', async (t) => {
  const f = fixture(t)
  const failure = () => {
    throw Error('token=FAKE')
  }
  await assert.rejects(statusController(f.root, { ...f.options, write: failure }).refresh('start'))
  assert.equal(activeRun(f.dir), undefined)
  await f.refresh()
  const offline = statusController(f.root, { ...f.options, remote: async () => failure() })
  await assert.rejects(offline.refresh(), /远端/)
  assert.match(f.read().blocked.join(), /远端/)
  assert.doesNotMatch(JSON.stringify(f.read()), /FAKE/)
})

test('同一运行的等待与恢复不会伪造成功，真实双端门禁、公开、合回均核实才完成', async (t) => {
  const { refresh, read, dir, cloud, git } = fixture(t)
  const { runId } = await refresh('start', '1.3.0')
  await assert.rejects(refresh('wait', 'wrong'), /已变化/)
  assert.equal((await refresh('wait', runId, 'changes')).phase, 'ask')
  assert.match(read().waiting, /未登记/)
  assert.equal((await refresh()).phase, 'ask')
  assert.equal((await refresh('resume', runId)).phase, 'running')
  assert.deepEqual(read().steps, [true, false, false, false, false, false])
  Object.assign(cloud, {
    remote: 'version',
    tagSha: 'version',
    workflow: 'success',
    workflowRunId: 1,
    workflowSha: 'version',
    chain: [
      { sha: 'source', tree: 'tree' },
      { sha: 'version', version: '1.3.0', parent: 'source' },
    ],
    checks: { linux: 'success', mac: 'success', sha: 'source' },
    release: { public: true, complete: true, tag: 'v1.3.0' },
  })
  assert.equal((await refresh()).phase, 'closing')
  git.commits.add('version')
  git.version = '1.3.0'
  git.next = '1.3.1'
  assert.equal((await refresh()).phase, 'done')
  assert.ok(read().steps.every(Boolean))
  assert.deepEqual(read().commits, cloud.contents)
  assert.equal(activeRun(dir).finished.versionSha, 'version')
})

test('并发启动与重复监控只允许一个，超时、父进程退出和采集异常回收实例', async (t) => {
  const f = fixture(t)
  const results = await Promise.allSettled([f.refresh('start'), f.refresh('start')])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const { runId } = activeRun(f.dir)
  const first = f.watch(runId, { duration: 80, interval: 10 })
  await assert.rejects(f.watch(runId), /已运行/)
  await first
  const released = () => assert.ok(!readdirSync(f.dir).includes('watch.json'))
  released()
  await f.watch(runId, { parent: -1, duration: 2000 })
  released()
  const broken = statusController(f.root, {
    ...f.options,
    remote: async () => {
      throw Error('offline')
    },
  })
  await assert.rejects(broken.watch(runId, { duration: 80, interval: 10 }), /远端/)
  // A failed sample is retried inside the batch, and later progress is still written.
  let calls = 0
  const flaky = statusController(f.root, {
    ...f.options,
    remote: async (...args) => {
      if (!calls++) throw Error('offline')
      return f.options.remote(...args)
    },
  })
  const before = f.read().updated
  assert.equal(await flaky.watch(runId, { duration: 300, interval: 10 }), '本轮监控已结束')
  assert.ok(calls > 1 && f.read().updated > before)
  released()
  f.cloud.active = true
  await assert.rejects(f.refresh('end', runId), /仍有占用/)
  f.cloud.active = false
  assert.equal((await f.refresh('end', runId)).phase, 'stopped')
  await assert.rejects(f.watch(runId), /已变化/)
})

test('两个入口共用 active.json，旧控制台重启不能接管 Studio，反向也阻塞', async (t) => {
  const f = fixture(t)
  const old = await controller(f.options)
  const { runId } = await f.refresh('start')
  await old.start()
  assert.equal(old.snapshot().available, false)
  await assert.rejects(old.act('release'), /未完结/)
  await old.close()
  const restored = await controller(f.options)
  t.after(() => restored.close())
  await restored.start()
  assert.match(restored.snapshot().label, /不能发版/)
  await f.refresh('end', runId)
  await restored.act('release', { note: 'secret note' })
  assert.ok(f.read().blocked.length)
  await assert.rejects(f.refresh('start'), /未完结/)
  await f.refresh()
  assert.match(f.read().blocked.join(), /已有发版/)
  assert.doesNotMatch(JSON.stringify(f.read()), /secret note|fake/)
})

test('发布清单保留临时克隆独有修复，排除版本号与冻结后本机新增内容', async (t) => {
  const { root, git, cloud } = fixture(t)
  const run = { local: git.head, contents: cloud.contents }
  git.firstParents = [
    ['later', 'later-tree'],
    [git.head, git.tree],
  ]
  git.head = 'later'
  cloud.chain = [
    { sha: 'clone', tree: git.tree },
    { sha: '123abc456789', tree: 'repair', time: 2, title: '修复' },
    { sha: 'tag', version: '1.2.4' },
  ]
  const rows = await runContents(root, run, git, cloud)
  assert.deepEqual(rows, [{ sha: '123abc456', title: '修复', time: 2 }, ...cloud.contents])
})

test('压缩候选合回前后的新增提交都保留，排除旧历史、合并、版本及已公开修复', async (t) => {
  const { root } = fixture(t)
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Test',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
      },
    }).trim()
  git('init', '-b', 'main')
  const tree = git('mktree')
  const commit = (name, ...parents) =>
    git('commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', name)
  const base = commit('source')
  const make = (name, ...parents) => {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      input: name,
      cwd: root,
      encoding: 'utf8',
    }).trim()
    const tree = execFileSync('git', ['mktree'], {
      input: '100644 blob ' + blob + '\tfile\n',
      cwd: root,
      encoding: 'utf8',
    }).trim()
    return git('commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', name)
  }
  const old = make('old', base)
  const source = commit('source', old)
  const squash = commit('squash', base)
  const fix = make('repair', squash)
  const version = make('chore: prepare v1.0.1', fix)
  const late = make('before merge', source)
  const merged = make('merge', late, version)
  const head = make('after merge', merged)
  const rows = await releaseContents(root, version, head)
  assert.deepEqual(
    rows.map((r) => r.title),
    ['after merge', 'before merge'],
  )
  assert.deepEqual(
    rows.map((r) => r.sha),
    [head.slice(0, 9), late.slice(0, 9)],
  )
  assert.ok(rows.every((r) => r.time > 0))
  assert.deepEqual(await releaseContents(root, version, version), [])
  assert.equal((await releaseContents(root, old, source)).length, 1)
})

test('页面停更与断线保留最后一次结果，重连和文件通知恢复，首次缺失允许刷新', async () => {
  const nodes = new Map()
  const get = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        value: '',
        append() {},
        classList: { remove() {} },
        replaceChildren(...children) {
          this.children = children
        },
      })
    return nodes.get(id)
  }
  let online = true,
    data,
    notify,
    poll,
    steps
  const api = {
    getInfo: async () => ({ workspaceKind: 'remote', online }),
    readFile: async () => {
      if (!data) throw Error('not-found: missing')
      return { content: JSON.stringify(data) }
    },
    onFilesChange: (fn) => {
      notify = fn
    },
  }
  const context = {
    window: { studioCapability: api },
    releasePanel: () => ({
      $: get,
      toast() {},
      renderSteps: (s) => {
        steps = s
      },
      el: () => ({ append() {} }),
    }),
    setInterval: (fn, ms) => {
      if (ms === 30000) poll = fn
    },
  }
  runInNewContext(readFileSync('.cclink-studio/capabilities/release/release.js', 'utf8'), context)
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  await settle()
  assert.equal(get('btn-refresh').disabled, false)
  data = {
    phase: 'running',
    target: '1.1.0',
    updated: Date.now() - 181000,
    branch: 'main',
    version: '1.0.0',
    next: '1.0.1',
    steps: Array(6).fill(false),
    blocked: [],
    commits: [{ title: 'OK', sha: '123456789', time: 1 }],
  }
  notify({ paths: ['outputs/release-status.json'] })
  await settle()
  assert.equal(steps.phase, 'expired')
  assert.equal(get('state-badge').children[1], '进度已停更')
  // The monitor is paused while a question is open, so an old sample still means "ask".
  data = { ...data, phase: 'ask', updated: Date.now() - 600000 }
  poll()
  await settle()
  assert.equal(steps.phase, 'ask')
  assert.equal(get('state-badge').children[1], '待你确认')
  online = false
  poll()
  await settle()
  assert.equal(get('state-badge').children[1], '远程已断开')
  assert.equal(get('count').textContent, '1 条提交')
  assert.ok(get('btn-refresh').disabled && get('btn-launch').disabled)
  online = true
  data = { ...data, phase: 'idle', target: undefined, updated: Date.now() }
  poll()
  await settle()
  assert.equal(get('btn-launch').disabled, false)
  // Submitted but not started: no "ready" text beside a disabled button.
  api.sendToWorkAgent = async () => ({ status: 'submitted' })
  get('btn-launch').onclick()
  await settle()
  assert.equal(get('state-badge').children[1], '已交给会话')
  assert.ok(get('btn-launch').disabled && !get('btn-refresh').disabled)
  data = { ...data, updated: Date.now() - 2 * 86400000 }
  poll()
  await settle()
  assert.equal(get('btn-launch').disabled, false)
  assert.match(get('updated').textContent, /^更新于 \d\d\/\d\d \d\d:\d\d$/)
  data = null
  poll()
  await settle()
  assert.equal(get('count').textContent, '1 条提交')
  assert.ok(get('btn-refresh').disabled && get('btn-launch').disabled)
})
