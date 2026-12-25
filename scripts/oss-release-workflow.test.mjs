import assert from 'node:assert/strict'
import { readFileSync, chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { parse } from 'yaml'
import { macPassed, macDescription, macContext } from './release/source-checks.mjs'
import { macSteps, runMacSteps } from './release/verify-mac.mjs'
import { canReuseSourceCi } from './release/ci-version.mjs'

const workflow = readFileSync(resolve('.github/workflows/release-oss.yml'), 'utf8')
const ciWorkflow = readFileSync(resolve('.github/workflows/ci.yml'), 'utf8')
const notarizeDmgScript = readFileSync(resolve('scripts/notarize-dmg.sh'), 'utf8')

test('release workflow packages only Apple Silicon on the native runner', () => {
  const config = parse(workflow)
  const alternate = config.on.workflow_dispatch.inputs.use_macos_26
  assert.equal(alternate.type, 'boolean')
  assert.equal(alternate.default, false)
  assert.equal(
    config.jobs.package['runs-on'],
    "${{ inputs.use_macos_26 && 'macos-26' || 'macos-15' }}",
  )
  assert.equal(workflow.match(/inputs\.use_macos_26/g)?.length, 1)
  assert.doesNotMatch(workflow, /stage-claude-runtime\.mjs/)
  assert.match(workflow, /test ! -e "\$app_path\/Contents\/Resources\/agent-runtime"/)
  assert.match(workflow, /--mac --arm64/)
  assert.doesNotMatch(workflow, /x64|macos-15-intel|matrix\.arch|matrix\.runner/)
})

test('release validation reuses exact successful main CI without rerunning the full suite', () => {
  const validateSection = workflow.slice(
    workflow.indexOf('  validate:'),
    workflow.indexOf('  package:'),
  )
  assert.match(validateSection, /runs-on: ubuntu-latest/)
  assert.match(validateSection, /git -C source rev-parse HEAD\^/)
  assert.match(validateSection, /Release commit must modify only package\.json/)
  assert.match(validateSection, /package\.json fields other than version/)
  assert.ok(
    validateSection.includes('node release-tools/scripts/release/source-checks.mjs "$source_sha"'),
  )
  assert.equal(parse(workflow).permissions.statuses, 'read')
  assert.equal(parse(workflow).jobs.package.needs, 'validate')
  const cli = readFileSync('scripts/oss-release.mjs', 'utf8')
  const verify = cli.indexOf('await verifyMac(sourceSha, true, { release: true })')
  const check = cli.indexOf('assertSourceChecks(', verify)
  assert.ok(
    verify > 0 &&
      check > verify &&
      check < cli.indexOf('prepareReleaseVersion(packagePath, targetVersion, ()'),
  )
  assert.match(
    cli,
    /async function dispatchOnly[\s\S]*assertSourceChecks\([\s\S]*await dispatchWorkflow/,
  )
  assert.doesNotMatch(validateSection, /pnpm --dir source verify/)
  assert.doesNotMatch(validateSection, /pnpm --dir source smoke:standalone/)
})

const groups = ['local', 'ui', 'workflow', 'restore', 'update-recovery', 'auth-window']
const { version, 'linux-verify': verify } = parse(ciWorkflow).jobs

test('main pushes keep Linux evidence for every SHA while PRs still replace stale runs', () => {
  const concurrency = parse(ciWorkflow).concurrency
  assert.match(concurrency.group, /github\.ref == 'refs\/heads\/main' && github\.sha \|\| 'latest'/)
  assert.equal(concurrency['cancel-in-progress'], "${{ github.ref != 'refs/heads/main' }}")
})

test('only the protected release job requests a hosted Mac', () => {
  for (const job of Object.values(parse(ciWorkflow).jobs))
    assert.equal(job['runs-on'], 'ubuntu-latest')
  assert.deepEqual(
    Object.entries(parse(workflow).jobs)
      .filter(([, j]) => j['runs-on'] !== 'ubuntu-latest')
      .map(([name]) => name),
    ['package'],
  )
  assert.equal(parse(workflow).jobs.package.environment, 'studio-release')
  assert.equal(version.permissions.statuses, 'read')
  assert.equal(version['runs-on'], 'ubuntu-latest')
  assert.equal(version.permissions.actions, 'read')
  assert.match(version.if, /github.event_name == 'push' && github.ref == 'refs\/heads\/main'/)
  assert.equal(version.steps[0].with['fetch-depth'], 2)
  assert.equal(version.steps[1].run, 'node scripts/release/ci-version.mjs')
  assert.equal(version.outputs.reuse, '${{ steps.check.outputs.reuse }}')
  assert.equal(verify.needs, 'version')
  assert.equal(verify.if, "${{ !cancelled() && needs.version.outputs.reuse != 'true' }}")
  assert.deepEqual(
    verify.steps.filter((s) => s.run).map((s) => s.run),
    ['pnpm install --frozen-lockfile', 'pnpm verify'],
  )
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(
    scripts.verify,
    'pnpm smoke:browser-on-demand-inventory && pnpm verify:oss-boundary && pnpm verify:package-boundary && pnpm verify:credential-boundary && pnpm verify:claude-scheduling-boundary && pnpm verify:context-actions && pnpm verify:article-publishing-boundary && pnpm verify:release && pnpm format:check && pnpm lint && pnpm test && pnpm build && pnpm test:browser-on-demand',
  )
})

test('Mac runs the original verify and all six isolated smoke groups, failing closed', async () => {
  const steps = macSteps('/tmp/suite')
  assert.deepEqual(
    steps.map((s) => s.args),
    [['install', '--frozen-lockfile'], ['verify'], ...groups.map((g) => ['smoke:' + g])],
  )
  assert.equal(steps[1].env.VITEST_MAX_FORKS, '3')
  assert.equal(steps[1].env.VITEST_MIN_FORKS, '1')
  for (const step of steps.slice(2)) {
    const dir = '/tmp/suite/' + step.name
    assert.equal(step.env.CCLINK_STUDIO_RUN_DIR, dir)
    assert.equal(step.env.CCLINK_STUDIO_LOG_FILE, dir + '/cclink-studio-dev.log')
    assert.ok(step.env.CCLINK_STUDIO_SCREEN_NAME.endsWith('-' + step.name))
    assert.equal(step.env.CCLINK_AUTH_SMOKE_PROFILE_ONLY, step.name === 'auth-window' ? '1' : '')
    assert.equal(step.minutes, 30)
  }
  const visited = []
  await assert.rejects(
    runMacSteps('/tmp/suite', async (step) => {
      visited.push(step.name)
      if (['verify', 'ui', 'restore'].includes(step.name)) throw Error('fixture ' + step.name)
    }),
    /verify, ui, restore/,
  )
  assert.deepEqual(visited, ['install', 'verify', ...groups])
  const install = []
  await assert.rejects(
    runMacSteps('/tmp/suite', async (step) => {
      install.push(step.name)
      throw Error('failed install')
    }),
    /failed install/,
  )
  assert.deepEqual(install, ['install'])
})

const proof = (sha) => ({
  context: macContext,
  state: 'success',
  creator: { login: 'owner', type: 'User' },
  description: macDescription(sha),
})
test('Mac evidence is owner-only and bound to the exact source, environment, scope and latest attempt', () => {
  const sha = 'a'.repeat(40)
  const accepts = (...items) =>
    macPassed('owner/repo', sha, (cmd, args) => {
      assert.equal(cmd, 'gh')
      assert.equal(args[1], 'repos/owner/repo/commits/' + sha + '/statuses?per_page=100')
      return JSON.stringify(items)
    })
  const pass = proof(sha)
  assert.equal(accepts(pass), true)
  assert.equal(accepts({ ...pass, context: 'another' }, pass), true)
  assert.equal(accepts(), false)
  assert.equal(accepts(proof('b'.repeat(40))), false)
  assert.equal(accepts({ ...pass, context: 'another' }), false)
  for (const change of [
    { creator: { login: 'contributor', type: 'User' } },
    { creator: { login: 'owner', type: 'Bot' } },
    { state: 'failure' },
    { state: 'pending' },
    { state: 'error' },
    { description: pass.description.replace('darwin', 'linux') },
    { description: pass.description.replace('auth-window', '') },
  ])
    assert.equal(accepts({ ...pass, ...change }, pass), false)
})

test('only a tagged version bump directly on a fully tested main push reuses CI', (t) => {
  const cwd = mkdtempSync(resolve(tmpdir(), 'studio-ci-version-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
    })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'ci@example.invalid')
  git('config', 'user.name', 'CI')
  git('remote', 'add', 'origin', '.')
  const commit = (version, extra = {}) => {
    writeFileSync(
      resolve(cwd, 'package.json'),
      JSON.stringify({ version, ...extra }, null, 2) + '\n',
    )
    git('add', '.')
    git('commit', '-qm', 'chore: prepare v' + version)
    git('tag', '-a', 'v' + version, '-m', version)
    return git('rev-parse', 'HEAD').trim()
  }
  const parent = commit('1.2.3')
  const sha = commit('1.2.4')
  const env = {
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: sha,
    PUSH_BEFORE: parent,
    GITHUB_REPOSITORY: 'owner/repo',
  }
  const source = {
    id: 123,
    head_sha: parent,
    event: 'push',
    head_branch: 'main',
    status: 'completed',
    conclusion: 'success',
  }
  const jobs = ['linux-verify'].map((name) => ({ name, conclusion: 'success' }))
  function check(overrides = {}, run = source, checks = jobs, statuses = [proof(parent)]) {
    return canReuseSourceCi({ ...env, ...overrides }, (cmd, args) => {
      if (cmd === 'git') return git(...args)
      assert.equal(cmd, 'gh')
      assert.equal(args[0], 'api')
      if (args[1].includes('workflows/ci.yml/runs?')) {
        assert.ok(args[1].includes('head_sha=' + parent))
        return JSON.stringify({ workflow_runs: [run] })
      }
      if (args[1].includes('/statuses?')) return JSON.stringify(statuses)
      assert.match(args[1], /runs\/123\/jobs/)
      return JSON.stringify({ jobs: checks })
    })
  }
  assert.equal(check(), true)
  for (const change of [
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REF: 'refs/heads/codex/test' },
    { PUSH_BEFORE: sha },
    { GITHUB_SHA: parent },
  ]) {
    assert.equal(check(change), false)
  }
  for (const change of [
    { head_sha: sha },
    { head_branch: 'codex/test' },
    { event: 'pull_request' },
    { status: 'queued' },
    { conclusion: 'failure' },
  ]) {
    assert.equal(check({}, { ...source, ...change }), false)
  }
  assert.equal(check({}, source, [{ name: 'linux-verify', conclusion: 'skipped' }]), false)
  assert.equal(check({}, source, []), false)
  assert.equal(check({}, source, jobs, []), false)
  git('tag', '-f', 'v1.2.4', parent)
  assert.equal(check(), false)
  env.PUSH_BEFORE = sha
  env.GITHUB_SHA = commit('1.2.5', { private: true })
  assert.equal(check(), false)
  writeFileSync(resolve(cwd, 'extra.txt'), 'changed')
  env.PUSH_BEFORE = env.GITHUB_SHA
  env.GITHUB_SHA = commit('1.2.6', { private: true })
  assert.equal(check(), false)
})

