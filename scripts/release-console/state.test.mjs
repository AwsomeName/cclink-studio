import test from 'node:test'
import assert from 'node:assert/strict'
import {
  answerBody,
  blockers,
  candidates,
  evidence,
  project,
  questions,
  targetVersion,
} from './state.mjs'
import { gates, releaseInfo, remoteChain, workflowEvidence } from './facts.mjs'
import { macContext, macDescription } from '../release/source-checks.mjs'

const base = '29fb2438d'
const first = { sha: 'a275d479b', tree: 'fac76cc50a074ff5fa04de7af40c8bd28fc4e521', parent: base }
const fix = {
  sha: 'd83522124',
  tree: '720f3b12738dfad9d13ec843f9a0bda33f539637',
  parent: first.sha,
}
const version = {
  sha: '5a35ecdd8',
  tree: 'ecf4a8b4537249d69865cfd5816d797469c928ab',
  parent: fix.sha,
  version: '0.3.69',
}
const run = {
  version: version.version,
  local: 'adece0d69',
  tree: first.tree,
  remote: base,
  runId: 'one',
  threadId: 't',
  started: 1,
}
const git = {
  at: 3,
  commits: new Set([base, version.sha, '1b150447d']),
  trees: new Set([first.tree]),
  version: run.version,
  locks: [],
  branch: 'main',
  tags: new Set(),
}
const cloud = {
  at: 3,
  runId: run.runId,
  remote: version.sha,
  tagSha: version.sha,
  chain: [first, fix, version],
  workflow: 'success',
  workflowRunId: 53175862434,
  workflowSha: version.sha,
  checks: { sha: fix.sha, linux: 'success', mac: 'success' },
  release: { tag: 'v0.3.69', public: true, complete: true },
  tags: new Set(),
}
const host = { thread: { status: 'completed', result: { text: '发版成功' } } }
const active = { thread: { status: 'running' } }
test('v0.3.69 真实链只认第一笔等树，版本提交父级通过双端门禁，合回 main 才完成', () => {
  assert.deepEqual(candidates(run, cloud), { first, current: fix.sha, version, pushed: true })
  assert.equal(project(run, git, cloud, host).phase, 'done')
  for (const tree of [version.tree, fix.tree])
    assert.equal(project(run, { ...git, trees: new Set([tree]) }, cloud, host).steps[1], false)
  for (const change of [{ branch: 'dev' }, { version: '0.3.68' }, { commits: new Set([base]) }]) {
    const v = project(run, { ...git, ...change }, cloud, host)
    assert.equal(v.label, '发版收尾未完成')
    assert.equal(v.resume, true)
  }
  for (const change of [
    { tagSha: 'other' },
    { workflow: 'failure' },
    { workflowRunId: undefined },
    { workflowSha: undefined },
    { checks: { ...cloud.checks, sha: first.sha } },
    { release: { ...cloud.release, complete: false } },
    { release: { ...cloud.release, public: false } },
  ])
    assert.notEqual(project(run, git, { ...cloud, ...change }, host).phase, 'done')
})

