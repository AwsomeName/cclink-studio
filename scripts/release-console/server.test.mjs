import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
  mkdir,
  appendFile,
  copyFile,
  access,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { request } from 'node:http'
import { controller, httpServer } from './server.mjs'
import { locks } from './facts.mjs'
import {
  redact,
  processEvidence,
  rolloutReader,
  testTask,
  findDispatch,
  dispatchFailure,
} from './host.mjs'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const xss = '<img src=x onerror=alert(1)></script>'
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'release-console-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const calls = []
  const host = {
    otherRelease: async () => null,
    findDispatch: async () => null,
    start: async (run) => {
      calls.push({ ...run })
      return { threadId: 'one' }
    },
    read: async (threadId) => ({
      threadId,
      status: 'running',
      progress: [{ id: 'm1', text: xss }],
      pendingQuestions: [],
    }),
    send: async (...args) => calls.push(args),
  }
  const local = async () => ({
    at: Date.now(),
    branch: 'main',
    version: '0.3.69',
    next: '0.3.70',
    head: 'local',
    tree: 't',
    locks: [],
    commits: new Set(['base']),
    trees: new Set(['t']),
    tags: new Set(),
  })
  const remote = async (_, run) => ({
    at: Date.now(),
    remote: 'base',
    runId: run?.runId,
    tags: new Set(),
  })
  return { dir, root: dir, test: true, host, local, remote, calls, commands: async () => [] }
}

