import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  mainLock,
  macLock,
  macQueue,
  publisherLock,
  macResultPath,
  readRecord,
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

export function delivery(
  root = process.cwd(),
  { check = runAffected, trusted = (url) => repository.test(url) } = {},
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
  const head = () => git(['rev-parse', 'HEAD'])
  const guard = () => {
    if (git(['rev-parse', '--show-prefix']) || git(['symbolic-ref', '-q', 'HEAD']) !== local)
      throw Error('请在 main 工作树根目录执行，分支任务不会自动并入 main')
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
      if (head() !== base) throw Error('取样期间 main 发生变化，请重新核对')
      return { base, tree, paths: changed, checks: affectedChecks(changed) }
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }

  function pending() {
    const tip = head()
    let parent = git(['rev-parse', remote])
    const backlog = []
    if (tip === parent) return backlog
    const base = git(['merge-base', parent, tip])
    if (base === tip)
      throw Error('远端领先，请由发版会话运行 node scripts/release/sync-main.mjs 快进并复核')
    if (base !== parent) throw Error('双方分叉，请先核对本地 ' + tip + ' 与远端 ' + parent)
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
        !['ready', 'local'].includes(record.state)
      )
        throw Error('禁止代推未登记或范围不符的提交 ' + sha + '，请先核对归属')
      backlog.push(sha)
      parent = sha
    }
    return backlog
  }

  function guardRemote() {
    guard()
    for (const flag of [[], ['--push']]) {
      if (!trusted(git(['remote', 'get-url', ...flag, '--all', 'origin'])))
        throw Error('origin 不是预期的 Studio 仓库')
    }
  }

  function fetchMain(expected) {
    guardRemote()
    git(['fetch', '--quiet', 'origin', 'main:refs/remotes/origin/main', '--tags'])
    if (head() !== expected) throw Error('同步期间 main 已变化，请重新核对')
    return git(['rev-parse', remote])
  }

  const remoteHead = () => git(['ls-remote', '--heads', 'origin', local]).split(/\s/)[0]

  // Only the sync command can advance local main. Release keeps its reviewed candidate fixed.
  async function syncMain() {
    return withLock(publisherLock(common), { kind: 'release' }, async () => {
      const tip = head()
      const upstream = fetchMain(tip)
      if (tip !== upstream && git(['merge-base', tip, upstream]) === tip) {
        return withLock(mainLock(common), { kind: 'release' }, () => {
          guardRemote()
          if (head() !== tip || remoteHead() !== upstream) throw Error('快进前 main 已变化')
          git(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', upstream])
          if (head() !== upstream || remoteHead() !== upstream) throw Error('快进后 main 已变化')
          return upstream
        })
      }
      await checkLocal(tip)
      return withLock(mainLock(common), { kind: 'release' }, () => flush(tip))
    })
  }

  let checkedSha
  async function checkLocal(expected) {
    guard()
    if (head() !== expected) throw Error('专项检查前 main 已变化')
    checkedSha = undefined
    // Legacy ready receipts describe individual checks, never the combined candidate.
    const localCommits = pending().map((sha) => readRecord(receipt(sha)))
    if (!localCommits.length) return
    const paths = [...new Set(localCommits.flatMap((row) => row.paths))]
    const checks = affectedChecks(paths)
    await check(
      { base: expected, tree: git(['rev-parse', expected + '^{tree}']), paths, checks },
      common,
    )
    if (head() !== expected) throw Error('专项检查期间 main 已变化，请重新核对')
    checkedSha = expected
  }

  // Caller owns the shared release lock. Never substitute a moving HEAD for the reviewed tip.
  function flush(expected) {
    guardRemote()
    const backlog = pending()
    const sha = backlog.at(-1) ?? git(['rev-parse', remote])
    if (sha !== expected || sha !== head()) throw Error('推送前 main 已变化')
    if (backlog.length && checkedSha !== sha) throw Error('本地提交尚未由发版会话统一完成专项检查')
    if (backlog.length) {
      if (remoteHead() !== git(['rev-parse', remote])) throw Error('推送前远端 main 已变化')
      console.log('推送已登记提交', backlog)
      git(['push', '--no-follow-tags', 'origin', sha + ':' + local])
    }
    if (remoteHead() !== sha || head() !== sha) throw Error('远端或本地 main 已变化，请重新核对')
    return sha
  }

  function recordCommit(message, files, current) {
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
      paths: current.paths,
      checks: current.checks,
      state: 'local',
    })
    console.log('已登记 ' + sha)

    return sha
  }

  function commitLocal(message, files) {
    if (!message.trim() || /^chore: prepare v/.test(message)) throw Error('请提供开发提交说明')
    return withLock(mainLock(common), { kind: 'local' }, () => {
      const current = snapshot(files)
      return recordCommit(message, files, current)
    })
  }

  function status() {
    guard()
    const tip = head()
    const base = git(['for-each-ref', '--format=%(objectname)', remote]) || undefined
    const tag = git(['tag', '--merged', tip, '--sort=-version:refname', '--list', 'v*'])
      .split('\n')
      .find((name) => /^v\d+\.\d+\.\d+$/.test(name))
    const uncommitted = split(git(['status', '--porcelain=v1', '-z', '--no-renames']))
    const outputs = join(root, 'outputs')
    const patches = lstatSync(outputs, { throwIfNoEntry: false })?.isDirectory()
      ? readdirSync(outputs).filter((file) => /\.(patch|diff)$/.test(file))
      : []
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
        return { sha, message, registered: !!readRecord(receipt(sha)) }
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
      originMain: base,
      localOnly: base
        ? git(['rev-list', '--reverse', base + '..' + tip])
            .split('\n')
            .filter(Boolean)
            .map((sha) => ({ sha, registered: !!readRecord(receipt(sha)) }))
        : [],
    }
  }

  function releaseStatus() {
    const summary = status()
    const live = new Map()
    try {
      for (const run of mainCiRuns()) {
        if (!live.has(run.headSha)) live.set(run.headSha, run)
      }
    } catch {
      console.warn('CI 汇总刷新失败。正式发布仍须核验精确 SHA。')
    }
    const queue = macQueue(common)
    const desktop = readRecord(macLock(common))
    for (const entry of summary.commits) {
      const { sha } = entry
      const mac = readRecord(macResultPath(common, sha))
      const ci = live.get(sha)
      entry.mac =
        desktop?.sha === sha
          ? 'running'
          : queue.some((job) => job.sha === sha)
            ? 'queued'
            : mac?.state
      entry.failures = mac?.state === 'superseded' && !mac.supersededAt ? undefined : mac?.failures
      entry.ci = ci?.conclusion || ci?.status
    }
    return { ...summary, queue, desktop, publisher: readRecord(publisherLock(common)) }
  }
  function isolate(name) {
    guard()
    if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(name)) throw Error('请使用小写字母、数字和短横线')
    const path = resolve(root, '..', 'studio-local-' + name)
    if (existsSync(path)) throw Error('目录已存在 ' + path)
    git(['worktree', 'add', '-b', 'codex/' + name, path, remote])
    return path
  }
  return {
    commitLocal,
    checkLocal,
    fetchMain,
    syncMain,
    flush,
    status,
    releaseStatus,
    snapshot,
    isolate,
  }
}

// Keep the short release scope ahead of the full local inventory on a busy worktree.
export function printDeliveryStatus(status) {
  const { commits, patches, uncommitted, isolated, ...details } = status
  console.log('交付汇总', status.since, '→', status.head)
  const local = new Set(status.localOnly.map((entry) => entry.sha))
  for (const entry of commits) {
    const location = !status.originMain
      ? '无远端跟踪记录'
      : local.has(entry.sha)
        ? '仅本地'
        : '已在本地 origin/main 记录中'
    const parts = [
      entry.sha.slice(0, 10),
      entry.message,
      location,
      entry.registered ? '已登记' : '未登记',
    ]
    if ('ci' in entry) parts.push('Linux', entry.ci ?? '未记录', 'Mac', entry.mac ?? '未记录')
    if (entry.failures?.length) parts.push('失败步骤', entry.failures.join(', '))
    console.log(...parts)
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
  console.dir({ patches, isolated, ...details, uncommitted }, { depth: null, maxArrayLength: null })
}
