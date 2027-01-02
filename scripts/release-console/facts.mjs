import { join, resolve } from 'node:path'
import { access, readFile, readdir, realpath } from 'node:fs/promises'
import { mainLock, macLock, publisherLock, isAlive } from '../release/coordination.mjs'
import { macPassed, macContext, resolveSourceCiState } from '../release/source-checks.mjs'
import {
  assertReleaseRun,
  incrementPatch,
  isVersionOnlyPackageChange,
  resolveRemoteTagCommit,
} from '../oss-release.mjs'
import { command, redact } from './host.mjs'
import { candidates } from './state.mjs'

const repo = 'AwsomeName/cclink-studio'
const git = (root, ...args) => command(root, 'git', args).then((s) => s.trimEnd())
// Drain sibling commands on failure before the next poll starts.
async function collect(requests) {
  const rows = await Promise.allSettled(requests)
  const failed = rows.find((row) => row.status === 'rejected')
  if (failed) throw failed.reason
  return rows.map((row) => row.value)
}
const oid = /^[a-f0-9]{40}$/
export async function assertRoot(root, inspect = false) {
  const first = (await git(root, 'worktree', 'list', '--porcelain', '-z')).split('\0')[0].slice(9)
  if (
    inspect &&
    (await realpath(root)) !== (await realpath(await git(root, 'rev-parse', '--show-toplevel')))
  )
    throw Error('请在工作树根目录刷新')
  if (!inspect && (await realpath(root)) !== (await realpath(first)))
    throw Error('只允许在主工作树根目录启动')
  for (const flags of [[], ['--push']]) {
    const url = await git(root, 'remote', 'get-url', ...flags, '--all', 'origin')
    if (
      !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)AwsomeName\/cclink-studio(?:\.git)?$/i.test(
        url,
      )
    )
      throw Error('origin 不是 ' + repo)
  }
  return resolve(root, await git(root, 'rev-parse', '--git-common-dir'))
}

async function optional(promise, fallback) {
  try {
    return await promise
  } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw e
  }
}
export async function locks(common, tmp = '/private/tmp') {
  const dirs = (await optional(readdir(tmp, { withFileTypes: true }), [])).filter(
    (d) => d.isDirectory() && d.name.startsWith('cclink-release-'),
  )
  const sources = [
    { path: common, primary: true },
    ...dirs.map((d) => ({
      path: join(tmp, d.name, 'source/.git'),
      runId: d.name.slice('cclink-release-'.length),
    })),
  ]
  const result = []
  await collect(
    sources.flatMap(({ path, primary, runId }) =>
      [publisherLock, mainLock, macLock].map(async (lock) => {
        const file = lock(path)
        const data = await optional(readFile(file, 'utf8'), null)
        if (data === null) return
        const { pid, kind, startedAt } = JSON.parse(data)
        if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('发布锁 PID 无效')
        const active = isAlive(pid)
        result.push({
          primary,
          kind,
          startedAt,
          runId,
          pid,
          active,
          label: [
            primary ? '主仓' : '临时克隆',
            file.split('/').at(-1),
            active ? '占用' : '陈旧锁',
            'PID',
            pid,
          ].join(' '),
        })
      }),
    ),
  )
  return result
}

export async function localFacts(root, run, inspect = false) {
  const at = Date.now()
  const common = await assertRoot(root, inspect)
  const gitDir = inspect ? resolve(root, await git(root, 'rev-parse', '--git-dir')) : common
  const primary = common === gitDir
  const ref = inspect ? 'HEAD' : 'main'
  const [branch, history, first, dirty, tags, pkg, operations, held] = await collect([
    git(root, 'branch', '--show-current'),
    git(root, 'rev-list', ref),
    git(root, 'log', '--first-parent', '--format=%H %T', ref),
    git(root, 'status', '--porcelain=v1', '-z', '--no-renames'),
    git(root, 'tag', '--list', 'v*'),
    readFile(join(root, 'package.json'), 'utf8'),
    collect(
      [
        'MERGE_HEAD',
        'CHERRY_PICK_HEAD',
        'REVERT_HEAD',
        'rebase-merge',
        'rebase-apply',
        'sequencer',
        'BISECT_LOG',
      ].map((name) =>
        optional(
          access(join(gitDir, name)).then(() => name),
          null,
        ),
      ),
    ),
    locks(common),
  ])
  const { version } = JSON.parse(pkg)
  const rows = first.split('\n').map((s) => s.split(' '))
  const [head, tree] = rows[0]
  const commits = new Set(history.split('\n'))
  let fastForwardTree
  if (
    run &&
    !run.test &&
    !run.finished &&
    !run.stop &&
    run.local !== run.remote &&
    commits.has(run.remote)
  ) {
    const ancestor = await git(root, 'merge-base', '--is-ancestor', run.local, run.remote).then(
      () => true,
      (e) => {
        if (e.cause?.code === 1) return false
        throw e
      },
    )
    if (ancestor) fastForwardTree = await git(root, 'rev-parse', run.remote + '^{tree}')
  }
  return {
    at,
    primary,
    branch: branch || 'detached',
    head,
    tree,
    version,
    next: incrementPatch(version),
    dirty: dirty.split('\0').filter(Boolean).length,
    operation: operations.find(Boolean),
    locks: held,
    commits,
    fastForwardTree,
    trees: new Set(rows.map(([, hash]) => hash)),
    firstParents: rows,
    tags: new Set(tags.split('\n')),
  }
}