test('release workflow verifies the P12 password and Developer ID identity before build', () => {
  assert.match(workflow, /security import "\$certificate_path"/)
  assert.match(workflow, /-P "\$CSC_KEY_PASSWORD"/)
  assert.match(workflow, /security find-identity -v -p codesigning "\$keychain_path"/)
  assert.match(workflow, /grep -F -- "\$CSC_NAME"/)
})

test('the App and DMG share one verified temporary keychain, including on macOS 26', () => {
  const steps = parse(workflow).jobs.package.steps
  const step = (name) => steps.find((entry) => entry.name === name)
  const validate = step('Validate release credentials')
  const app = step('Package signed and notarized application')
  const dmg = step('Notarize and staple disk image')
  const cleanup = step('Remove temporary signing materials')
  assert.equal(workflow.match(/security import /g)?.length, 1)
  assert.match(validate.run, /security create-keychain -p "\$keychain_password"/)
  assert.match(
    validate.run,
    /security set-key-partition-list -S apple-tool:,apple: -s -k "\$keychain_password"/,
  )
  assert.match(validate.run, /CSC_KEYCHAIN=\$keychain_path/)
  for (const { env } of [app, dmg]) {
    assert.equal(env.CSC_LINK, undefined)
    assert.equal(env.CSC_KEY_PASSWORD, undefined)
  }
  assert.match(app.run, /security list-keychains -d user -s "\$CSC_KEYCHAIN"/)
  assert.match(app.run, /unset CSC_NAME CSC_LINK CSC_KEY_PASSWORD/)
  assert.doesNotMatch(notarizeDmgScript, /security import|CSC_LINK|CSC_KEY_PASSWORD/)
  assert.match(notarizeDmgScript, /security find-identity -v -p codesigning "\$CSC_KEYCHAIN"/)
  assert.equal(cleanup.if, 'always()')
  assert.ok(steps.indexOf(cleanup) > steps.indexOf(dmg))
  assert.match(cleanup.run, /security delete-keychain "\$keychain_path"/)
  assert.match(cleanup.run, /rm -f .*developer-id\.p12.*\.p8/)
})

