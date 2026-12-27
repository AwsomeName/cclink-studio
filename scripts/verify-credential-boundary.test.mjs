import assert from 'node:assert/strict'
import test from 'node:test'

import { checkCredentialFile } from './verify-credential-boundary.mjs'

const adapter = 'src/main/browser/adapter.ts'
const plist = 'resources/entitlements.mac.plist'
const fields = ['configureWebAuthn', 'keychainAccessGroup', 'keychain-access-groups']
const allowances = new Map([[adapter, new Set(fields)]])

test('ordinary code, Claude isolation and terminal deny rules are allowed', () => {
  const source = `
    const seatbelt = '(deny process-exec (literal "/usr/bin/security"))'
    const shim = join(bin, 'security')
    const blocked = ['security', 'sudo']
    spawn('git', ['status'])
  `
  assert.deepEqual(checkCredentialFile(adapter, source), [])
  assert.deepEqual(checkCredentialFile(plist, '<key>com.apple.security.cs.allow-jit</key>'), [])
})

for (const field of fields) {
  test(`${field} requires both an exact module path and explicit field approval`, () => {
    const code = `// line one\napp['${field}']`
    assert.match(checkCredentialFile(adapter, code)[0], /adapter\.ts:2 /)
    assert.deepEqual(checkCredentialFile(adapter, code, allowances), [])
    assert.ok(checkCredentialFile(adapter, code, new Map([[adapter, new Set()]])).length)
    assert.ok(checkCredentialFile('src/main/other/adapter.ts', code, allowances).length)
  })
}

for (const forbidden of [
  'safeStorage',
  'keytar',
  'Keychain',
  'SettingsCredentialStore',
  'GitBackupCredentialStore',
  'DataSourceCredentialStore',
]) {
  test(`${forbidden} is forbidden even in an approved adapter`, () => {
    assert.ok(checkCredentialFile(adapter, forbidden).length)
    assert.ok(checkCredentialFile(adapter, forbidden, allowances).length)
  })
}

test('security executable and shell commands are forbidden even in an approved adapter', () => {
  for (const code of [
    "spawn('security', args)",
    "child.spawnSync('/usr/bin/security', ['find-generic-password'])",
    'execFileSync(\n  "security", args)',
    "execFileAsync('/usr/bin/security', args)",
    "promisify(execFile)('security', args)",
    "exec('security find-internet-password -w')",
    'execSync(`/usr/bin/security find-generic-password -w`)',
    "run('/bin/zsh', ['-lc', 'security find-generic-password -w'])",
    "spawn('/usr/bin/env', ['security', 'find-internet-password'])",
  ]) {
    assert.match(checkCredentialFile(adapter, code, allowances).join('\n'), /security CLI/, code)
  }
})

test('shared entitlements cannot acquire restricted keys via adapter approvals', () => {
  for (const key of [
    'keychain-access-groups',
    'com.apple.developer.web-browser.public-key-credential',
  ]) {
    const xml = `<key>${key}</key>`
    assert.ok(checkCredentialFile(plist, xml).length)
    assert.ok(checkCredentialFile(plist, xml, new Map([[plist, new Set([key])]])).length)
  }
})

test('runtime must create and inject the same CredentialService', () => {
  const runtime = 'src/main/runtime/core-services.ts'
  const create = 'runtime.credentialService = new CredentialService()'
  const inject = 'new SettingsService(runtime.credentialService)'
  assert.deepEqual(checkCredentialFile(runtime, `${create}\n${inject}`), [])
  assert.match(checkCredentialFile(runtime, inject)[0], /must be created/)
  assert.match(checkCredentialFile(runtime, create)[0], /must consume/)
})