test('并发双击只创建一个任务，进展去重，重启保留首次时间和用户插话', async (t) => {
  const f = await fixture(t)
  const c = await controller(f)
  const result = await Promise.allSettled([c.act('release'), c.act('release')])
  assert.equal(result.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(result.find((r) => r.status === 'rejected').reason.status, 409)
  assert.equal(f.calls.length, 1)
  const { runId, threadId } = c.snapshot()
  assert.equal(f.calls[0].task, testTask(runId))
  assert.equal(threadId, 'one')
  await assert.rejects(c.act('release'), { status: 409 })
  await c.act('message', { runId, message: '测试' })
  assert.equal(f.calls[1][2], true)
  await c.act('refresh')
  const previous = c.snapshot().feed
  assert.equal(previous.filter((m) => m.id === 'm1').length, 1)
  assert.ok(previous.some((m) => m.kind === 'user'))
  await c.close()
  const restarted = await controller(f)
  await restarted.start()
  assert.deepEqual(restarted.snapshot().feed, previous)
  assert.equal(f.calls.length, 2)
  f.host.read = async (threadId) => ({ threadId, status: 'interrupted' })
  await restarted.poll('host')
  assert.ok(restarted.snapshot().resume)
  await restarted.act('message', { runId, message: '继续' })
  assert.equal(f.calls.at(-1)[2], false)
})

test('派发丢回执后自动用同一请求重试，崩溃重启继续复用落盘正文', async (t) => {
  const f = await fixture(t)
  const start = f.host.start
  f.host.start = async (run) => {
    const result = await start(run)
    if (f.calls.length === 1) throw Error('连接中断')
    return result
  }
  const c = await controller(f)
  await c.act('release', { note: '不能改变任务' })
  await c.act('refresh')
  const record = JSON.parse(await readFile(join(f.dir, 'active.json'), 'utf8'))
  assert.equal(record.threadId, 'one')
  assert.ok(!record.task.includes(record.note))
  assert.equal(f.calls.length, 2)
  delete record.threadId
  await writeFile(join(f.dir, 'active.json'), JSON.stringify(record))
  await c.close()
  const restored = await controller(f)
  await restored.start()
  assert.equal(f.calls.length, 3)
  for (const call of f.calls) {
    assert.equal(call.requestId, record.requestId)
    assert.equal(call.title, record.title)
    assert.equal(call.task, record.task)
  }
  assert.equal(restored.snapshot().threadId, 'one')
})

test('采集不重叠，失败保留旧事实并拒绝派发', async (t) => {
  const f = await fixture(t)
  let n = 0
  const local = f.local
  f.local = async () => {
    if (++n > 1) throw Error('Git 读取失败')
    return local()
  }
  const c = await controller(f)
  await c.start()
  await Promise.all([c.poll('git'), c.poll('git')])
  assert.equal(n, 2)
  assert.equal(c.snapshot().head, 'local')
  assert.match(c.snapshot().errors.join(''), /读取失败/)
  await assert.rejects(c.act('release'), { status: 409 })
  assert.equal(f.calls.length, 0)
})
test('锁只读，区分主仓陈旧锁与活动克隆', async (t) => {
  const { dir } = await fixture(t)
  const clone = join(dir, 'cclink-release-test/source/.git')
  await mkdir(clone, { recursive: true })
  const path = join(dir, 'studio-publisher.lock')
  await writeFile(path, '{"pid":2147483647}')
  await writeFile(join(clone, 'studio-mac.lock'), JSON.stringify({ pid: process.pid }))
  const entries = await locks(dir, dir)
  assert.match(entries.find((l) => l.primary).label, /陈旧锁/)
  assert.equal(entries.find((l) => l.runId === 'test').active, true)
  assert.ok(await readFile(path))
})

test('增量读取目标 rollout，忽略错线程和半行，输出脱敏限长', async (t) => {
  const { dir } = await fixture(t)
  const run = { threadId: randomUUID(), started: Date.now() }
  const day = join(dir, new Date(run.started).toISOString().slice(0, 10).replaceAll('-', '/'))
  await mkdir(day, { recursive: true })
  const file = join(day, 'rollout-test-' + run.threadId + '.jsonl')
  const read = rolloutReader(dir)
  assert.deepEqual(await read(run), [])
  const row = JSON.stringify({
    timestamp: new Date(),
    type: 'event_msg',
    payload: {
      thread_id: run.threadId,
      turn_id: '1',
      type: 'item_completed',
      item: {
        id: 'i',
        type: 'CommandExecution',
        command: [
          'echo',
          '--token',
          'first SECRET value',
          '--password',
          'more SECRET',
          'token=SECRET',
        ],
        exit_code: 143,
        aggregated_output:
          'x'.repeat(3000) +
          '\nAuthorization: Bearer SECRET\n--token "SECRET sample"\n--password SECRET',
      },
    },
  })
  await writeFile(file, 'bad\n' + row.replace(run.threadId, randomUUID()) + '\n' + row)
  assert.deepEqual(await read(run), [])
  await appendFile(file, '\n')
  const result = await read(run)
  assert.equal(result.length, 1)
  assert.equal(result[0].tag, '退出 143')
  assert.doesNotMatch(JSON.stringify(result), /SECRET/)
  assert.ok(result[0].raw.length <= 2048)
  assert.deepEqual(await read(run), result)
})

test('HTTP Host、Origin、令牌、请求体、CSP、SSE 和 XSS 文本', async (t) => {
  const f = await fixture(t)
  const server = await httpServer(f)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const port = server.address().port
  const base = 'http://127.0.0.1:' + port
  const bad = request(base + '/healthz', { headers: { host: 'elsewhere:' + port } })
  bad.end()
  const [res] = await once(bad, 'response')
  assert.equal(res.statusCode, 403)
  res.resume()
  const page = await fetch(base)
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  const html = await page.text()
  const token = html.match(/const token\s*=\s*['"]([^'"]+)['"]/)[1]
  assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML/)
  assert.match(html, /\.textContent\s*=/)
  assert.match(html, /https:\/\/github\.com/)
  const post = (headers = {}, body = '{}') =>
    fetch(base + '/api/release', {
      method: 'POST',
      headers: {
        origin: base,
        'x-release-token': token,
        'content-type': 'application/json',
        ...headers,
      },
      body,
    })
  assert.equal((await post({ origin: 'https://example.org' })).status, 403)
  assert.equal((await post({ 'x-release-token': 'wrong' })).status, 403)
  assert.equal((await post({ 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post({}, 'x'.repeat(16500))).status, 413)
  const stream = await fetch(base + '/api/events')
  const reader = stream.body.getReader()
  const chunk = async () => new TextDecoder().decode((await reader.read()).value)
  assert.match(await chunk(), /event: snapshot/)
  assert.equal((await post()).status, 200)
  assert.match(await chunk(), /event: delta/)
  await reader.cancel()
  const state = await (await fetch(base + '/api/state')).json()
  assert.equal(state.feed.find((m) => m.id === 'm1').text, xss)
  assert.ok(!JSON.stringify(state).includes(token))
  const conflict = await post()
  assert.equal(conflict.status, 409)
  assert.equal((await conflict.json()).threadId, 'one')
})

test('停止后再派发会等旧轮在途读取落盘，不把迟到消息写给新线程', async (t) => {
  const f = await fixture(t)
  let c,
    stopped = false,
    overlap = false,
    lateRead = false
  f.scan = async () => ({ pids: [] })
  f.host.cancel = async () => {
    stopped = true
    return { cancelled: true, turnId: 'turn' }
  }
  f.host.read = async (threadId) => {
    if (lateRead && threadId === 'one') {
      await new Promise((resolve) => setTimeout(resolve, 40))
      return { threadId, status: 'interrupted', progress: [{ id: 'late', text: '上轮迟到进展' }] }
    }
    return { threadId, turn: { turnId: 'turn' }, status: stopped ? 'interrupted' : 'running' }
  }
  const local = f.local
  f.local = async () => {
    if (overlap) {
      lateRead = true
      void c.poll('host')
    }
    return local()
  }
  c = await controller(f)
  await c.act('release')
  const first = c.snapshot().runId
  await c.act('stop', { runId: first })
  assert.equal(c.snapshot().phase, 'stopping')
  lateRead = true
  await c.poll('host')
  assert.equal(c.snapshot().phase, 'stopped')
  overlap = true
  f.host.start = async () => ({ threadId: 'two' })
  await c.act('release')
  assert.equal(c.snapshot().threadId, 'two')
  assert.ok(!c.snapshot().feed.some((m) => m.id === 'late'))
  const rows = (await readFile(join(f.dir, 'feed.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.deepEqual(
    rows.filter((m) => m.id === 'late').map((m) => m.runId),
    [first],
  )
})

test('首次完整核验即持久化，后续 main 和版本变化、线程消失及重启均能发下一版', async (t) => {
  const f = await fixture(t)
  f.test = false
  const record = {
    runId: 'old',
    test: false,
    threadId: 'old-thread',
    requestId: 'original',
    started: 1,
    version: '0.3.69',
    remote: 'base',
    local: 'local',
    tree: 't',
    task: 'fixture',
    failed: [],
    synced: false,
  }
  const file = join(f.dir, 'active.json')
  await writeFile(file, JSON.stringify(record))
  let advanced = false,
    complete = false
  const local = f.local,
    remote = f.remote
  f.local = async () => ({
    ...(await local()),
    commits: new Set(['base', 'v69']),
    version: advanced ? '0.3.70' : '0.3.69',
    next: advanced ? '0.3.71' : '0.3.70',
  })
  f.remote = async (root, r) =>
    advanced
      ? { ...(await remote(root, r)), remote: 'v70' }
      : {
          ...(await remote(root, r)),
          remote: 'newer',
          tagSha: 'v69',
          workflow: 'success',
          workflowRunId: 33,
          workflowSha: 'tools',
          chain: [
            { sha: 'candidate', tree: 't' },
            { sha: 'v69', parent: 'candidate', version: '0.3.69' },
          ],
          checks: { sha: 'candidate', linux: 'success', mac: 'success' },
          release: { tag: 'v0.3.69', public: true, complete, dmg: 'original' },
        }
  const c = await controller(f)
  await c.start()
  assert.ok(!JSON.parse(await readFile(file, 'utf8')).finished)
  complete = true
  await c.poll('cloud')
  const { finished } = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(finished.versionSha, 'v69')
  assert.equal(finished.workflowRunId, 33)
  advanced = true
  f.host.read = async (id) => {
    assert.notEqual(id, 'old-thread')
    return { threadId: id, status: 'running' }
  }
  await c.act('refresh')
  await c.close()
  const restored = await controller(f)
  await restored.start()
  for (const state of [c.snapshot(), restored.snapshot()]) {
    assert.equal(state.phase, 'done')
    assert.equal(state.available, true)
    assert.equal(state.release.dmg, 'original')
    assert.equal(state.next, '0.3.71')
    assert.ok(state.steps.every(Boolean))
  }
  await restored.act('release')
  assert.equal(f.calls[0].version, '0.3.71')
  assert.deepEqual(JSON.parse(await readFile(join(f.dir, 'old.json'), 'utf8')).finished, finished)
})

test('派发拒绝与结果不明区分，放弃须复查列表、保留归档且不自动重派', async (t) => {
  const f = await fixture(t)
  const error = Object.assign(Error('权限拒绝'), { code: 'PERMISSION_DENIED' })
  assert.equal(dispatchFailure(error).kind, 'rejected')
  assert.equal(dispatchFailure(Error('超时')).kind, 'unknown')
  assert.equal(
    dispatchFailure(
      Object.assign(Error('Request ID already associated'), { code: 'INVALID_ARGUMENT' }),
    ).kind,
    'unknown',
  )
  f.host.start = async (r) => {
    f.calls.push({ ...r })
    throw error
  }
  const c = await controller(f)
  await assert.rejects(c.act('release'), /权限拒绝/)
  const { runId, label, canAbandon } = c.snapshot()
  assert.equal(label, '派发被拒绝')
  assert.ok(canAbandon)
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[0].requestId, f.calls[1].requestId)
  await c.close()
  const restarted = await controller(f)
  await restarted.start()
  assert.equal(f.calls.length, 2)
  const abandon = () => restarted.act('abandon', { runId })
  f.host.findDispatch = async () => {
    throw Error('列表断线')
  }
  await assert.rejects(abandon(), /不能放弃/)
  f.host.findDispatch = async () => 'existing'
  await assert.rejects(abandon(), { status: 409, threadId: 'existing' })
  f.host.findDispatch = async () => null
  f.host.start = async () => {
    throw Error('超时')
  }
  await assert.rejects(restarted.act('retry', { runId }), /超时/)
  assert.equal(restarted.snapshot().label, '派发结果不明')
  const stored = await readFile(join(f.dir, 'active.json'), 'utf8')
  f.host.findDispatch = async () => null
  await abandon()
  assert.equal(await readFile(join(f.dir, runId + '.abandoned.json'), 'utf8'), stored)
  assert.equal(restarted.snapshot().phase, 'idle')
  assert.equal(restarted.snapshot().available, true)
  await assert.rejects(readFile(join(f.dir, 'active.json')), { code: 'ENOENT' })
})

test('按相同目录、标题、秒级创建时间检查所有页和终态，分页异常不得放弃', async () => {
  const root = '/repo'
  const run = { version: '0.3.70', started: 1798830000999 }
  const thread = {
    title: '发版 v0.3.70',
    threadId: 't',
    cwd: root,
    createdAt: new Date(1798830000000).toISOString(),
    status: 'completed',
  }
  const list = async (cursor) =>
    cursor
      ? {
          threads: [
            thread,
            { ...thread, threadId: 'older', createdAt: new Date(1798829999000).toISOString() },
          ],
          nextCursor: null,
        }
      : {
          threads: [{ ...thread, title: '其他' }],
          nextCursor: 'last',
        }
  assert.equal(await findDispatch(list, root, run), 't')
  assert.equal(await findDispatch(list, root, { ...run, started: run.started + 2000 }), null)
  for (const page of [
    { threads: [] },
    { threads: [], nextCursor: 'again' },
    {
      threads: [
        { ...thread, createdAt: new Date(1).toISOString() },
        { ...thread, title: '其他' },
      ],
      nextCursor: null,
    },
    { threads: [{ ...thread, createdAt: null }], nextCursor: null },
  ]) {
    await assert.rejects(findDispatch(async () => page, root, run))
  }
})

test('实例排他，死 PID 接管只有一个赢家，关闭后旧实例不可再写', async (t) => {
  const f = await fixture(t)
  const file = join(f.dir, 'instance.json')
  await writeFile(file, JSON.stringify({ pid: 2147483647 }))
  const attempts = await Promise.allSettled([controller(f), controller(f)])
  assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(attempts.find((r) => r.status === 'rejected').reason.message, /PID/)
  const c = attempts.find((r) => r.value).value
  assert.equal(JSON.parse(await readFile(file, 'utf8')).pid, process.pid)
  await c.act('release')
  await assert.rejects(controller(f), /已运行/)
  await c.close()
  await assert.rejects(c.act('release'), /关闭/)
  const next = await controller(f)
  await next.start()
  assert.equal(next.snapshot().threadId, 'one')
  assert.equal(f.calls.length, 1)
  await next.close()
})

test('崩溃恢复先找回已派出的线程，未派出须复查锁、会话、Tag 与版本，解除后手动重试', async (t) => {
  const f = await fixture(t)
  const file = join(f.dir, 'active.json')
  const id = randomUUID()
  const record = {
    runId: id,
    requestId: randomUUID(),
    version: '0.3.70',
    task: testTask(id),
    test: true,
    started: Date.now(),
    failed: [],
  }
  await writeFile(file, JSON.stringify(record))
  let other = null,
    locks = [{ primary: true, label: '持锁' }],
    tags = new Set(),
    version = '0.3.69'
  const local = f.local
  f.host.otherRelease = async () => other
  f.local = async () => ({ ...(await local()), locks, tags, version })
  const c = await controller(f)
  await c.start()
  assert.match(c.snapshot().reason, /持锁/)
  locks = []
  await c.act('refresh')
  assert.equal(f.calls.length, 0)
  const retry = () => c.act('retry', { runId: id })
  other = { threadId: 'other' }
  await assert.rejects(retry(), /其他|已有发版/)
  other = null
  tags.add('v0.3.70')
  await assert.rejects(retry(), /Tag/)
  tags.clear()
  version = '0.3.70'
  await assert.rejects(retry(), /版本/)
  version = '0.3.69'
  assert.equal(f.calls.length, 0)
  await retry()
  assert.equal(f.calls[0].requestId, record.requestId)
  await c.close()
  await writeFile(file, JSON.stringify(record))
  other = { threadId: 'recovered' }
  f.host.findDispatch = async () => other.threadId
  const restored = await controller(f)
  await restored.start()
  assert.equal(restored.snapshot().threadId, 'recovered')
  assert.equal(f.calls.length, 1)
  await restored.close()
})

test('主目录直发、子进程与克隆残留可见，缺少 cwd 时保留不确定性', () => {
  const args = [
    '10 1 pnpm release -- --patch',
    '11 10 node scripts/oss-release.mjs',
    '12 11 sleep 50',
    '13 1 node scripts/release/verify-mac.mjs',
    '14 1 node scripts/oss-release.mjs',
    '15 1 sh /private/tmp/cclink-release-run/source/job',
    '16 1 sleep 3',
  ].join('\n')
  const files =
    'p10\nn/root\np11\nn/root\np12\nn/other\np13\nn/root\np14\nn/other\np16\nn/private/tmp/cclink-release-run/source'
  const scan = (data) => processEvidence('/root', { runId: 'run' }, args, data)
  assert.deepEqual(scan(files).pids.sort(), [10, 11, 12, 13, 15, 16])
  assert.ok(scan(files.replace('p13\nn/root', '')).uncertain)
  assert.ok(scan('').uncertain)
})

test('取消恢复只补发原轮次，不取消后续清理轮。连续两次无残留才固化，归档前不放行', async (t) => {
  const f = await fixture(t)
  f.test = false
  const file = join(f.dir, 'active.json')
  const record = {
    runId: 'stop',
    threadId: 'one',
    test: false,
    version: '0.3.70',
    requestId: 'one',
    task: 'fixture',
    started: 1,
    stop: 2,
    stopTurn: 'original',
    failed: [],
  }
  await writeFile(file, JSON.stringify(record))
  let turn = 'cleanup',
    status = 'running',
    sample = { pids: [] },
    sent = 0
  f.host.read = async (threadId) => ({ threadId, turn: { turnId: turn }, status })
  f.host.cancel = async () => {
    sent++
    status = 'interrupted'
    return { cancelled: true, turnId: turn }
  }
  f.scan = async () => sample
  const first = await controller(f)
  await first.start()
  assert.equal(sent, 0)
  assert.equal(first.snapshot().phase, 'uncertain')
  await first.close()
  turn = 'original'
  await writeFile(file, JSON.stringify(record))
  const c = await controller(f)
  await c.start()
  assert.equal(sent, 1)
  assert.ok(JSON.parse(await readFile(file, 'utf8')).cancelSent)
  assert.equal(c.snapshot().phase, 'stopping')
  const archive = () => c.act('archive', { runId: 'stop' })
  await assert.rejects(archive())
  sample = { pids: [42] }
  await c.poll('host')
  assert.deepEqual(c.snapshot().pids, [42])
  sample = { pids: [], uncertain: '缺少进程证据' }
  await c.poll('host')
  assert.equal(c.snapshot().label, '无法确认是否已停')
  sample = { pids: [] }
  await c.poll('host')
  assert.equal(c.snapshot().phase, 'stopping')
  await c.poll('host')
  assert.equal(c.snapshot().phase, 'stopped')
  await c.close()
  const local = f.local
  f.local = async () => ({
    ...(await local()),
    locks: [{ primary: true, kind: 'local', pid: 12, active: true, label: '开发' }],
  })
  const restored = await controller(f)
  await restored.start()
  assert.equal(restored.snapshot().phase, 'stopped')
  assert.deepEqual(restored.snapshot().blocked, ['开发'])
  await restored.act('archive', { runId: 'stop' })
  assert.ok(JSON.parse(await readFile(join(f.dir, 'stop.json'), 'utf8')).stopped)
  assert.equal(restored.snapshot().phase, 'idle')
  await restored.close()
})

test('测试问题只接受给定颜色，插话固定，正常完成可再启动', async (t) => {
  const f = await fixture(t)
  let status = 'running',
    pendingQuestions = [
      {
        interactionId: 'x',
        kind: 'requestUserInputAsync',
        request: { title: '颜色', options: ['蓝色', '绿色', '非测试内容'] },
      },
    ]
  f.host.read = async (threadId) => ({ threadId, status, pendingQuestions })
  let answer
  f.host.answer = async (id, key, body) => {
    answer = body
    pendingQuestions = []
  }
  const c = await controller(f)
  await c.act('release')
  const { runId } = c.snapshot()
  const reply = (value) => c.act('answer', { runId, interactionId: 'x', values: [value] })
  await assert.rejects(reply('自由输入'))
  await assert.rejects(reply(2))
  assert.equal(answer, undefined)
  await reply(1)
  assert.deepEqual(answer, { answer: '绿色' })
  for (const message of ['外部内容', '任意指令']) await c.act('message', { runId, message })
  assert.equal(f.calls[1][1], f.calls[2][1])
  assert.doesNotMatch(f.calls[1][1], /外部内容|任意指令/)
  status = 'completed'
  await c.poll('host')
  assert.equal(c.snapshot().label, '测试完成')
  assert.equal(c.snapshot().available, true)
  await c.act('release')
  assert.notEqual(c.snapshot().runId, runId)
  await c.close()
})

test('日志追加失败单独重试，保存的派发回执不受影响', async (t) => {
  const f = await fixture(t)
  const c = await controller(f)
  const log = join(f.dir, 'feed.jsonl')
  await mkdir(log)
  await c.act('release')
  assert.equal(c.snapshot().threadId, 'one')
  assert.equal(c.snapshot().phase, 'stale')
  assert.match(c.snapshot().errors.join(''), /log/)
  await rm(log, { recursive: true })
  await c.act('refresh')
  assert.deepEqual(c.snapshot().errors, [])
  assert.match(await readFile(log, 'utf8'), /已派出/)
  assert.equal(f.calls.length, 1)
  await c.close()
})

test('待答投影与日志脱敏，选项序号还原原文，空格凭证不外泄', async (t) => {
  for (const text of [
    '--password "FAKE VALUE"',
    "cmd --token 'FAKE VALUE'",
    '--api-key FAKE',
    '--token=FAKE',
    '--access-token FAKE',
  ])
    assert.doesNotMatch(redact(text), /FAKE|VALUE/)
  const f = await fixture(t)
  f.test = false
  let sent
  f.host.answer = async (id, key, data) => {
    sent = data
  }
  f.host.read = async (threadId) => ({
    threadId,
    status: 'running',
    pendingQuestions: [
      {
        interactionId: 'q',
        kind: 'requestUserInputAsync',
        request: { title: 'token=FAKE', options: ['token=FAKE1', 'token=FAKE2'] },
      },
    ],
  })
  const c = await controller(f)
  await c.act('release')
  const state = c.snapshot()
  assert.doesNotMatch(JSON.stringify(state), /FAKE/)
  await c.act('answer', { runId: state.runId, interactionId: 'q', values: [1] })
  assert.deepEqual(sent, { answer: 'token=FAKE2' })
  assert.doesNotMatch(JSON.stringify(c.snapshot()), /FAKE/)
  await c.close()
})

test('直接执行 Skill 第七步，持主仓锁合回，冲突保留 MERGE_HEAD 并释放锁', async (t) => {
  const skill = await readFile(
    new URL('../../.agents/skills/cclink-release/SKILL.md', import.meta.url),
    'utf8',
  )
  const source = skill.match(/<<'NODE'\n([\s\S]+?)\n\s*NODE\n/)[1]
  for (const conflict of [false, true]) {
    const { dir } = await fixture(t)
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.org',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.org',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    }
    for (const key of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE', 'GIT_COMMON_DIR'])
      delete env[key]
    const opts = { cwd: dir, env, encoding: 'utf8', stdio: 'pipe' }
    const git = (...args) => execFileSync('git', args, opts).trim()
    git('init', '-b', 'main')
    await mkdir(join(dir, 'scripts/release'), { recursive: true })
    await copyFile(
      new URL('../release/coordination.mjs', import.meta.url),
      join(dir, 'scripts/release/coordination.mjs'),
    )
    const commit = async (name, value) => {
      await writeFile(join(dir, name), value)
      git('add', '--', name)
      git('commit', '-m', value)
      return git('rev-parse', 'HEAD')
    }
    await commit('version', 'base')
    git('switch', '-c', 'fixture')
    const v = await commit('version', 'published')
    git('switch', 'main')
    const h = await commit(conflict ? 'version' : 'local', 'later')
    const tree = conflict
      ? git('rev-parse', 'HEAD^{tree}')
      : git('merge-tree', '--write-tree', h, v)
    const lock = join(dir, '.git/cclink-release.lock')
    await writeFile(
      join(dir, '.git/hooks/pre-commit'),
      '#!/bin/sh\ntest -s .git/cclink-release.lock\n',
      { mode: 0o700 },
    )
    const merge = () =>
      execFileSync(process.execPath, ['--input-type=module', '-', h, v, tree], {
        ...opts,
        input: source,
      })
    if (conflict) {
      assert.throws(merge)
      assert.equal(git('rev-parse', 'MERGE_HEAD'), v)
      assert.equal(git('diff', '--name-only', '--diff-filter=U'), 'version')
      assert.equal(git('rev-parse', 'HEAD'), h)
    } else {
      merge()
      assert.equal(git('show', '-s', '--format=%P %T'), [h, v, tree].join(' '))
    }
    await assert.rejects(access(lock), { code: 'ENOENT' })
  }
})
