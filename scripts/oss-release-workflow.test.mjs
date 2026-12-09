import assert from 'node:assert/strict'
import { readFileSync, chmodSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import test from 'node:test'

const workflow = readFileSync(resolve('.github/workflows/release-oss.yml'), 'utf8')
const ciWorkflow = readFileSync(resolve('.github/workflows/ci.yml'), 'utf8')
const notarizeDmgScript = readFileSync(resolve('scripts/notarize-dmg.sh'), 'utf8')

test('release workflow packages only Apple Silicon on the native runner', () => {
  assert.match(workflow, /package:[\s\S]*runs-on: macos-15/)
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
  assert.match(validateSection, /actions\/workflows\/ci\.yml\/runs/)
  assert.match(validateSection, /event=push&head_sha=\$source_sha/)
  assert.doesNotMatch(validateSection, /[?&]status=/)
  assert.match(validateSection, /\.head_sha == \$sha/)
  assert.match(validateSection, /\.head_branch == "main"/)
  assert.match(validateSection, /\.event == "push"/)
  assert.match(validateSection, /\.status == "completed"/)
  assert.match(validateSection, /\.conclusion == "success"/)
  assert.doesNotMatch(validateSection, /pnpm --dir source verify/)
  assert.doesNotMatch(validateSection, /pnpm --dir source smoke:standalone/)
})

test('source CI runs isolated smoke groups in parallel instead of one serial chain', () => {
  assert.match(ciWorkflow, /strategy:\n\s+fail-fast: false\n\s+matrix:/)
  for (const command of [
    'pnpm smoke:local',
    'pnpm smoke:ui',
    'pnpm smoke:workflow',
    'pnpm smoke:restore',
    'pnpm smoke:update-recovery',
    'pnpm smoke:auth-window',
  ]) {
    assert.match(ciWorkflow, new RegExp(`command: ${command.replaceAll(':', '\\:')}`))
  }
  assert.match(ciWorkflow, /cclink-studio-\$\{\{ matrix\.id \}\}/)
  assert.match(ciWorkflow, /cclink-studio-smoke-logs-\$\{\{ matrix\.id \}\}/)
  assert.doesNotMatch(ciWorkflow, /\n\s+needs: verify/)
  assert.doesNotMatch(ciWorkflow, /pnpm smoke:standalone/)
})

test('release workflow verifies the P12 password and Developer ID identity before build', () => {
  assert.match(workflow, /security import "\$certificate_path"/)
  assert.match(workflow, /-P "\$CSC_KEY_PASSWORD"/)
  assert.match(workflow, /security find-identity -v -p codesigning "\$keychain_path"/)
  assert.match(workflow, /grep -F -- "\$CSC_NAME"/)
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

  assert.match(notarizeDmgScript, /security import "\$certificate_path"/)
  assert.match(notarizeDmgScript, /-A[\s\S]*-t cert[\s\S]*-f pkcs12/)
  assert.match(notarizeDmgScript, /security set-key-partition-list[\s\S]*apple-tool:,apple:/)
  assert.match(notarizeDmgScript, /security list-keychains -d user -s "\$keychain_path"/)
  assert.match(notarizeDmgScript, /security find-identity[\s\S]*identity_hash/)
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
