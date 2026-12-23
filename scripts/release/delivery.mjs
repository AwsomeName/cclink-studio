import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import {
  isAlive,
  latestPath,
  mainLock,
  macLock,
  macQueue,
  publisherLock,
  macResultPath,
  readRecord,
  records,
  saveRecord,
  withLock,
} from './coordination.mjs'
import { command } from './source-checks.mjs'
import { affectedChecks, runAffected } from './affected.mjs'

const repository =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)AwsomeName\/cclink-studio(?:\.git)?$/i
const split = (value) => value.split('\0').filter(Boolean)
const clean = (value) => value.replace(/\n$/, '')
const remote = 'refs/remotes/origin/main'
const local = 'refs/heads/main'

export function mainCiRuns(sha, run = command) {
  return JSON.parse(
    run('gh', [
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
      ...(sha ? ['--commit', sha] : ['--limit', '100']),
      '--json',
      'url,status,conclusion,headSha',
    ]),
  )
}

// Keep simultaneously active sessions distinct. Collapse earlier failed attempts only
// when a later submission has the same title and exact ordered Git path set.
export function taskSummary(attempts) {
  const jobs = []
  const latest = new Map()
  for (const entry of [...attempts].sort((a, b) => b.startedAt.localeCompare(a.startedAt))) {
    const task = { ...entry }
    const key = JSON.stringify([task.message, task.paths])
    const next = latest.get(key)
    if (next && task.state === 'failed') {
      next.previousFailures = (next.previousFailures ?? 0) + 1
      continue
    }
    if (!next) latest.set(key, task)
    jobs.push(task)
  }
  return jobs
}

