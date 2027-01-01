import { rmSync } from 'node:fs'
import { isAlive, saveRecord, readRecord } from '../release/coordination.mjs'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { appendFile, link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { assertRoot, cloudFacts, localFacts } from './facts.mjs'
import {
  createHost,
  dispatchFailure,
  redact,
  residual,
  rolloutReader,
  taskTitle,
  testTask,
} from './host.mjs'
import {
  answerBody,
  blockers,
  evidence,
  project,
  questions,
  stopPids,
  targetVersion,
} from './state.mjs'

const conflict = (message) => Object.assign(Error(message), { status: 409 })
const here = import.meta.dirname
const emptyGit = { trees: new Set(), commits: new Set(), locks: [], tags: new Set() }
const emptyCloud = { tags: new Set() }
async function optionalFile(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return ''
    throw e
  }
}

// SQLite supplies a kernel-backed mutex only during the check/replace of the
// PID record. A crash cannot leave the takeover mutex itself permanently held.
function claim(dir, DatabaseSync) {
  const file = join(dir, 'instance.json')
  const guard = new DatabaseSync(join(dir, 'instance.sqlite'))
  try {
    guard.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE')
    const owner = readRecord(file)
    if (owner && (!Number.isSafeInteger(owner.pid) || owner.pid <= 0))
      throw Error('实例记录损坏，不能接管')
    if (owner && isAlive(owner.pid)) throw Error('发版控制台实例已运行，PID ' + owner.pid)
    saveRecord(file, { pid: process.pid, startedAt: new Date() }, { exclusive: !owner })
  } finally {
    guard.close()
  }
  return () => rmSync(file, { force: true })
}

export async function controller(options) {
  const { root, test } = options
  const dir = options.dir ?? join(root, '.cache', test ? 'release-console-test' : 'release-console')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const { DatabaseSync } = await import('node:sqlite')
  const release = claim(dir, DatabaseSync)
  try {
    const control = await openController({ ...options, dir })
    const active = new Set()
    let closing = false
    const track =
      (fn) =>
      async (...args) => {
        if (closing) throw conflict('控制台正在关闭')
        const task = fn(...args)
        active.add(task)
        try {
          return await task
        } finally {
          active.delete(task)
        }
      }
    return {
      snapshot: control.snapshot,
      act: track(control.act),
      start: track(control.start),
      poll: track(control.poll),
      async close() {
        if (closing) return
        closing = true
        await Promise.allSettled(active)
        await control.drain()
        release()
      },
    }
  } catch (e) {
    release()
    throw e
  }
}