test('失败按 SHA 去重，修复推送后不继承旧门禁，直接从主目录发布也可验证', () => {
  const failed = {
    ...cloud,
    remote: first.sha,
    chain: [first],
    checks: { sha: first.sha, linux: 'failed', mac: 'waiting' },
    release: null,
    tagSha: null,
  }
  const persisted = { ...run, ...evidence(run, git, failed) }
  assert.equal(project(persisted, git, failed, active).phase, 'fix')
  assert.equal(project(persisted, git, failed, active).repairs, 1)
  const next = { ...failed, remote: fix.sha, chain: [first, fix] }
  assert.deepEqual(project(persisted, git, next, active).steps.slice(1, 4), [true, true, false])
  assert.equal(
    project(persisted, git, { ...next, checks: { sha: fix.sha, mac: 'failed' } }, active).repairs,
    2,
  )
  assert.equal(project(run, git, { ...next, remote: 'drift' }, active).steps[2], false)
  assert.equal(project({ ...run, local: first.sha }, git, cloud, host).phase, 'done')
  assert.equal(
    project(
      { ...run, local: fix.sha, remote: fix.sha, tree: fix.tree },
      { ...git, trees: new Set([fix.tree]) },
      { ...cloud, chain: [version] },
      host,
    ).phase,
    'done',
  )
})
test('派发前数据、过期事实、自述和中断不算成功', () => {
  assert.ok(!project(run, git, { ...cloud, at: 1 }, active).steps[0])
  assert.equal(project(run, git, cloud, active, ['过期']).phase, 'stale')
  assert.ok(project(run, git, cloud, host, ['过期']).steps.every((x) => !x))
  for (const status of ['completed', 'failed', 'interrupted']) {
    const v = project(
      run,
      git,
      { ...cloud, chain: [], release: null },
      { thread: { ...host.thread, status } },
    )
    assert.equal(v.label, '会话已停止，发版未完成')
    assert.equal(v.resume, true)
  }
})
test('停止后需核实进程、锁与云端，残留 PID 不可隐藏', () => {
  const r = { ...run, stop: 2 }
  const h = { thread: { status: 'interrupted' }, checkedStop: 2, pids: [45] }
  assert.equal(project(r, git, cloud, host).phase, 'stopping')
  const residual = project(
    r,
    {
      ...git,
      locks: [
        { pid: 32, primary: true, active: true },
        { pid: 10, runId: r.runId, active: true },
      ],
    },
    cloud,
    h,
  )
  assert.deepEqual(residual.pids, [45, 32, 10])
  assert.equal(residual.tagged, true)
  assert.equal(project(r, git, cloud, { ...h, pids: [] }).phase, 'stopping')
  assert.equal(project(r, git, cloud, { ...h, pids: [] }, ['锁读取失败']).phase, 'uncertain')
})
test('running 状态待答优先，支持异步选项与同步多题自由作答', () => {
  const pendingQuestions = [
    {
      interactionId: 'a',
      kind: 'requestUserInputAsync',
      request: { title: '颜色', options: ['绿', '蓝'] },
    },
    {
      interactionId: 'b',
      kind: 'requestUserInput',
      request: {
        questions: [
          { id: 'one', question: '1', options: [{ label: '是' }] },
          { id: 'two', question: '2' },
        ],
      },
    },
  ]
  assert.equal(
    project(run, git, cloud, { thread: { status: 'running', pendingQuestions } }).phase,
    'ask',
  )
  const [a, b] = questions(pendingQuestions)
  assert.deepEqual(a.items[0].options, ['绿', '蓝'])
  assert.deepEqual(answerBody(a, ['绿']), { answer: '绿' })
  assert.throws(() => answerBody(b, ['是']))
  assert.deepEqual(answerBody(b, ['是', '自由']), {
    answers: { one: { answers: ['是'] }, two: { answers: ['自由'] } },
  })
})
test('派发阻断：版本、Tag、外部任务、未完操作、锁及工作流', () => {
  assert.equal(targetVersion('', git.version), '0.3.70')
  for (const v of ['v0.3.69', '0.2.0', '0.3.070', 'v9', '-'])
    assert.throws(() => targetVersion(v, git.version))
  assert.deepEqual(blockers(git, cloud, {}, '0.3.70'), [])
  const problems = blockers(
    {
      ...git,
      branch: 'dev',
      operation: 'MERGE_HEAD',
      locks: [
        { active: true, label: '克隆' },
        { primary: true, label: '主仓' },
      ],
    },
    { ...cloud, tags: new Set(['v0.3.70']), active: true },
    { other: { threadId: 't' } },
    '0.3.70',
  )
  assert.equal(problems.length, 7)
})
test('真实门禁要求 Linux job 成功和 owner 完整 Mac 描述，四资产不可缺失', async () => {
  const sha = '1'.repeat(40)
  const status = {
    context: macContext,
    state: 'success',
    creator: { type: 'User', login: 'AwsomeName' },
    description: macDescription(sha),
  }
  const job = { name: 'linux-verify', conclusion: 'success' }
  const api = async (path) =>
    path.startsWith('commits')
      ? [status]
      : path.includes('jobs')
        ? { jobs: [job] }
        : {
            workflow_runs: [
              {
                id: 3,
                head_sha: sha,
                head_branch: 'main',
                event: 'push',
                status: 'completed',
                conclusion: 'success',
              },
            ],
          }
  assert.deepEqual(await gates(api, sha), { sha, linux: 'success', mac: 'success' })
  job.conclusion = 'skipped'
  status.creator.login = 'other'
  assert.deepEqual(await gates(api, sha), { sha, linux: 'failed', mac: 'failed' })
  const data = {
    tag_name: 'v0.3.69',
    prerelease: false,
    draft: false,
    published_at: 'now',
    assets: [
      'cclink-studio-0.3.69-arm64.dmg',
      'checksums-arm64.txt',
      'build-record-arm64.json',
      'update-manifest.json',
    ].map((name) => ({ name, state: 'uploaded', size: 8 })),
  }
  assert.ok(releaseInfo(data).complete)
  assert.ok(!releaseInfo({ ...data, prerelease: true }).public)
  data.assets.pop()
  assert.ok(!releaseInfo(data).complete)
})