export function releaseInfo(data) {
  if (!data) return null
  const tag = data.tag_name
  const dmg = `cclink-studio-${tag.slice(1)}-arm64.dmg`
  const uploaded = data.assets.filter((a) => a.state === 'uploaded' && a.size > 0)
  return {
    tag,
    url: data.html_url,
    dmg: uploaded.find((a) => a.name === dmg)?.browser_download_url,
    public: data.draft === false && data.prerelease === false && !!data.published_at,
    complete: [dmg, 'checksums-arm64.txt', 'build-record-arm64.json', 'update-manifest.json'].every(
      (n) => uploaded.some((a) => a.name === n),
    ),
  }
}

export async function gates(api, sha) {
  const [runs, statuses] = await collect([
    api('actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=' + sha + '&per_page=50'),
    api('commits/' + sha + '/statuses?per_page=100'),
  ])
  const ci = resolveSourceCiState(runs.workflow_runs, sha)
  let linux = ci.state
  if (linux === 'success') {
    const { jobs } = await api('actions/runs/' + ci.run.id + '/jobs?filter=latest&per_page=100')
    if (!jobs.some((j) => j.name === 'linux-verify' && j.conclusion === 'success')) linux = 'failed'
  }
  const state = statuses.find((s) => s.context === macContext)?.state
  const mac = macPassed(repo, sha, () => JSON.stringify(statuses))
    ? 'success'
    : ['error', 'failure', 'success'].includes(state)
      ? 'failed'
      : 'waiting'
  return { sha, linux, mac }
}

// The local checkout need not have the pushed objects. GitHub compare provides the remote trees.
export async function remoteChain(api, run, remote, tagSha) {
  const end = tagSha || remote
  if (tagSha && tagSha !== remote) {
    const relation = await api('compare/' + tagSha + '...' + remote + '?per_page=1')
    if (relation.merge_base_commit.sha !== tagSha) throw Error('Tag 提交不在远端 main 历史中')
  }
  if (end === run.remote) return []
  const path = 'compare/' + run.remote + '...' + end + '?per_page=100&page='
  const compare = await api(path + 1)
  if (compare.merge_base_commit.sha !== run.remote) return []
  for (let page = 2; compare.commits.length < compare.total_commits; page++) {
    const data = await api(path + page)
    if (!data.commits.length) break
    compare.commits.push(...data.commits)
  }
  if (compare.commits.length !== compare.total_commits) throw Error('远端提交链不完整')
  const chain = compare.commits.map((c) => ({
    sha: c.sha,
    tree: c.commit.tree.sha,
    parent: c.parents[0]?.sha,
    ...(run.studio &&
      c.commit.message && {
        title: displayText(c.commit.message.split('\n')[0]),
        time: Date.parse(c.commit.committer.date),
      }),
  }))
  // Follow only main's first-parent chain, never an unrelated side branch.
  const bySha = new Map(chain.map((row) => [row.sha, row]))
  const main = []
  for (let sha = end; sha !== run.remote; ) {
    const row = bySha.get(sha)
    if (!row) return []
    main.unshift(row)
    sha = row.parent
  }
  const last = main.at(-1)
  if (tagSha) {
    const commit = await api('commits/' + tagSha)
    if (
      commit.parents.length === 1 &&
      commit.files.length === 1 &&
      commit.files[0].filename === 'package.json' &&
      commit.files[0].status === 'modified'
    ) {
      const pkg = async (ref) =>
        JSON.parse(Buffer.from((await api('contents/package.json?ref=' + ref)).content, 'base64'))
      const [before, after] = await collect([pkg(last.parent), pkg(last.sha)])
      if (isVersionOnlyPackageChange(before, after, run.version)) last.version = run.version
    }
    if (!last.version) throw Error('Tag 未指向纯版本提交')
  }
  return main
}