const closed = (r) => !!(r?.finished || r?.stopped || r?.testComplete)
async function openController({
  root,
  test = false,
  dir,
  host = createHost(root, dir),
  local = localFacts,
  remote = cloudFacts,
  scan = residual,
  commands = rolloutReader(),
  notify = () => {},
}) {
  const active = join(dir, 'active.json'),
    log = join(dir, 'feed.jsonl')
  let run = JSON.parse((await optionalFile(active)) || 'null')
  if (
    run &&
    ((test && run.task !== testTask(run.runId)) ||
      run.test !== test ||
      !run.task ||
      !run.requestId ||
      !run.runId)
  )
    throw Error('运行记录无效')
  const seen = new Set()
  const unsaved = new Map()
  let feed = []
  if (run) {
    for (const line of (await optionalFile(log)).split('\n')) {
      if (!line) continue
      try {
        const row = JSON.parse(line)
        if (row.runId === run.runId) {
          seen.add(row.id)
          feed.push({ ...row, text: redact(row.text) })
        }
      } catch {
        /* interrupted append */
      }
    }
  }
  async function add(id, tag, text, kind = '') {
    if (!text || seen.has(id)) return
    const row = { id, time: Date.now(), tag, text: redact(text), kind, runId: run.runId }
    seen.add(id)
    feed.push(row)
    unsaved.set(id, row)
    await flushFeed()
  }
  let logging = Promise.resolve()
  function flushFeed() {
    logging = logging.then(async () => {
      for (const [id, row] of unsaved) {
        try {
          await appendFile(log, JSON.stringify(row) + '\n', { mode: 0o600 })
          unsaved.delete(id)
        } catch (e) {
          errors.log = redact(e.message)
          return
        }
      }
      delete errors.log
    })
    return logging
  }
  async function save(value, exclusive = false) {
    const tmp = join(dir, randomUUID() + '.tmp')
    await writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
    try {
      if (exclusive) await link(tmp, active)
      else await rename(tmp, active)
    } finally {
      await rm(tmp, { force: true })
    }
  }

  let git = emptyGit,
    cloud = emptyCloud,
    session = {},
    busy = false,
    switching = false,
    launching
  const errors = { git: '正在读取', cloud: '正在读取', host: '正在读取' }
  const flights = new Map()
  const issues = () => Object.entries(errors).map(([k, v]) => k + ' · ' + v)
  function snapshot() {
    const view = project(run, git, cloud, session, issues())
    const pending = view.pending.map((q) => ({
      ...q,
      items: q.items.map((item) => ({
        ...item,
        title: redact(item.title),
        options: item.options.map(redact),
      })),
    }))
    const reasons = issues().length ? issues() : blockers(git, cloud, session, git.next)
    const available = (!run || closed(run)) && !busy
    return {
      ...view,
      pending,
      test,
      available,
      blocked: reasons,
      warnings: git.locks.filter((l) => !l.active).map((l) => l.label),
      version: git.version,
      next: git.next,
      branch: git.branch,
      head: git.head,
      dirty: git.dirty,
      ahead: cloud.ahead,
      release: run?.finished?.release ?? (run && !test ? cloud.release : cloud.latest),
      latest: cloud.latest,
      runId: run?.runId,
      threadId: run?.threadId,
      target: run?.version,
      feed: feed.slice(-300),
      commands: session.commands || [],
    }
  }
  async function observe(r, preflight) {
    await flushFeed()
    const other = !r || closed(r) || preflight ? await host.otherRelease(preflight) : null
    if (!r) return { other }
    if (closed(r)) return { other, commands: await commands(r) }
    if (!r.threadId) return { other }
    await logReceipt(r)
    const thread = await host.read(r.threadId)
    if (thread.threadId !== r.threadId || !thread.status) throw Error('会话回执不匹配')
    if (questions(thread.pendingQuestions).some((q) => !q.items.length || !q.interactionId))
      throw Error('问题格式异常')
    for (const m of thread.progress || []) await add(m.id, 'Codex', m.text)
    for (const group of thread.pendingQuestions || [])
      await add(
        group.interactionId,
        '需确认',
        group.request.title || group.request.questions?.map((q) => q.question).join('\n'),
        'ask',
      )
    if (thread.result?.availability === 'available')
      await add('result:' + thread.turn.turnId, '结果', thread.result.text)
    const result = { other, thread, commands: await commands(r) }
    if (r.stop) {
      result.checkedStop = r.stop
      if (['completed', 'failed', 'interrupted'].includes(thread.status)) {
        const [sample] = await Promise.all([scan(root, r), refresh('git')])
        if (!Array.isArray(sample.pids)) throw Error('缺少进程证据')
        result.pids = sample.pids
        result.uncertain = sample.uncertain
        result.clear =
          !sample.uncertain &&
          !errors.git &&
          git.at >= r.stop &&
          !stopPids(r, git.locks, sample.pids).length
            ? (session.clear || 0) + 1
            : 0
      }
    }
    return result
  }
  // Record evidence separately from progress. Serialize writes so a slow poll cannot undo a cancellation.
  let writes = Promise.resolve()
  function update(changes) {
    const owner = run
    const task = writes.then(async () => {
      if (!owner || owner !== run || closed(owner)) return
      await save({ ...owner, ...changes })
      Object.assign(owner, changes)
    })
    writes = task.catch(() => {})
    return task
  }
  function poll(key, preflight = false) {
    if (switching || flights.has(key)) return flights.get(key)
    const owner = run
    const promise = (async () => {
      try {
        const collect = { git: local, cloud: remote, host: () => observe(owner, preflight) }[key]
        const data = await collect(root, owner)
        if (run !== owner) return
        if (key === 'git') {
          git = data
          if (run?.stop && stopPids(run, git.locks).length) session.clear = 0
        }
        if (key === 'cloud') cloud = data
        if (key === 'host') session = data
        delete errors[key]
        if (run?.threadId && !closed(run) && !errors.git && !errors.cloud) {
          const next = evidence(run, git, cloud)
          const view = project(run, git, cloud, session, issues())
          if (
            key === 'host' &&
            run.stop &&
            session.clear >= 2 &&
            !issues().length &&
            cloud.at >= run.stop &&
            cloud.runId === run.runId &&
            !stopPids(run, git.locks, session.pids).length
          ) {
            next.stopped = { at: Date.now(), tagged: !!cloud.tagSha }
          }
          if (view.phase === 'testComplete') next.testComplete = Date.now()
          if (view.phase === 'done') {
            next.finished = {
              at: Date.now(),
              versionSha: cloud.tagSha,
              workflowRunId: cloud.workflowRunId,
              workflowSha: cloud.workflowSha,
              current: view.current,
              checks: view.checks,
              repairs: view.repairs,
              release: cloud.release,
            }
          }
          if (
            next.stopped ||
            next.testComplete ||
            next.finished ||
            next.synced !== run.synced ||
            next.failed.length !== run.failed.length ||
            next.reviewed !== run.reviewed
          )
            await update(next)
        }
      } catch (e) {
        if (run === owner) {
          errors[key] = redact(e.message)
          if (run?.stop) session.clear = 0
        }
      } finally {
        flights.delete(key)
        notify()
      }
    })()
    flights.set(key, promise)
    return promise
  }
  async function refresh(...keys) {
    await Promise.all(keys.map((k) => flights.get(k)))
    await Promise.all(keys.map((k) => poll(k)))
  }
  const all = () => refresh('git', 'cloud', 'host')
  async function preflight(input) {
    await flights.get('host')
    await poll('host', true)
    if (errors.host) throw conflict(errors.host)
    const listed = session.other
    await refresh('git', 'cloud')
    if (issues().length) throw conflict(issues().join('，'))
    const other = listed || session.other
    const version = targetVersion(input, git.version)
    const reasons = blockers(git, cloud, { other }, version)
    if (reasons.length)
      throw Object.assign(conflict(reasons.join('，')), { threadId: other?.threadId })
    return version
  }
  async function recover() {
    try {
      const found = await host.findDispatch(run)
      if (found) return found
      await preflight(run.version)
      return null
    } catch (e) {
      await update({
        dispatchFailure: {
          ...run.dispatchFailure,
          kind: 'blocked',
          reason: redact(e.message),
          attempts: run.dispatchFailure?.attempts || 0,
        },
      })
      throw conflict(redact(e.message))
    }
  }
  async function logReceipt(r) {
    await add('start', '派发', test ? '已派出无害测试任务。' : '已派出独立发版会话 v' + r.version)
    if (r.note) await add('note', '附言', r.note, 'user')
  }
  async function dispatch(retry = false) {
    // Reuse the exact stored task, cwd, title and request ID on every attempt.
    const remaining = run.dispatchFailure ? 1 : 2
    for (let i = 0; i < remaining; i++) {
      let threadId = retry || i > 0 ? await recover() : null
      try {
        if (!threadId) threadId = (await host.start(run)).threadId
        if (!threadId) throw Error('缺少 threadId')
      } catch (error) {
        const failure = dispatchFailure(error)
        if (run.dispatchFailure?.kind === 'unknown') failure.kind = 'unknown'
        await update({
          dispatchFailure: { ...failure, attempts: (run.dispatchFailure?.attempts || 0) + 1 },
        })
        if (i + 1 < remaining) continue
        throw conflict(failure.reason)
      }
      await update({ threadId, dispatchFailure: undefined })
      await logReceipt(run)
      await refresh('host')
      await refresh('git', 'cloud')
      return
    }
  }
  async function archive() {
    await flushFeed()
    if (errors.log) throw conflict(errors.log)
    const stored = JSON.parse(await readFile(active, 'utf8'))
    if (stored.runId !== run.runId || stored.threadId !== run.threadId)
      throw conflict('运行记录已变化')
    await rename(active, join(dir, run.runId + (run.threadId ? '.json' : '.abandoned.json')))
    run = null
    feed = []
    seen.clear()
    session = {}
  }
  async function abandon(confirmed = false) {
    if (confirmed && !run.stopped) throw conflict('需先核实停止结果')
    if (!confirmed && (run.threadId || !(run.dispatchFailure?.attempts >= 2)))
      throw conflict('须先用原请求重试派发')
    switching = true
    try {
      await Promise.all(flights.values())
      await writes
      if (!confirmed) {
        let found
        try {
          found = await host.findDispatch(run)
        } catch (e) {
          throw conflict('无法核实会话列表，不能放弃。' + redact(e.message))
        }
        if (found !== null)
          throw Object.assign(conflict('已有同名会话，不能放弃。请用原请求重试核对。'), {
            threadId: found,
          })
      }
      await archive()
    } finally {
      switching = false
    }
    await all()
  }
  async function launch({ version: input, note = '' }) {
    if (run && !closed(run)) throw conflict('已有未完结运行')
    if (typeof note !== 'string' || note.length > 3000 || typeof (input ?? '') !== 'string')
      throw Error('版本或附言无效')
    const version = await preflight(input)
    // An old thread read can still append progress while the new preflight is running.
    // Drain those reads and their writes before rotating either active.json or the feed.
    switching = true
    try {
      await Promise.all(flights.values())
      if (issues().length) throw conflict(issues().join('，'))
      const runId = randomUUID()
      const task = test
        ? testTask(runId)
        : (await readFile(join(here, 'prompt.md'), 'utf8'))
            .replaceAll('{{version}}', version)
            .replaceAll('{{runId}}', runId)
            .replace('{{note}}', () => JSON.stringify(note))
      const next = {
        runId,
        requestId: randomUUID(),
        test,
        task,
        version,
        title: taskTitle({ test, version }) + ' · ' + runId.slice(0, 8),
        note,
        started: Date.now(),
        local: git.head,
        tree: git.tree,
        remote: cloud.remote,
        failed: [],
        synced: false,
      }
      if (run) {
        await writes
        if (!closed(run)) throw conflict('上次运行状态已变化')
        await archive()
      }
      try {
        await save(next, true)
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        const owner = JSON.parse(await readFile(active, 'utf8'))
        throw Object.assign(conflict('已有未完结运行'), {
          threadId: owner.threadId,
          runId: owner.runId,
        })
      }
      run = next
      feed = []
      seen.clear()
      session = {}
    } finally {
      switching = false
    }
    notify()
    await dispatch()
  }
  async function cancelCurrent() {
    const { thread } = session
    if (!thread || errors.host) throw conflict('无法读取当前轮次')
    if (thread.status !== 'running') return
    if (!run.stopTurn || thread.turn?.turnId !== run.stopTurn) {
      await update({ cancelError: '当前轮次已变化，未取消其他轮次' })
      return
    }
    try {
      const receipt = await host.cancel(run.threadId)
      if (!receipt?.cancelled || receipt.turnId !== run.stopTurn) throw Error('取消未获原轮次确认')
      await update({ cancelSent: Date.now(), cancelError: undefined })
    } catch (e) {
      await update({ cancelError: redact(e.message) })
    }
  }
  async function act(action, body = {}) {
    if (action === 'refresh') return all()
    if (action === 'release' && launching) {
      await launching.catch(() => {})
      throw conflict('已有派发请求，请查看当前会话')
    }
    if (busy) throw conflict('操作进行中，请查看当前会话')
    busy = true
    try {
      if (action === 'release') {
        launching = launch(body)
        return await launching
      }
      if (action === 'archive') {
        if (!run?.stopped || body.runId !== run.runId) throw conflict('需先核实停止结果')
        return await abandon(true)
      }
      if (!run || body.runId !== run.runId || closed(run)) throw conflict('会话已变化，请刷新')
      if (action === 'abandon') return await abandon()
      if (action === 'retry' && !run.threadId) return await dispatch(true)
      if (!run.threadId) throw conflict('缺少会话 ID')
      const id = run.threadId
      await refresh('host')
      if (errors.host) throw conflict(errors.host)
      if (closed(run)) throw conflict('运行已结束')
      if (action === 'stop') {
        if (!run.stop) await update({ stop: Date.now(), stopTurn: session.thread.turn?.turnId })
        await cancelCurrent()
        await add('stop:' + run.stop, '停止', '正在核对本机进程和锁。')
        await all()
        return
      }
      const view = snapshot()
      if (action === 'answer') {
        if (view.phase !== 'ask') throw conflict('当前不能作答')
        const q = questions(session.thread.pendingQuestions).find(
          (q) => q.interactionId === body.interactionId,
        )
        if (!q) throw conflict('问题已变化')
        if (!Array.isArray(body.values)) throw conflict('答案无效')
        const values = body.values.map((value, i) => {
          const options = q.items[i]?.options || []
          const answer = Number.isInteger(value) ? options[value] : value
          if (test && (!options.includes(answer) || !['蓝色', '绿色'].includes(answer)))
            throw conflict('测试任务只能选择题目给出的颜色')
          return answer
        })
        try {
          await host.answer(id, q.interactionId, answerBody(q, values))
        } catch (e) {
          await refresh('host')
          throw e
        }
        await add(randomUUID(), '你', values.join('\n'), 'user')
      } else if (action === 'message') {
        let message = body.message
        if (body.cleanup) {
          if (view.phase !== 'residual') throw conflict('没有待清理的残留进程')
          message = test
            ? `仅清理本次标记 release-test-${run.runId} 的 sleep，核对 PID 及命令后再清理，不做其他操作。`
            : `仅核对并清理你在本次运行 ${run.runId} 中启动的残留发布进程。确认归属再处理，禁止影响其他会话、宿主或删除锁。不要继续发布。`
        } else if (run.stop || view.pending.length || view.phase === 'done')
          throw conflict('当前不能插话')
        if (typeof message !== 'string' || !message.trim() || message.length > 4000)
          throw Error('消息无效')
        if (test && !body.cleanup)
          message = '仅记录这条固定测试插话，继续原无害测试，不执行其他操作，禁止发版。'
        await host.send(id, message, view.status === 'running')
        await add(randomUUID(), '你', message, 'user')
      } else throw Error('未知操作')
      await refresh('host')
    } finally {
      busy = false
      launching = null
      notify()
    }
  }
  async function start() {
    if (
      run &&
      !run.threadId &&
      run.dispatchFailure?.kind !== 'blocked' &&
      !(run.dispatchFailure?.attempts >= 2)
    )
      await act('retry', { runId: run.runId }).catch(() => {})
    if (run?.stop && !closed(run) && !run.cancelSent) {
      busy = true
      try {
        await refresh('host')
        if (!closed(run) && !errors.host) await cancelCurrent()
      } finally {
        busy = false
      }
    }
    await all()
  }
  return {
    start,
    act,
    snapshot,
    poll,
    async drain() {
      await Promise.all(flights.values())
      await writes
      await logging
    },
  }
}