test('release workflow passes electron-builder an identity without the certificate prefix', () => {
  assert.match(workflow, /builder_identity="\$\{CSC_NAME#Developer ID Application: \}"/)
  assert.match(workflow, /unset CSC_NAME/)
  assert.match(workflow, /--config\.mac\.identity="\$builder_identity"/)
  assert.match(workflow, /--config\.mac\.notarize=true/)
  assert.doesNotMatch(workflow, /--config\.mac\.identity="\$CSC_NAME"/)
  assert.doesNotMatch(workflow, /--config\.mac\.identity=-|--config\.mac\.notarize=false/)
})

test('release workflow embeds and verifies immutable source provenance in the signed App', () => {
  assert.match(workflow, /source-fingerprint\.mjs write "\$provenance_path"/)
  assert.match(
    workflow,
    /source-fingerprint\.mjs verify-file[\s\\]*"\$provenance_path"[\s\\]*out\/build-provenance\.json/,
  )
  assert.match(workflow, /app\.asar\/out\/build-provenance\.json/)
  assert.match(workflow, /source-fingerprint\.mjs verify-json "\$packaged_provenance"/)

  const writeIndex = workflow.indexOf('source-fingerprint.mjs write')
  const buildIndex = workflow.indexOf('pnpm build', writeIndex)
  const packageIndex = workflow.indexOf('Package signed and notarized application')
  const packagedVerifyIndex = workflow.indexOf('source-fingerprint.mjs verify-json')
  assert.ok(writeIndex > 0)
  assert.ok(buildIndex > writeIndex)
  assert.ok(packageIndex > buildIndex)
  assert.ok(packagedVerifyIndex > packageIndex)
})