test('Tag 后 main 前进时只沿 Tag 回溯，必须核实祖先和纯版本差异', async () => {
  const remote = 'newer'
  let ancestor = version.sha
  let extra = false
  const api = async (path) => {
    if (path === `compare/${version.sha}...newer?per_page=1`)
      return { merge_base_commit: { sha: ancestor } }
    if (path === `compare/${base}...${version.sha}?per_page=100&page=1`)
      return {
        merge_base_commit: { sha: base },
        total_commits: 3,
        commits: [first, fix, version].map((c) => ({
          sha: c.sha,
          commit: { tree: { sha: c.tree } },
          parents: [{ sha: c.parent }],
        })),
      }
    if (path === 'commits/' + version.sha)
      return {
        parents: [{ sha: fix.sha }],
        files: [{ status: 'modified', filename: 'package.json' }],
      }
    const after = path === 'contents/package.json?ref=' + version.sha
    assert.ok(after || path === 'contents/package.json?ref=' + fix.sha)
    const pkg = {
      version: after ? run.version : '0.3.68',
      name: extra && after ? 'other' : 'studio',
    }
    return { content: Buffer.from(JSON.stringify(pkg)).toString('base64') }
  }
  const chain = await remoteChain(api, run, remote, version.sha)
  assert.deepEqual(chain, [first, fix, version])
  assert.equal(project(run, git, { ...cloud, remote, chain }, host).phase, 'done')
  assert.equal(project(run, git, { ...cloud, remote, chain }, host).current, fix.sha)
  extra = true
  await assert.rejects(remoteChain(api, run, remote, version.sha), /纯版本/)
  ancestor = base
  await assert.rejects(remoteChain(api, run, remote, version.sha), /远端 main/)
})

