import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { latestPath, mainLock, macLock, readRecord, withLock } from './coordination.mjs'
import { affectedChecks, runAffected } from './affected.mjs'

const repository =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)AwsomeName\/cclink-studio(?:\.git)?$/i
const split = (value) => value.split('\0').filter(Boolean)
const clean = (value) => value.replace(/\n$/, '')
const remote = 'refs/remotes/origin/main'
const local = 'refs/heads/main'

function save(path, data) {
  const tmp = path + '.' + process.pid
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, path)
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
    if (readRecord(receipt(sha))) save(latestPath(common), { sha })
    return sha
  }

  async function submit(message, files) {
    if (!message.trim() || /^chore: prepare v/.test(message))
      throw Error('请提供开发提交说明，版本仅由发布脚本创建')
    const candidate = await withLock(mainLock(common), { kind: 'snapshot' }, () => {
      const selected = snapshot(files)
      pending()
      return selected
    })
    console.log('待交付文件', candidate.paths, '专项检查', candidate.checks)
    await check(candidate, common)
    return withLock(mainLock(common), { kind: 'delivery' }, async () => {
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
      save(receipt(sha), {
        sha,
        parent: current.base,
        tree: current.tree,
        testedTree: candidate.tree,
        paths: current.paths,
        checks: current.checks,
        state: 'ready',
      })
      console.log('已登记 ' + sha)
      return flush(sha, false)
    })
  }

  async function resume() {
    return withLock(mainLock(common), { kind: 'resume' }, async () => {
      const sha = flush()
      if (!readRecord(receipt(sha))) throw Error('当前提交没有本机交付登记，不能自动执行')
      return sha
    })
  }
  function status() {
    guard()
    const base = git(['rev-parse', remote])
    return {
      head: head(),
      originMain: base,
      localOnly: git(['rev-list', '--reverse', base + '..HEAD'])
        .split('\n')
        .filter(Boolean)
        .map((sha) => ({ sha, registered: !!readRecord(receipt(sha)) })),
      lock: readRecord(mainLock(common)),
      desktop: readRecord(macLock(common)),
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
  return { submit, flush, resume, status, snapshot, isolate }
}
