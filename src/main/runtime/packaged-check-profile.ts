import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

// An explicit test launch may only create its own new profile. Never take over
// a caller's workspace, persisted browser state or an existing smoke profile.
export function preparePackagedCheck(
  packaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
) {
  if (env.CCLINK_STUDIO_PACKAGE_SELF_CHECK !== '1') return
  assert(packaged && env.CCLINK_STUDIO_PACKAGED_SMOKE === '1')
  assert(!env.ELECTRON_RENDERER_URL)
  // Only the native variant expands Windows 8.3 names such as RUNNER~1.
  const root = realpathSync.native(cwd)
  assert.equal(dirname(root), realpathSync.native(tmpdir()))
  assert.match(basename(root), /^cclink-package-[a-zA-Z0-9]{6}$/)
  const profile = join(root, 'profile')
  assert.equal(env.CCLINK_STUDIO_TEST_USER_DATA_PATH, profile)
  // The workbench must be able to browse the temporary home, but never its userData.
  const home = join(root, 'home')
  assert.equal(env.HOME, home)
  assert.equal(env.USERPROFILE, home)
  assert.equal(env.CFFIXED_USER_HOME, home)
  assert.equal(env.CODEX_HOME, join(home, 'codex'))
  assert.equal(env.CLAUDE_CONFIG_DIR, join(home, 'claude'))
  assert(readdirSync(root).every((name) => name === 'application.log' || name === 'model'))
  mkdirSync(profile, { mode: 0o700 })
  mkdirSync(home, { mode: 0o700 })
  return { root, profile, home, workspace: join(home, 'workspace') }
}

export type CheckProfile = NonNullable<ReturnType<typeof preparePackagedCheck>>
