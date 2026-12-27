#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const runtimePath = 'src/main/runtime/core-services.ts'
const sharedPlist = 'resources/entitlements.mac.plist'

// ADR 0098: exact source path -> Set of approved WebAuthn fields. No adapter yet.
const webAuthnAllowances = new Map()
const webAuthnPatterns = [
  ['configureWebAuthn', /\bconfigureWebAuthn\b/],
  ['keychainAccessGroup', /\bkeychainAccessGroup\b/],
  ['keychain-access-groups', /\bkeychain-access-groups\b/],
]

const forbiddenPatterns = [
  ['Electron safeStorage', /\bsafeStorage\b/],
  ['keytar dependency', /\bkeytar\b/i],
  ['Apple Keychain reference', /\bKeychain\b|\bkeychain\b(?!-access-groups\b)/],
  ['retired settings credential owner', /\bSettingsCredentialStore\b/],
  ['retired Git credential owner', /\bGitBackupCredentialStore\b/],
  ['retired data-source credential owner', /\bDataSourceCredentialStore\b/],
  // Match execution, not the Seatbelt deny literal, the Claude shim or a denylist.
  [
    'security CLI',
    /\b(?:exec(?:File)?|spawn|execa|runFile|run|execute)(?:Sync|Async)?\s*\)?\s*\(\s*['"`]\s*(?:\/usr\/bin\/)?security(?=['"`\s])/,
  ],
  [
    'security CLI command',
    /(?:^|[\s'"`;&|$(])(?:\/usr\/bin\/)?security(?:\s+|['"`]\s*,\s*\[?\s*['"`])(?:-\w+\s+)*(?:find-|add-|delete-|dump-|list-|unlock-|lock-|default-|set-|show-|export\b|import\b)/,
  ],
]

const restrictedEntitlements = [
  ['restricted access group', /\bkeychain-access-groups\b/],
  [
    'restricted browser entitlement',
    /\bcom\.apple\.developer\.web-browser\.public-key-credential\b/,
  ],
]

export function checkCredentialFile(relativePath, text, allowances = webAuthnAllowances) {
  if (/\.(?:test|spec)\.tsx?$/.test(relativePath)) return []
  const failures = []
  const approved = relativePath.startsWith('src/') ? allowances.get(relativePath) : undefined
  const patterns =
    relativePath === sharedPlist
      ? restrictedEntitlements
      : [...forbiddenPatterns, ...webAuthnPatterns.filter(([field]) => !approved?.has(field))]
  for (const [label, pattern] of patterns) {
    const match = text.match(pattern)
    if (!match) continue
    const line = text.slice(0, match.index).split(/\r?\n/).length
    failures.push(`${relativePath}:${line} ${label}: ${JSON.stringify(match[0])}`)
  }
  if (relativePath === runtimePath) {
    if (!text.includes('runtime.credentialService = new CredentialService()')) {
      failures.push(`${runtimePath}: CredentialService must be created by the state runtime`)
    }
    if (!text.includes('new SettingsService(runtime.credentialService)')) {
      failures.push(`${runtimePath}: SettingsService must consume the shared CredentialService`)
    }
  }
  return failures
}

// Release CI uses an ephemeral signing keychain (ADR 0011), outside the app.
function verifyCredentialBoundary(root) {
  const output = execFileSync(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      'src',
      'package.json',
      'pnpm-lock.yaml',
    ],
    { cwd: root, encoding: 'utf8' },
  )
  const files = new Set(output.split('\0').filter(Boolean))
  files.add(runtimePath)
  files.add(sharedPlist)
  const failures = []
  for (const relativePath of files) {
    const absolutePath = join(root, relativePath)
    if (!existsSync(absolutePath)) {
      if (relativePath === runtimePath || relativePath === sharedPlist)
        failures.push(`${relativePath}: required file is missing`)
      continue
    }
    failures.push(...checkCredentialFile(relativePath, readFileSync(absolutePath, 'utf8')))
  }
  return failures
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const failures = verifyCredentialBoundary(process.cwd())
  if (failures.length > 0) {
    console.error('Credential boundary verification failed:')
    for (const failure of failures) console.error(failure)
    process.exitCode = 1
  } else {
    console.log('Application runtime credential boundary verification passed.')
  }
}
