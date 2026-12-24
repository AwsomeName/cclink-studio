import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  assertReleaseCommitLease,
  assertReleaseRun,
  assertReleaseSourceLease,
  compareStableVersions,
  createWorkflowDispatchPayload,
  incrementPatch,
  isVersionOnlyPackageChange,
  isRetryableGitHubStatus,
  parseArgs,
  prepareReleaseVersion,
  resolveRemoteTagCommit,
  resolveSourceCiState,
} from './oss-release.mjs'

const gitignore = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8')
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const localPackageScript = readFileSync(new URL('./package.sh', import.meta.url), 'utf8')
const releaseScript = readFileSync(new URL('./oss-release.mjs', import.meta.url), 'utf8')

test('keeps local packaging separate from the canonical formal release command', () => {
  assert.equal(packageJson.scripts['package:local'], 'bash scripts/package.sh')
  assert.equal(packageJson.scripts.package, undefined)
  assert.equal(packageJson.scripts['package:dev'], undefined)
  assert.equal(packageJson.scripts['studio:package'], undefined)
  assert.equal(packageJson.scripts.release, 'node scripts/oss-release.mjs')
  assert.equal(packageJson.scripts['release:oss'], packageJson.scripts.release)
  assert.equal(packageJson.scripts['release:arm64'], undefined)
  assert.doesNotMatch(localPackageScript, /--bump|--version\)|NEW_VERSION|writeFileSync/)
  assert.match(localPackageScript, /pnpm release/)
})