// Workflow dispatch uses main's tooling, but builds the immutable tag. A green
// run on main alone cannot identify the source, even if the two SHAs coincide.
export async function workflowEvidence(api, runs, release, tag, tagSha, started) {
  const attempts = runs.filter((r) => r.head_branch === 'main' && r.event === 'workflow_dispatch')
  const record = release?.assets.find(
    (a) => a.name === 'build-record-arm64.json' && a.state === 'uploaded',
  )
  if (record && release.tag_name === tag && releaseInfo(release).public) {
    const build = await api('releases/assets/' + record.id, 'asset')
    if (
      build.tag !== tag ||
      build.sourceSha !== tagSha ||
      !oid.test(build.releaseWorkflowSha) ||
      typeof build.workflowRunId !== 'string' ||
      !Number.isSafeInteger(Number(build.workflowRunId)) ||
      !/^[1-9]\d*$/.test(build.workflowRunId)
    )
      throw Error('构建记录与目标 Tag 不符')
    const id = Number(build.workflowRunId)
    const attempt = attempts.find((r) => r.id === id) || (await api('actions/runs/' + id))
    if (attempt.path !== '.github/workflows/release-oss.yml') throw Error('构建记录指向其他工作流')
    assertReleaseRun(attempt, id, build.releaseWorkflowSha)
    if (
      (attempt.inputs?.tag && attempt.inputs.tag !== tag) ||
      String(attempt.inputs?.publish_release) === 'false'
    )
      throw Error('运行未发布该 Tag')
    // GitHub also reports a green workflow when publish_release=false.
    if (attempt.status === 'completed' && attempt.conclusion === 'success') {
      const { jobs } = await api('actions/runs/' + id + '/jobs?filter=latest&per_page=100')
      if (
        !jobs.some(
          (j) =>
            j.run_id === id &&
            j.name === 'publish' &&
            j.status === 'completed' &&
            j.conclusion === 'success',
        )
      )
        throw Error('未核实该运行的 publish 作业成功')
    }
    return {
      workflow: attempt.status === 'completed' ? attempt.conclusion : attempt.status,
      workflowRunId: id,
      workflowSha: attempt.head_sha,
    }
  }

  // The runs API currently omits dispatch inputs. Until publication, identify
  // retries by the workflow's validate job, never grant success from its logs.
  const relevant = attempts.filter(
    (r) =>
      (!r.inputs?.tag || r.inputs.tag === tag) && String(r.inputs?.publish_release) !== 'false',
  )
  const initial = relevant.find((r) => r.head_sha === tagSha)
  for (const r of relevant) {
    if (r !== initial && Date.parse(r.created_at) < started - 1000) continue
    if (r !== initial && initial && r.id < initial.id) break
    let input = r.inputs?.tag
    if (!input && r.head_sha !== tagSha) {
      const { jobs } = await api('actions/runs/' + r.id + '/jobs?filter=latest&per_page=100')
      const validate = jobs.find((j) => j.name === 'validate')
      if (validate?.status === 'completed') {
        const log = await api('actions/jobs/' + validate.id + '/logs', 'log')
        input = log.match(/\bRELEASE_TAG: (v\d+\.\d+\.\d+)\s/)?.[1]
      }
      if (!input && r.status !== 'completed') return { workflow: 'confirming' }
      if (!input) continue
    }
    if (input && input !== tag) continue
    const status = r.status === 'completed' ? r.conclusion : r.status
    return {
      workflow: status === 'success' ? 'verifying' : status,
      workflowRunId: r.id,
      workflowSha: r.head_sha,
      retry:
        r.head_sha !== tagSha || relevant.some((old) => old.head_sha === tagSha && old.id < r.id),
    }
  }
  return {}
}

function github(root) {
  return async (path, type) => {
    const flags =
      type === 'asset'
        ? ['-H', 'Accept: application/octet-stream']
        : type === 'log'
          ? ['--allow-escape-sequences']
          : []
    const data = await command(root, 'gh', ['api', 'repos/' + repo + '/' + path, ...flags])
    return type === 'log' ? data : JSON.parse(data)
  }
}

export async function publicRelease(root) {
  const latest = releaseInfo(await github(root)('releases/latest'))
  if (!latest?.public || !/^v\d+\.\d+\.\d+$/.test(latest.tag)) throw Error('未核实上次公开版本')
  return latest
}