async function payload(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || ''))
    throw Object.assign(Error('需要 JSON'), { status: 415 })
  const parts = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 16384) throw Object.assign(Error('请求过大'), { status: 413 })
    parts.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(parts).toString())
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('需要 JSON 对象')
  return data
}

export async function httpServer(options) {
  const clients = new Set()
  const token = randomUUID()
  const html = await readFile(join(here, 'index.html'), 'utf8')
  let previous = {}
  function send(res, type, data) {
    if (res.writableLength > 2 * 1024 * 1024) return res.destroy()
    res.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n')
  }
  const control = await controller({
    ...options,
    notify() {
      const state = control.snapshot()
      const delta = {}
      for (const key of new Set([...Object.keys(previous), ...Object.keys(state)])) {
        const value = state[key]
        if (JSON.stringify(value) !== JSON.stringify(previous[key])) delta[key] = value ?? null
      }
      previous = state
      if (Object.keys(delta).length) for (const res of clients) send(res, 'delta', delta)
    },
  })
  const server = createServer(async (req, res) => {
    const port = server.address().port
    const host = req.headers.host
    const nonce = randomUUID()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; connect-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    )
    const json = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    if (!['127.0.0.1:' + port, 'localhost:' + port].includes(host))
      return json(403, { error: 'Host' })
    const path = req.url
    if (req.method === 'GET') {
      if (path === '/healthz') return json(200, { ok: true, test: !!options.test })
      if (path === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        return res.end(
          html
            .replaceAll('__NONCE__', nonce)
            .replace('__TOKEN__', token)
            .replace('__MODE__', options.test ? '测试任务' : ''),
        )
      }
      if (path === '/api/state') return json(200, control.snapshot())
      if (path === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
        clients.add(res)
        send(res, 'snapshot', control.snapshot())
        res.on('close', () => clients.delete(res))
        return
      }
    }
    if (
      req.method !== 'POST' ||
      !/^\/api\/(release|message|answer|stop|refresh|retry|abandon|archive)$/.test(path)
    )
      return json(404, { error: '路径无效' })
    if (req.headers.origin !== 'http://' + host || req.headers['x-release-token'] !== token)
      return json(403, { error: 'Origin 或 token 无效' })
    try {
      await control.act(path.slice(5), await payload(req))
      json(200, control.snapshot())
    } catch (e) {
      const { threadId, runId } = control.snapshot()
      json(e.status || 400, {
        error: redact(e.message),
        threadId: e.threadId || threadId,
        runId: e.runId || runId,
      })
    }
  })
  const timers = []
  server.on('listening', () => {
    void control.start()
    for (const [key, ms] of [
      ['host', 3000],
      ['git', 5000],
      ['cloud', 20000],
    ])
      timers.push(setInterval(() => void control.poll(key), ms))
    timers.push(
      setInterval(() => {
        for (const res of clients) res.write(': heartbeat\n\n')
      }, 15000),
    )
  })
  server.on('close', () => {
    timers.forEach(clearInterval)
    void control.close()
  })
  return server
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { root: { type: 'string' }, 'test-task': { type: 'boolean' } },
  })
  const root = resolve(values.root || process.cwd())
  await assertRoot(root)
  const server = await httpServer({ root, test: !!values['test-task'] })
  server.listen(Number(process.env.PORT || 4318), '127.0.0.1', () => {
    console.log('http://127.0.0.1:' + server.address().port)
  })
}