test('release workflow signs and Gatekeeper-assesses each DMG before upload', () => {
  assert.match(workflow, /CSC_NAME: \$\{\{ secrets\.MACOS_DEVELOPER_IDENTITY \}\}/)
  assert.match(workflow, /codesign --verify --verbose=2 "\$dmg"/)
  assert.match(workflow, /--type open/)
  assert.match(workflow, /context:primary-signature/)

  assert.match(notarizeDmgScript, /expected="\$CSC_NAME" '\$2 == expected/)
  assert.match(notarizeDmgScript, /--sign "\$identity_hash"/)
  assert.doesNotMatch(notarizeDmgScript, /codesign[\s\S]*--keychain/)
  assert.match(notarizeDmgScript, /xcrun notarytool submit "\$dmg"/)
  assert.match(notarizeDmgScript, /xcrun stapler staple "\$dmg"/)
  assert.match(notarizeDmgScript, /spctl[\s\S]*--type open/)
  assert.match(workflow, /Authority=\$CSC_NAME/)
  assert.match(workflow, /TeamIdentifier=\$expected_team_id/)
})

test('release workflow normalizes public asset names before checksums and upload', () => {
  assert.match(workflow, /Expected exactly one DMG/)
  assert.match(workflow, /ZIP artifacts are forbidden/)
  assert.match(workflow, /cclink-studio-\$\{VERSION\}-arm64\.dmg/)
  assert.doesNotMatch(workflow, /cclink-studio-\$\{VERSION\}-arm64\.zip/)
  assert.doesNotMatch(workflow, /cp "\$\{zip_files\[0\]\}"/)
})

test('public release consumes one arm64 artifact and generates a verified update manifest', () => {
  assert.match(workflow, /name: studio-\$\{\{ inputs\.tag \}\}-arm64/)
  assert.doesNotMatch(workflow, /pattern: studio-\$\{\{ inputs\.tag \}\}-\*/)
  assert.doesNotMatch(workflow, /merge-multiple: true/)
  assert.match(workflow, /generate-update-manifest\.mjs/)
  assert.match(workflow, /verify-update-manifest\.mjs/)
  assert.match(workflow, /--minimum-system-version 13\.0/)
  assert.match(workflow, /--release-workflow-sha "\$RELEASE_WORKFLOW_SHA"/)
  assert.match(workflow, /--workflow-run-id "\$GITHUB_RUN_ID"/)

  const generateIndex = workflow.indexOf('generate-update-manifest.mjs')
  const verifyIndex = workflow.indexOf('verify-update-manifest.mjs')
  const publishIndex = workflow.indexOf('gh release create')
  assert.ok(generateIndex > 0)
  assert.ok(verifyIndex > generateIndex)
  assert.ok(publishIndex > verifyIndex)
  assert.match(workflow, /publish_release:/)
  assert.match(workflow, /--latest/)
  assert.doesNotMatch(workflow, /--draft/)
})

test('U0 failure injection stops manifest aggregation before public release', () => {
  assert.match(workflow, /failure_injection:[\s\S]*default: none/)
  assert.match(workflow, /omit-arm64-build-record/)
  const injectIndex = workflow.indexOf('Inject U0 manifest validation failure')
  const manifestIndex = workflow.indexOf('Generate and verify update manifest')
  const publishIndex = workflow.indexOf('Publish stable release')
  assert.ok(injectIndex > 0)
  assert.ok(injectIndex < manifestIndex)
  assert.ok(manifestIndex < publishIndex)
})

test('release runner routes both App and DMG ticket checks through the bounded adapter', () => {
  const adapterIndex = workflow.indexOf('Enable bounded Apple ticket network retries')
  assert.ok(adapterIndex > workflow.indexOf('  package:'))
  assert.ok(adapterIndex < workflow.indexOf('Package signed and notarized application'))
  assert.ok(adapterIndex < workflow.indexOf('Notarize and staple disk image'))
  assert.ok(adapterIndex < workflow.indexOf('Verify signed artifacts'))
  assert.match(workflow, /release-tools\/scripts\/release\/bin/)
  assert.match(workflow, /chmod \+x "\$adapter_dir\/xcrun"/)
  assert.match(workflow, /echo "\$adapter_dir" >> "\$GITHUB_PATH"/)
  const shim = readFileSync(resolve('scripts/release/bin/xcrun'), 'utf8')
  assert.match(shim, /exec node/)
  assert.match(shim, /retry-xcrun\.mjs" "\$@"/)
})

test('release adapter is executable in Git and runner chmod does not change it', () => {
  const adapter = 'scripts/release/bin/xcrun'
  const indexed = execFileSync('git', ['ls-files', '--stage', '--', adapter], { encoding: 'utf8' })
  assert.match(indexed, /^100755 /)
  chmodSync(adapter, 0o755)
  assert.equal(
    execFileSync('git', ['diff', '--name-only', '--', adapter], { encoding: 'utf8' }),
    '',
  )
})