test('首发失败、异 SHA 重试排队和运行、构建记录核验后成功，拒绝串版', async () => {
  const tag = 'v0.3.69'
  const tagSha = '5a35ecdd820cdd84664ed201b462697b9651191e'
  const tooling = 'b'.repeat(40)
  const initial = {
    id: 1,
    path: '.github/workflows/release-oss.yml',
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_sha: tagSha,
    status: 'completed',
    conclusion: 'failure',
  }
  const retry = { ...initial, id: 2, head_sha: tooling, status: 'queued', conclusion: null }
  const build = { workflowRunId: '2', sourceSha: tagSha, releaseWorkflowSha: tooling, tag }
  let data = build
  let validation = 'queued',
    publish = 'success'
  const api = async (path) => {
    if (path.includes('/jobs?'))
      return {
        jobs: [
          { name: 'validate', id: 33, status: validation },
          { name: 'publish', run_id: 2, status: 'completed', conclusion: publish },
        ],
      }
    if (path === 'actions/jobs/33/logs') return '2027-01-01T00:00:00Z   RELEASE_TAG: v0.3.69\n'
    if (path === 'releases/assets/123') return data
    if (path === 'actions/runs/2') return retry
    throw Error('未预期的请求 ' + path)
  }
  const release = {
    tag_name: tag,
    draft: false,
    prerelease: false,
    published_at: 'now',
    assets: [{ name: 'build-record-arm64.json', id: 123, state: 'uploaded', size: 256 }],
  }
  const check = (attempts, asset) => workflowEvidence(api, attempts, asset, tag, tagSha, 1)
  const validationOnly = {
    ...initial,
    id: 3,
    conclusion: 'success',
    inputs: { tag, publish_release: false },
  }
  const wrongTag = { ...validationOnly, inputs: { tag: 'v0.3.68', publish_release: true } }
  for (const other of [validationOnly, wrongTag]) {
    assert.equal((await check([other, initial])).workflow, 'failure')
    await assert.rejects(check([{ ...other, id: 2, head_sha: tooling }], release))
  }
  const initialResult = await check([initial])
  assert.equal(initialResult.workflow, 'failure')
  assert.equal(
    project(run, git, { ...cloud, ...initialResult, release: null }, active).label,
    '云端打包失败',
  )
  assert.equal((await check([retry, initial])).workflow, 'confirming')
  validation = 'completed'
  retry.status = 'in_progress'
  const pending = await check([retry, initial])
  assert.equal(pending.retry, true)
  assert.equal(
    project(run, git, { ...cloud, ...pending, release: null }, active).label,
    '云端重试中',
  )
  retry.status = 'completed'
  retry.conclusion = 'success'
  assert.equal((await check([retry, initial])).workflow, 'verifying')
  const other = { ...retry, id: 3, inputs: { tag: 'v0.3.70' } }
  assert.equal((await check([other, initial])).workflow, 'failure')
  for (const list of [[other, retry, initial], [initial]]) {
    const verified = await check(list, release)
    assert.equal(verified.workflowRunId, 2)
    assert.equal(verified.workflow, 'success')
    assert.equal(project(run, git, { ...cloud, ...verified, remote: tooling }, host).phase, 'done')
  }
  publish = 'skipped'
  await assert.rejects(check([retry, initial], release), /publish/)
  publish = 'success'
  for (const wrong of [
    { tag: 'v0.3.70' },
    { sourceSha: tooling },
    { releaseWorkflowSha: tagSha },
    { workflowRunId: '1' },
    { workflowRunId: undefined, runId: '2' },
  ]) {
    data = { ...build, ...wrong }
    await assert.rejects(check([retry, initial], release))
  }
  data = build
  await assert.rejects(check([{ ...retry, path: 'ci.yml' }], release))
  assert.notEqual((await check([retry, initial], { ...release, draft: true })).workflow, 'success')
})

test('起始本地落后，快进直发取基线的门禁，仍须本地祖先和等树证据', () => {
  const r = { ...run, remote: fix.sha }
  const g = {
    ...git,
    trees: new Set([fix.tree]),
    commits: new Set([fix.sha, version.sha]),
    fastForwardTree: fix.tree,
  }
  const c = { ...cloud, chain: [version], baseTree: fix.tree }
  assert.equal(candidates(r, c).current, fix.sha)
  assert.equal(project(r, g, c, active).phase, 'done')
  for (const change of [
    { trees: new Set() },
    { fastForwardTree: null },
    { fastForwardTree: 'other' },
    { commits: new Set([version.sha]) },
  ])
    assert.equal(project(r, { ...g, ...change }, c, active).steps[1], false)
  assert.equal(project(r, g, { ...c, baseTree: 'wrong' }, active).steps[1], false)
  assert.notEqual(
    project(r, g, { ...c, chain: [{ ...version, parent: 'other' }] }, active).phase,
    'done',
  )
})

test('本地有待发提交且尚未推送时，上一版远端提交的失败不算本次候选', () => {
  const sha = 'b'.repeat(40)
  const r = { runId: 'n', version: '1.0.1', studio: true, started: 1, failed: [] }
  Object.assign(r, { local: 'ahead', tree: 'new', remote: sha })
  const g = {
    at: 2,
    branch: 'main',
    version: '1.0.0',
    locks: [],
    commits: new Set([sha, 'ahead']),
    trees: new Set(['old', 'new']),
  }
  const c = {
    at: 2,
    runId: 'n',
    remote: sha,
    baseTree: 'old',
    chain: [],
    tags: new Set(),
    checks: { sha, linux: 'success', mac: 'failed' },
  }
  const view = project(r, g, c, {})
  assert.deepEqual([view.phase, view.repairs, view.steps.indexOf(false)], ['running', 0, 1])
  assert.deepEqual(evidence(r, g, c).failed, [])
  // Nothing local to push: the same remote commit is the real candidate.
  assert.equal(project({ ...r, local: sha, tree: 'old' }, g, c, {}).phase, 'fix')
})