export async function cloudFacts(root, run, head = 'main') {
  const at = Date.now()
  const api = github(root)
  const [refs, runs, latest] = await collect([
    git(root, 'ls-remote', 'origin', 'refs/heads/main', 'refs/tags/v*'),
    api('actions/workflows/release-oss.yml/runs?per_page=100'),
    publicRelease(root),
  ])
  const remote = refs
    .split('\n')
    .find((s) => s.endsWith('\trefs/heads/main'))
    ?.split('\t')[0]
  if (!oid.test(remote)) throw Error('无法读取远端 main')
  const tags = new Set([...refs.matchAll(/refs\/tags\/(v[\d.]+)$/gm)].map((m) => m[1]))
  const tag = run && 'v' + run.version
  const tagSha = tag && tags.has(tag) ? resolveRemoteTagCommit(refs, tag) : null
  const release = tagSha && (await api('releases?per_page=30')).find((r) => r.tag_name === tag)
  const cloud = {
    at,
    runId: run?.runId,
    remote,
    tags,
    tagSha,
    active: runs.workflow_runs.some((r) => r.status !== 'completed'),
    latest,
    latestSha: resolveRemoteTagCommit(refs, latest.tag),
    release: releaseInfo(release),
  }
  if (!run || run.finished || run.stopped) {
    cloud.contents = await releaseContents(root, cloud.latestSha, head)
  }
  if (run && !run.test && !run.finished && !run.stop && (run.threadId || run.studio)) {
    cloud.chain = await remoteChain(api, run, remote, tagSha)
    if (tagSha)
      Object.assign(
        cloud,
        await workflowEvidence(api, runs.workflow_runs, release, tag, tagSha, run.started),
      )
    if (
      run.local !== run.remote &&
      ((cloud.chain.length === 0 && remote === run.remote) ||
        (cloud.chain.length === 1 &&
          cloud.chain[0].version &&
          cloud.chain[0].parent === run.remote))
    ) {
      cloud.baseTree = (await api('commits/' + run.remote)).commit.tree.sha
      if (!oid.test(cloud.baseTree)) throw Error('远端基线树无效')
    }
    const { current } = candidates(run, cloud)
    if (current) {
      cloud.checks = await gates(api, current)
      // Recover failures missed while offline. A batch of direct commits is one push.
      const prior = cloud.chain.slice(
        0,
        Math.max(
          0,
          cloud.chain.findIndex((c) => c.sha === current),
        ),
      )
      if (prior.length && run.reviewed !== current) {
        const { workflow_runs } = await api(
          'actions/workflows/ci.yml/runs?branch=main&event=push&per_page=100',
        )
        const pushes = new Set(workflow_runs.map((r) => r.head_sha))
        cloud.failed = []
        for (const { sha } of prior) {
          if (!pushes.has(sha) || run.failed?.includes(sha)) continue
          const { linux, mac } = await gates(api, sha)
          if (linux === 'failed' || mac === 'failed') cloud.failed.push(sha)
        }
        cloud.reviewed = current
      }
    }
  }
  return cloud
}

// A release clone can squash hundreds of commits. Find its source tree on the
// local first-parent line, including changes committed before the tag was merged.
export async function releaseContents(root, published, head = 'main') {
  if (!/^(?:v\d+\.\d+\.\d+|[0-9a-f]{40})$/.test(published)) throw Error('缺少公开版本')
  const [history, tagged] = await collect([
    git(root, 'log', '--first-parent', '--format=%H %T', head),
    git(root, 'log', '--first-parent', '--format=%H %T', '-n', '1', published),
  ])
  const rows = history.split('\n').map((line) => line.split(' '))
  const [sha, tree] = tagged.split(' ')
  if (rows[0][1] === tree) return []
  let base = rows.find(([id]) => id === sha)?.[0]
  if (!base) {
    // A repair can follow the squash. Never fall back to an older release's tree.
    const chain = await git(root, 'log', '--first-parent', '--format=%T %s', '-n', '100', sha + '^')
    const byTree = new Map(
      rows
        .slice()
        .reverse()
        .map(([id, hash]) => [hash, id]),
    )
    for (const line of chain.split('\n')) {
      if (/^chore: prepare v\d+\.\d+\.\d+$/.test(line.slice(41))) break
      const hash = line.slice(0, 40)
      if (byTree.has(hash)) {
        base = byTree.get(hash)
        break
      }
      if (line.slice(41) === '登记等树发布候选') break
    }
  }
  if (!base) throw Error('无法匹配公开版本的本地源码')
  const log = await git(
    root,
    'log',
    '--no-merges',
    '--format=%H%x00%ct%x00%s',
    base + '..' + rows[0][0],
    '^' + sha,
  )
  return log
    ? log.split('\n').map((line) => {
        const [id, time, title] = line.split('\0')
        return { sha: id.slice(0, 9), time: Number(time) * 1000, title: displayText(title) }
      })
    : []
}

export function displayText(value) {
  return redact(value)
    .replace(/(?:[A-Za-z]:[\\/]|\\\\|(?<![\w.])~?\/)\S*/g, '[路径]')
    .replace(/(?:password|passwd|secret|token|credential|api[_-]?key)\s+.+/gi, '[已隐藏]')
    .slice(0, 300)
}