export function delivery(
  root = process.cwd(),
  { check = runAffected, trusted = (url) => repository.test(url), schedule, batchMs = 0 } = {},
) {
  const git = (args, env = {}) =>
    clean(
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GIT_LITERAL_PATHSPECS: '1', ...env },
        maxBuffer: 16 * 1024 * 1024,
        timeout: 120_000,
      }),
    )
  const common = resolve(root, git(['rev-parse', '--git-common-dir']))
  const directory = join(common, 'studio-delivery')
  const receipt = (sha) => join(directory, sha + '.json')
  const batchPath = (sha) => join(directory, 'batches', sha + '.json')
  const jobPath = (sha) => join(directory, 'jobs', sha + '.json')
  function job(sha) {
    const item = readRecord(jobPath(sha))
    return item?.state === 'running' && !isAlive(item.pid)
      ? { ...item, state: 'interrupted' }
      : item
  }
  const head = () => git(['rev-parse', 'HEAD'])
  const guard = () => {
    if (git(['rev-parse', '--show-prefix']) || git(['symbolic-ref', '-q', 'HEAD']) !== local)
      throw Error('请在 main 工作树根目录执行，分支任务不会自动并入 main')
    for (const flag of [[], ['--push']]) {
      if (!trusted(git(['remote', 'get-url', ...flag, '--all', 'origin'])))
        throw Error('origin 不是预期的 Studio 仓库')
    }
    for (const item of [
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'rebase-merge',
      'rebase-apply',
      'sequencer',
    ]) {
      if (existsSync(resolve(root, git(['rev-parse', '--git-path', item]))))
        throw Error('请先完成 Git 操作 ' + item)
    }
  }
  const pathsBetween = (base, sha) =>
    split(git(['diff', '--no-renames', '--name-only', '-z', base, sha, '--']))
  function snapshot(paths) {
    guard()
    if (!paths.length || new Set(paths).size !== paths.length)
      throw Error('请逐一指定本任务的文件路径')
    for (const file of paths) {
      if (
        !file ||
        posix.normalize(file) !== file ||
        file[0] === '/' ||
        file === '.' ||
        file === '..' ||
        file.startsWith('../') ||
        /[\x00-\x1f\\]/.test(file) ||
        file.endsWith('/') ||
        /(^|\/)(\.git|\.env(?:\..*)?|\.pnpm-store|node_modules|\.cache|outputs)(\/|$)/.test(file)
      )
        throw Error('无效或受保护路径 ' + file)
      const stat = lstatSync(join(root, file), { throwIfNoEntry: false })
      if (stat && !stat.isFile()) throw Error('只允许明确的普通文件 ' + file)
    }
    if (git(['diff', '--cached', '--name-only', '--', ...paths]))
      throw Error('目标文件已暂存，先核对归属')
    const base = head()
    const temp = mkdtempSync(join(common, 'delivery-index-'))
    try {
      const env = { GIT_INDEX_FILE: join(temp, 'index') }
      git(['read-tree', base], env)
      git(['add', '--', ...paths], env)
      git(['diff', '--cached', '--check', base], env)
      const tree = git(['write-tree'], env)
      const changed = pathsBetween(base, tree)
      if (
        !changed.length ||
        changed.length !== paths.length ||
        changed.some((file) => !paths.includes(file))
      )
        throw Error('存在无变化文件或范围不符')
      const diff = git(['diff', '--no-renames', '--raw', '--no-abbrev', '-z', base, tree])
      if (head() !== base) throw Error('取样期间 main 发生变化，请重新核对')
      return { base, tree, paths: changed, checks: affectedChecks(changed), diff }
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }

  function pending() {
    const tip = head()
    let parent = git(['rev-parse', remote])
    const backlog = []
    if (tip === parent) return backlog
    if (git(['merge-base', parent, tip]) !== parent)
      throw Error('远端已前进或分叉，请先核对本地 ' + tip + ' 与远端 ' + parent)
    for (const sha of git(['rev-list', '--reverse', parent + '..' + tip]).split('\n')) {
      const record = readRecord(receipt(sha))
      const paths = pathsBetween(parent, sha)
      if (
        !record ||
        record.sha !== sha ||
        record.parent !== parent ||
        git(['show', '-s', '--format=%P', sha]) !== parent ||
        !isDeepStrictEqual(record.paths, paths) ||
        !isDeepStrictEqual(record.checks, affectedChecks(paths)) ||
        record.tree !== git(['rev-parse', sha + '^{tree}']) ||
        record.state !== 'ready'
      )
        throw Error('禁止代推未登记或范围不符的提交 ' + sha + '，请先核对归属')
      backlog.push(sha)
      parent = sha
    }
    return backlog
  }

  function refresh() {
    guard()
    git(['fetch', '--quiet', 'origin', 'main:refs/remotes/origin/main', '--tags'])
    return pending()
  }

  // Caller owns the shared release lock. Never substitute a moving HEAD for the reviewed tip.
  function flush(expected = head(), fetch = true) {
    const backlog = fetch ? refresh() : pending()
    const sha = backlog.at(-1) ?? git(['rev-parse', remote])
    if (sha !== expected || sha !== head()) throw Error('推送前 main 已变化')
    if (backlog.length) {
      console.log('推送已登记提交', backlog)
      git(['push', '--no-follow-tags', 'origin', sha + ':' + local])
    }
    if (git(['ls-remote', '--heads', 'origin', local]).split(/\s/)[0] !== sha || head() !== sha)
      throw Error('远端或本地 main 已变化，请重新核对')
    if (readRecord(receipt(sha))) {
      saveRecord(latestPath(common), { sha })
      mkdirSync(join(directory, 'batches'), { recursive: true, mode: 0o700 })
      for (const member of backlog.length ? backlog : [sha]) saveRecord(batchPath(member), { sha })
    }
    return sha
  }

  // Only the first waiter pushes the reviewed chain. The others report their
  // own commit and the exact tip that actually triggered CI.
  async function publish(member, retry = false) {
    if (!retry && batchMs) {
      const deadline = Date.now() + 60_000
      await delay(batchMs)
      while (
        Date.now() < deadline &&
        !readRecord(batchPath(member)) &&
        records(tasks).some(
          (task) => ['checking', 'committing'].includes(task.state) && isAlive(task.pid),
        )
      )
        await delay(500)
    }
    return withLock(mainLock(common), { kind: 'delivery' }, async () => {
      guard()
      const sent = readRecord(batchPath(member))
      if (sent && !retry) {
        git(['merge-base', '--is-ancestor', member, sent.sha])
        git(['merge-base', '--is-ancestor', sent.sha, remote])
        return sent.sha
      }
      if (retry && member !== head()) throw Error('恢复期间 main 已变化，请重新核对')
      git(['merge-base', '--is-ancestor', member, head()])
      const sha = flush()
      if (!readRecord(receipt(sha))) throw Error('当前提交没有本机交付登记，不能自动执行')
      if (member !== sha && !sent) saveRecord(batchPath(member), { sha })
      if (schedule && job(sha)?.state !== 'running') {
        mkdirSync(join(directory, 'jobs'), { recursive: true, mode: 0o700 })
        await schedule(sha, jobPath(sha))
      }
      return sha
    })
  }

  const tasks = join(directory, 'tasks')
  const ciPath = (sha) => join(directory, 'ci', sha + '.json')
  function noteCi(run) {
    if (!/^[0-9a-f]{40}$/.test(run.headSha)) throw Error('无效 CI SHA')
    mkdirSync(join(directory, 'ci'), { recursive: true, mode: 0o700 })
    saveRecord(ciPath(run.headSha), {
      status: run.status,
      conclusion: run.conclusion,
      url: run.url,
      observedAt: new Date(),
    })
  }

  async function submit(message, files, { repair = false } = {}) {
    if (!message.trim() || /^chore: prepare v/.test(message))
      throw Error('请提供开发提交说明，版本仅由发布脚本创建')
    const candidate = await withLock(mainLock(common), { kind: 'snapshot' }, () => {
      const selected = snapshot(files)
      pending()
      return selected
    })
    const previous = readRecord(macResultPath(common, candidate.base))
    candidate.repair =
      repair ||
      files.some((file) => /^scripts\/[^/]+-smoke\.mjs$/.test(file)) ||
      (previous?.state === 'failure' &&
        candidate.checks.some(([name]) =>
          previous.failures?.some((group) => name === 'smoke:' + group),
        ))
    const task = {
      message,
      pid: process.pid,
      paths: candidate.paths,
      tree: candidate.tree,
      repair: candidate.repair,
      startedAt: new Date(),
    }
    mkdirSync(tasks, { recursive: true, mode: 0o700 })
    const path = join(tasks, candidate.tree + '-' + process.pid + '.json')
    console.log('待交付文件', candidate.paths, '专项检查', candidate.checks)
    saveRecord(path, { ...task, state: 'checking' })
    try {
      await check(candidate, common)
      saveRecord(path, { ...task, state: 'committing' })
      const submitted = await withLock(mainLock(common), { kind: 'delivery' }, async () => {
        refresh()
        const current = snapshot(files)
        if (current.diff !== candidate.diff)
          throw Error('专项检查后文件或基线内容已变化，请复核后重试')
        git(['merge-base', '--is-ancestor', candidate.base, current.base])
        git(['add', '--', ...files])
        git(['commit', '--only', '-m', message, '--', ...files])
        const sha = head()
        if (
          git(['show', '-s', '--format=%P', sha]) !== current.base ||
          git(['rev-parse', sha + '^{tree}']) !== current.tree
        )
          throw Error('实际提交与复核范围不符，保留本地提交，禁止推送 ' + sha)
        mkdirSync(directory, { recursive: true, mode: 0o700 })
        saveRecord(receipt(sha), {
          sha,
          parent: current.base,
          tree: current.tree,
          testedTree: candidate.tree,
          paths: current.paths,
          checks: current.checks,
          state: 'ready',
        })
        console.log('已登记 ' + sha)
        return sha
      })
      saveRecord(path, { ...task, state: 'registered', sha: submitted })
      await publish(submitted)
      rmSync(path, { force: true })
      return submitted
    } catch (error) {
      saveRecord(path, { ...task, state: 'failed' })
      throw error
    }
  }

  async function resume() {
    return publish(head(), true)
  }
  function noteSuperseded(sha) {
    if (!/^[0-9a-f]{40}$/.test(sha)) throw Error('无效 Mac SHA')
    mkdirSync(join(directory, 'mac'), { recursive: true, mode: 0o700 })
    try {
      saveRecord(
        macResultPath(common, sha),
        { sha, state: 'superseded', updatedAt: new Date() },
        { exclusive: true },
      )
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  function status({ refreshCi = false } = {}) {
    guard()
    const live = new Map()
    if (refreshCi) {
      try {
        for (const run of mainCiRuns()) {
          if (!live.has(run.headSha)) live.set(run.headSha, run)
        }
      } catch {
        console.warn('CI 汇总刷新失败，仅显示本机记录。正式发布仍须核验精确 SHA。')
      }
    }
    const base = git(['rev-parse', remote])
    const tip = head()
    const tag = git(['tag', '--merged', tip, '--sort=-version:refname', '--list', 'v*'])
      .split('\n')
      .find((name) => /^v\d+\.\d+\.\d+$/.test(name))
    const uncommitted = split(git(['status', '--porcelain=v1', '-z', '--no-renames']))
    const dirty = new Set(uncommitted.map((file) => file.slice(3)))
    const untrackedDirs = [...dirty].filter((file) => file.endsWith('/'))
    const touchesDirty = (file) =>
      dirty.has(file) || untrackedDirs.some((dir) => file.startsWith(dir))
    const outputs = join(root, 'outputs')
    const patches = lstatSync(outputs, { throwIfNoEntry: false })?.isDirectory()
      ? readdirSync(outputs).filter((file) => /\.(patch|diff)$/.test(file))
      : []
    const queue = macQueue(common)
    const desktop = readRecord(macLock(common))
    const commits = git([
      'log',
      '--first-parent',
      '--format=%H%x00%s',
      ...(tag ? [tag + '..' + tip] : ['-30', tip]),
    ])
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha, message] = line.split('\0')
        const mac = readRecord(macResultPath(common, sha))
        const batch = readRecord(batchPath(sha))?.sha
        const state = job(sha)
        const ci = live.get(sha) ?? readRecord(ciPath(sha))
        return {
          sha,
          message,
          batch,
          registered: !!readRecord(receipt(sha)),
          mac:
            desktop?.sha === sha || queue.some((job) => job.sha === sha && job.headless)
              ? 'running'
              : queue.some((job) => job.sha === sha)
                ? 'queued'
                : (mac?.state ?? state?.mac ?? state?.state),
          // Older superseded records used the last visited step as a failure.
          failures: mac?.state === 'superseded' && !mac.supersededAt ? undefined : mac?.failures,
          ci: ci?.conclusion || ci?.status,
        }
      })
    return {
      head: tip,
      since: tag ?? '最近 30 笔',
      commits,
      uncommitted,
      patches,
      isolated: git(['worktree', 'list', '--porcelain'])
        .split('\n')
        .filter((s) => s.startsWith('branch refs/heads/codex/'))
        .map((s) => s.slice(18)),
      refreshedCi: [...live.keys()],
      tasks: taskSummary(
        records(tasks)
          .filter((t) => t.state !== 'failed' || t.paths.some(touchesDirty))
          .map((t) =>
            t.state !== 'failed' && !isAlive(t.pid) ? { ...t, state: 'interrupted' } : t,
          ),
      ),
      publisher: readRecord(publisherLock(common)),
      queue,
      verification: job(tip),
      mac: readRecord(macResultPath(common, tip)),
      ci: live.get(tip) ?? readRecord(ciPath(tip)),
      originMain: base,
      localOnly: git(['rev-list', '--reverse', base + '..HEAD'])
        .split('\n')
        .filter(Boolean)
        .map((sha) => ({ sha, registered: !!readRecord(receipt(sha)) })),
      lock: readRecord(mainLock(common)),
      desktop,
      latest: readRecord(latestPath(common)),
    }
  }
  function isolate(name) {
    guard()
    if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(name)) throw Error('请使用小写字母、数字和短横线')
    const path = resolve(root, '..', 'studio-local-' + name)
    if (existsSync(path)) throw Error('目录已存在 ' + path)
    git(['worktree', 'add', '-b', 'codex/' + name, path, remote])
    return path
  }
  function progress(member) {
    const sha = readRecord(batchPath(member))?.sha ?? member
    return { sha, verification: job(sha), ci: readRecord(ciPath(sha)) }
  }
  return {
    common,
    submit,
    flush,
    resume,
    status,
    snapshot,
    isolate,
    noteCi,
    noteSuperseded,
    progress,
  }
}