test('keeps local artifacts opt-in and commits only the version file before pushing', () => {
  const localPackageGuard = releaseScript.indexOf('if (options.localArtifacts)')
  const localPackage = releaseScript.indexOf("run('pnpm', ['package:local'", localPackageGuard)
  const versionCommit = releaseScript.indexOf(
    "git(['commit', '--only', 'package.json', '-m', `chore: prepare ${tag}`])",
  )
  const atomicPush = releaseScript.indexOf('`${releaseSha}:refs/heads/main`,')

  assert.ok(versionCommit > 0)
  assert.ok(localPackageGuard > versionCommit)
  assert.ok(localPackage > localPackageGuard)
  assert.ok(atomicPush > versionCommit)
  assert.doesNotMatch(releaseScript, /'HEAD:refs\/heads\/main'/)
  assert.match(
    releaseScript,
    /withLock\(publisherLock\(commonDirectory\(\)\), \{ kind: 'release' \}/,
  )
  assert.match(releaseScript, /withLock\(mainLock\(common\), \{ kind: 'release' \}, task\)/)
  assert.match(releaseScript, /current: releaseCandidate,\s+remote: getRemoteMainSha,/)
  assert.match(releaseScript, /if \(state === 'superseded'\) throw Error/)
  assert.match(releaseScript, /assertCurrentSourceLease\(sourceSha\)/)
})

test('release source lease rejects local or remote main drift', () => {
  const sourceSha = 'a'.repeat(40)
  const driftedSha = 'b'.repeat(40)

  assert.doesNotThrow(() => assertReleaseSourceLease(sourceSha, sourceSha, sourceSha))
  assert.throws(
    () => assertReleaseSourceLease(sourceSha, driftedSha, sourceSha),
    /版本提交前发生漂移/,
  )
  assert.throws(
    () => assertReleaseSourceLease(sourceSha, sourceSha, driftedSha),
    /版本提交前发生漂移/,
  )
})

test('release commit lease requires the green source as parent and unchanged remote main', () => {
  const sourceSha = 'a'.repeat(40)
  const driftedSha = 'b'.repeat(40)

  assert.doesNotThrow(() => assertReleaseCommitLease(sourceSha, sourceSha, sourceSha))
  assert.throws(
    () => assertReleaseCommitLease(sourceSha, driftedSha, sourceSha),
    /版本提交期间发生漂移/,
  )
  assert.throws(
    () => assertReleaseCommitLease(sourceSha, sourceSha, driftedSha),
    /版本提交期间发生漂移/,
  )
})

test('git version-only commit preserves unrelated staged work', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cclink-release-dirty-worktree-'))
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim()
  try {
    git('init', '-q')
    git('config', 'user.name', 'Release Test')
    git('config', 'user.email', 'release-test@example.com')
    writeFileSync(join(directory, 'package.json'), '{"version":"1.2.3"}\n')
    writeFileSync(join(directory, 'notes.md'), 'base\n')
    git('add', 'package.json', 'notes.md')
    git('commit', '-qm', 'base')

    writeFileSync(join(directory, 'package.json'), '{"version":"1.2.4"}\n')
    writeFileSync(join(directory, 'notes.md'), 'user work\n')
    git('add', 'notes.md')
    git('commit', '--only', 'package.json', '-qm', 'version only')

    assert.equal(git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'), 'package.json')
    assert.equal(git('diff', '--cached', '--name-only'), 'notes.md')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('uses Git transport negotiation instead of forcing HTTP/1.1', () => {
  assert.doesNotMatch(releaseScript, /http\.version=HTTP\/1\.1/)
})

test('restores package.json byte-for-byte when version preparation fails', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cclink-release-version-'))
  const packagePath = join(directory, 'package.json')
  const original = '{\n  "name": "fixture",\n  "version": "1.2.3"\n}\n'
  writeFileSync(packagePath, original)

  assert.throws(
    () =>
      prepareReleaseVersion(packagePath, '1.2.4', () => {
        throw new Error('version commit failed')
      }),
    /version commit failed/,
  )
  assert.equal(readFileSync(packagePath, 'utf8'), original)
})

test('keeps the target version after version preparation succeeds', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cclink-release-version-'))
  const packagePath = join(directory, 'package.json')
  writeFileSync(packagePath, '{"name":"fixture","version":"1.2.3"}\n')

  prepareReleaseVersion(packagePath, '1.2.4', () => undefined)

  assert.equal(JSON.parse(readFileSync(packagePath, 'utf8')).version, '1.2.4')
})

test('ignores generated release preflight reports between releases', () => {
  assert.match(gitignore, /^\.build\/$/m)
})

test('parses a patch release with confirmation and wait controls', () => {
  const expected = {
    version: '',
    patch: true,
    dispatchOnly: '',
    useMacos26: false,
    localArtifacts: false,
    yes: true,
    wait: false,
    help: false,
  }
  assert.deepEqual(parseArgs(['--patch', '--yes', '--no-wait']), expected)
  assert.deepEqual(parseArgs(['--', '--patch', '--yes', '--no-wait']), expected)
  assert.throws(() => parseArgs(['--patch', '--', '--yes']), /未知或不完整/)
})

test('parses optional local artifacts only for a new release', () => {
  assert.equal(parseArgs(['--patch', '--local-artifacts']).localArtifacts, true)
  assert.throws(
    () => parseArgs(['--dispatch-only', 'v0.1.2', '--local-artifacts']),
    /不能与 --version、--patch 或 --local-artifacts/,
  )
})

test('requires exactly one release version mode', () => {
  assert.throws(() => parseArgs([]), /必须且只能提供/)
  assert.throws(() => parseArgs(['--patch', '--version', '0.2.0']), /必须且只能提供/)
  assert.throws(() => parseArgs(['--version', 'v0.2.0']), /X\.Y\.Z/)
})

test('accepts dispatch-only recovery without a version mutation', () => {
  assert.equal(parseArgs(['--dispatch-only', 'v0.1.2']).dispatchOnly, 'v0.1.2')
  assert.throws(
    () => parseArgs(['--dispatch-only', 'v0.1.2', '--patch']),
    /不能与 --version、--patch 或 --local-artifacts/,
  )
})

test('only retry mode can switch to the alternate hosted Apple Silicon image', () => {
  const options = parseArgs(['--dispatch-only', 'v0.1.2', '--macos-26', '--yes'])
  const payload = createWorkflowDispatchPayload(options.dispatchOnly, options.useMacos26)
  assert.equal(payload.inputs.use_macos_26, true)
  assert.equal(payload.inputs.tag, 'v0.1.2')
  assert.equal(payload.ref, 'main')
  assert.throws(() => parseArgs(['--patch', '--macos-26']), /仅用于/)
})

test('retry follows the dispatched run on main even when tooling has advanced past the tag', () => {
  const workflowSha = 'a'.repeat(40)
  const tagSha = 'b'.repeat(40)
  const run = { id: 42, head_sha: workflowSha, head_branch: 'main', event: 'workflow_dispatch' }
  assert.doesNotThrow(() => assertReleaseRun(run, 42, workflowSha))
  assert.throws(() => assertReleaseRun(run, 43, workflowSha), /与预期不符/)
  assert.throws(() => assertReleaseRun(run, 42, tagSha), /与预期不符/)
  for (const changes of [{ head_branch: 'other' }, { event: 'push' }]) {
    assert.throws(() => assertReleaseRun({ ...run, ...changes }, 42, workflowSha), /与预期不符/)
  }
})

test('increments and compares stable versions', () => {
  assert.equal(incrementPatch('0.1.9'), '0.1.10')
  assert.equal(compareStableVersions('0.2.0', '0.1.99'), 1)
  assert.equal(compareStableVersions('1.0.0', '1.0.0'), 0)
  assert.equal(compareStableVersions('1.0.0', '2.0.0'), -1)
  assert.throws(() => incrementPatch('0.1.2-beta.1'), /不是稳定版本/)
})

test('always dispatches the default-branch workflow as a public stable release', () => {
  assert.deepEqual(createWorkflowDispatchPayload('v0.1.3'), {
    ref: 'main',
    return_run_details: true,
    inputs: {
      tag: 'v0.1.3',
      use_macos_26: false,
      publish_release: true,
      failure_injection: 'none',
    },
  })
  assert.throws(() => createWorkflowDispatchPayload('0.1.3'), /格式错误/)
})

test('only retries temporary GitHub API failures', () => {
  assert.equal(isRetryableGitHubStatus(429), true)
  assert.equal(isRetryableGitHubStatus(500), true)
  assert.equal(isRetryableGitHubStatus(503), true)
  assert.equal(isRetryableGitHubStatus(400), false)
  assert.equal(isRetryableGitHubStatus(401), false)
})

test('reuses only a successful main push CI run for the exact source commit', () => {
  const sourceSha = 'a'.repeat(40)
  const expected = {
    id: 3,
    head_sha: sourceSha,
    head_branch: 'main',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
  }
  const runs = [
    { ...expected, id: 1, conclusion: 'failure' },
    { ...expected, id: 2, event: 'pull_request' },
    expected,
  ]

  assert.equal(resolveSourceCiState(runs, sourceSha).state, 'failed')
  assert.equal(resolveSourceCiState(runs.slice(1), sourceSha).run, expected)
  assert.equal(resolveSourceCiState(runs, 'b'.repeat(40)).run, undefined)
})

test('waits for the exact main CI and fails closed when that run completes unsuccessfully', () => {
  const sourceSha = 'a'.repeat(40)
  const base = {
    id: 3,
    head_sha: sourceSha,
    head_branch: 'main',
    event: 'push',
    html_url: 'https://example.test/actions/3',
  }

  assert.deepEqual(resolveSourceCiState([], sourceSha), {
    state: 'waiting',
    run: undefined,
  })
  assert.deepEqual(
    resolveSourceCiState([{ ...base, status: 'in_progress', conclusion: null }], sourceSha),
    { state: 'waiting', run: { ...base, status: 'in_progress', conclusion: null } },
  )
  assert.equal(
    resolveSourceCiState([{ ...base, status: 'completed', conclusion: 'success' }], sourceSha)
      .state,
    'success',
  )
  assert.equal(
    resolveSourceCiState([{ ...base, status: 'completed', conclusion: 'failure' }], sourceSha)
      .state,
    'failed',
  )
  assert.equal(
    resolveSourceCiState(
      [
        {
          ...base,
          head_sha: 'b'.repeat(40),
          status: 'completed',
          conclusion: 'success',
        },
      ],
      sourceSha,
    ).state,
    'waiting',
  )
})

test('accepts only a package version mutation in the release commit', () => {
  const before = { name: 'studio', version: '1.2.3', scripts: { test: 'node --test' } }
  const after = { ...before, version: '1.2.4' }

  assert.equal(isVersionOnlyPackageChange(before, after, '1.2.4'), true)
  assert.equal(isVersionOnlyPackageChange(before, { ...after, private: false }, '1.2.4'), false)
  assert.equal(isVersionOnlyPackageChange(before, before, '1.2.3'), false)
})

test('resolves annotated and lightweight remote tags without trusting local refs', () => {
  const tagObject = '1'.repeat(40)
  const commit = '2'.repeat(40)
  assert.equal(
    resolveRemoteTagCommit(
      `${tagObject}\trefs/tags/v0.1.3\n${commit}\trefs/tags/v0.1.3^{}\n`,
      'v0.1.3',
    ),
    commit,
  )
  assert.equal(resolveRemoteTagCommit(`${commit}\trefs/tags/v0.1.3\n`, 'v0.1.3'), commit)
  assert.throws(() => resolveRemoteTagCommit('', 'v0.1.3'), /不存在或引用无效/)
})