// Keep the short release scope ahead of the full local inventory on a busy worktree.
export function printDeliveryStatus(status) {
  const { commits, tasks, patches, uncommitted, isolated, queue, refreshedCi, ...details } = status
  console.log('交付汇总', status.since, '→', status.head)
  const local = new Set(status.localOnly.map((entry) => entry.sha))
  for (const entry of commits) {
    console.log(
      entry.sha.slice(0, 10),
      entry.message,
      local.has(entry.sha) ? '仅本地' : '已在 origin/main',
      entry.registered ? '已登记' : '未登记',
      entry.batch && entry.batch !== entry.sha ? '随批次 ' + entry.batch.slice(0, 10) : '',
      refreshedCi.includes(entry.sha) ? 'Linux' : 'Linux 本机记录',
      entry.ci ?? '未记录',
      'Mac',
      entry.mac ?? '未记录',
      entry.failures?.length ? '失败步骤 ' + entry.failures.join(', ') : '',
    )
  }
  console.log(
    '未纳入工作区改动',
    uncommitted.length,
    '项，独立补丁',
    patches.length,
    '个，隔离工作树',
    isolated.length,
    '个',
  )
  console.dir(
    { tasks, patches, isolated, queue, ...details, uncommitted },
    { depth: null, maxArrayLength: null },
  )
}
